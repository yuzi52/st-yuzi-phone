const {
    assert,
    importFresh,
    readSource,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

function createTrackedClock() {
    const clock = createFakeClock(0);
    const timers = new Map();
    return {
        timers,
        get now() { return clock.now; },
        setTimeout(callback, delay = 0, ...args) {
            const dueAt = clock.now + Math.max(0, Number(delay) || 0);
            const id = clock.setTimeout((...a) => {
                timers.delete(id);
                return callback(...a);
            }, delay, ...args);
            timers.set(id, { dueAt });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
            clock.clearTimeout(id);
        },
        async tick(duration) {
            await clock.advanceAsync(duration, 16);
        },
    };
}

async function createCoordinatorHarness({ withClock = false, readSnapshot, onStableSnapshot } = {}) {
    const { createReviewResultCoordinator } = await importFresh(
        'modules/fullscreen-overlay/review-result-coordinator.js',
    );
    const clock = withClock ? createTrackedClock() : null;
    const stableCalls = [];
    let reviewCallback = null;
    const coordinator = createReviewResultCoordinator({
        subscribeResults(callback) {
            reviewCallback = callback;
            return () => { reviewCallback = null; };
        },
        ...(readSnapshot ? { readSnapshot } : {}),
        async onStableSnapshot(snapshot, metadata) {
            if (onStableSnapshot) return onStableSnapshot(snapshot, metadata, stableCalls);
            stableCalls.push({ snapshot, metadata });
            return true;
        },
        ...(clock ? { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout } : {}),
    });
    return {
        coordinator,
        clock,
        stableCalls,
        getReviewCallback: () => reviewCallback,
        emit: (result) => reviewCallback(result),
    };
}

function makeRawSnapshot({ plot = '新剧情', character = '新推角', conflict = '新对线', diary = '新日记' } = {}) {
    return {
        sheet_live: { name: '直播表', content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], [plot, character, conflict]] },
        sheet_diary: { name: '小日记表', content: [['内容'], [diary]] },
    };
}

function createReadyResult({
    sessionKey = 'chat-a:floor-12',
    chatKey = '',
    livePlot = '新剧情',
    liveCharacter = '新推角',
    liveConflict = '新对线',
    diaryAfter = '新日记',
    createdAt = 100,
    changedSnapshot = makeRawSnapshot({ plot: livePlot, character: liveCharacter, conflict: liveConflict, diary: diaryAfter }),
} = {}) {
    return {
        status: 'ready',
        sessionKey,
        chatKey,
        changedSnapshot,
        floorId: 12,
        createdAt,
        updatedAt: createdAt + 1,
        message: `本楼检测于 ${createdAt}`,
        tableCount: 2,
        changeCount: 2,
        tables: [
            {
                sheetKey: 'sheet_live',
                tableName: '直播表',
                changeCount: 1,
                changes: [{
                    type: 'update',
                    rowKey: 'live-row',
                    rowId: 'live-1',
                    rowIndex: 0,
                    createdAt,
                    fields: [{ field: '剧情弹幕串', before: '旧剧情', after: livePlot }],
                }],
            },
            {
                sheetKey: 'sheet_diary',
                tableName: '小日记表',
                changeCount: 1,
                changes: [{
                    type: 'update',
                    rowKey: 'diary-row',
                    rowId: 'diary-1',
                    rowIndex: 0,
                    createdAt,
                    fields: [{ field: '内容', before: '旧日记', after: diaryAfter }],
                }],
            },
        ],
    };
}

function createEmptyResult({ sessionKey = 'chat-a:floor-12', chatKey = '', createdAt = 100 } = {}) {
    return {
        status: 'empty',
        sessionKey,
        chatKey,
        floorId: 12,
        createdAt,
        updatedAt: createdAt + 1,
        message: '本楼没有审核差异',
        tableCount: 0,
        changeCount: 0,
        tables: [],
    };
}

function createCumulativeLiveResult({
    sessionKey = 'chat-a:floor-cumulative',
    chatKey = 'chat-a',
    changes = [],
    rows = [['第一行剧情', '', ''], ['第二行剧情', '', '']],
} = {}) {
    return {
        status: 'ready',
        sessionKey,
        chatKey,
        changedSnapshot: {
            sheet_live: { name: '直播表', content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], ...rows] },
        },
        tables: [{ sheetKey: 'sheet_live', tableName: '直播表', changes }],
    };
}

function createLiveRowChange({ rowIndex, rowId, after, type = 'update' }) {
    return {
        type,
        rowKey: `live-row-${rowId}`,
        rowId,
        rowIndex,
        fields: [{ field: '剧情弹幕串', before: `旧-${rowId}`, after }],
    };
}

function keepReadyResultTables(result, sheetKeys) {
    const allowed = new Set(sheetKeys);
    return {
        ...result,
        changedSnapshot: Object.fromEntries(Object.entries(result.changedSnapshot ?? {}).filter(([k]) => allowed.has(k))),
        tables: result.tables.filter((t) => allowed.has(t.sheetKey)),
    };
}

