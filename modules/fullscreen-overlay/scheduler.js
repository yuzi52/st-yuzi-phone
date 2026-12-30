const DEFAULT_SOURCE_GAP_MS = 100;
const isFunction = value => typeof value === 'function';

function normalizeBatches(sourceBatches) {
    if (!Array.isArray(sourceBatches)) return [];
    return sourceBatches
        .filter(batch => batch && typeof batch === 'object')
        .map(batch => ({
            ...batch,
            sourceId: String(batch.sourceId || ''),
            rendererId: String(batch.rendererId || ''),
            items: Array.isArray(batch.items) ? [...batch.items] : [],
        }))
        .filter(batch => batch.sourceId && batch.rendererId && batch.items.length > 0);
}

export function createFullscreenOverlayScheduler(options = {}) {
    const { resolveRenderer } = options;
    if (!isFunction(resolveRenderer)) throw new TypeError('createFullscreenOverlayScheduler requires resolveRenderer');

    const documentRef = options.documentRef || globalThis.document;
    const setTimeoutFn = options.setTimeoutFn || globalThis.setTimeout;
    const clearTimeoutFn = options.clearTimeoutFn || globalThis.clearTimeout;
    const sourceGapMs = Math.max(0, Number(options.sourceGapMs ?? DEFAULT_SOURCE_GAP_MS) || 0);
    const onError = isFunction(options.onError) ? options.onError : () => {};
    const onBatchFailure = isFunction(options.onBatchFailure) ? options.onBatchFailure : null;

    const pauseReasons = new Set();
    const resumeWaiters = new Set();
    const knownRenderers = new Set();
    let pendingBatches = [];
    let currentController = null;
    let currentRenderer = null;
    let currentSourceId = null;
    let gapTimer = null;
    let pumpPromise = null;
    let disposed = false;

    if (documentRef?.hidden) pauseReasons.add('document');
    const isPaused = () => pauseReasons.size > 0;

    const reportBatchFailure = (phase, batch, error) => {
        const context = { phase, rendererId: batch?.rendererId, sourceId: batch?.sourceId };
        onError(error, context);
        if (!onBatchFailure) return;
        const logCbError = callbackError => onError(callbackError, {
            phase: 'batch-failure-callback', rendererId: batch?.rendererId, sourceId: batch?.sourceId,
        });
        try { Promise.resolve(onBatchFailure(error, batch, context)).catch(logCbError); }
        catch (callbackError) { logCbError(callbackError); }
    };

    const notifyRenderers = (methodName) => {
        for (const renderer of knownRenderers) {
            if (!isFunction(renderer?.[methodName])) continue;
            try { renderer[methodName](); }
            catch (error) { onError(error, { phase: methodName }); }
        }
    };

    const settleResumeWaiters = (result) => {
        for (const resolve of [...resumeWaiters]) {
            resumeWaiters.delete(resolve);
            resolve(result);
        }
    };

    const waitUntilResumed = () => {
        if (disposed) return Promise.resolve(false);
        if (!isPaused()) return Promise.resolve(true);
        return new Promise(resolve => resumeWaiters.add(resolve));
    };

    const setPauseReason = (reason, shouldPause) => {
        if (disposed) return;
        const wasPaused = isPaused();
        if (shouldPause) pauseReasons.add(reason);
        else pauseReasons.delete(reason);
        const nowPaused = isPaused();
        if (!wasPaused && nowPaused) notifyRenderers('pause');
        else if (wasPaused && !nowPaused) {
            notifyRenderers('resume');
            if (!disposed) settleResumeWaiters(true);
        }
    };

    const cancelGap = () => {
        if (!gapTimer) return;
        clearTimeoutFn(gapTimer.id);
        const { resolve } = gapTimer;
        gapTimer = null;
        resolve(false);
    };

    const waitForGap = () => {
        if (disposed || sourceGapMs <= 0) return Promise.resolve(!disposed);
        return new Promise((resolve) => {
            const id = setTimeoutFn(() => {
                if (gapTimer?.id === id) gapTimer = null;
                resolve(!disposed);
            }, sourceGapMs);
            gapTimer = { id, resolve };
        });
    };

    const runPump = async () => {
        while (!disposed) {
            if (!await waitUntilResumed() || disposed) return;
            const batch = pendingBatches.shift();
            if (!batch) return;

            let renderer = null;
            try { renderer = resolveRenderer(batch.rendererId, batch); }
            catch (error) {
                reportBatchFailure('resolve-renderer', batch, error);
                continue;
            }
            if (!renderer || !isFunction(renderer.play)) {
                reportBatchFailure('missing-renderer', batch, new Error(`未找到可用的浮层 renderer: ${batch.rendererId}`));
                continue;
            }

            knownRenderers.add(renderer);
            currentRenderer = renderer;
            currentSourceId = batch.sourceId;
            const controller = new AbortController();
            currentController = controller;
            try {
                await renderer.play(batch, { signal: controller.signal, waitUntilResumed });
            } catch (error) {
                if (!controller.signal.aborted) reportBatchFailure('play', batch, error);
            } finally {
                if (currentController === controller) currentController = null;
                currentRenderer = null;
                currentSourceId = null;
            }

            if (disposed || pendingBatches.length === 0) return;
            if (!await waitForGap() || disposed) return;
        }
    };

    const ensurePump = () => {
        if (disposed || pumpPromise || pendingBatches.length === 0) return;
        pumpPromise = runPump().finally(() => {
            pumpPromise = null;
            if (!disposed && pendingBatches.length > 0) ensurePump();
        });
    };

    const handleVisibilityChange = () => setPauseReason('document', Boolean(documentRef?.hidden));
    documentRef?.addEventListener?.('visibilitychange', handleVisibilityChange);

    return {
        replace(sourceBatches) {
            if (disposed) return false;
            pendingBatches = normalizeBatches(sourceBatches);
            currentController?.abort('replace');
            ensurePump();
            return true;
        },
        append(sourceBatches) {
            if (disposed) return false;
            pendingBatches.push(...normalizeBatches(sourceBatches));
            ensurePump();
            return true;
        },
        clear() {
            if (disposed) return;
            pendingBatches = [];
            currentController?.abort('clear');
            cancelGap();
            notifyRenderers('clear');
            settleResumeWaiters(true);
        },
        pause: () => setPauseReason('manual', true),
        resume: () => setPauseReason('manual', false),
        async whenIdle() {
            while (pumpPromise) await pumpPromise;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            pendingBatches = [];
            currentController?.abort('dispose');
            cancelGap();
            pauseReasons.clear();
            settleResumeWaiters(false);
            documentRef?.removeEventListener?.('visibilitychange', handleVisibilityChange);
            notifyRenderers('clear');
            notifyRenderers('dispose');
            knownRenderers.clear();
            currentController = currentRenderer = currentSourceId = null;
        },
        isPaused,
        isDisposed: () => disposed,
        getState: () => ({
            disposed,
            paused: isPaused(),
            pendingSourceCount: pendingBatches.length,
            currentSourceId,
            currentRenderer,
        }),
    };
}
