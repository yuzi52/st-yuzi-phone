const {
    assert,
    importModule,
    importFresh,
    flushMicrotasks,
    waitUntil,
    createFakeEventSource,
    createFakeClock,
    installGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const REVIEW_DEBOUNCE_MS = 500;

function waitForState(label, predicate) {
    return waitUntil(() => {
        try {
            return predicate();
        } catch {
            return false;
        }
    }, { timeoutMs: 2500, stepMs: 0, message: `等待状态超时：${label}` });
}

function createTrackedEventSource() {
    const base = createFakeEventSource();
    const seenEvents = new Set();
    return {
        on(type, fn) {
            seenEvents.add(type);
            return base.on(type, fn);
        },
        once(type, fn) {
            seenEvents.add(type);
            return base.once(type, fn);
        },
        off: (type, fn) => base.off(type, fn),
        removeListener: (type, fn) => base.removeListener(type, fn),
        emit: (type, ...args) => base.emit(type, ...args),
        listenerCount: (type) => base.listenerCount(type),
        get totalListenerCount() {
            let total = 0;
            for (const type of seenEvents) total += base.listenerCount(type);
            return total;
        },
    };
}

function createManagedRuntime(clock) {
    const ownedTimers = new Set();
    const cleanups = new Set();
    let disposed = false;
    return {
        setTimeout(callback, delay) {
            let id = null;
            id = clock.setTimeout(() => {
                ownedTimers.delete(id);
                return callback();
            }, delay);
            ownedTimers.add(id);
            return id;
        },
        clearTimeout(id) {
            ownedTimers.delete(id);
            clock.clearTimeout(id);
        },
        registerCleanup(callback) {
            if (typeof callback !== 'function') return () => {};
            cleanups.add(callback);
            return () => cleanups.delete(callback);
        },
        isDisposed: () => disposed,
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const id of ownedTimers) clock.clearTimeout(id);
            ownedTimers.clear();
            for (const cleanup of [...cleanups].reverse()) {
                try { cleanup(); } catch { /* continue cleanup */ }
            }
            cleanups.clear();
        },
        getState: () => ({ disposed, timerCount: ownedTimers.size, cleanupCount: cleanups.size }),
    };
}

function createFakeDatabaseApi(initialSnapshot) {
    const nativeCallbacks = new Set();
    let currentSnapshot = initialSnapshot;
    let registerCount = 0;
    let unregisterCount = 0;
    return {
        api: {
            registerTableUpdateCallback(callback) {
                registerCount += 1;
                nativeCallbacks.add(callback);
            },
            unregisterTableUpdateCallback(callback) {
                unregisterCount += 1;
                nativeCallbacks.delete(callback);
            },
            exportTableAsJson: () => currentSnapshot,
        },
        setSnapshot(snapshot) { currentSnapshot = snapshot; },
        getSnapshot: () => currentSnapshot,
        emitTableUpdate(payload) {
            for (const callback of [...nativeCallbacks]) callback(payload);
        },
        getState: () => ({ nativeCallbackCount: nativeCallbacks.size, registerCount, unregisterCount }),
    };
}

function createRawSnapshot({ plot = '旧剧情', character = '旧推角', conflict = '旧对线', diary = '旧日记', liveRows = null } = {}) {
    const normalizedLiveRows = Array.isArray(liveRows)
        ? liveRows.map((row) => [...row])
        : [[1, plot, character, conflict]];
    return {
        sheet_live: {
            name: '直播表',
            content: [['row_id', '剧情弹幕串', '推角弹幕串', '对线弹幕串'], ...normalizedLiveRows],
        },
        sheet_diary: {
            name: '小日记表',
            content: [['row_id', '内容'], [1, diary]],
        },
    };
}

function createSyntheticReadyResult({ sessionKey, chatKey, floorId, text }) {
    return {
        status: 'ready',
        sessionKey,
        chatKey,
        floorId,
        tableCount: 1,
        changeCount: 1,
        tables: [{
            sheetKey: 'sheet_live',
            tableName: '直播表',
            changeCount: 1,
            changes: [{
                type: 'update',
                sheetKey: 'sheet_live',
                tableName: '直播表',
                rowId: '1',
                rowIndex: 0,
                rowKey: '1',
                fields: [{ field: '剧情弹幕串', before: '旧剧情', after: text }],
            }],
        }],
    };
}