async function testReadyResultUsesAuthoritativeChangedSnapshotAndRowScope() {
    const authoritativeSnapshot = {
        sheet_live: {
            name: '直播表',
            content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], ['本楼第一行', '', ''], ['', '本楼第二行', '']],
        },
        sheet_diary: { name: '小日记表', content: [['内容']] },
    };
    let acceptStableSnapshot = false;
    const h = await createCoordinatorHarness({
        withClock: true,
        readSnapshot() { throw new Error('审核结果消费不得重新读取数据库快照'); },
        async onStableSnapshot(snapshot, metadata, calls) {
            calls.push({ snapshot, metadata });
            return acceptStableSnapshot;
        },
    });
    const readyResult = {
        status: 'ready',
        sessionKey: 'chat-a:floor-authoritative',
        chatKey: 'chat-a',
        changedSnapshot: authoritativeSnapshot,
        tables: [
            {
                sheetKey: 'sheet_live',
                tableName: '直播表',
                changes: [
                    { type: 'update', rowIndex: 3, rowId: 'live-2', fields: [] },
                    { type: 'insert', rowIndex: 1, rowId: 'live-1', fields: [] },
                    { type: 'update', rowIndex: 3, rowId: 'live-2', fields: [] },
                    { type: 'update', rowIndex: '2', rowId: 'live-10', fields: [] },
                ],
            },
            {
                sheetKey: 'sheet_diary',
                tableName: '小日记表',
                changes: [{ type: 'delete', rowIndex: 0, rowId: 'diary-1', fields: [] }],
            },
        ],
    };

    try {
        assert.equal(h.coordinator.start(), true);
        assert.equal(await h.coordinator.resumeWithBaseline({}), true);
        assert.equal(h.emit(readyResult), true);
        await flushMicrotasks(16);

        assert.equal(h.stableCalls.length, 1, 'ready result 必须直接进入统一播放 seam，不能依赖数据库重读');
        assert.strictEqual(h.stableCalls[0].snapshot, authoritativeSnapshot, 'changedSnapshot 必须作为同一份权威快照直接交给 onStableSnapshot');
        assert.deepEqual(h.stableCalls[0].metadata.changedSheetKeys, ['sheet_live', 'sheet_diary']);
        assert.deepEqual(h.stableCalls[0].metadata.changedRowsBySheetKey, {
            sheet_live: { rowIndexes: [1, 2, 3], rowIds: ['live-1', 'live-10', 'live-2'] },
            sheet_diary: { rowIndexes: [], rowIds: [] },
        });
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);

        acceptStableSnapshot = true;
        await h.clock.tick(1000);
        assert.equal(h.stableCalls.length, 2, 'runtime 拒绝时必须重试同一审核结果');
        assert.strictEqual(h.stableCalls[1].snapshot, authoritativeSnapshot);
        assert.deepEqual(h.stableCalls[1].metadata.changedRowsBySheetKey, h.stableCalls[0].metadata.changedRowsBySheetKey);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 2);
        assert.equal(h.coordinator.getState().hasRetryTimer, false);
    } finally {
        h.coordinator.stop();
    }
}

async function testReadyResultRequiresConsumableSnapshotForCurrentRows() {
    const h = await createCoordinatorHarness({ withClock: true });
    const malformedSnapshots = [
        {},
        { sheet_live: null },
        { sheet_live: [] },
        { sheet_live: {} },
        { sheet_live: { content: {} } },
        { sheet_live: { content: [] } },
        { sheet_live: { content: ['剧情弹幕串'] } },
    ];
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        for (const changedSnapshot of malformedSnapshots) {
            assert.equal(h.emit(keepReadyResultTables(createReadyResult({ changedSnapshot }), ['sheet_live'])), false);
        }
        await flushMicrotasks(16);

        assert.equal(h.stableCalls.length, 0);
        assert.equal(h.coordinator.getState().hasPendingResult, false);
        assert.equal(h.coordinator.getState().hasRetryTimer, false);
        assert.equal(h.coordinator.getState().retryAttempt, 0);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 0);
        assert.equal(h.clock.timers.size, 0);

        const pureDeleteResult = {
            status: 'ready',
            sessionKey: 'chat-a:floor-delete-only',
            chatKey: 'chat-a',
            tables: [{
                sheetKey: 'sheet_live',
                tableName: '直播表',
                changes: [{ type: 'delete', rowKey: 'live-row', rowId: 'live-1', rowIndex: 0, fields: [] }],
            }],
        };
        assert.equal(h.emit(pureDeleteResult), true);
        await flushMicrotasks(16);

        assert.equal(h.stableCalls.length, 1);
        assert.deepEqual(h.stableCalls[0].snapshot, {});
        assert.deepEqual(h.stableCalls[0].metadata.changedSheetKeys, ['sheet_live']);
        assert.deepEqual(h.stableCalls[0].metadata.changedRowsBySheetKey, { sheet_live: { rowIndexes: [], rowIds: [] } });
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 1);
    } finally {
        h.coordinator.stop();
    }
}

