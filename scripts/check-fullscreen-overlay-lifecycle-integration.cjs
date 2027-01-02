const {
    assert,
    importFresh,
    readSource,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeDocument } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

async function createRuntimeHarness(options = {}) {
    const { createFullscreenOverlayRuntime } = await importFresh('modules/fullscreen-overlay/runtime.js');
    let rawData = {
        sheet_a: { name: '表 A', content: [['内容'], ['A-1']] },
        sheet_b: { name: '表 B', content: [['内容'], ['B-1']] },
        sheet_unsupported: { name: '未适配表', content: [['内容'], ['X-1']] },
    };
    let settings = {
        enabled: false,
        sourceEnabledBySheetKey: { sheet_a: true, sheet_b: true },
        sourceOrder: ['sheet_b', 'sheet_a', 'sheet_unsupported'],
        sourceModelBySheetKey: {},
        models: { barrage: { marker: 'current-model-settings' } },
    };

    const calls = [];
    let coordinatorCallbacks = null;
    let coordinatorStarted = false;
    let coordinatorSuspended = false;
    let coordinatorInvalidationCount = 0;
    let schedulerReplaceBehavior = () => true;
    const sourceSignatures = {
        sheet_a: () => rawData.sheet_a.content[1][0],
        sheet_b: () => rawData.sheet_b.content[1][0],
    };
    const sourceEventReaders = {
        sheet_a: () => [{ text: sourceSignatures.sheet_a() }],
        sheet_b: () => [{ text: sourceSignatures.sheet_b() }],
    };
    const adapters = new Map([
        ['source-a', { id: 'source-a', modelId: 'barrage', getSignature: () => sourceSignatures.sheet_a(), readEvents: (...args) => sourceEventReaders.sheet_a(...args) }],
        ['source-b', { id: 'source-b', modelId: 'barrage', getSignature: () => sourceSignatures.sheet_b(), readEvents: (...args) => sourceEventReaders.sheet_b(...args) }],
    ]);

    const coordinator = {
        start() {
            calls.push(['coordinator.start']);
            coordinatorStarted = (typeof options.coordinatorStart === 'function' ? options.coordinatorStart() : true) === true;
            return coordinatorStarted;
        },
        stop() {
            coordinatorStarted = false;
            calls.push(['coordinator.stop']);
        },
        suspendForChatChange(chatKey) {
            coordinatorSuspended = true;
            calls.push(['coordinator.suspend', chatKey]);
            return coordinatorStarted;
        },
        async resumeWithBaseline(snapshot) {
            coordinatorSuspended = false;
            calls.push(['coordinator.resume', snapshot]);
            return coordinatorStarted;
        },
        invalidateBaseline() {
            coordinatorInvalidationCount += 1;
            calls.push(['coordinator.invalidate']);
            return coordinatorStarted;
        },
        getState: () => ({ started: coordinatorStarted, suspended: coordinatorSuspended }),
    };

    const scheduler = {
        replace(batches) {
            calls.push(['scheduler.replace', batches]);
            return schedulerReplaceBehavior(batches);
        },
        clear() { calls.push(['scheduler.clear']); },
        dispose() { calls.push(['scheduler.dispose']); },
        getState: () => ({ disposed: false }),
    };

    const layerRuntime = {
        mount() { calls.push(['layer.mount']); return {}; },
        clear() { calls.push(['layer.clear']); },
        dispose() { calls.push(['layer.dispose']); },
        getState: () => ({ mounted: true }),
    };

    const runtime = createFullscreenOverlayRuntime({
        settingKey: 'fullscreenOverlay',
        normalizeSettings: (value) => ({
            enabled: value?.enabled === true,
            sourceEnabledBySheetKey: { ...(value?.sourceEnabledBySheetKey || {}) },
            sourceOrder: [...(value?.sourceOrder || [])],
            sourceModelBySheetKey: { ...(value?.sourceModelBySheetKey || {}) },
            models: { ...(value?.models || {}) },
        }),
        getSettings: () => ({ fullscreenOverlay: settings }),
        readSnapshot: async () => {
            calls.push(['snapshot.read']);
            return typeof options.readSnapshot === 'function' ? options.readSnapshot(rawData) : rawData;
        },
        getSnapshotSignature: (snapshot) => JSON.stringify(snapshot),
        registry: { get: (sourceId) => adapters.get(sourceId) || null },
        buildSourceCatalog(_snapshot, currentSettings) {
            return currentSettings.sourceOrder.map((sheetKey) => {
                const sourceId = sheetKey === 'sheet_a' ? 'source-a' : (sheetKey === 'sheet_b' ? 'source-b' : '');
                return {
                    sheetKey,
                    tableName: rawData[sheetKey]?.name || '',
                    sourceId,
                    modelId: sourceId ? 'barrage' : '',
                    supported: Boolean(sourceId),
                    enabled: Boolean(sourceId && currentSettings.sourceEnabledBySheetKey[sheetKey]),
                };
            });
        },
        createLayerRuntime: () => layerRuntime,
        createRendererRegistry: options.createRendererRegistry || (() => new Map([['barrage', { id: 'renderer' }]])),
        createScheduler: options.createScheduler || (() => scheduler),
        createCoordinator(callbacks) {
            coordinatorCallbacks = callbacks;
            return coordinator;
        },
        logger: { debug() {}, warn() {} },
        setTimeout: options.setTimeout,
        clearTimeout: options.clearTimeout,
    });

    const helper = {
        runtime,
        calls,
        getSettings: () => settings,
        setSettings(next) { settings = next; },
        getRawData: () => rawData,
        setRawData(next) { rawData = next; },
        mutateCell(sheetKey, value) {
            const next = structuredClone(rawData);
            next[sheetKey].content[1][0] = value;
            rawData = next;
            return next;
        },
        setSchedulerReplaceBehavior(fn) { schedulerReplaceBehavior = typeof fn === 'function' ? fn : () => true; },
        setSourceEventReader(sheetKey, fn) { sourceEventReaders[sheetKey] = fn; },
        setSourceSignatureReader(sheetKey, fn) { sourceSignatures[sheetKey] = fn; },
        getCoordinatorInvalidationCount: () => coordinatorInvalidationCount,
        nonEmptyReplaces: () => calls.filter((c) => c[0] === 'scheduler.replace' && c[1].length > 0),
        async startEnabled() {
            assert.equal(runtime.start(), true);
            await flushMicrotasks(8);
            settings = { ...settings, enabled: true };
            runtime.refreshSettings();
            await flushMicrotasks(8);
        },
        async publishStableSnapshot(snapshot = rawData) {
            if (!coordinatorCallbacks) return false;
            return coordinatorCallbacks.onStableSnapshot(snapshot, { signature: JSON.stringify(snapshot) });
        },
    };
    return helper;
}