function createFakeScheduler() {
    const replacements = [];
    let disposed = false;
    return {
        async replace(batches) {
            if (disposed) return false;
            replacements.push(Array.isArray(batches) ? batches : []);
            return true;
        },
        clear() {},
        dispose() { disposed = true; },
        getState: () => ({ disposed, replacementCount: replacements.length }),
        getNonEmptyBatches: () => replacements.filter((b) => b.length > 0),
    };
}

// --- 1. Real Public Seam Review Pipeline Integration ---

async function testReviewPipelineIntegration() {
    const clock = createFakeClock(0);
    const eventSource = createTrackedEventSource();
    const baselineSnapshot = createRawSnapshot();
    const database = createFakeDatabaseApi(baselineSnapshot);
    const fakeWindow = {
        AutoCardUpdaterAPI: database.api,
        eventSource,
        TavernHelper: {
            chatId: 'review-pipeline-integration-chat',
            getCharData: () => ({
                name: 'review-pipeline-integration-character',
                avatar: 'review-pipeline-integration-character.png',
            }),
        },
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
    };
    fakeWindow.parent = fakeWindow;
    const restoreGlobals = installGlobals({ window: fakeWindow });

    let serviceModule = null;
    let callbacksModule = null;
    let eventBridgeModule = null;
    let activeOverlay = null;
    let activeServiceRuntime = null;
    const schedulers = [];

    try {
        const [
            loadedServiceModule,
            loadedCallbacksModule,
            loadedEventBridgeModule,
            storeModule,
            resultChannelModule,
            { createFullscreenOverlayRuntime },
            { createReviewResultCoordinator },
            { normalizeFullscreenOverlaySettings, SCROLLING_BARRAGE_MODEL_ID },
            { createOverlaySourceRegistry },
            { buildOverlaySourceCatalog },
            { createLiveTableSourceAdapter },
        ] = await Promise.all([
            importModule('modules/table-update-review/service.js'),
            importModule('modules/phone-core/callbacks.js'),
            importModule('modules/integration/event-bridge.js'),
            importModule('modules/table-update-review/store.js'),
            importModule('modules/table-update-review/result-channel.js'),
            importModule('modules/fullscreen-overlay/runtime.js'),
            importModule('modules/fullscreen-overlay/review-result-coordinator.js'),
            importModule('modules/fullscreen-overlay/settings.js'),
            importModule('modules/fullscreen-overlay/source-registry.js'),
            importModule('modules/fullscreen-overlay/source-catalog.js'),
            importModule('modules/fullscreen-overlay/sources/live-table.js'),
        ]);
        serviceModule = loadedServiceModule;
        callbacksModule = loadedCallbacksModule;
        eventBridgeModule = loadedEventBridgeModule;

        const registry = createOverlaySourceRegistry([createLiveTableSourceAdapter()]);
        const overlaySettings = {
            enabled: true,
            sourceEnabledBySheetKey: { sheet_live: true },
            sourceOrder: ['sheet_live', 'sheet_diary'],
            sourceModelBySheetKey: { sheet_live: SCROLLING_BARRAGE_MODEL_ID },
            models: { [SCROLLING_BARRAGE_MODEL_ID]: {} },
        };

        const startReviewService = async () => {
            activeServiceRuntime = createManagedRuntime(clock);
            assert.equal(serviceModule.startTableUpdateReviewService({ createRuntimeScope: () => activeServiceRuntime }), true);
            await waitForState('审核服务与楼层窗口完成宿主事件注册', () => (
                eventSource.listenerCount('generation_started') >= 1 && eventSource.listenerCount('message_received') >= 2
            ));
            assert.equal(database.getState().nativeCallbackCount, 1);
        };

        const createOverlay = (readSnapshot) => {
            let scheduler = null;
            const overlay = createFullscreenOverlayRuntime({
                settingKey: 'fullscreenOverlay',
                normalizeSettings: normalizeFullscreenOverlaySettings,
                getSettings: () => ({ fullscreenOverlay: overlaySettings }),
                readSnapshot,
                registry,
                buildSourceCatalog: buildOverlaySourceCatalog,
                createLayerRuntime: () => ({ clear() {}, dispose() {}, isMounted: () => true, isDisposed: () => false, getState: () => ({ mounted: true, disposed: false }) }),
                createRendererRegistry: () => new Map([
                    [SCROLLING_BARRAGE_MODEL_ID, { refreshSettings() {}, pause() {}, resume() {}, clear() {}, dispose() {} }],
                ]),
                createScheduler: () => {
                    scheduler = createFakeScheduler();
                    schedulers.push(scheduler);
                    return scheduler;
                },
                createCoordinator: ({ onStableSnapshot }) => createReviewResultCoordinator({
                    subscribeResults: (cb) => resultChannelModule.subscribeTableUpdateReviewResults(cb),
                    onStableSnapshot,
                    setTimeout: clock.setTimeout,
                    clearTimeout: clock.clearTimeout,
                }),
                coordinatorRetryDelaysMs: [1000, 2000, 5000],
                setTimeoutFn: clock.setTimeout,
                clearTimeoutFn: clock.clearTimeout,
                logger: { debug() {}, warn() {} },
            });
            return { overlay, getScheduler: () => scheduler };
        };

        const openAiFloor = (floorId) => {
            eventSource.emit('generation_started');
            eventSource.emit('message_received', { messageId: floorId });
        };
        const emitAndDebounce = async (snapshot) => {
            database.setSnapshot(snapshot);
            database.emitTableUpdate(snapshot);
            await clock.advanceAsync(REVIEW_DEBOUNCE_MS);
        };
        const cleanupScenario = async () => {
            activeOverlay?.stop?.('integration-scenario-finished');
            activeOverlay = null;
            if (serviceModule.getTableUpdateReviewServiceStatus().running) {
                serviceModule.stopTableUpdateReviewService();
            }
            await waitForState('审核服务停止后宿主事件监听全部释放', () => eventSource.totalListenerCount === 0);
            assert.deepEqual(activeServiceRuntime?.getState(), { disposed: true, timerCount: 0, cleanupCount: 0 });
            assert.equal(serviceModule.getTableUpdateReviewServiceStatus().running, false);
            activeServiceRuntime = null;
        };

        // Scenario 0: changedSnapshot race vs stale empty export
        const reviewBaseline = createRawSnapshot({ liveRows: [[1, '', '', ''], [2, '未变化行剧情', '未变化行推角', '未变化行对线']] });
        const staleEmptyExport = createRawSnapshot({ liveRows: [[1, '', '', ''], [2, '', '', '']] });
        const readyPayload = createRawSnapshot({ liveRows: [[1, '本楼新剧情', '本楼新推角', '本楼新对线'], [2, '未变化行剧情', '未变化行推角', '未变化行对线']] });

        database.setSnapshot(reviewBaseline);
        await startReviewService();
        {
            let overlayReadCount = 0;
            let publishedReadyResult = null;
            const unsubProbe = resultChannelModule.subscribeTableUpdateReviewResults((res) => {
                if (res?.status === 'ready' && res?.floorId === 30) publishedReadyResult = res;
            });
            try {
                const h = createOverlay(() => { overlayReadCount += 1; return database.getSnapshot(); });
                activeOverlay = h.overlay;
                assert.equal(activeOverlay.start('review-changed-snapshot-race'), true);
                await waitForState('竞态场景 Overlay 完成初始基线同步', () => activeOverlay.getState().coordinatorStatus === 'ready');
                const baselineReads = overlayReadCount;
                assert.ok(baselineReads >= 1);

                openAiFloor(30);
                database.setSnapshot(staleEmptyExport);
                database.emitTableUpdate(readyPayload);
                await clock.advanceAsync(REVIEW_DEBOUNCE_MS);

                const readyStore = await waitForState('table-update payload 已提交为当前楼 ready Store', () => {
                    const st = storeModule.getReviewState();
                    return st.status === 'ready' && st.floorId === 30 ? st : null;
                });
                assert.deepEqual(readyStore.tables[0]?.updatedRowIndexes, [0]);
                assert.deepEqual(readyStore.tables[0]?.changes.map((c) => c.rowId), ['1']);

                const publishedReady = await waitForState('ready result 携带 changedSnapshot', () => publishedReadyResult);
                assert.deepEqual(publishedReady.changedSnapshot, { sheet_live: readyPayload.sheet_live });
                assert.deepEqual(database.getSnapshot(), staleEmptyExport);

                const scheduler = h.getScheduler();
                await waitForState('changedSnapshot 立即产生当前楼直播批次', () => scheduler.getNonEmptyBatches().length === 1);
                assert.equal(overlayReadCount, baselineReads);
                assert.deepEqual(
                    scheduler.getNonEmptyBatches()[0][0].items.map((item) => ({ rowIndex: item.rowIndex, text: item.text })),
                    [
                        { rowIndex: 0, text: '本楼新剧情' },
                        { rowIndex: 0, text: '本楼新推角' },
                        { rowIndex: 0, text: '本楼新对线' },
                    ],
                );
            } finally {
                unsubProbe();
            }
        }
        await cleanupScenario();

        // Scenario A: Cumulative session row delta does not re-queue same table in same floor
        database.setSnapshot(createRawSnapshot({ liveRows: [[1, '', '', ''], [2, '', '', '']] }));
        await startReviewService();
        {
            const h = createOverlay(() => database.getSnapshot());
            activeOverlay = h.overlay;
            assert.equal(activeOverlay.start('cumulative-session-row-delta'), true);
            await waitForState('累计差异场景 Overlay 完成初始基线同步', () => activeOverlay.getState().coordinatorStatus === 'ready');

            openAiFloor(301);
            await emitAndDebounce(createRawSnapshot({
                liveRows: [[1, '第一批 row1 剧情', '第一批 row1 推角', '第一批 row1 对线'], [2, '', '', '']],
            }));
            const scheduler = h.getScheduler();
            await waitForState('累计差异场景第一次 row_id=1 更新产生批次', () => scheduler.getNonEmptyBatches().length === 1);
            assert.deepEqual(
                scheduler.getNonEmptyBatches()[0][0].items.map((item) => ({ rowIndex: item.rowIndex, text: item.text })),
                [
                    { rowIndex: 0, text: '第一批 row1 剧情' },
                    { rowIndex: 0, text: '第一批 row1 推角' },
                    { rowIndex: 0, text: '第一批 row1 对线' },
                ],
            );

            const firstSessionKey = storeModule.getReviewState().sessionKey;
            await emitAndDebounce(createRawSnapshot({
                liveRows: [
                    [1, '第一批 row1 剧情', '第一批 row1 推角', '第一批 row1 对线'],
                    [2, '第二批 row2 剧情', '第二批 row2 推角', '第二批 row2 对线'],
                ],
            }));
            const cumulativeReady = await waitForState('同一 session 第二次 ready 包含 row1 与 row2', () => {
                const st = storeModule.getReviewState();
                const ids = st.tables[0]?.changes.map((c) => c.rowId);
                return st.status === 'ready' && st.sessionKey === firstSessionKey && ids?.includes('1') && ids?.includes('2') ? st : null;
            });
            assert.deepEqual(cumulativeReady.tables[0].changes.map((c) => c.rowId).sort(), ['1', '2']);
            assert.equal(scheduler.getNonEmptyBatches().length, 1);
        }
        await cleanupScenario();

        // Scenario B: Delete without stable row_id does not play shifted next row
        database.setSnapshot({
            sheet_live: {
                name: '直播表',
                content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], ['将被删除剧情', '将被删除推角', '将被删除对线'], ['保留行剧情', '保留行推角', '保留行对线']],
            },
            sheet_diary: createRawSnapshot().sheet_diary,
        });
        await startReviewService();
        {
            const h = createOverlay(() => database.getSnapshot());
            activeOverlay = h.overlay;
            assert.equal(activeOverlay.start('delete-without-stable-row-id'), true);
            await waitForState('无稳定 row id 删除场景 Overlay 完成初始基线同步', () => activeOverlay.getState().coordinatorStatus === 'ready');

            openAiFloor(302);
            await emitAndDebounce({
                sheet_live: {
                    name: '直播表',
                    content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], ['保留行剧情', '保留行推角', '保留行对线']],
                },
                sheet_diary: createRawSnapshot().sheet_diary,
            });
            await waitForState('无稳定 row id 的第 0 行删除已形成审核 ready', () => {
                const st = storeModule.getReviewState();
                return st.status === 'ready' && st.floorId === 302 && st.tables[0]?.changes.some((c) => c.type === 'delete') ? st : null;
            });
            await flushMicrotasks(8);
            assert.deepEqual(h.getScheduler().getNonEmptyBatches(), []);
        }
        await cleanupScenario();

        // Scenario C: Ready missing changedSnapshot table fails closed
        database.setSnapshot(baselineSnapshot);
        await startReviewService();
        {
            const h = createOverlay(() => database.getSnapshot());
            activeOverlay = h.overlay;
            assert.equal(activeOverlay.start('ready-missing-changed-snapshot-table'), true);
            await waitForState('缺表 changedSnapshot 场景 Overlay 完成初始基线同步', () => activeOverlay.getState().coordinatorStatus === 'ready');

            const scheduler = h.getScheduler();
            const beforeCount = scheduler.getState().replacementCount;
            resultChannelModule.publishTableUpdateReviewResult({
                ...createSyntheticReadyResult({ sessionKey: 'missing-snapshot-table:1', chatKey: 'review-pipeline-integration-chat', floorId: 303, text: '不应被调度' }),
                changedSnapshot: {},
            });
            await flushMicrotasks(8);
            assert.equal(scheduler.getState().replacementCount, beforeCount);
        }
        await cleanupScenario();

        // Scenario 1: Normal AI floor + ready A -> empty -> ready A
        database.setSnapshot(baselineSnapshot);
        await startReviewService();
        {
            const h = createOverlay(() => database.getSnapshot());
            activeOverlay = h.overlay;
            assert.equal(activeOverlay.start('normal-pipeline'), true);
            await waitForState('正常 Overlay 完成初始基线同步', () => activeOverlay.getState().coordinatorStatus === 'ready');

            openAiFloor(31);
            const differenceA = createRawSnapshot({ plot: '差异 A 剧情', character: '差异 A 推角', conflict: '差异 A 对线' });
            await emitAndDebounce(differenceA);

            const firstReady = await waitForState('完整 payload 提交 ready Store', () => {
                const st = storeModule.getReviewState();
                return st.status === 'ready' && st.floorId === 31 ? st : null;
            });
            const scheduler = h.getScheduler();
            await waitForState('完整 payload 最终产生直播批次', () => scheduler.getNonEmptyBatches().length === 1);
            assert.ok(firstReady.sessionKey);
            assert.deepEqual(scheduler.getNonEmptyBatches()[0][0].items.map((i) => i.text), ['差异 A 剧情', '差异 A 推角', '差异 A 对线']);

            const visualCountBeforeEmpty = scheduler.getNonEmptyBatches().length;
            await emitAndDebounce(baselineSnapshot);
            await waitForState('同 session 净差异恢复为空', () => {
                const st = storeModule.getReviewState();
                return st.status === 'empty' && st.sessionKey === firstReady.sessionKey ? st : null;
            });
            await waitForState('Overlay 消费 empty 并清理同 session 去重签名', () => {
                const c = activeOverlay.getState().coordinator;
                return c && c.processing === false && c.hasPendingResult === false && c.acceptedSignatureCount === 0;
            });
            assert.equal(scheduler.getNonEmptyBatches().length, visualCountBeforeEmpty);

            await emitAndDebounce(differenceA);
            assert.equal(scheduler.getNonEmptyBatches().length, visualCountBeforeEmpty);
        }
        await cleanupScenario();

        // Scenario 2: Ready arrives while Overlay initial baseline sync is suspended
        database.setSnapshot(baselineSnapshot);
        await startReviewService();
        {
            const deferredBaseline = createDeferred();
            let readCount = 0;
            const h = createOverlay(() => (++readCount === 1 ? deferredBaseline.promise : database.getSnapshot()));
            activeOverlay = h.overlay;
            assert.equal(activeOverlay.start('deferred-initial-baseline'), true);
            await waitForState('Overlay 保持初始基线同步暂停', () => {
                const st = activeOverlay.getState();
                return st.coordinatorStatus === 'synchronizing' && st.coordinator?.suspended === true && st.coordinator?.suspensionMode === 'initial';
            });

            openAiFloor(32);
            const updateDuringSuspend = createRawSnapshot({ plot: '暂停期间剧情', character: '暂停期间推角', conflict: '暂停期间对线' });
            await emitAndDebounce(updateDuringSuspend);
            await waitForState('暂停期间审核 ready 已提交 Store', () => {
                const st = storeModule.getReviewState();
                return st.status === 'ready' && st.floorId === 32 ? st : null;
            });
            await waitForState('暂停期间 ready 已暂存', () => activeOverlay.getState().coordinator?.hasPendingResult === true);
            assert.equal(h.getScheduler().getNonEmptyBatches().length, 0);

            deferredBaseline.resolve(updateDuringSuspend);
            await waitForState('初始基线恢复后 Overlay ready', () => activeOverlay.getState().coordinatorStatus === 'ready');
            await waitForState('恢复后的 pending 结果进入消费或受控重试', () => (
                h.getScheduler().getNonEmptyBatches().length === 1 || activeOverlay.getState().coordinator?.hasRetryTimer === true
            ));
            if (h.getScheduler().getNonEmptyBatches().length === 0) {
                const retryDelay = activeOverlay.getState().coordinator?.nextRetryDelayMs;
                assert.equal(retryDelay, 1000);
                await clock.advanceAsync(retryDelay);
            }
            await waitForState('初始暂停期间的审核结果恢复后产生批次', () => h.getScheduler().getNonEmptyBatches().length === 1);
            assert.deepEqual(h.getScheduler().getNonEmptyBatches()[0][0].items.map((i) => i.text), ['暂停期间剧情', '暂停期间推角', '暂停期间对线']);
        }
        await cleanupScenario();

        // Scenario 3: Chat barrier drops old/empty chatKey and caches expected chat-b ready
        fakeWindow.TavernHelper.chatId = 'chat-a';
        database.setSnapshot(baselineSnapshot);
        await startReviewService();
        {
            const h = createOverlay(() => database.getSnapshot());
            activeOverlay = h.overlay;
            assert.equal(activeOverlay.start('chat-barrier-pipeline'), true);
            await waitForState('聊天屏障场景 Overlay 完成初始基线同步', () => activeOverlay.getState().coordinatorStatus === 'ready');

            assert.equal(activeOverlay.suspendForChatChange('chat-b'), true);
            await waitForState('Overlay 进入 chat-b 切换暂停', () => {
                const c = activeOverlay.getState().coordinator;
                return c?.suspended === true && c?.suspensionMode === 'chat';
            });

            resultChannelModule.publishTableUpdateReviewResult(createSyntheticReadyResult({ sessionKey: 'chat-a:old-ready', chatKey: 'chat-a', floorId: 40, text: '旧聊天不得播放' }));
            resultChannelModule.publishTableUpdateReviewResult(createSyntheticReadyResult({ sessionKey: 'empty-chat-key:ready', chatKey: '', floorId: 41, text: '空聊天标识不得播放' }));
            assert.equal(activeOverlay.getState().coordinator?.hasPendingResult, false);
            assert.equal(h.getScheduler().getNonEmptyBatches().length, 0);

            fakeWindow.TavernHelper.chatId = 'chat-b';
            eventSource.emit('chat_id_changed', '  chat-b  ');
            await waitForState('审核服务保存规范化后的 chat-b', () => storeModule.getReviewState().chatKey === 'chat-b');

            openAiFloor(42);
            const chatBUpdate = createRawSnapshot({ plot: 'chat-b 剧情', character: 'chat-b 推角', conflict: 'chat-b 对线' });
            await emitAndDebounce(chatBUpdate);
            const chatBReady = await waitForState('真实审核服务提交 chat-b ready', () => {
                const st = storeModule.getReviewState();
                return st.status === 'ready' && st.floorId === 42 && st.chatKey === 'chat-b' ? st : null;
            });
            assert.ok(chatBReady.sessionKey);
            await waitForState('chat-b ready 在聊天暂停期间进入 pending', () => activeOverlay.getState().coordinator?.hasPendingResult === true);
            assert.equal(h.getScheduler().getNonEmptyBatches().length, 0);

            await activeOverlay.resumeAfterChatChange(chatBUpdate);
            await waitForState('chat-b 恢复后的 pending 结果进入消费或受控重试', () => (
                h.getScheduler().getNonEmptyBatches().length === 1 || activeOverlay.getState().coordinator?.hasRetryTimer === true
            ));
            if (h.getScheduler().getNonEmptyBatches().length === 0) {
                const retryDelay = activeOverlay.getState().coordinator?.nextRetryDelayMs;
                assert.equal(retryDelay, 1000);
                await clock.advanceAsync(retryDelay);
            }
            await waitForState('chat-b ready 在恢复后产生直播批次', () => h.getScheduler().getNonEmptyBatches().length === 1);
            assert.deepEqual(h.getScheduler().getNonEmptyBatches()[0][0].items.map((i) => i.text), ['chat-b 剧情', 'chat-b 推角', 'chat-b 对线']);
        }
        await cleanupScenario();

        callbacksModule.unregisterTableUpdateListener();
        assert.deepEqual(database.getState(), { nativeCallbackCount: 0, registerCount: 1, unregisterCount: 1 });
        assert.equal(eventSource.totalListenerCount, 0);
        assert.equal(clock.pendingCount(), 0);
        assert.ok(schedulers.every((s) => s.getState().disposed));
    } finally {
        try { activeOverlay?.stop?.('integration-finally'); } catch {}
        try { if (serviceModule?.getTableUpdateReviewServiceStatus?.().running) serviceModule.stopTableUpdateReviewService(); } catch {}
        try { callbacksModule?.unregisterTableUpdateListener?.(); } catch {}
        try { eventBridgeModule?.clearEventBridgeState?.(); } catch {}
        restoreGlobals();
    }
}