async function testInitialSuspensionBuffersLatestReadyResultOnly() {
    let snapshotReads = 0;
    const h = await createCoordinatorHarness({
        readSnapshot() { snapshotReads += 1; return makeRawSnapshot({ plot: '初始化期间最新剧情' }); },
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata); return true; },
    });
    try {
        assert.equal(h.coordinator.start(), true);
        assert.equal(h.coordinator.suspendForChatChange(), true);
        h.emit(createReadyResult({ livePlot: '初始化期间旧剧情', createdAt: 100 }));
        h.emit(createReadyResult({ livePlot: '初始化期间最新剧情', createdAt: 200 }));
        await flushMicrotasks(16);

        assert.equal(snapshotReads, 0);
        assert.equal(h.stableCalls.length, 0);
        assert.equal(h.coordinator.getState().hasPendingResult, true);

        assert.equal(await h.coordinator.resumeWithBaseline({}), true);
        await flushMicrotasks(16);
        assert.equal(snapshotReads, 0);
        assert.equal(h.stableCalls.length, 1);
        assert.equal(h.stableCalls[0].reviewResult.tables[0].changes[0].fields[0].after, '初始化期间最新剧情');

        h.coordinator.suspendForChatChange();
        h.emit(createReadyResult({ livePlot: '聊天切换期间不得保留', createdAt: 300 }));
        await flushMicrotasks(16);
        assert.equal(h.coordinator.getState().hasPendingResult, false);
        await h.coordinator.resumeWithBaseline({});
        await flushMicrotasks(16);
        assert.equal(snapshotReads, 0);
        assert.equal(h.stableCalls.length, 1);
    } finally {
        h.coordinator.stop();
    }

    let raceReads = 0;
    let raceStableCalls = 0;
    const race = await createCoordinatorHarness({
        readSnapshot() { raceReads += 1; return makeRawSnapshot(); },
        async onStableSnapshot() { raceStableCalls += 1; return true; },
    });
    try {
        race.coordinator.start();
        race.coordinator.suspendForChatChange();
        race.emit(createReadyResult({ livePlot: '首次基线期间的旧聊天结果' }));
        assert.equal(race.coordinator.getState().hasPendingResult, true);

        race.coordinator.suspendForChatChange();
        assert.equal(race.coordinator.getState().hasPendingResult, false);
        race.emit(createReadyResult({ livePlot: '聊天切换暂停期间的新结果' }));
        await race.coordinator.resumeWithBaseline({});
        await flushMicrotasks(16);
        assert.equal(raceReads, 0);
        assert.equal(raceStableCalls, 0);
    } finally {
        race.coordinator.stop();
    }
}

async function testAcceptedDuplicateDoesNotCancelDifferentPending() {
    let acceptStableSnapshot = true;
    let stableAttempts = 0;
    const stableResults = [];
    const h = await createCoordinatorHarness({
        withClock: true,
        async onStableSnapshot(_s, metadata) {
            stableAttempts += 1;
            if (!acceptStableSnapshot) return false;
            stableResults.push(metadata.reviewResult);
            return true;
        },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ createdAt: 100 }));
        await flushMicrotasks(16);
        assert.equal(stableResults.length, 1);

        acceptStableSnapshot = false;
        h.emit(createReadyResult({ livePlot: '等待快照的新剧情 B', createdAt: 200 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().hasPendingResult, true);
        assert.equal(h.coordinator.getState().retryAttempt, 1);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);
        const [retryTimerId, retryTimer] = [...h.clock.timers.entries()][0];

        h.emit(createReadyResult({ createdAt: 300 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().hasPendingResult, true);
        assert.equal(h.coordinator.getState().retryAttempt, 1);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);
        assert.equal(h.clock.timers.has(retryTimerId), true);
        assert.equal(h.clock.timers.get(retryTimerId)?.dueAt, retryTimer.dueAt);

        acceptStableSnapshot = true;
        await h.clock.tick(1000);
        assert.equal(stableAttempts, 3);
        assert.equal(stableResults.length, 2);
        assert.equal(stableResults[1].tables[0].changes[0].fields[0].after, '等待快照的新剧情 B');
    } finally {
        h.coordinator.stop();
    }
}

async function testEmptyResultResetsOnlyItsSessionWithoutSnapshot() {
    let acceptStableSnapshot = true;
    let stableAttempts = 0;
    const stableResults = [];
    const h = await createCoordinatorHarness({
        withClock: true,
        async onStableSnapshot(_s, metadata) {
            stableAttempts += 1;
            if (!acceptStableSnapshot) return false;
            stableResults.push(metadata.reviewResult);
            return true;
        },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ createdAt: 100 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 1);
        assert.equal(stableResults.length, 1);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 2);

        assert.equal(h.emit(createEmptyResult({ createdAt: 200 })), true);
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 1);
        assert.equal(stableResults.length, 1);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 0);
        assert.equal(h.coordinator.getState().acceptedSessionKey, '');

        h.emit(createReadyResult({ createdAt: 300 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(stableResults.length, 2);

        acceptStableSnapshot = false;
        h.emit(createReadyResult({ livePlot: '将被 empty 取消的 pending B', createdAt: 400 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 3);
        assert.equal(h.coordinator.getState().hasPendingResult, true);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);

        h.emit(createEmptyResult({ createdAt: 500 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 3);
        assert.equal(stableResults.length, 2);
        assert.equal(h.coordinator.getState().hasPendingResult, false);
        assert.equal(h.coordinator.getState().hasRetryTimer, false);
        assert.equal(h.coordinator.getState().retryAttempt, 0);
        assert.equal(h.clock.timers.size, 0);

        await h.clock.tick(5000);
        assert.equal(stableAttempts, 3);
        assert.equal(stableResults.length, 2);
    } finally {
        h.coordinator.stop();
    }
}

async function testEmptyResultRespectsInitialAndChatSuspensionModes() {
    let snapshotReads = 0;
    let stableCalls = 0;
    const h = await createCoordinatorHarness({
        readSnapshot() { snapshotReads += 1; return makeRawSnapshot(); },
        async onStableSnapshot() { stableCalls += 1; return true; },
    });
    try {
        h.coordinator.start();
        h.coordinator.suspendForChatChange();
        h.emit(createReadyResult({ livePlot: '初始化期间待取消的 ready' }));
        assert.equal(h.coordinator.getState().hasPendingResult, true);
        assert.equal(h.emit(createEmptyResult()), true);
        assert.equal(h.coordinator.getState().hasPendingResult, false);
        await h.coordinator.resumeWithBaseline({});
        await flushMicrotasks(16);
        assert.equal(snapshotReads, 0);
        assert.equal(stableCalls, 0);

        h.coordinator.suspendForChatChange('chat-next');
        assert.equal(h.emit(createEmptyResult()), false);
        assert.equal(h.emit(createReadyResult({ chatKey: 'chat-old', livePlot: '聊天暂停期间的旧 ready' })), false);
        assert.equal(h.emit(createEmptyResult({ chatKey: 'chat-next' })), true);
        await h.coordinator.resumeWithBaseline({});
        await flushMicrotasks(16);
        assert.equal(snapshotReads, 0);
        assert.equal(stableCalls, 0);
    } finally {
        h.coordinator.stop();
    }
}

async function testChatKeyParticipatesInSemanticSignature() {
    const h = await createCoordinatorHarness({
        readSnapshot: () => makeRawSnapshot(),
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata); return true; },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ chatKey: 'chat-a', createdAt: 100 }));
        await flushMicrotasks(16);
        h.emit(createReadyResult({ chatKey: 'chat-b', createdAt: 200 }));
        await flushMicrotasks(16);

        assert.equal(h.stableCalls.length, 2);
        assert.equal(h.stableCalls[0].reviewResult.chatKey, 'chat-a');
        assert.equal(h.stableCalls[1].reviewResult.chatKey, 'chat-b');
    } finally {
        h.coordinator.stop();
    }
}

