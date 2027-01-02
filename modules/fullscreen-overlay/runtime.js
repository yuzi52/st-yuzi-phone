import {
    INLINE_TABLE_POPUP_MODEL_ID,
    SCROLLING_BARRAGE_MODEL_ID,
    TABLE_POPUP_MODEL_ID,
} from './settings.js';

const DEFAULT_COORDINATOR_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 5000]);
const DISPLAY_KIND_FALLBACK_MODEL = Object.freeze({
    barrage: SCROLLING_BARRAGE_MODEL_ID,
    popup: TABLE_POPUP_MODEL_ID,
    inline: INLINE_TABLE_POPUP_MODEL_ID,
});

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isPlainRecord = value => Object.prototype.toString.call(value) === '[object Object]';
const toArray = value => (value instanceof Set ? [...value] : (Array.isArray(value) ? value : []));

function safeCall(callback, fallback, onError, context) {
    if (typeof callback !== 'function') return fallback;
    try { return callback(); }
    catch (error) { onError(error, context); return fallback; }
}

function attemptCall(callback, onError, context) {
    try { return { ok: true, value: callback() }; }
    catch (error) { onError(error, context); return { ok: false, error, value: undefined }; }
}

function resolveReviewPlaybackKey(metadata) {
    const review = isRecord(metadata?.reviewResult) ? metadata.reviewResult : null;
    const sessionKey = String(review?.sessionKey || '').trim();
    return sessionKey ? `${String(review?.chatKey || '').trim()}\u001f${sessionKey}` : '';
}

function resolveOverlaySettingsValue(value, settingKey) {
    return isRecord(value) && Object.prototype.hasOwnProperty.call(value, settingKey)
        ? value[settingKey]
        : value;
}

function createSourceContext(snapshot, catalogEntry, rowSelection = null) {
    const sheetKey = String(catalogEntry?.sheetKey || '').trim();
    const sheet = snapshot?.[sheetKey];
    const content = Array.isArray(sheet?.content) ? sheet.content : [];
    return {
        ...catalogEntry,
        snapshot,
        rawData: snapshot,
        sheetKey,
        tableName: String(catalogEntry?.tableName || sheet?.name || '').trim(),
        sheet,
        headers: Array.isArray(content[0]) ? content[0] : [],
        rows: content.slice(1),
        rowSelection,
    };
}

function resolveModelSettings(currentSettings, entry, rendererId) {
    const models = isRecord(currentSettings?.models) ? currentSettings.models : {};
    if (isRecord(models[rendererId])) return models[rendererId];
    const fallbackModelId = DISPLAY_KIND_FALLBACK_MODEL[entry?.customDisplay?.display?.kind] || '';
    return isRecord(models[fallbackModelId]) ? models[fallbackModelId] : {};
}

const normalizeChangedSheetKeys = value => new Set(toArray(value).map(item => String(item || '').trim()).filter(Boolean));

function normalizeRowSelection(value) {
    const source = isRecord(value) ? value : {};
    return {
        rowIndexes: [...new Set(toArray(source.rowIndexes).map(Number).filter(n => Number.isInteger(n) && n >= 0))]
            .sort((a, b) => a - b),
        rowIds: [...new Set(toArray(source.rowIds).map(item => String(item ?? '').trim()).filter(Boolean))],
    };
}

function hasExplicitChangedRowSelections(changedRowsBySheetKey, changedSheetKeys) {
    const isMap = changedRowsBySheetKey instanceof Map;
    if (!isMap && !isPlainRecord(changedRowsBySheetKey)) return false;
    return [...changedSheetKeys].every((sheetKey) => {
        const hasKey = isMap
            ? changedRowsBySheetKey.has(sheetKey)
            : Object.prototype.hasOwnProperty.call(changedRowsBySheetKey, sheetKey);
        if (!hasKey) return false;
        return isPlainRecord(isMap ? changedRowsBySheetKey.get(sheetKey) : changedRowsBySheetKey[sheetKey]);
    });
}

function normalizeCoordinatorRetryDelays(value) {
    if (!Array.isArray(value)) return [...DEFAULT_COORDINATOR_RETRY_DELAYS_MS];
    const delays = value.map(Number).filter(d => Number.isFinite(d) && d >= 0).map(Math.round);
    return delays.length > 0 ? delays : [...DEFAULT_COORDINATOR_RETRY_DELAYS_MS];
}