async function testReadEventsFailureRetriesWithoutConfusingLegalEmptyEvents() {
    const h = await createRuntimeHarness();
    try {
        await h.startEnabled();
        h.mutateCell('sheet_a', 'A-read-events-retry');
        const sigsBefore = h.runtime.getState().sourceSignatures;
        let readAttempts = 0;
        h.setSourceEventReader('sheet_a', () => {
            readAttempts += 1;
            if (readAttempts === 1) throw new Error('模拟 readEvents 瞬时失败');
            return [{ text: 'A-read-events-retry' }];
        });

        assert.equal(await h.publishStableSnapshot(), false);
        assert.deepEqual(h.runtime.getState().sourceSignatures, sigsBefore);
        assert.equal(await h.publishStableSnapshot(), true);
        assert.equal(readAttempts, 2);
        assert.deepEqual(h.nonEmptyReplaces().at(-1)[1].map((b) => b.items[0].text), ['A-read-events-retry']);

        h.mutateCell('sheet_a', 'A-empty-events-signature');
        h.setSettings({
            ...h.getSettings(),
            sourceModelBySheetKey: { ...h.getSettings().sourceModelBySheetKey, sheet_a: 'missing-model-must-not-matter-for-empty-events' },
        });
        h.runtime.refreshSettings();
        let emptyReads = 0;
        h.setSourceEventReader('sheet_a', () => { emptyReads += 1; return []; });

        assert.equal(await h.publishStableSnapshot(), true);
        assert.equal(h.runtime.getState().sourceSignatures.sheet_a, 'A-empty-events-signature');
        assert.equal(await h.publishStableSnapshot(), true);
        assert.equal(emptyReads, 1);
    } finally {
        h.runtime.stop('test-complete');
    }
}