async function testChatSuspensionCachesOnlyExpectedChatResult() {
    let snapshotReads = 0;
    const h = await createCoordinatorHarness({
        readSnapshot() { snapshotReads += 1; return makeRawSnapshot({ plot: '新聊天最终剧情' }); },
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata); return true; },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.coordinator.suspendForChatChange('chat-new');
        assert.equal(h.coordinator.getState().suspensionMode, 'chat');
        assert.equal(h.coordinator.getState().expectedChatKey, 'chat-new');

        assert.equal(h.emit(createReadyResult({ chatKey: '', livePlot: '空 chatKey' })), false);
        assert.equal(h.emit(createReadyResult({ chatKey: 'chat-old', livePlot: '旧聊天剧情' })), false);
        assert.equal(h.emit(createEmptyResult({ chatKey: 'chat-old' })), false);
        assert.equal(h.coordinator.getState().hasPendingResult, false);

        assert.equal(h.emit(createReadyResult({ chatKey: 'chat-new', livePlot: '将被匹配 empty 收敛的剧情', createdAt: 200 })), true);
        assert.equal(h.coordinator.getState().hasPendingResult, true);
        assert.equal(h.emit(createEmptyResult({ chatKey: 'chat-new', createdAt: 300 })), true);
        assert.equal(h.coordinator.getState().hasPendingResult, false);
        assert.equal(snapshotReads, 0);

        assert.equal(h.emit(createReadyResult({ chatKey: 'chat-new', livePlot: '新聊天最终剧情', createdAt: 400 })), true);
        assert.equal(h.coordinator.getState().hasPendingResult, true);

        await h.coordinator.resumeWithBaseline({});
        await flushMicrotasks(16);
        assert.equal(snapshotReads, 0);
        assert.equal(h.stableCalls.length, 1);
        assert.equal(h.stableCalls[0].reviewResult.chatKey, 'chat-new');
        assert.equal(h.stableCalls[0].reviewResult.tables[0].changes[0].fields[0].after, '新聊天最终剧情');
        assert.equal(h.coordinator.getState().expectedChatKey, '');
    } finally {
        h.coordinator.stop();
    }
}

async function testPendingSemanticDuplicatePreservesBackoff() {
    let stableAttempts = 0;
    const h = await createCoordinatorHarness({
        withClock: true,
        async onStableSnapshot() { stableAttempts += 1; return false; },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ createdAt: 100 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 1);
        assert.equal(h.coordinator.getState().retryAttempt, 1);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);

        h.emit(createReadyResult({ createdAt: 200 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 1);
        assert.equal(h.coordinator.getState().retryAttempt, 1);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);
        assert.equal(h.clock.timers.size, 1);

        await h.clock.tick(1000);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().retryAttempt, 2);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 2000);

        h.emit(createReadyResult({ createdAt: 300 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().retryAttempt, 2);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 2000);

        h.emit(createReadyResult({ livePlot: '不同 pending 剧情', createdAt: 400 }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 3);
        assert.equal(h.coordinator.getState().retryAttempt, 1);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);
        assert.equal(h.clock.timers.size, 1);
    } finally {
        h.coordinator.stop();
    }
}

async function testStopRestartKeepsProcessingTaskOwnershipIsolated() {
    const firstAcceptance = createDeferred();
    const restartedAcceptance = createDeferred();
    let stableAttempts = 0;
    const h = await createCoordinatorHarness({
        async onStableSnapshot() {
            stableAttempts += 1;
            if (stableAttempts === 1) return firstAcceptance.promise;
            if (stableAttempts === 2) return restartedAcceptance.promise;
            throw new Error('不应发生重复 changedSnapshot 消费');
        },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ livePlot: '旧运行任务' }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 1);
        assert.equal(h.coordinator.getState().processing, true);

        h.coordinator.stop();
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ livePlot: '重启后的新任务' }));
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().processing, true);

        firstAcceptance.resolve(true);
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 0);
        assert.equal(h.coordinator.getState().processing, true);

        restartedAcceptance.resolve(true);
        await flushMicrotasks(16);
        assert.equal(stableAttempts, 2);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 2);
        assert.equal(h.coordinator.getState().processing, false);
    } finally {
        h.coordinator.stop();
    }
}