export function createFullscreenOverlayRuntime(deps = {}) {
    const settingKey = String(deps.settingKey || 'fullscreenOverlay');
    const normalizeSettings = typeof deps.normalizeSettings === 'function'
        ? deps.normalizeSettings
        : value => (isRecord(value) ? value : {});
    const retryDelaysMs = normalizeCoordinatorRetryDelays(deps.coordinatorRetryDelaysMs);
    const setTimeoutFn = typeof deps.setTimeoutFn === 'function' ? deps.setTimeoutFn : (...args) => globalThis.setTimeout(...args);
    const clearTimeoutFn = typeof deps.clearTimeoutFn === 'function' ? deps.clearTimeoutFn : (...args) => globalThis.clearTimeout(...args);
    const onError = (error, context = {}) => {
        try {
            deps.logger?.warn?.({
                action: context.action || 'runtime.error',
                message: context.message || '全屏浮层运行时旁路操作失败',
                context,
                error,
            });
        } catch {}
    };

    let settings = normalizeSettings(resolveOverlaySettingsValue(
        safeCall(deps.getSettings, {}, onError, { action: 'settings.read' }),
        settingKey,
    ));
    let inlineEpoch = 0;
    let inlineGroupKey = 0;
    let inlineUnsubscribe = null;
    let componentVersion = 0;
    let started = false;
    let suspended = false;
    let generation = 0;
    let layerRuntime = null;
    let rendererRegistry = new Map();
    let scheduler = null;
    let coordinator = null;
    let coordinatorStarted = false;
    let coordinatorBaselineReady = false;
    let awaitingExternalChatResume = false;
    let baselinePromise = null;
    let nextConfirmationToken = 0;
    let activeReviewPlaybackKey = '';
    const sourceSignatures = new Map();
    const pendingBatchConfirmations = new Map();
    const failedBatchConfirmations = new Set();
    const sourceDisposers = new Set();
    const scheduledReviewSheetKeys = new Set();
    const activeRendererBySheetKey = new Map();

    function createRetryController(actionPrefix, canSchedule, onFire) {
        let timer = null;
        let attempt = 0;
        let nextDelayMs = null;
        return {
            clear() {
                const timerId = timer;
                timer = null;
                nextDelayMs = null;
                if (timerId !== null) safeCall(() => clearTimeoutFn(timerId), undefined, onError, { action: `${actionPrefix}.retry.clear` });
            },
            reset() {
                this.clear();
                attempt = 0;
            },
            resetAttempts() { attempt = 0; },
            schedule(reason) {
                if (timer !== null || !canSchedule()) return false;
                const delayMs = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)];
                attempt += 1;
                nextDelayMs = delayMs;
                const res = attemptCall(() => setTimeoutFn(() => {
                    timer = null;
                    nextDelayMs = null;
                    onFire();
                }, delayMs), onError, { action: `${actionPrefix}.retry.schedule`, reason, attempt, delayMs });
                if (!res.ok) {
                    nextDelayMs = null;
                    return false;
                }
                timer = res.value;
                return true;
            },
            getAttempt: () => attempt,
            hasTimer: () => timer !== null,
            getNextDelayMs: () => nextDelayMs,
        };
    }

    const coordinatorRetry = createRetryController(
        'coordinator',
        () => started && settings.enabled === true && !coordinatorStarted && Boolean(coordinator),
        () => {
            if (!started || settings.enabled !== true || coordinatorStarted) return;
            if (attemptCoordinatorStart('availability-retry') && !awaitingExternalChatResume) {
                void synchronizeBaseline('coordinator-recovered');
            }
        },
    );

    const baselineSyncRetry = createRetryController(
        'baseline-sync',
        () => started && settings.enabled === true && !awaitingExternalChatResume,
        () => {
            if (started && settings.enabled === true && !awaitingExternalChatResume) {
                void synchronizeBaseline('baseline-retry');
            }
        },
    );

    const isAutomaticReady = (expectedGeneration) => (
        started && settings.enabled === true && !awaitingExternalChatResume
        && (expectedGeneration === undefined || expectedGeneration === generation)
    );

    const resetReviewPlaybackState = () => {
        activeReviewPlaybackKey = '';
        scheduledReviewSheetKeys.clear();
    };

    const commitSourceSignatures = (nextSignatures) => {
        sourceSignatures.clear();
        for (const [sheetKey, signature] of nextSignatures) sourceSignatures.set(sheetKey, signature);
    };

    function getRenderer(rendererId) {
        const id = String(rendererId || '').trim();
        if (!id) return null;
        const existing = rendererRegistry.get(id);
        if (existing) return existing;
        const dynamic = safeCall(
            () => deps.resolveDynamicRenderer?.(id, { layerRuntime, getInlineEpoch: () => inlineEpoch, getSettings: () => settings, onError }),
            null, onError, { action: 'renderer.dynamic-resolve', rendererId: id },
        );
        if (!dynamic || typeof dynamic.play !== 'function') return null;
        rendererRegistry.set(id, dynamic);
        return dynamic;
    }

    function invalidateInline() {
        inlineEpoch += 1;
        safeCall(() => getRenderer(INLINE_TABLE_POPUP_MODEL_ID)?.clear?.(), undefined, onError, { action: 'inline.clear' });
        for (const [rendererId, renderer] of rendererRegistry) {
            if (rendererId !== INLINE_TABLE_POPUP_MODEL_ID) {
                safeCall(() => renderer.invalidateInline?.(), undefined, onError, { action: 'inline.clear', rendererId });
            }
        }
    }

    function stopRendererLoops(rendererIds, action) {
        for (const id of new Set(rendererIds)) {
            const rendererId = String(id || '').trim();
            if (rendererId) safeCall(() => getRenderer(rendererId)?.stopLoop?.(), undefined, onError, { action, rendererId });
        }
    }

    const hasEternalLoopEnabled = () => Object.values(isRecord(settings?.models) ? settings.models : {})
        .some(model => isRecord(model) && model.eternalEnabled === true);

    function refreshSettings(value) {
        const wasEnabled = settings.enabled === true;
        const previousBindings = JSON.stringify([settings.sourceModelBySheetKey, settings.sourceEnabledBySheetKey]);
        const rawValue = arguments.length > 0 ? value : safeCall(deps.getSettings, {}, onError, { action: 'settings.read' });
        settings = normalizeSettings(resolveOverlaySettingsValue(rawValue, settingKey));

        if (previousBindings !== JSON.stringify([settings.sourceModelBySheetKey, settings.sourceEnabledBySheetKey])) invalidateInline();
        for (const renderer of rendererRegistry.values()) {
            if (typeof renderer?.refreshSettings === 'function') {
                safeCall(() => renderer.refreshSettings(settings), undefined, onError, { action: 'renderer.settings.refresh' });
            }
        }
        if (started && wasEnabled !== (settings.enabled === true)) {
            if (settings.enabled === true) activateAutomaticRuntime('settings-enabled');
            else deactivateAutomaticRuntime('settings-disabled');
        }
        return settings;
    }

    function buildCatalog(snapshot, currentSettings = settings) {
        const result = attemptCall(() => deps.buildSourceCatalog?.(snapshot, currentSettings, deps.registry), onError, { action: 'source-catalog.build' });
        if (!result.ok) return { ok: false, catalog: [] };
        if (!Array.isArray(result.value)) {
            onError(new TypeError('全屏浮层来源目录必须返回数组'), { action: 'source-catalog.invalid-result' });
            return { ok: false, catalog: [] };
        }
        return { ok: true, catalog: result.value };
    }

    function resolveAdapter(entry) {
        const ctx = { sheetKey: entry?.sheetKey, sourceId: entry?.sourceId };
        const result = attemptCall(() => deps.registry?.get?.(entry?.sourceId), onError, { action: 'source-adapter.resolve', ...ctx });
        if (!result.ok || !result.value) {
            if (result.ok) onError(new Error(`未找到全屏浮层来源 Adapter: ${entry?.sourceId || ''}`), { action: 'source-adapter.missing', ...ctx });
            return { ok: false, adapter: null };
        }
        return { ok: true, adapter: result.value };
    }

    function getSourceSignature(adapter, context) {
        if (typeof adapter?.getSignature !== 'function') {
            const error = new TypeError(`来源 Adapter 缺少 getSignature(): ${adapter?.id || ''}`);
            onError(error, { action: 'source.signature.missing', sheetKey: context.sheetKey, sourceId: adapter?.id });
            return { ok: false, error, signature: undefined };
        }
        const result = attemptCall(() => adapter.getSignature(context), onError, { action: 'source.signature', sheetKey: context.sheetKey, sourceId: adapter?.id });
        return { ok: result.ok, error: result.error, signature: result.value };
    }

    function readSourceEvents(adapter, entry, context) {
        const ctx = { sheetKey: entry.sheetKey, sourceId: entry.sourceId };
        if (typeof adapter?.readEvents !== 'function') {
            const error = new TypeError(`来源 Adapter 缺少 readEvents(): ${adapter?.id || ''}`);
            onError(error, { action: 'source.events.missing', ...ctx });
            return { ok: false, error, items: [] };
        }
        const result = attemptCall(() => adapter.readEvents(context), onError, { action: 'source.events.read', ...ctx });
        if (!result.ok) return { ok: false, error: result.error, items: [] };
        if (!Array.isArray(result.value)) {
            const error = new TypeError('来源 Adapter 的 readEvents() 必须返回数组');
            onError(error, { action: 'source.events.invalid-result', ...ctx });
            return { ok: false, error, items: [] };
        }
        return { ok: true, items: result.value };
    }

    function replaceSourceBaseline(snapshot) {
        const catalogResult = buildCatalog(snapshot);
        if (!catalogResult.ok) return false;
        const nextSignatures = new Map();
        for (const entry of catalogResult.catalog) {
            if (!entry?.supported) continue;
            const adapterResult = resolveAdapter(entry);
            if (!adapterResult.ok) return false;
            const signatureResult = getSourceSignature(adapterResult.adapter, createSourceContext(snapshot, entry));
            if (!signatureResult.ok) return false;
            nextSignatures.set(entry.sheetKey, signatureResult.signature);
        }
        commitSourceSignatures(nextSignatures);
        return true;
    }

    function createBatch(adapter, entry, context, currentSettings = settings, confirmation = null) {
        const eventsResult = readSourceEvents(adapter, entry, context);
        if (!eventsResult.ok) return { ok: false, batch: null };
        if (eventsResult.items.length === 0) return { ok: true, batch: null };

        const rendererResult = attemptCall(
            () => String((Array.isArray(entry.modelIds) ? entry.modelId : currentSettings?.sourceModelBySheetKey?.[entry.sheetKey])
                || entry.modelId || adapter?.modelId || '').trim(),
            onError,
            { action: 'source.renderer.resolve', sheetKey: entry.sheetKey, sourceId: entry.sourceId },
        );
        const rendererId = rendererResult.ok ? rendererResult.value : '';
        if (!rendererResult.ok || !rendererId || !getRenderer(rendererId)) {
            if (rendererResult.ok) {
                onError(new Error(`未找到来源绑定的浮层模型: ${rendererId || '(empty)'}`), {
                    action: 'source.renderer.missing', sheetKey: entry.sheetKey, sourceId: entry.sourceId, rendererId,
                });
            }
            return { ok: false, batch: null };
        }

        const sourceId = String(entry.sourceId || adapter?.id || '').trim();
        if (!sourceId) {
            onError(new Error('全屏浮层来源批次缺少 sourceId'), { action: 'source.batch.missing-id', sheetKey: entry.sheetKey });
            return { ok: false, batch: null };
        }
        const modelSettings = resolveModelSettings(currentSettings, entry, rendererId);
        return {
            ok: true,
            batch: {
                sourceId,
                sheetKey: entry.sheetKey,
                tableName: context.tableName,
                rendererId,
                defaultEnabled: adapter?.defaultEnabled === true,
                inlineEpoch,
                inlineTarget: rendererId === INLINE_TABLE_POPUP_MODEL_ID ? deps.getInlineTarget?.() : undefined,
                items: [...eventsResult.items],
                modelSettings,
                settings: modelSettings,
                customDisplay: entry.customDisplay || null,
                targetSheetKeys: Array.isArray(entry.targetSheetKeys) ? [...entry.targetSheetKeys] : [],
                snapshot: context.snapshot,
                ...(confirmation || {}),
            },
        };
    }

    async function scheduleBatches(batches, action, mode) {
        const list = Array.isArray(batches) ? batches : [];
        const switchedRenderers = [];
        for (const batch of list) {
            const sheetKey = String(batch?.sheetKey || '').trim();
            const rendererId = String(batch?.rendererId || '').trim();
            if (!sheetKey || !rendererId) continue;
            const previousRendererId = activeRendererBySheetKey.get(sheetKey);
            if (previousRendererId && previousRendererId !== rendererId) {
                switchedRenderers.push(previousRendererId);
            }
            activeRendererBySheetKey.set(sheetKey, rendererId);
        }
        if (mode === 'replace') {
            inlineGroupKey += 1;
            stopRendererLoops([...list.map(batch => batch?.rendererId), ...switchedRenderers], action);
        } else if (switchedRenderers.length > 0) {
            stopRendererLoops(switchedRenderers, action);
        }
        const scheduled = list.map(batch => ({ ...batch, inlineGroupKey }));
        try {
            if (mode === 'append' && typeof scheduler?.append === 'function') {
                return await scheduler.append(scheduled);
            }
            return await scheduler?.replace?.(scheduled);
        } catch (error) {
            onError(error, { action });
            return false;
        }
    }

    async function enqueueExternalSourceEvents(sourceId, events) {
        if (!isAutomaticReady() || !Array.isArray(events) || events.length === 0) return false;
        refreshSettings();
        if (!isAutomaticReady()) return false;
        const catalogResult = buildCatalog({});
        if (!catalogResult.ok) return false;
        const entry = catalogResult.catalog.find(candidate => candidate?.sourceId === sourceId && candidate?.enabled === true);
        if (!entry) return false;
        const adapterResult = resolveAdapter(entry);
        if (!adapterResult.ok) return false;
        const batchResult = createBatch(adapterResult.adapter, entry, { ...createSourceContext({}, entry), events });
        return batchResult.ok && batchResult.batch
            ? scheduleBatches([batchResult.batch], 'scheduler.append-external-source', 'append')
            : false;
    }

    function subscribeExternalSources() {
        const version = componentVersion;
        const adapters = safeCall(() => deps.registry?.list?.(), [], onError, { action: 'source-subscriptions.list' });
        for (const adapter of Array.isArray(adapters) ? adapters : []) {
            if (typeof adapter?.subscribe !== 'function') continue;
            const res = attemptCall(
                () => adapter.subscribe(events => (version === componentVersion ? enqueueExternalSourceEvents(adapter.id, events) : false)),
                onError,
                { action: 'source-subscription.start', sourceId: adapter.id },
            );
            if (typeof res.value === 'function') sourceDisposers.add(res.value);
        }
    }

    function stopExternalSources() {
        for (const dispose of [...sourceDisposers]) {
            sourceDisposers.delete(dispose);
            safeCall(dispose, undefined, onError, { action: 'source-subscription.stop' });
        }
    }

    function collectSelectedSourceBatches(snapshot, {
        changedOnly = false,
        changedSheetKeys = null,
        changedRowsBySheetKey = null,
        includeBatches = true,
        confirmFailures = false,
        stableGeneration = generation,
        sourceEventsBySheetKey = null,
    } = {}) {
        const hasFilter = changedSheetKeys instanceof Set || Array.isArray(changedSheetKeys);
        const filterSet = hasFilter ? normalizeChangedSheetKeys(changedSheetKeys) : null;
        const hasRowScope = changedRowsBySheetKey instanceof Map || isRecord(changedRowsBySheetKey);
        const fail = (matchedCount = 0) => ({
            ok: false,
            batches: [],
            nextSignatures: new Map(),
            matchedChangedSourceCount: matchedCount,
            hasEligibleChangedSource: matchedCount > 0,
        });

        const catalogResult = buildCatalog(snapshot);
        if (!catalogResult.ok) return fail(0);

        const nextSignatures = new Map();
        const batches = [];
        let matchedCount = 0;

        for (const entry of catalogResult.catalog) {
            if (!entry?.supported) continue;
            const adapterResult = resolveAdapter(entry);
            if (!adapterResult.ok) {
                if (entry.enabled) return fail(matchedCount);
                continue;
            }
            const rawSelection = hasRowScope
                ? (changedRowsBySheetKey instanceof Map ? changedRowsBySheetKey.get(entry.sheetKey) : changedRowsBySheetKey?.[entry.sheetKey])
                : null;
            const context = createSourceContext(snapshot, entry, hasRowScope ? normalizeRowSelection(rawSelection) : null);
            const sourceEvents = sourceEventsBySheetKey instanceof Map
                ? sourceEventsBySheetKey.get(entry.sheetKey)
                : sourceEventsBySheetKey?.[entry.sheetKey];
            if (Array.isArray(sourceEvents)) context.events = sourceEvents;

            const sigResult = getSourceSignature(adapterResult.adapter, context);
            if (!sigResult.ok) {
                if (entry.enabled) return fail(matchedCount);
                continue;
            }
            const { signature } = sigResult;
            nextSignatures.set(entry.sheetKey, signature);

            const changed = !sourceSignatures.has(entry.sheetKey) || !Object.is(sourceSignatures.get(entry.sheetKey), signature);
            const watchedKeys = Array.isArray(entry.targetSheetKeys) && entry.targetSheetKeys.length > 0 ? entry.targetSheetKeys : [entry.sheetKey];
            const reviewChanged = filterSet === null || watchedKeys.some(key => filterSet.has(key));
            if (hasFilter && entry.enabled && reviewChanged) matchedCount += 1;
            if (!includeBatches || !entry.enabled || !reviewChanged || (changedOnly && !changed)) continue;

            const confirmation = confirmFailures
                ? { sourceSignature: signature, runtimeGeneration: stableGeneration, confirmationToken: ++nextConfirmationToken }
                : null;
            const batchResult = createBatch(adapterResult.adapter, entry, context, settings, confirmation);
            if (!batchResult.ok) return fail(matchedCount);
            if (batchResult.batch) batches.push(batchResult.batch);
        }

        return { ok: true, batches, nextSignatures, matchedChangedSourceCount: matchedCount, hasEligibleChangedSource: matchedCount > 0 };
    }

    async function readTestSourceEvents(snapshot) {
        const catalogResult = buildCatalog(snapshot);
        const eventsBySheetKey = new Map();
        if (!catalogResult.ok) return eventsBySheetKey;
        for (const entry of catalogResult.catalog) {
            if (!entry?.enabled) continue;
            const adapterResult = resolveAdapter(entry);
            if (!adapterResult.ok || typeof adapterResult.adapter?.readTestEvents !== 'function') continue;
            try {
                const events = await adapterResult.adapter.readTestEvents();
                if (Array.isArray(events) && events.length > 0) eventsBySheetKey.set(entry.sheetKey, events);
            } catch (error) {
                onError(error, { action: 'source.test-events.read', sheetKey: entry.sheetKey, sourceId: entry.sourceId });
            }
        }
        return eventsBySheetKey;
    }

    function clearBatchConfirmations() {
        pendingBatchConfirmations.clear();
        failedBatchConfirmations.clear();
    }

    function releaseBatchConfirmations(batches) {
        for (const batch of batches) {
            if (batch?.confirmationToken === undefined) continue;
            pendingBatchConfirmations.delete(batch.confirmationToken);
            failedBatchConfirmations.delete(batch.confirmationToken);
        }
    }

    function handleBatchFailure(_error, batch, context = {}) {
        if (!started || suspended || batch?.runtimeGeneration !== generation || batch?.confirmationToken === undefined) return false;
        const pending = pendingBatchConfirmations.get(batch.confirmationToken);
        const pendingMatches = Boolean(
            pending && pending.runtimeGeneration === generation
            && pending.sheetKey === batch.sheetKey && Object.is(pending.sourceSignature, batch.sourceSignature),
        );
        const currentMatches = sourceSignatures.has(batch.sheetKey)
            && Object.is(sourceSignatures.get(batch.sheetKey), batch.sourceSignature);
        if (!pendingMatches && !currentMatches) return false;

        if (pendingMatches) failedBatchConfirmations.add(batch.confirmationToken);
        if (currentMatches) sourceSignatures.delete(batch.sheetKey);
        if (batch.reviewPlaybackKey && batch.reviewPlaybackKey === activeReviewPlaybackKey) {
            scheduledReviewSheetKeys.delete(batch.sheetKey);
        }
        safeCall(() => coordinator?.invalidateBaseline?.(), false, onError, {
            action: 'coordinator.invalidate-batch-failure',
            sheetKey: batch.sheetKey, sourceId: batch.sourceId, rendererId: batch.rendererId, ...context,
        });
        return true;
    }

    async function handleStableSnapshot(snapshot, metadata = {}) {
        if (!started || suspended || settings.enabled !== true) return false;
        const stableGeneration = generation;
        const meta = isRecord(metadata) ? metadata : {};
        const hasReviewKeys = Object.prototype.hasOwnProperty.call(meta, 'changedSheetKeys');
        const changedSheetKeys = hasReviewKeys ? normalizeChangedSheetKeys(meta.changedSheetKeys) : null;
        const changedRowsBySheetKey = Object.prototype.hasOwnProperty.call(meta, 'changedRowsBySheetKey') ? meta.changedRowsBySheetKey : null;
        const reviewPlaybackKey = hasReviewKeys ? resolveReviewPlaybackKey(meta) : '';
        const sameReviewFloor = Boolean(reviewPlaybackKey && reviewPlaybackKey === activeReviewPlaybackKey);
        if (hasReviewKeys && !hasExplicitChangedRowSelections(changedRowsBySheetKey, changedSheetKeys)) return false;

        refreshSettings();
        const collection = collectSelectedSourceBatches(snapshot, {
            changedOnly: !hasReviewKeys,
            changedSheetKeys,
            changedRowsBySheetKey,
            includeBatches: settings.enabled === true,
            confirmFailures: settings.enabled === true,
            stableGeneration,
        });
        if (!collection.ok) return false;
        const { batches, nextSignatures, hasEligibleChangedSource } = collection;

        if ((hasReviewKeys && !hasEligibleChangedSource) || (batches.length === 0 && hasEternalLoopEnabled())) {
            commitSourceSignatures(nextSignatures);
            return true;
        }
        const schedulable = sameReviewFloor ? batches.filter(batch => !scheduledReviewSheetKeys.has(batch.sheetKey)) : batches;
        if (sameReviewFloor && schedulable.length === 0) {
            commitSourceSignatures(nextSignatures);
            return true;
        }
        const playbackBatches = reviewPlaybackKey ? schedulable.map(batch => ({ ...batch, reviewPlaybackKey })) : schedulable;

        if (settings.enabled !== true) {
            const accepted = await scheduleBatches([], 'scheduler.auto-disabled', 'replace');
            if (accepted !== true || !started || suspended || stableGeneration !== generation) return false;
            commitSourceSignatures(nextSignatures);
            return true;
        }

        for (const batch of playbackBatches) {
            if (batch?.confirmationToken !== undefined) {
                pendingBatchConfirmations.set(batch.confirmationToken, {
                    sheetKey: batch.sheetKey, sourceSignature: batch.sourceSignature, runtimeGeneration: batch.runtimeGeneration,
                });
            }
        }
        const accepted = await scheduleBatches(
            playbackBatches,
            sameReviewFloor ? 'scheduler.append-stable' : 'scheduler.replace-stable',
            sameReviewFloor ? 'append' : 'replace',
        );
        if (accepted !== true || !started || suspended || stableGeneration !== generation) {
            releaseBatchConfirmations(playbackBatches);
            return false;
        }
        commitSourceSignatures(nextSignatures);
        let hasImmediateFailure = false;
        for (const batch of playbackBatches) {
            if (!failedBatchConfirmations.has(batch.confirmationToken)) continue;
            hasImmediateFailure = true;
            if (batch.runtimeGeneration === generation
                && sourceSignatures.has(batch.sheetKey)
                && Object.is(sourceSignatures.get(batch.sheetKey), batch.sourceSignature)) {
                sourceSignatures.delete(batch.sheetKey);
            }
        }
        releaseBatchConfirmations(playbackBatches);
        const committed = !hasImmediateFailure;
        if (committed && reviewPlaybackKey) {
            if (!sameReviewFloor) {
                activeReviewPlaybackKey = reviewPlaybackKey;
                scheduledReviewSheetKeys.clear();
            }
            playbackBatches.forEach(batch => scheduledReviewSheetKeys.add(batch.sheetKey));
        }
        return committed;
    }

    function createComponents() {
        const version = ++componentVersion;
        Promise.resolve(deps.subscribeInlineInvalidation?.(invalidateInline)).then((dispose) => {
            if (version !== componentVersion) dispose?.();
            else inlineUnsubscribe = dispose;
        }).catch(error => onError(error, { action: 'inline.subscribe' }));

        layerRuntime = safeCall(() => deps.createLayerRuntime?.({ getSettings: () => settings, onError }), null, onError, { action: 'layer.create' });
        const rawRenderers = safeCall(
            () => deps.createRendererRegistry?.({ layerRuntime, getInlineEpoch: () => inlineEpoch, getSettings: () => settings, onError }),
            new Map(), onError, { action: 'renderer-registry.create' },
        );
        rendererRegistry = rawRenderers instanceof Map ? rawRenderers : (isRecord(rawRenderers) ? new Map(Object.entries(rawRenderers)) : new Map());
        scheduler = safeCall(() => deps.createScheduler?.({ resolveRenderer: getRenderer, onError, onBatchFailure: handleBatchFailure }), null, onError, { action: 'scheduler.create' });
        coordinator = safeCall(() => deps.createCoordinator?.({ onStableSnapshot: handleStableSnapshot }), null, onError, { action: 'coordinator.create' });
        subscribeExternalSources();
    }

    function synchronizeBaseline(reason, snapshot, hasSnapshot = false) {
        if (!isAutomaticReady()) return Promise.resolve(false);
        baselineSyncRetry.clear();
        const syncGeneration = ++generation;
        suspended = true;
        clearBatchConfirmations();
        refreshSettings();
        if (!isAutomaticReady(syncGeneration)) return Promise.resolve(false);
        if (coordinatorStarted) coordinatorBaselineReady = false;

        const tracked = (async () => {
            try {
                const baselineSnapshot = hasSnapshot ? await snapshot : await deps.readSnapshot?.();
                if (!isAutomaticReady(syncGeneration) || !isPlainRecord(baselineSnapshot)) return false;
                if (!replaceSourceBaseline(baselineSnapshot)) return false;
                if (coordinatorStarted && typeof coordinator?.resumeWithBaseline === 'function') {
                    const resumed = await coordinator.resumeWithBaseline(baselineSnapshot);
                    if (!isAutomaticReady(syncGeneration) || resumed === false) return false;
                }
                if (coordinatorStarted) coordinatorBaselineReady = true;
                baselineSyncRetry.resetAttempts();
                suspended = false;
                return true;
            } catch (error) {
                onError(error, { action: 'baseline-sync.run', reason });
                return false;
            }
        })().then((synchronized) => {
            if (!synchronized && isAutomaticReady(syncGeneration)) baselineSyncRetry.schedule(reason);
            return synchronized;
        }).finally(() => {
            if (baselinePromise === tracked) baselinePromise = null;
        });
        baselinePromise = tracked;
        return tracked;
    }

    function attemptCoordinatorStart(reason) {
        if (!started || settings.enabled !== true || coordinatorStarted) return coordinatorStarted;
        coordinatorStarted = safeCall(() => coordinator?.start?.(), false, onError, { action: 'coordinator.start', reason }) === true;
        if (!coordinatorStarted) {
            coordinatorRetry.schedule(reason);
            return false;
        }
        coordinatorRetry.clear();
        coordinatorBaselineReady = false;
        safeCall(() => coordinator?.suspendForChatChange?.(), false, onError, { action: 'coordinator.initial-baseline', reason });
        return true;
    }

    function activateAutomaticRuntime(reason) {
        if (!started || settings.enabled !== true) return false;
        if (!scheduler) createComponents();
        resetReviewPlaybackState();
        awaitingExternalChatResume = false;
        suspended = true;
        coordinatorBaselineReady = false;
        coordinatorRetry.reset();
        baselineSyncRetry.reset();
        attemptCoordinatorStart(reason);
        void synchronizeBaseline(reason);
        return true;
    }

    function deactivateAutomaticRuntime(reason) {
        stop(reason);
        // 扩展仍启用，但功能没有任何运行资源；设置变更可以重新启动它。
        started = true;
        return true;
    }

    function start(reason = 'enabled') {
        if (started) return true;
        refreshSettings();
        started = true;
        suspended = settings.enabled === true;
        generation += 1;
        sourceSignatures.clear();
        clearBatchConfirmations();
        resetReviewPlaybackState();
        awaitingExternalChatResume = false;
        coordinatorBaselineReady = false;
        coordinatorRetry.resetAttempts();
        baselineSyncRetry.resetAttempts();
        if (settings.enabled === true) {
            createComponents();
            activateAutomaticRuntime(reason);
        }
        return true;
    }

    function suspendForChatChange(chatId = null) {
        if (!started) return false;
        invalidateInline();
        activeRendererBySheetKey.clear();
        stopRendererLoops(rendererRegistry.keys(), 'chat-change-suspend');
        resetReviewPlaybackState();
        if (settings.enabled !== true) {
            awaitingExternalChatResume = false;
            suspended = false;
            return true;
        }
        baselineSyncRetry.reset();
        baselinePromise = null;
        awaitingExternalChatResume = true;
        coordinatorBaselineReady = false;
        generation += 1;
        suspended = true;
        sourceSignatures.clear();
        clearBatchConfirmations();
        safeCall(() => coordinator?.suspendForChatChange?.(chatId), false, onError, { action: 'chat-change.suspend', chatId });
        safeCall(() => scheduler?.replace?.([]), false, onError, { action: 'scheduler.chat-change-suspend', chatId });
        return true;
    }

    function resumeAfterChatChange(snapshot) {
        if (!started) return Promise.resolve(false);
        if (settings.enabled !== true) {
            awaitingExternalChatResume = false;
            suspended = false;
            return Promise.resolve(true);
        }
        awaitingExternalChatResume = false;
        baselineSyncRetry.reset();
        return synchronizeBaseline('chat-change.resume', snapshot, arguments.length > 0);
    }

    async function testSelectedSources(snapshot) {
        const fail = reason => ({ ok: false, reason, sourceCount: 0, itemCount: 0 });
        if (!started) return fail('not-started');
        refreshSettings();
        if (settings.enabled !== true) return fail('disabled');
        const testGeneration = generation;
        const isValid = () => started && settings.enabled === true && generation === testGeneration;
        try {
            const currentSnapshot = arguments.length > 0 ? await snapshot : await deps.readSnapshot?.();
            if (!isValid()) return fail('stopped');
            const collection = collectSelectedSourceBatches(currentSnapshot, {
                changedOnly: false,
                sourceEventsBySheetKey: await readTestSourceEvents(currentSnapshot),
            });
            const batches = collection.ok ? collection.batches : [];
            if (!isValid()) return fail('stopped');
            if (batches.length === 0) return fail('no-selected-supported-source');
            if (deps.getInlineTarget && batches.some(b => b.rendererId === INLINE_TABLE_POPUP_MODEL_ID) && !deps.getInlineTarget()) {
                return fail('no-ai-message');
            }
            const accepted = await scheduleBatches(batches, 'scheduler.test-selected', 'replace');
            return {
                ok: accepted !== false,
                sourceCount: batches.length,
                itemCount: batches.reduce((total, batch) => total + batch.items.length, 0),
            };
        } catch (error) {
            onError(error, { action: 'test-selected-sources' });
            return fail('snapshot-unavailable');
        }
    }

    function clear() {
        invalidateInline();
        activeRendererBySheetKey.clear();
        stopRendererLoops(rendererRegistry.keys(), 'clear');
        safeCall(() => scheduler?.clear?.(), undefined, onError, { action: 'scheduler.clear' });
        safeCall(() => layerRuntime?.clear?.(), undefined, onError, { action: 'layer.clear' });
        return true;
    }

    function stop(reason = 'disabled') {
        componentVersion += 1;
        invalidateInline();
        safeCall(() => inlineUnsubscribe?.(), undefined, onError, { action: 'inline.unsubscribe' });
        inlineUnsubscribe = null;
        coordinatorRetry.clear();
        baselineSyncRetry.clear();
        stopExternalSources();
        if (!started && !coordinator && !scheduler && !layerRuntime) return true;
        started = false;
        suspended = false;
        awaitingExternalChatResume = false;
        generation += 1;
        sourceSignatures.clear();
        clearBatchConfirmations();
        resetReviewPlaybackState();
        baselinePromise = null;
        activeRendererBySheetKey.clear();
        stopRendererLoops(rendererRegistry.keys(), 'stop');

        safeCall(() => coordinator?.stop?.(), undefined, onError, { action: 'coordinator.stop', reason });
        safeCall(() => scheduler?.dispose?.(), undefined, onError, { action: 'scheduler.dispose', reason });
        safeCall(() => layerRuntime?.dispose?.(), undefined, onError, { action: 'layer.dispose', reason });
        for (const renderer of rendererRegistry.values()) {
            safeCall(() => renderer?.dispose?.(), undefined, onError, { action: 'renderer.dispose' });
        }

        coordinatorStarted = false;
        coordinatorBaselineReady = false;
        coordinatorRetry.resetAttempts();
        baselineSyncRetry.resetAttempts();
        coordinator = null;
        scheduler = null;
        rendererRegistry = new Map();
        layerRuntime = null;
        return true;
    }

    function getState() {
        const disabled = started && settings.enabled !== true;
        const coordinatorStatus = !started ? 'stopped'
            : (disabled ? 'disabled'
                : (awaitingExternalChatResume ? 'suspended'
                    : (!coordinatorStarted ? 'waiting'
                        : (coordinatorBaselineReady && !suspended ? 'ready' : 'synchronizing'))));
        return {
            started,
            disabled,
            suspended,
            generation,
            settings,
            sourceSignatures: Object.fromEntries(sourceSignatures.entries()),
            hasPendingBaseline: Boolean(baselinePromise),
            coordinatorStarted,
            coordinatorBaselineReady,
            coordinatorStatus,
            coordinatorRetryAttempt: coordinatorRetry.getAttempt(),
            hasCoordinatorRetryTimer: coordinatorRetry.hasTimer(),
            nextCoordinatorRetryDelayMs: coordinatorRetry.getNextDelayMs(),
            awaitingExternalChatResume,
            baselineSyncRetryAttempt: baselineSyncRetry.getAttempt(),
            hasBaselineSyncRetryTimer: baselineSyncRetry.hasTimer(),
            nextBaselineSyncRetryDelayMs: baselineSyncRetry.getNextDelayMs(),
            coordinator: coordinator?.getState?.() || null,
            scheduler: scheduler?.getState?.() || null,
            layer: layerRuntime?.getState?.() || {
                mounted: Boolean(layerRuntime?.isMounted?.()),
                disposed: Boolean(layerRuntime?.isDisposed?.()),
            },
        };
    }

    return Object.freeze({
        start,
        stop,
        suspendForChatChange,
        resumeAfterChatChange,
        refreshSettings,
        testSelectedSources,
        clear,
        getState,
    });
}