async function testRendererFailuresInvalidateOnlyFailedSourceAndNeverCommitEarly() {
    const { createFullscreenOverlayScheduler } = await importFresh('modules/fullscreen-overlay/scheduler.js');

    // 1. Async renderer failure rolls back only sheet_a and retries cleanly
    const firstPlay = createDeferred();
    const playedBatches = [];
    let schedulerRuntime = null;
    const h1 = await createRuntimeHarness({
        createRendererRegistry: () => new Map([['barrage', {
            play(batch) {
                playedBatches.push(batch);
                return playedBatches.length === 1 ? firstPlay.promise : Promise.resolve();
            },
            clear() {},
            dispose() {},
        }]]),
        createScheduler: (opts) => (schedulerRuntime = createFullscreenOverlayScheduler({ ...opts, documentRef: new FakeDocument(), sourceGapMs: 0 })),
    });
    try {
        await h1.startEnabled();
        h1.mutateCell('sheet_a', 'A-renderer-retry');
        assert.equal(await h1.publishStableSnapshot(), true);
        await flushMicrotasks(8);
        assert.equal(playedBatches.length, 1);
        assert.equal(h1.runtime.getState().sourceSignatures.sheet_a, 'A-renderer-retry');

        firstPlay.reject(new Error('模拟 renderer.play 首次失败'));
        await schedulerRuntime.whenIdle();
        await flushMicrotasks(8);
        assert.equal(h1.getCoordinatorInvalidationCount(), 1);
        assert.equal(Object.prototype.hasOwnProperty.call(h1.runtime.getState().sourceSignatures, 'sheet_a'), false);
        assert.equal(h1.runtime.getState().sourceSignatures.sheet_b, 'B-1');

        assert.equal(await h1.publishStableSnapshot(), true);
        await schedulerRuntime.whenIdle();
        assert.equal(playedBatches.length, 2);
        assert.deepEqual(playedBatches[1].items.map((i) => i.text), ['A-renderer-retry']);
        assert.equal(h1.runtime.getState().sourceSignatures.sheet_a, 'A-renderer-retry');
    } finally {
        h1.runtime.stop('test-complete');
    }

    // 2. Immediate rejection before confirmation commits directly rejects snapshot
    let immediateAttempts = 0;
    let immediateScheduler = null;
    const h2 = await createRuntimeHarness({
        createRendererRegistry: () => new Map([['barrage', {
            play() {
                immediateAttempts += 1;
                return immediateAttempts === 1 ? Promise.reject(new Error('同步排队后的立即播放失败')) : Promise.resolve();
            },
            clear() {},
            dispose() {},
        }]]),
        createScheduler: (opts) => (immediateScheduler = createFullscreenOverlayScheduler({ ...opts, documentRef: new FakeDocument(), sourceGapMs: 0 })),
    });
    try {
        await h2.startEnabled();
        h2.mutateCell('sheet_a', 'A-immediate-renderer-retry');
        assert.equal(await h2.publishStableSnapshot(), false);
        await immediateScheduler.whenIdle();
        assert.equal(h2.getCoordinatorInvalidationCount(), 1);
        assert.equal(Object.prototype.hasOwnProperty.call(h2.runtime.getState().sourceSignatures, 'sheet_a'), false);

        assert.equal(await h2.publishStableSnapshot(), true);
        await immediateScheduler.whenIdle();
        assert.equal(immediateAttempts, 2);
        assert.equal(h2.runtime.getState().sourceSignatures.sheet_a, 'A-immediate-renderer-retry');
    } finally {
        h2.runtime.stop('test-complete');
    }
}