async function testAcceptedSignaturesConvergeToCompleteReadyResultSet() {
    const h = await createCoordinatorHarness({
        readSnapshot: () => makeRawSnapshot(),
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata); return true; },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ createdAt: 100 }));
        await flushMicrotasks(16);
        assert.equal(h.stableCalls.length, 1);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 2);

        h.emit(keepReadyResultTables(createReadyResult({ createdAt: 200 }), ['sheet_diary']));
        await flushMicrotasks(16);
        assert.equal(h.stableCalls.length, 2);
        assert.deepEqual(h.stableCalls[1].changedSheetKeys, []);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 1);

        h.emit(createReadyResult({ createdAt: 300 }));
        await flushMicrotasks(16);
        assert.equal(h.stableCalls.length, 3);
        assert.deepEqual(h.stableCalls[2].changedSheetKeys, ['sheet_live']);
    } finally {
        h.coordinator.stop();
    }
}

async function testCumulativeReadyResultsEmitOnlyNewOrChangedRows() {
    const h = await createCoordinatorHarness({
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata); return true; },
    });
    const row0V1 = createLiveRowChange({ rowIndex: 0, rowId: 'live-1', after: '第一行第一版' });
    const row0V2 = createLiveRowChange({ rowIndex: 0, rowId: 'live-1', after: '第一行第二版' });
    const row1V1 = createLiveRowChange({ rowIndex: 1, rowId: 'live-2', after: '第二行第一版' });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});

        h.emit(createCumulativeLiveResult({ changes: [row0V1] }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[0].changedRowsBySheetKey.sheet_live, { rowIndexes: [0], rowIds: ['live-1'] });

        h.emit(createCumulativeLiveResult({ changes: [row0V1, row1V1] }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[1].changedRowsBySheetKey.sheet_live, { rowIndexes: [1], rowIds: ['live-2'] });

        h.emit(createCumulativeLiveResult({ changes: [row0V2, row1V1] }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[2].changedRowsBySheetKey.sheet_live, { rowIndexes: [0], rowIds: ['live-1'] });

        h.emit(createCumulativeLiveResult({ changes: [row1V1] }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[3].changedRowsBySheetKey.sheet_live, { rowIndexes: [], rowIds: [] });

        h.emit(createCumulativeLiveResult({ changes: [row0V2, row1V1] }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[4].changedRowsBySheetKey.sheet_live, { rowIndexes: [0], rowIds: ['live-1'] });
    } finally {
        h.coordinator.stop();
    }
}

async function testDeleteWithoutStableRowIdFailsClosedForCurrentRowScope() {
    const h = await createCoordinatorHarness({
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata.changedRowsBySheetKey.sheet_live); return true; },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});

        h.emit(createCumulativeLiveResult({
            sessionKey: 'chat-a:floor-delete-without-row-id',
            changes: [
                { type: 'update', rowKey: 'row-index:0', rowId: '', rowIndex: 0, fields: [{ field: '剧情弹幕串', before: '将被删除剧情', after: '保留行剧情' }] },
                { type: 'delete', rowKey: 'row-index:1', rowId: '', rowIndex: 1, fields: [] },
            ],
            rows: [['保留行剧情', '保留行推角', '保留行对线']],
        }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[0], { rowIndexes: [], rowIds: [] });

        h.emit(createCumulativeLiveResult({
            sessionKey: 'chat-a:floor-delete-with-stable-row-id',
            changes: [
                createLiveRowChange({ type: 'delete', rowIndex: 0, rowId: 'live-1', after: '' }),
                createLiveRowChange({ rowIndex: 1, rowId: 'live-2', after: '稳定更新行' }),
            ],
        }));
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[1], { rowIndexes: [1], rowIds: ['live-2'] });
    } finally {
        h.coordinator.stop();
    }
}

async function testAcceptedChangeBaselineClearsOnEmptyStopAndChatReset() {
    const h = await createCoordinatorHarness({
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata.changedRowsBySheetKey.sheet_live); return true; },
    });
    const readyResult = createCumulativeLiveResult({
        changes: [createLiveRowChange({ rowIndex: 0, rowId: 'live-1', after: '相同累计变化' })],
    });
    const expectedFullRowScope = { rowIndexes: [0], rowIds: ['live-1'] };
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(readyResult);
        await flushMicrotasks(16);

        h.emit(createEmptyResult({ sessionKey: readyResult.sessionKey, chatKey: readyResult.chatKey }));
        h.emit(readyResult);
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[1], expectedFullRowScope);

        h.coordinator.suspendForChatChange(readyResult.chatKey);
        h.emit(readyResult);
        await h.coordinator.resumeWithBaseline({});
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[2], expectedFullRowScope);

        h.coordinator.stop();
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(readyResult);
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[3], expectedFullRowScope);
    } finally {
        h.coordinator.stop();
    }
}