// --- 2. Review Row Scope Contract ---

async function testReviewRowScopeContract() {
    const [{ createFullscreenOverlayRuntime }, { createGenericTableSourceAdapter }] = await Promise.all([
        importFresh('modules/fullscreen-overlay/runtime.js'),
        importFresh('modules/fullscreen-overlay/sources/generic-table.js'),
    ]);

    const snapshot = {
        sheet_live: {
            name: '直播表',
            content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], ['第一行', '', ''], ['第二行', '', '']],
        },
    };
    const readContexts = [];
    const scheduledBatches = [];
    let onStableSnapshot = null;

    const adapter = {
        id: 'live-table',
        modelId: 'scrolling-barrage',
        getSignature: (ctx) => JSON.stringify(ctx.rows),
        readEvents(ctx) {
            readContexts.push(ctx);
            return [{ sourceId: 'live-table', sheetKey: ctx.sheetKey, text: '范围测试' }];
        },
    };
    const coordinator = {
        start: () => true,
        stop: () => true,
        suspendForChatChange: () => true,
        resumeWithBaseline: async () => true,
        getState: () => ({ started: true }),
    };

    const runtime = createFullscreenOverlayRuntime({
        getSettings: () => ({ enabled: true, sourceEnabledBySheetKey: { sheet_live: true }, sourceModelBySheetKey: {}, models: { 'scrolling-barrage': {} } }),
        normalizeSettings: (v) => v,
        readSnapshot: async () => snapshot,
        registry: { get: (id) => (id === 'live-table' ? adapter : null) },
        buildSourceCatalog: () => [{ sheetKey: 'sheet_live', tableName: '直播表', sourceId: 'live-table', modelId: 'scrolling-barrage', supported: true, enabled: true }],
        createLayerRuntime: () => ({ clear() {}, dispose() {}, getState: () => ({ mounted: true }) }),
        createRendererRegistry: () => new Map([['scrolling-barrage', { refreshSettings() {}, clear() {}, dispose() {} }]]),
        createScheduler: () => ({ replace: (b) => { scheduledBatches.push(b); return true; }, clear() {}, dispose() {}, getState: () => ({ status: 'idle' }) }),
        createCoordinator(opts) { onStableSnapshot = opts.onStableSnapshot; return coordinator; },
    });

    try {
        assert.equal(runtime.start('review-row-scope-contract'), true);
        await flushMicrotasks(8);
        assert.equal(typeof onStableSnapshot, 'function');
        assert.equal(runtime.getState().suspended, false);

        assert.equal(await onStableSnapshot(snapshot, {
            changedSheetKeys: ['sheet_live'],
            changedRowsBySheetKey: { sheet_live: { rowIndexes: [1, 1], rowIds: [' 202 ', '202'] } },
        }), true);
        assert.deepEqual(readContexts.at(-1)?.rowSelection, { rowIndexes: [1], rowIds: ['202'] });
        assert.equal(scheduledBatches.at(-1)?.length, 1);

        for (const testCase of [
            { label: '缺少 changedRowsBySheetKey', metadata: { changedSheetKeys: ['sheet_live'] } },
            { label: 'changedRowsBySheetKey 不是对象', metadata: { changedSheetKeys: ['sheet_live'], changedRowsBySheetKey: [] } },
            { label: 'changedRowsBySheetKey 漏掉变化表', metadata: { changedSheetKeys: ['sheet_live', 'sheet_other'], changedRowsBySheetKey: { sheet_live: { rowIndexes: [1], rowIds: ['202'] } } } },
        ]) {
            const readBefore = readContexts.length;
            const schedBefore = scheduledBatches.length;
            assert.equal(await onStableSnapshot(snapshot, testCase.metadata), false, `审核自动路径${testCase.label}时必须失败关闭`);
            assert.equal(readContexts.length, readBefore);
            assert.equal(scheduledBatches.length, schedBefore);
        }

        assert.equal((await runtime.testSelectedSources(snapshot)).ok, true);
        assert.equal(readContexts.at(-1)?.rowSelection, null);
    } finally {
        runtime.stop('review-row-scope-contract-complete');
    }

    // Generic table popup row scope
    const popupSnapshot = {
        sheet_diary: {
            name: '小日记表',
            content: [['日期', '正文'], ['2026-09-01', '旧行'], ['2026-09-02', '本楼更新行']],
        },
    };
    const popupBatches = [];
    let popupStableSnapshot = null;
    const popupAdapter = createGenericTableSourceAdapter();
    const popupRuntime = createFullscreenOverlayRuntime({
        getSettings: () => ({ enabled: true, sourceEnabledBySheetKey: { sheet_diary: true }, sourceModelBySheetKey: { sheet_diary: 'table-popup' }, models: { 'table-popup': {} } }),
        normalizeSettings: (v) => v,
        readSnapshot: async () => popupSnapshot,
        registry: { get: (id) => (id === popupAdapter.id ? popupAdapter : null) },
        buildSourceCatalog: () => [{ sheetKey: 'sheet_diary', tableName: '小日记表', sourceId: popupAdapter.id, modelId: 'table-popup', supported: true, enabled: true }],
        createLayerRuntime: () => ({ clear() {}, dispose() {}, getState: () => ({ mounted: true }) }),
        createRendererRegistry: () => new Map([['table-popup', { refreshSettings() {}, clear() {}, dispose() {} }]]),
        createScheduler: () => ({ replace: (b) => { popupBatches.push(b); return true; }, clear() {}, dispose() {}, getState: () => ({ status: 'idle' }) }),
        createCoordinator(opts) { popupStableSnapshot = opts.onStableSnapshot; return coordinator; },
    });

    try {
        popupRuntime.start('generic-popup-review-row-scope');
        await flushMicrotasks(8);
        assert.equal(await popupStableSnapshot(popupSnapshot, {
            changedSheetKeys: ['sheet_diary'],
            changedRowsBySheetKey: { sheet_diary: { rowIndexes: [1], rowIds: [] } },
        }), true);
        assert.equal(popupBatches.at(-1)?.[0]?.rendererId, 'table-popup');
        assert.deepEqual(popupBatches.at(-1)?.[0]?.items, [{
            sourceId: 'generic-table',
            sheetKey: 'sheet_diary',
            rowIndex: 1,
            cells: [{ label: '日期', value: '2026-09-02' }, { label: '正文', value: '本楼更新行' }],
        }]);

        assert.equal((await popupRuntime.testSelectedSources(popupSnapshot)).ok, true);
        assert.deepEqual(popupBatches.at(-1)?.[0]?.items.map((i) => i.rowIndex), [0]);
    } finally {
        popupRuntime.stop('generic-popup-review-row-scope-complete');
    }
}

runSuite('fullscreen-overlay-review-pipeline-integration', [
    ['real public seam review pipeline integration across all 7 scenarios', testReviewPipelineIntegration],
    ['review row scope propagation, fail-closed invalid metadata, and generic popup scope', testReviewRowScopeContract],
]);