async function testSignatureModelResolutionAndStaleBatchFailures() {
    // 1. Signature & model resolution failures remain retryable
    const h1 = await createRuntimeHarness();
    try {
        await h1.startEnabled();
        h1.mutateCell('sheet_a', 'A-signature-retry');
        const sigsBeforeSig = h1.runtime.getState().sourceSignatures;
        let sigAttempts = 0;
        h1.setSourceSignatureReader('sheet_a', () => {
            sigAttempts += 1;
            if (sigAttempts === 1) throw new Error('模拟来源签名瞬时失败');
            return h1.getRawData().sheet_a.content[1][0];
        });
        h1.setSourceEventReader('sheet_a', () => [{ text: h1.getRawData().sheet_a.content[1][0] }]);
        assert.equal(await h1.publishStableSnapshot(), false);
        assert.deepEqual(h1.runtime.getState().sourceSignatures, sigsBeforeSig);
        assert.equal(await h1.publishStableSnapshot(), true);
        assert.equal(sigAttempts, 2);
        assert.equal(h1.runtime.getState().sourceSignatures.sheet_a, 'A-signature-retry');

        h1.mutateCell('sheet_a', 'A-model-retry');
        h1.setSettings({ ...h1.getSettings(), sourceModelBySheetKey: { ...h1.getSettings().sourceModelBySheetKey, sheet_a: 'missing-model' } });
        h1.runtime.refreshSettings();
        const sigsBeforeModel = h1.runtime.getState().sourceSignatures;
        assert.equal(await h1.publishStableSnapshot(), false);
        assert.deepEqual(h1.runtime.getState().sourceSignatures, sigsBeforeModel);

        h1.setSettings({ ...h1.getSettings(), sourceModelBySheetKey: { ...h1.getSettings().sourceModelBySheetKey, sheet_a: 'barrage' } });
        h1.runtime.refreshSettings();
        assert.equal(await h1.publishStableSnapshot(), true);
        assert.deepEqual(h1.nonEmptyReplaces().at(-1)[1].map((b) => b.items[0].text), ['A-model-retry']);
    } finally {
        h1.runtime.stop('test-complete');
    }

    // 2. Stale batch failure cannot roll back newer signature, generation, or stopped runtime
    const scheduledBatches = [];
    let reportBatchFailure = null;
    const h2 = await createRuntimeHarness({
        createScheduler(opts) {
            reportBatchFailure = opts.onBatchFailure;
            return { replace: (b) => { scheduledBatches.push(b); return true; }, clear() {}, dispose() {}, getState: () => ({ disposed: false }) };
        },
    });
    await h2.startEnabled();
    h2.mutateCell('sheet_a', 'A-old-confirmation');
    assert.equal(await h2.publishStableSnapshot(), true);
    const oldBatch = scheduledBatches.findLast((b) => b.length > 0)[0];

    h2.mutateCell('sheet_a', 'A-new-confirmation');
    assert.equal(await h2.publishStableSnapshot(), true);
    const newBatch = scheduledBatches.findLast((b) => b.length > 0)[0];
    const invalidationsBeforeStale = h2.getCoordinatorInvalidationCount();

    assert.equal(reportBatchFailure(new Error('旧签名批次晚到失败'), oldBatch, { phase: 'play' }), false);
    assert.equal(h2.runtime.getState().sourceSignatures.sheet_a, 'A-new-confirmation');
    assert.equal(h2.getCoordinatorInvalidationCount(), invalidationsBeforeStale);

    assert.equal(h2.runtime.suspendForChatChange('next-chat'), true);
    assert.equal(await h2.runtime.resumeAfterChatChange(h2.getRawData()), true);
    const invalidationsBeforeGen = h2.getCoordinatorInvalidationCount();
    assert.equal(reportBatchFailure(new Error('旧 generation 批次晚到失败'), newBatch, { phase: 'play' }), false);
    assert.equal(h2.runtime.getState().sourceSignatures.sheet_a, 'A-new-confirmation');
    assert.equal(h2.getCoordinatorInvalidationCount(), invalidationsBeforeGen);

    h2.runtime.stop('test-complete');
    assert.equal(reportBatchFailure(new Error('stop 后旧批次晚到失败'), newBatch, { phase: 'play' }), false);
}