async function testReviewResultSemanticDeduplication() {
    const h = await createCoordinatorHarness({
        readSnapshot: () => ({
            sheet_live: { name: '直播表', content: [['剧情弹幕串'], ['新剧情']] },
            sheet_diary: { name: '小日记表', content: [['内容'], ['新日记']] },
        }),
    });
    assert.equal(h.coordinator.start(), true);
    assert.equal(await h.coordinator.resumeWithBaseline({}), true);
    assert.equal(typeof h.getReviewCallback(), 'function');

    h.emit(createReadyResult());
    await flushMicrotasks(2);
    assert.equal(h.stableCalls.length, 1);
    assert.deepEqual([...h.stableCalls[0].metadata.changedSheetKeys].sort(), ['sheet_diary', 'sheet_live']);

    h.emit(createReadyResult({ createdAt: 999 }));
    await flushMicrotasks(2);
    assert.equal(h.stableCalls.length, 1);

    h.emit(createReadyResult({ diaryAfter: '第二版日记', createdAt: 1200 }));
    await flushMicrotasks(2);
    assert.equal(h.stableCalls.length, 2);
    assert.deepEqual([...h.stableCalls[1].metadata.changedSheetKeys], ['sheet_diary']);

    h.emit(createReadyResult({ livePlot: '第二版剧情', diaryAfter: '第二版日记', createdAt: 1400 }));
    await flushMicrotasks(2);
    assert.equal(h.stableCalls.length, 3);
    assert.deepEqual([...h.stableCalls[2].metadata.changedSheetKeys], ['sheet_live']);

    h.emit(createReadyResult({ sessionKey: 'chat-b:floor-2', livePlot: '第二版剧情', diaryAfter: '第二版日记', createdAt: 1600 }));
    await flushMicrotasks(2);
    assert.equal(h.stableCalls.length, 4);
    assert.equal(h.coordinator.getState().acceptedSignatureCount, 2);

    h.coordinator.stop();
    assert.equal(h.getReviewCallback(), null);
}

async function testSnapshotRetryAndCommitAfterAcceptance() {
    let acceptStableSnapshot = false;
    let stableCalls = 0;
    const consumedSnapshots = [];
    const h = await createCoordinatorHarness({
        withClock: true,
        async onStableSnapshot(snapshot) {
            stableCalls += 1;
            consumedSnapshots.push(snapshot);
            return acceptStableSnapshot;
        },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult());
        await flushMicrotasks(16);
        assert.equal(stableCalls, 1);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);

        await h.clock.tick(1000);
        assert.equal(stableCalls, 2);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 0);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 2000);

        await h.clock.tick(2000);
        assert.equal(stableCalls, 3);
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 0);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 5000);

        acceptStableSnapshot = true;
        await h.clock.tick(5000);
        assert.equal(stableCalls, 4);
        assert.ok(consumedSnapshots.every((s) => s === consumedSnapshots[0]));
        assert.equal(h.coordinator.getState().acceptedSignatureCount, 2);
        assert.equal(h.coordinator.getState().hasRetryTimer, false);

        h.emit(createReadyResult({ createdAt: 9999 }));
        await flushMicrotasks(16);
        assert.equal(stableCalls, 4);
    } finally {
        h.coordinator.stop();
    }
}

async function testLatestReviewResultSupersedesPendingRetry() {
    const consumedResults = [];
    const h = await createCoordinatorHarness({
        withClock: true,
        async onStableSnapshot(_s, metadata) {
            if (metadata.reviewResult.tables[0].changes[0].fields[0].after === '将被替换的剧情') return false;
            consumedResults.push(metadata.reviewResult);
            return true;
        },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit(createReadyResult({ livePlot: '将被替换的剧情' }));
        await flushMicrotasks(16);
        assert.equal(h.coordinator.getState().nextRetryDelayMs, 1000);

        h.emit(createReadyResult({ livePlot: '最终剧情', diaryAfter: '最终日记', createdAt: 5000 }));
        await flushMicrotasks(16);
        assert.equal(consumedResults.length, 1);
        assert.equal(consumedResults[0].tables[0].changes[0].fields[0].after, '最终剧情');
        assert.equal(h.coordinator.getState().hasRetryTimer, false);
        assert.equal(h.clock.timers.size, 0);
    } finally {
        h.coordinator.stop();
    }
}

async function testRuntimeBuildsOnlyReviewChangedSources() {
    const [
        { createFullscreenOverlayRuntime },
        { createReviewResultCoordinator },
        { normalizeFullscreenOverlaySettings, SCROLLING_BARRAGE_MODEL_ID, TABLE_POPUP_MODEL_ID },
        { createOverlaySourceRegistry },
        { buildOverlaySourceCatalog },
        { createLiveTableSourceAdapter },
        { createGenericTableSourceAdapter },
    ] = await Promise.all([
        importFresh('modules/fullscreen-overlay/runtime.js'),
        importFresh('modules/fullscreen-overlay/review-result-coordinator.js'),
        importFresh('modules/fullscreen-overlay/settings.js'),
        importFresh('modules/fullscreen-overlay/source-registry.js'),
        importFresh('modules/fullscreen-overlay/source-catalog.js'),
        importFresh('modules/fullscreen-overlay/sources/live-table.js'),
        importFresh('modules/fullscreen-overlay/sources/generic-table.js'),
    ]);

    let snapshot = makeRawSnapshot();
    let reviewCallback = null;
    const replacements = [];
    const appends = [];
    const registry = createOverlaySourceRegistry([createLiveTableSourceAdapter(), createGenericTableSourceAdapter()]);
    let settings = normalizeFullscreenOverlaySettings({
        enabled: true,
        sourceOrder: ['sheet_live', 'sheet_diary'],
        sourceEnabledBySheetKey: { sheet_live: true, sheet_diary: false },
    });

    const noopRenderer = { refreshSettings() {}, pause() {}, resume() {}, clear() {}, dispose() {} };
    const runtime = createFullscreenOverlayRuntime({
        settingKey: 'fullscreenOverlay',
        normalizeSettings: normalizeFullscreenOverlaySettings,
        getSettings: () => ({ fullscreenOverlay: settings }),
        readSnapshot: () => snapshot,
        getSnapshotSignature: (value) => JSON.stringify(value),
        registry,
        buildSourceCatalog: buildOverlaySourceCatalog,
        createLayerRuntime: () => ({ clear() {}, dispose() {}, isMounted: () => true, isDisposed: () => false, getState: () => ({ mounted: true, disposed: false }) }),
        createRendererRegistry: () => new Map([[SCROLLING_BARRAGE_MODEL_ID, noopRenderer], [TABLE_POPUP_MODEL_ID, noopRenderer]]),
        createScheduler: () => ({
            async replace(batches) { replacements.push(batches); return true; },
            async append(batches) { appends.push(batches); return true; },
            clear() {},
            dispose() {},
            getState: () => ({}),
        }),
        createCoordinator: ({ readSnapshot, onStableSnapshot }) => createReviewResultCoordinator({
            subscribeResults(callback) { reviewCallback = callback; return () => { reviewCallback = null; }; },
            readSnapshot,
            onStableSnapshot,
        }),
        logger: { debug() {}, warn() {} },
    });

    runtime.start('review-result-integration');
    await flushMicrotasks(16);
    replacements.length = 0;

    reviewCallback(createReadyResult());
    await flushMicrotasks(16);
    const firstNonEmpty = replacements.find((b) => b.length > 0);
    assert.ok(firstNonEmpty);
    assert.equal(firstNonEmpty.length, 1);
    assert.equal(firstNonEmpty[0].sheetKey, 'sheet_live');
    assert.deepEqual(firstNonEmpty[0].items.map((i) => i.text), ['新剧情', '新推角', '新对线']);

    const nonEmptyCount = replacements.filter((b) => b.length > 0).length;
    const replacementCountBeforeUnsupportedChange = replacements.length;
    snapshot = makeRawSnapshot({ diary: '第二版日记' });
    reviewCallback(createReadyResult({ diaryAfter: '第二版日记', createdAt: 1200 }));
    await flushMicrotasks(16);
    assert.equal(replacements.filter((b) => b.length > 0).length, nonEmptyCount);
    assert.equal(replacements.length, replacementCountBeforeUnsupportedChange);

    settings = normalizeFullscreenOverlaySettings({ ...settings, sourceEnabledBySheetKey: { ...settings.sourceEnabledBySheetKey, sheet_diary: true } });
    runtime.refreshSettings(settings);
    snapshot = makeRawSnapshot({ diary: '第三版日记' });
    reviewCallback(createReadyResult({ diaryAfter: '第三版日记', createdAt: 1300 }));
    await flushMicrotasks(16);
    assert.equal(appends.length, 1);
    assert.deepEqual(appends[0].map((b) => b.sheetKey), ['sheet_diary']);

    snapshot = makeRawSnapshot({ plot: '第二版剧情', diary: '第二版日记' });
    reviewCallback(createReadyResult({ livePlot: '第二版剧情', diaryAfter: '第二版日记', createdAt: 1400 }));
    await flushMicrotasks(16);
    assert.equal(replacements.filter((b) => b.length > 0).length, nonEmptyCount);
    assert.equal(appends.length, 1);

    const replacementCountBeforeEmptyEvents = replacements.length;
    snapshot = makeRawSnapshot({ plot: '', character: '', conflict: '', diary: '第二版日记' });
    reviewCallback(createReadyResult({ livePlot: '', liveCharacter: '', liveConflict: '', diaryAfter: '第二版日记', createdAt: 1600 }));
    await flushMicrotasks(16);
    assert.equal(replacements.length, replacementCountBeforeEmptyEvents);

    const replacementCountBeforeUncheckedChange = replacements.length;
    settings = normalizeFullscreenOverlaySettings({ ...settings, sourceEnabledBySheetKey: { ...settings.sourceEnabledBySheetKey, sheet_live: false, sheet_diary: false } });
    runtime.refreshSettings(settings);
    snapshot = makeRawSnapshot({ plot: '未勾选来源的新剧情', diary: '第二版日记' });
    reviewCallback(createReadyResult({ livePlot: '未勾选来源的新剧情', diaryAfter: '第二版日记', createdAt: 1800 }));
    await flushMicrotasks(16);
    assert.equal(replacements.length, replacementCountBeforeUncheckedChange);

    settings = normalizeFullscreenOverlaySettings({ ...settings, sourceEnabledBySheetKey: { ...settings.sourceEnabledBySheetKey, sheet_live: true } });
    runtime.refreshSettings(settings);
    snapshot = makeRawSnapshot({ plot: '新楼剧情', diary: '第二版日记' });
    reviewCallback(createReadyResult({ sessionKey: 'chat-a:floor-13', livePlot: '新楼剧情', diaryAfter: '第二版日记', createdAt: 2000 }));
    await flushMicrotasks(16);
    assert.equal(replacements.length, replacementCountBeforeUncheckedChange + 1);

    settings = normalizeFullscreenOverlaySettings({ ...settings, sourceEnabledBySheetKey: { ...settings.sourceEnabledBySheetKey, sheet_live: false } });
    runtime.refreshSettings(settings);
    const testResult = await runtime.testSelectedSources(snapshot);
    assert.equal(testResult.reason, 'no-selected-supported-source');
    runtime.stop('review-result-integration-finished');
    assert.equal(reviewCallback, null);
}

function testProductionIndexUsesReviewResultChannel() {
    const source = readSource('modules/fullscreen-overlay/index.js');
    const createCoordinatorStart = source.indexOf('createCoordinator:');
    const createCoordinatorEnd = source.indexOf('\n    logger:', createCoordinatorStart);
    const createCoordinatorWiring = (
        createCoordinatorStart >= 0 && createCoordinatorEnd > createCoordinatorStart
            ? source.slice(createCoordinatorStart, createCoordinatorEnd)
            : ''
    );
    assert.equal(source.includes("from '../phone-core/callbacks.js'"), false);
    assert.equal(source.includes('subscribeTableFillStart'), false);
    assert.equal(/\bsubscribeTableUpdate\s*\(/.test(source), false);
    assert.equal(source.includes('subscribeTableUpdateReviewResults') && source.includes("from '../table-update-review/result-channel.js'"), true);
    assert.equal(source.includes("from './review-result-coordinator.js'"), true);
    assert.equal(/\bcreateTableUpdateCoordinator\b/.test(source) || /from\s+['"].*table-update-coordinator\.js['"]/.test(source), false);
    assert.notEqual(createCoordinatorWiring, '');
    assert.equal(/\breadSnapshot\b/.test(createCoordinatorWiring), false);
    assert.equal(/\bgetSnapshotSignature\b/.test(createCoordinatorWiring), false);
}

async function testChronicleTodayRelationOnlyUpdatesAreSilent() {
    const h = await createCoordinatorHarness({
        async onStableSnapshot(_s, metadata, calls) { calls.push(metadata); return true; },
    });
    try {
        h.coordinator.start();
        await h.coordinator.resumeWithBaseline({});
        h.emit({
            status: 'ready',
            sessionKey: 'chat-a:floor-chronicle',
            chatKey: 'chat-a',
            changedSnapshot: {
                sheet_chronicle: {
                    name: '纪要表',
                    content: [
                        ['row_id', '与今天的关系', '概览'],
                        ['1', '昨天', '旧纪要一'],
                        ['2', '3天前', '旧纪要二'],
                        ['3', '今天', '真实修改'],
                        ['4', '今天', '本楼新增'],
                    ],
                },
            },
            tables: [{
                sheetKey: 'sheet_chronicle',
                tableName: '纪要表',
                changes: [
                    { type: 'update', rowKey: '1', rowId: '1', rowIndex: 0, fields: [{ field: '与今天的关系', before: '前天', after: '昨天' }] },
                    { type: 'update', rowKey: '2', rowId: '2', rowIndex: 1, fields: [{ field: 'today_relation', before: '2天前', after: '3天前' }] },
                    { type: 'update', rowKey: '3', rowId: '3', rowIndex: 2, fields: [{ field: '与今天的关系', before: '昨天', after: '今天' }, { field: '概览', before: '旧内容', after: '真实修改' }] },
                    { type: 'insert', rowKey: '4', rowId: '4', rowIndex: 3, fields: [{ field: '概览', before: '', after: '本楼新增' }] },
                ],
            }],
        });
        await flushMicrotasks(16);
        assert.deepEqual(h.stableCalls[0].changedRowsBySheetKey.sheet_chronicle, { rowIndexes: [2, 3], rowIds: ['3', '4'] });
    } finally {
        h.coordinator.stop();
    }
}

runSuite('fullscreen-overlay-review-result-trigger', [
    ['ready result uses authoritative changedSnapshot and row scope', testReadyResultUsesAuthoritativeChangedSnapshotAndRowScope],
    ['chronicle today-relation-only updates stay silent', testChronicleTodayRelationOnlyUpdatesAreSilent],
    ['ready result requires consumable snapshot for current rows', testReadyResultRequiresConsumableSnapshotForCurrentRows],
    ['initial suspension buffers latest ready result only', testInitialSuspensionBuffersLatestReadyResultOnly],
    ['accepted duplicate does not cancel different pending', testAcceptedDuplicateDoesNotCancelDifferentPending],
    ['empty result resets only its session without snapshot', testEmptyResultResetsOnlyItsSessionWithoutSnapshot],
    ['empty result respects initial and chat suspension modes', testEmptyResultRespectsInitialAndChatSuspensionModes],
    ['chatKey participates in semantic signature', testChatKeyParticipatesInSemanticSignature],
    ['chat suspension caches only expected chat result', testChatSuspensionCachesOnlyExpectedChatResult],
    ['pending semantic duplicate preserves backoff', testPendingSemanticDuplicatePreservesBackoff],
    ['stop/restart keeps processing task ownership isolated', testStopRestartKeepsProcessingTaskOwnershipIsolated],
    ['accepted signatures converge to complete ready result set', testAcceptedSignaturesConvergeToCompleteReadyResultSet],
    ['cumulative ready results emit only new or changed rows', testCumulativeReadyResultsEmitOnlyNewOrChangedRows],
    ['delete without stable rowId fails closed for current row scope', testDeleteWithoutStableRowIdFailsClosedForCurrentRowScope],
    ['accepted change baseline clears on empty, stop, and chat reset', testAcceptedChangeBaselineClearsOnEmptyStopAndChatReset],
    ['review result semantic deduplication', testReviewResultSemanticDeduplication],
    ['snapshot retry and commit after acceptance', testSnapshotRetryAndCommitAfterAcceptance],
    ['latest review result supersedes pending retry', testLatestReviewResultSupersedesPendingRetry],
    ['runtime builds only review changed sources', testRuntimeBuildsOnlyReviewChangedSources],
    ['production index uses review result channel', testProductionIndexUsesReviewResultChannel],
]);