async function testAcknowledgementOrchestrationChatAndEternalLoop() {
    // 1. Scheduler rejection / exception acknowledgement semantics
    const h1 = await createRuntimeHarness();
    try {
        assert.equal(h1.runtime.start(), true);
        await flushMicrotasks(8);
        assert.equal(h1.runtime.getState().coordinator, null);
        assert.deepEqual(h1.runtime.getState().sourceSignatures, {});

        h1.setSettings({ ...h1.getSettings(), enabled: true });
        h1.runtime.refreshSettings();
        await flushMicrotasks(8);
        h1.mutateCell('sheet_a', 'A-rejected-once');
        const sigsBeforeReject = h1.runtime.getState().sourceSignatures;

        h1.setSchedulerReplaceBehavior(() => false);
        assert.equal(await h1.publishStableSnapshot(), false);
        assert.deepEqual(h1.runtime.getState().sourceSignatures, sigsBeforeReject);

        h1.setSchedulerReplaceBehavior(() => true);
        assert.equal(await h1.publishStableSnapshot(), true);
        assert.deepEqual(h1.nonEmptyReplaces().at(-1)[1].map((b) => b.items[0].text), ['A-rejected-once']);
        assert.equal(h1.runtime.getState().sourceSignatures.sheet_a, 'A-rejected-once');

        h1.mutateCell('sheet_b', 'B-thrown-once');
        const sigsBeforeThrow = h1.runtime.getState().sourceSignatures;
        h1.setSchedulerReplaceBehavior(() => { throw new Error('模拟调度器异常'); });
        assert.equal(await h1.publishStableSnapshot(), false);
        assert.deepEqual(h1.runtime.getState().sourceSignatures, sigsBeforeThrow);

        h1.setSchedulerReplaceBehavior(() => true);
        assert.equal(await h1.publishStableSnapshot(), true);
        assert.deepEqual(h1.nonEmptyReplaces().at(-1)[1].map((b) => b.items[0].text), ['B-thrown-once']);
    } finally {
        h1.runtime.stop('test-complete');
    }

    // 2. Public seam, source orchestration, manual test signature isolation
    const h2 = await createRuntimeHarness();
    try {
        for (const method of ['start', 'stop', 'suspendForChatChange', 'resumeAfterChatChange', 'refreshSettings', 'testSelectedSources', 'clear', 'getState']) {
            assert.equal(typeof h2.runtime[method], 'function', `runtime seam 缺少 ${method}`);
        }
        assert.equal(h2.runtime.start('extension-enabled'), true);
        await flushMicrotasks(8);
        assert.equal(h2.runtime.getState().started, true);
        assert.equal(h2.runtime.getState().suspended, false);
        assert.equal(h2.runtime.getState().disabled, true);
        assert.equal(h2.runtime.getState().coordinatorStatus, 'disabled');
        assert.equal(h2.calls.some((c) => c[0] === 'coordinator.start' || c[0] === 'snapshot.read'), false);
        assert.equal(h2.nonEmptyReplaces().length, 0);

        h2.mutateCell('sheet_a', 'A-disabled-change');
        await h2.publishStableSnapshot();
        assert.equal(h2.nonEmptyReplaces().length, 0);

        h2.setSettings({ ...h2.getSettings(), enabled: true });
        h2.runtime.refreshSettings();
        await flushMicrotasks(8);
        assert.ok(h2.calls.some((c) => c[0] === 'coordinator.resume'));

        const changed = structuredClone(h2.getRawData());
        changed.sheet_a.content[1][0] = 'A-2';
        changed.sheet_b.content[1][0] = 'B-2';
        h2.setRawData(changed);
        await h2.publishStableSnapshot();
        const autoBatch = h2.nonEmptyReplaces().at(-1)[1];
        assert.deepEqual(autoBatch.map((b) => b.sheetKey), ['sheet_b', 'sheet_a']);
        assert.deepEqual(autoBatch.map((b) => b.items[0].text), ['B-2', 'A-2']);

        await h2.publishStableSnapshot();
        assert.equal(h2.nonEmptyReplaces().length, 1);

        const sigsBeforeTest = h2.runtime.getState().sourceSignatures;
        const testResult = await h2.runtime.testSelectedSources();
        assert.equal(testResult.ok, true);
        assert.equal(testResult.sourceCount, 2);
        assert.deepEqual(h2.nonEmptyReplaces().at(-1)[1].map((b) => b.sheetKey), ['sheet_b', 'sheet_a']);
        assert.deepEqual(h2.runtime.getState().sourceSignatures, sigsBeforeTest);
    } finally {
        h2.runtime.stop('test-complete');
    }

    // 3. Chat suspend/resume & stop lifecycle
    const h3 = await createRuntimeHarness();
    h3.setSettings({ ...h3.getSettings(), enabled: true });
    h3.runtime.start();
    await flushMicrotasks(8);
    h3.calls.length = 0;

    assert.equal(h3.runtime.suspendForChatChange('chat-b'), true);
    assert.ok(h3.calls.some((c) => c[0] === 'coordinator.suspend' && c[1] === 'chat-b'));
    assert.ok(h3.calls.some((c) => c[0] === 'scheduler.replace' && c[1].length === 0));
    assert.equal(h3.calls.some((c) => c[0] === 'scheduler.clear' || c[0] === 'layer.clear'), false);

    h3.calls.length = 0;
    assert.equal(await h3.runtime.resumeAfterChatChange(), true);
    assert.ok(h3.calls.some((c) => c[0] === 'coordinator.resume'));
    assert.equal(h3.nonEmptyReplaces().length, 0);

    h3.runtime.clear();
    assert.ok(h3.calls.some((c) => c[0] === 'scheduler.clear'));
    assert.ok(h3.calls.some((c) => c[0] === 'layer.clear'));

    h3.calls.length = 0;
    assert.equal(h3.runtime.stop('extension-disabled'), true);
    assert.ok(h3.calls.some((c) => c[0] === 'coordinator.stop'));
    assert.ok(h3.calls.some((c) => c[0] === 'scheduler.dispose'));
    assert.ok(h3.calls.some((c) => c[0] === 'layer.dispose'));
    assert.equal(h3.runtime.getState().started, false);

    // 4. Eternal loop keeps current cycle when update yields no events
    const loopCalls = [];
    const h4 = await createRuntimeHarness({
        createRendererRegistry: () => new Map([['barrage', { id: 'renderer', refreshSettings() {}, stopLoop: () => loopCalls.push('stop') }]]),
    });
    try {
        h4.setSettings({ ...h4.getSettings(), enabled: true, models: { barrage: { eternalEnabled: true } } });
        assert.equal(h4.runtime.start(), true);
        await flushMicrotasks(8);

        h4.mutateCell('sheet_a', 'A-永恒首轮');
        assert.equal(await h4.publishStableSnapshot(), true);
        assert.equal(loopCalls.length, 1);
        const scheduledCount = h4.calls.filter((c) => c[0] === 'scheduler.replace').length;

        h4.setSourceEventReader('sheet_a', () => []);
        h4.mutateCell('sheet_a', 'A-空弹幕更新');
        assert.equal(await h4.publishStableSnapshot(), true);
        assert.equal(loopCalls.length, 1);
        assert.equal(h4.calls.filter((c) => c[0] === 'scheduler.replace').length, scheduledCount);

        h4.runtime.clear();
        assert.equal(loopCalls.length, 2);
    } finally {
        h4.runtime.stop();
    }
}

async function testDisabledRuntimeStopsFullyAndClearsRetries() {
    // 1. Disabled start, enable transition, disable transition, disabled chat change
    const h = await createRuntimeHarness();
    try {
        assert.equal(h.runtime.start('settings-disabled'), true);
        await flushMicrotasks(8);
        assert.equal(h.runtime.getState().disabled, true);
        assert.equal(h.runtime.getState().coordinatorStatus, 'disabled');
        assert.equal(h.runtime.getState().coordinatorStarted, false);
        assert.equal(h.runtime.getState().hasPendingBaseline, false);
        assert.equal(h.runtime.getState().hasCoordinatorRetryTimer, false);
        assert.equal(h.runtime.getState().hasBaselineSyncRetryTimer, false);
        assert.equal(h.calls.some((c) => c[0] === 'coordinator.start' || c[0] === 'snapshot.read'), false);

        const readsBeforeTest = h.calls.filter((c) => c[0] === 'snapshot.read').length;
        assert.equal((await h.runtime.testSelectedSources()).reason, 'disabled');
        assert.equal(h.calls.filter((c) => c[0] === 'snapshot.read').length, readsBeforeTest);
        assert.equal(h.runtime.getState().scheduler, null);

        const readsBeforeEnable = h.calls.filter((c) => c[0] === 'snapshot.read').length;
        h.setSettings({ ...h.getSettings(), enabled: true });
        h.runtime.refreshSettings();
        await flushMicrotasks(8);
        assert.equal(h.runtime.getState().disabled, false);
        assert.equal(h.runtime.getState().coordinatorStarted, true);
        assert.equal(h.runtime.getState().coordinatorStatus, 'ready');
        assert.equal(h.calls.filter((c) => c[0] === 'coordinator.start').length, 1);
        assert.equal(h.calls.filter((c) => c[0] === 'snapshot.read').length, readsBeforeEnable + 1);

        const callsBeforeDisable = h.calls.length;
        const readsBeforeDisable = h.calls.filter((c) => c[0] === 'snapshot.read').length;
        h.setSettings({ ...h.getSettings(), enabled: false });
        h.runtime.refreshSettings();
        await flushMicrotasks(8);
        const disableCalls = h.calls.slice(callsBeforeDisable);
        assert.ok(disableCalls.some((c) => c[0] === 'coordinator.stop'));
        assert.ok(disableCalls.some((c) => c[0] === 'scheduler.dispose'));
        assert.equal(h.runtime.getState().disabled, true);
        assert.equal(h.runtime.getState().coordinatorStatus, 'disabled');
        assert.equal(h.runtime.getState().coordinatorStarted, false);
        assert.equal(h.runtime.getState().hasPendingBaseline, false);
        assert.equal(h.runtime.getState().hasCoordinatorRetryTimer, false);
        assert.equal(h.runtime.getState().hasBaselineSyncRetryTimer, false);
        assert.deepEqual(h.runtime.getState().sourceSignatures, {});

        const callsBeforeDisabledChat = h.calls.length;
        assert.equal(h.runtime.suspendForChatChange('chat-disabled'), true);
        assert.equal(await h.runtime.resumeAfterChatChange(), true);
        await flushMicrotasks(8);
        const disabledChatCalls = h.calls.slice(callsBeforeDisabledChat);
        assert.equal(disabledChatCalls.some((c) => ['coordinator.suspend', 'coordinator.resume', 'snapshot.read'].includes(c[0])), false);
        assert.equal(h.calls.filter((c) => c[0] === 'snapshot.read').length, readsBeforeDisable);
    } finally {
        h.runtime.stop('test-complete');
    }

    // 2. Disabling clears coordinator retry timer
    const coordClock = createFakeClock(0);
    let coordAttempts = 0;
    const unavail = await createRuntimeHarness({
        coordinatorStart: () => { coordAttempts += 1; return false; },
        setTimeout: coordClock.setTimeout,
        clearTimeout: coordClock.clearTimeout,
    });
    try {
        unavail.runtime.start('disabled-no-retry');
        await flushMicrotasks(8);
        assert.equal(coordAttempts, 0);
        assert.equal(coordClock.pendingCount(), 0);
        unavail.setSettings({ ...unavail.getSettings(), enabled: true });
        unavail.runtime.refreshSettings();
        await flushMicrotasks(8);
        assert.equal(coordAttempts, 1);
        assert.equal(unavail.runtime.getState().hasCoordinatorRetryTimer, true);
        const readsBefore = unavail.calls.filter((c) => c[0] === 'snapshot.read').length;

        unavail.setSettings({ ...unavail.getSettings(), enabled: false });
        unavail.runtime.refreshSettings();
        assert.equal(unavail.runtime.getState().hasCoordinatorRetryTimer, false);
        assert.equal(coordClock.pendingCount(), 0);
        await coordClock.advanceAsync(5000);
        assert.equal(coordAttempts, 1);
        assert.equal(unavail.calls.filter((c) => c[0] === 'snapshot.read').length, readsBefore);
    } finally {
        unavail.runtime.stop('retry-test-complete');
    }

    // 3. Disabling clears baseline retry timer
    const baseClock = createFakeClock(0);
    let baseReads = 0;
    const baseHarness = await createRuntimeHarness({
        readSnapshot: () => { baseReads += 1; return null; },
        setTimeout: baseClock.setTimeout,
        clearTimeout: baseClock.clearTimeout,
    });
    try {
        baseHarness.runtime.start('disabled-no-baseline-retry');
        await flushMicrotasks(8);
        assert.equal(baseReads, 0);
        assert.equal(baseClock.pendingCount(), 0);
        baseHarness.setSettings({ ...baseHarness.getSettings(), enabled: true });
        baseHarness.runtime.refreshSettings();
        await flushMicrotasks(8);
        assert.equal(baseReads, 1);
        assert.equal(baseHarness.runtime.getState().hasBaselineSyncRetryTimer, true);

        baseHarness.setSettings({ ...baseHarness.getSettings(), enabled: false });
        baseHarness.runtime.refreshSettings();
        assert.equal(baseHarness.runtime.getState().hasBaselineSyncRetryTimer, false);
        assert.equal(baseHarness.runtime.getState().hasPendingBaseline, false);
        assert.equal(baseClock.pendingCount(), 0);
        await baseClock.advanceAsync(5000);
        assert.equal(baseReads, 1);
    } finally {
        baseHarness.runtime.stop('baseline-retry-test-complete');
    }
}

async function testBackgroundSidecarIsolationBarrierAndStaticWiring() {
    const mod = await importFresh('modules/phone-core/background-services.js');
    const clock = createFakeClock(0);
    const subscribers = new Set();
    const calls = [];
    try {
        mod.__test__setPhoneBackgroundServiceDeps({
            startChronicle: () => { calls.push('chronicle.start'); return true; },
            stopChronicle: () => { calls.push('chronicle.stop'); return true; },
            startSmallCalendar: () => { calls.push('calendar.start'); return true; },
            stopSmallCalendar: () => { calls.push('calendar.stop'); return true; },
            startTableContentReplacement: () => true,
            stopTableContentReplacement: () => true,
            startFullscreenOverlay: () => { calls.push('overlay.start'); throw new Error('overlay start failure must be isolated'); },
            stopFullscreenOverlay: () => { calls.push('overlay.stop'); return true; },
            suspendFullscreenOverlayForChatChange: () => { calls.push('overlay.suspend'); return true; },
            resumeFullscreenOverlayAfterChatChange: async () => { calls.push('overlay.resume'); return true; },
            subscribeTableUpdate(callback) {
                subscribers.add(callback);
                return () => subscribers.delete(callback);
            },
            setTimeout: clock.setTimeout,
            clearTimeout: clock.clearTimeout,
            logger: { debug() {}, warn() {} },
        });

        assert.equal(mod.startPhoneBackgroundServices('test-enabled'), true);
        assert.equal(mod.isPhoneBackgroundServicesStarted(), true);
        assert.deepEqual(calls.slice(0, 3), ['chronicle.start', 'calendar.start', 'overlay.start']);

        calls.length = 0;
        assert.equal(mod.handlePhoneBackgroundChatChanged('chat-b'), true);
        assert.ok(calls.includes('overlay.suspend'));
        [...subscribers].forEach((cb) => cb());
        [...subscribers].forEach((cb) => cb());
        await clock.advanceAsync(250);
        assert.ok(calls.includes('overlay.resume'));

        calls.length = 0;
        mod.stopPhoneBackgroundServices('test-disabled');
        assert.ok(calls.includes('overlay.stop'));
    } finally {
        mod.__test__resetPhoneBackgroundServices();
    }

    // Static production wiring
    const overlayIndex = readSource('modules/fullscreen-overlay/index.js');
    const background = readSource('modules/phone-core/background-services.js');
    const rootIndex = readSource('index.js');

    for (const exportName of [
        'startFullscreenOverlayRuntime',
        'stopFullscreenOverlayRuntime',
        'suspendFullscreenOverlayForChatChange',
        'resumeFullscreenOverlayAfterChatChange',
        'refreshFullscreenOverlaySettings',
        'testFullscreenOverlaySelectedSources',
        'clearFullscreenOverlay',
        'getFullscreenOverlayRuntimeState',
    ]) {
        assert.match(overlayIndex, new RegExp(`export function ${exportName}\\b`, 'u'));
    }
    assert.match(background, /from '\.\.\/fullscreen-overlay\/index\.js'/u);
    assert.match(background, /startFullscreenOverlay/u);
    assert.match(background, /suspendFullscreenOverlay/u);
    assert.match(background, /resumeFullscreenOverlay/u);
    assert.match(background, /stopFullscreenOverlay/u);
    assert.match(overlayIndex, /getSettings:\s*\(\)\s*=>\s*getPhoneSettings\(\)\?\.\[FULLSCREEN_OVERLAY_SETTING_KEY\]/u);
    assert.doesNotMatch(overlayIndex, /getSettings:\s*getPhoneSettings\s*,/u);
    assert.match(rootIndex, /startPhoneBackgroundServices\('initialize-enabled'\)/u);
    assert.match(rootIndex, /startPhoneBackgroundServices\('settings-enabled'\)/u);
    assert.match(rootIndex, /stopPhoneBackgroundServices\('settings-disabled'\)/u);
    assert.match(rootIndex, /stopPhoneBackgroundServices\('extension-destroy'\)/u);
    assert.doesNotMatch(background, /togglePhoneBootstrapVisibility|onPhoneActivated|onPhoneDeactivated/u);
}

runSuite('fullscreen-overlay-lifecycle-integration', [
    ['renderer failure invalidates only failed source and never commits early', testRendererFailuresInvalidateOnlyFailedSourceAndNeverCommitEarly],
    ['readEvents failure retries without confusing legal empty events', testReadEventsFailureRetriesWithoutConfusingLegalEmptyEvents],
    ['signature, model resolution, and stale batch failure isolation', testSignatureModelResolutionAndStaleBatchFailures],
    ['acknowledgement semantics, source orchestration, chat lifecycle, and eternal loop', testAcknowledgementOrchestrationChatAndEternalLoop],
    ['disabled runtime fully stops and clears coordinator/baseline retries', testDisabledRuntimeStopsFullyAndClearsRetries],
    ['background sidecar isolation, chat barrier reuse, and static production wiring', testBackgroundSidecarIsolationBarrierAndStaticWiring],
]);
