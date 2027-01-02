const {
    assert,
    importModule,
    importFresh,
    readSource,
    createFakeClock,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');

const FILES = {
    constants: 'modules/table-update-review/constants.js',
    routeRenderer: 'modules/phone-core/route-renderer.js',
    homeViewModel: 'modules/phone-home/view-model.js',
    visibilitySettings: 'modules/settings-app/services/appearance-settings/visibility-settings.js',
    iconSlots: 'modules/settings-app/services/appearance-settings/icon-slots.js',
    reviewIndex: 'modules/table-update-review/index.js',
    templates: 'modules/table-update-review/templates.js',
    interactions: 'modules/table-update-review/interactions.js',
    service: 'modules/table-update-review/service.js',
    floorWindow: 'modules/table-update-review/floor-window.js',
    session: 'modules/table-update-review/session.js',
    contextFingerprint: 'modules/table-update-review/context-fingerprint.js',
    snapshot: 'modules/table-update-review/snapshot.js',
    navigationIntent: 'modules/table-update-review/navigation-intent.js',
    viewerRuntime: 'modules/table-viewer/generic-runtime.js',
};

function appearsBefore(content, a, b) {
    const i = content.indexOf(a);
    const j = content.indexOf(b);
    return i >= 0 && j >= 0 && i < j;
}

async function testRowTargetResolutionAndTemplates() {
    const { normalizeTableSnapshot } = await importModule('modules/table-update-review/snapshot.js');
    const { diffSnapshots } = await importModule('modules/table-update-review/diff-engine.js');
    const { setReviewState, resetReviewState } = await importModule('modules/table-update-review/store.js');
    const { createGenericListProjection } = await importModule('modules/table-viewer/list-page-renderer.js');
    const { resolveReviewIntentTargetRowIndex: jump } = await importModule('modules/table-viewer/review-intent-resolver.js');
    const { selectTableRows } = await importModule('modules/fullscreen-overlay/sources/generic-table.js');
    const { buildTableUpdateReviewContentHtml } = await importModule(FILES.templates);

    const sheetKey = 'sheet_story';
    try {
        for (const name of ['row_id', 'ROW_ID', ' Row_Id ', '行号']) {
            const headers = ['名称', name];
            const snap = (title) => normalizeTableSnapshot({ [sheetKey]: { content: [headers, [title, 'a  b'], ['乙', 'b']] } });
            const diff = diffSnapshots(snap('甲'), snap('改名'));
            setReviewState(diff);
            const rows = [['乙', 'b'], ['改名', 'a  b']];
            const opts = { sheetKey, headers, rows, state: { onlyShowReviewUpdates: true } };
            const { updatedRowIds: rowIds, updatedRowIndexes: rowIndexes, changes } = diff.tables[0];
            assert.deepEqual(rowIds, ['a  b'], name);
            assert.deepEqual(createGenericListProjection(opts).read().filteredRows.map((r) => r.rowIndex), [1], name);
            assert.equal(jump(changes[0], opts).rowIndex, 1);
            assert.deepEqual(selectTableRows({ headers, rows, rowSelection: { rowIds, rowIndexes } }, { strictRowId: true }).map((r) => r.rowIndex), [1], name);
            resetReviewState();
        }
    } finally {
        resetReviewState();
    }

    const opts = { headers: ['行号', 'row_id'], rows: [['a', 'b'], ['b', 'a']] };
    assert.deepEqual(jump({ rowId: 'a', rowIndex: 0 }, opts), { found: true, rowIndex: 1, matchedBy: 'rowId' });
    assert.deepEqual(jump({ rowIndex: 0 }, opts), { found: true, rowIndex: 0, matchedBy: 'rowIndex' });
    assert.equal(jump({ rowId: 'gone', rowIndex: 0 }, opts).found, false);
    assert.equal(jump({ changeType: 'delete', rowIndex: 0 }, opts).found, false);

    const interactive = buildTableUpdateReviewContentHtml({ tables: [{ tableName: '纪要', changes: [{ type: 'update' }] }] });
    assert.ok(interactive.includes('<details') && interactive.includes('<summary') && interactive.includes('data-action="open-review-change"'));
    const readonly = buildTableUpdateReviewContentHtml({ tables: [{ tableName: '纪要', changes: [{ type: 'update' }] }] }, { readOnly: true });
    assert.match(readonly, /<details class="tur-table-card"/);
    assert.match(readonly, /<summary class="tur-table-summary tur-table-header"/);
    assert.doesNotMatch(readonly, /<details\b[^>]*\bopen\b/);
    assert.match(readonly, /<article class="tur-change-item is-update"/);
    assert.doesNotMatch(readonly, /<button\b/);
    assert.ok(!readonly.includes('data-action="open-review-change"') && readonly.includes('纪要'));
}

function testReviewWiringAndSourceContracts() {
    const src = Object.fromEntries(Object.entries(FILES).map(([k, p]) => [k, readSource(p)]));

    const required = [
        [src.constants, "TABLE_UPDATE_REVIEW_APP_ID = 'table-update-review'"],
        [src.constants, "TABLE_UPDATE_REVIEW_ROUTE = 'table-update-review'"],
        [src.constants, "TABLE_UPDATE_REVIEW_APP_NAME = '审核'"],
        [src.constants, "TABLE_UPDATE_REVIEW_APP_ICON_TEXT = '审'"],
        [src.routeRenderer, "await import('../table-update-review/index.js')"],
        [src.routeRenderer, 'renderTableUpdateReview(page, { renderToken });'],
        [src.homeViewModel, "from '../table-update-review/constants.js'"],
        [src.homeViewModel, 'if (!hiddenTableApps[TABLE_UPDATE_REVIEW_APP_ID])'],
        [src.homeViewModel, 'phoneSettings?.appIcons?.[TABLE_UPDATE_REVIEW_APP_ID]'],
        [src.homeViewModel, 'isSystemApp: true'],
        [src.homeViewModel, 'route: TABLE_UPDATE_REVIEW_ROUTE'],
        [src.visibilitySettings, 'collectAppearanceIconSlots(getTableData())'],
        [src.iconSlots, "{ key: TABLE_UPDATE_REVIEW_APP_ID, name: TABLE_UPDATE_REVIEW_APP_NAME, type: 'system' }"],
        [src.reviewIndex, 'export function renderTableUpdateReview(container, options = {})'],
        [src.reviewIndex, 'startTableUpdateReviewService();'],
        [src.reviewIndex, 'subscribeReviewState((state) => renderContent(state))'],
        [src.reviewIndex, 'bindTableUpdateReviewInteractions(container, { isActive })'],
        [src.reviewIndex, 'observePageDisconnectionAfterMount(container, runtime, dispose)'],
        [src.templates, 'export function buildTableUpdateReviewContentHtml('],
        [src.templates, 'export function buildTableUpdateReviewPageHtml('],
        [src.templates, '<article class="tur-change-item is-delete"'],
        [src.templates, 'function isReviewIdentityField'],
        [src.templates, 'const displayFields = getVisibleReviewFields(fields);'],
        [src.templates, "function buildFieldSummaryHtml(fields = [], changeType = 'update')"],
        [src.templates, 'tur-field-block is-insert is-single-value'],
        [src.templates, 'tur-field-block is-delete is-single-value'],
        [src.templates, '<span class="tur-field-arrow">→</span>'],
        [src.templates, 'function formatAiReplyFloorText'],
        [src.templates, 'Math.floor(realFloorId / 2) + 1'],
        [src.templates, 'data-row-id="${escapeHtmlAttr(change.rowId || \'\')}"'],
        [src.interactions, "action === 'nav-back'"],
        [src.interactions, 'export function executeTableUpdateReviewNavigation(payload = {}, deps = {})'],
        [src.interactions, "changeType === 'delete'"],
        [src.interactions, "reason: 'missing_sheet_key'"],
        [src.interactions, 'navigate(target.route, { reviewNavigationAttemptId: attemptId });'],
        [src.service, 'deps.subscribeTableUpdate(handleTableUpdate)'],
        [src.service, 'onGenerationStarted'],
        [src.service, 'onMessageReceived'],
        [src.service, 'onCharacterMessageRendered'],
        [src.service, 'onMessageSent'],
        [src.service, 'onChatChanged'],
        [src.service, 'createTableUpdateReviewSession'],
        [src.service, "createRuntimeScope('table-update-review-service')"],
        [src.service, 'export function stopTableUpdateReviewService()'],
        [src.floorWindow, "onMessageSent(() => closeReceivingWindow('message-sent'))"],
        [src.floorWindow, "onChatChanged(() => resetWindow('chat-changed'))"],
        [src.session, 'export function createTableUpdateReviewSession('],
        [src.session, 'beginPreSnapshot'],
        [src.session, 'openAiFloor'],
        [src.session, 'applyTableUpdate'],
        [src.contextFingerprint, 'buildTableSchemaSignature'],
        [src.contextFingerprint, 'schemaSignature'],
        [src.snapshot, 'const REVIEW_IDENTITY_HEADERS'],
        [src.snapshot, 'function isReviewIdentityHeader(header)'],
        [src.navigationIntent, 'export function createTableReviewNavigationAttemptId()'],
        [src.navigationIntent, 'export function discardPendingTableReviewNavigationIntent(sheetKey, attemptId)'],
        [src.navigationIntent, 'export function consumePendingTableReviewNavigationIntent(sheetKey, attemptId)'],
        [src.viewerRuntime, 'resolveReviewIntentTargetRowIndex'],
        [src.viewerRuntime, 'state.enterDetailMode(rowIndex)'],
        [src.viewerRuntime, 'let enteredReviewDetail = false;'],
    ];
    for (const [text, snippet] of required) {
        assert.ok(text.includes(snippet), `缺少审核契约片段: ${snippet}`);
    }
    for (const cls of ['tur-page', 'tur-nav', 'tur-content', 'tur-summary', 'tur-table-list', 'tur-table-card', 'tur-change-item', 'tur-change-main', 'tur-empty', 'tur-field-name', 'tur-field-before', 'tur-field-after', 'is-single-value']) {
        assert.ok(src.templates.includes(cls), `审核页模板缺少结构类 ${cls}`);
    }
    assert.ok(appearsBefore(src.routeRenderer, "route === 'table-update-review'", "route.startsWith('app:')"));
    assert.ok(appearsBefore(src.interactions, 'const intentAccepted = setIntent({', 'navigate(target.route, { reviewNavigationAttemptId: attemptId });'));
    assert.ok(appearsBefore(src.snapshot, 'if ((titleMetadata.identityMatches[index] ??= isReviewIdentityHeader(headers[index]))) continue;', 'return t("未命名");'));
    assert.ok(src.service.includes('diffSnapshots(sessionState.baselineSnapshot, sessionState.latestSnapshot') || src.session.includes('diffSnapshots(sessionState.baselineSnapshot, sessionState.latestSnapshot'));

    const forbidden = [
        [src.constants, 'TABLE_GENERIC_ROUTE_PREFIX'],
        [src.constants, 'TABLE_UPDATE_REVIEW_MAX_VISIBLE_FIELDS'],
        [src.templates, 'tur-refresh-btn'],
        [src.templates, 'data-action="refresh-review"'],
        [src.templates, 'tur-field-more'],
        [src.templates, 'ID ${change.rowId}'],
        [src.interactions, "action === 'refresh-review'"],
        [src.interactions, 'TABLE_GENERIC_ROUTE_PREFIX'],
        [src.interactions, 'navigate(target.route);'],
        [src.service, 'registerTableUpdateListener'],
        [src.service, 'baselineSnapshot = nextSnapshot'],
        [src.floorWindow, "markBoundary('user-boundary')"],
        [src.contextFingerprint, '.cells'],
        [src.viewerRuntime, "state.set('onlyShowReviewUpdates', true);"],
    ];
    for (const [text, snippet] of forbidden) {
        assert.ok(!text.includes(snippet), `不应存在已禁止片段: ${snippet}`);
    }
}

async function testBackgroundLifecycleOwnership() {
    const mod = await importFresh('modules/phone-core/background-services.js', 'review-bg');
    const clock = createFakeClock(0);
    const calls = [];
    const subscribers = new Set();

    try {
        mod.__test__setPhoneBackgroundServiceDeps({
            startChronicle: () => true,
            stopChronicle: () => true,
            startSmallCalendar: () => true,
            stopSmallCalendar: () => true,
            startTableContentReplacement: () => true,
            stopTableContentReplacement: () => true,
            startFullscreenOverlay: () => true,
            stopFullscreenOverlay: () => true,
            suspendFullscreenOverlayForChatChange: () => true,
            resumeFullscreenOverlayAfterChatChange: () => true,
            startTableUpdateReview: () => { calls.push('review.start'); return true; },
            stopTableUpdateReview: () => { calls.push('review.stop'); return true; },
            subscribeTableUpdate(cb) { subscribers.add(cb); return () => subscribers.delete(cb); },
            setTimeout: clock.setTimeout,
            clearTimeout: clock.clearTimeout,
            logger: { debug() {}, warn() {} },
        });

        assert.equal(mod.startPhoneBackgroundServices('enabled'), true);
        assert.equal(calls.filter((c) => c === 'review.start').length, 1);

        assert.equal(mod.handlePhoneBackgroundChatChanged('chat-next'), true);
        assert.equal(calls.includes('review.stop'), false, '聊天切换屏障不得停止审核服务');

        for (const cb of [...subscribers]) cb();
        for (const cb of [...subscribers]) cb();
        await clock.advanceAsync(250);
        assert.equal(calls.filter((c) => c === 'review.start').length, 1);

        mod.stopPhoneBackgroundServices('disabled');
        assert.equal(calls.filter((c) => c === 'review.stop').length, 1);
    } finally {
        mod.__test__resetPhoneBackgroundServices();
    }

    const bgSrc = readSource('modules/phone-core/background-services.js');
    const phoneLifecycle = readSource('modules/phone-core/lifecycle.js');
    const rootIndex = readSource('index.js');
    assert.match(bgSrc, /from '\.\.\/table-update-review\/service\.js'/u);
    assert.doesNotMatch(phoneLifecycle, /startTableUpdateReviewService|stopTableUpdateReviewService/u);
    assert.match(rootIndex, /startPhoneBackgroundServices\('initialize-enabled'\)/u);
    assert.match(rootIndex, /stopPhoneBackgroundServices\('extension-destroy'\)/u);
}

function createFakeCallbackApi(name) {
    const callbacks = new Set();
    const registerCalls = [];
    const unregisterCalls = [];
    return {
        name,
        registerCalls,
        unregisterCalls,
        registerTableUpdateCallback(cb) { registerCalls.push(cb); callbacks.add(cb); },
        unregisterTableUpdateCallback(cb) { unregisterCalls.push(cb); callbacks.delete(cb); },
        emit(payload) { [...callbacks].forEach((cb) => cb(payload)); },
    };
}

async function withFreshBroker(tag, initialApi, fn) {
    const fakeWindow = { AutoCardUpdaterAPI: initialApi };
    fakeWindow.parent = fakeWindow;
    return withGlobals({ window: fakeWindow }, async () => {
        const stateMod = await importModule('modules/phone-core/state.js');
        stateMod.resetPhoneCoreState();
        const broker = await importFresh('modules/phone-core/callbacks.js', `broker-${tag}`);
        return fn({ broker, fakeWindow });
    });
}

async function testTableUpdateCallbackBroker() {
    // 1. Both update + fill-start signals follow owner rebind & mask late signals from non-unregistrable old API
    const a1 = createFakeCallbackApi('A');
    const b1 = createFakeCallbackApi('B');
    delete a1.unregisterTableUpdateCallback;
    a1.registerTableFillStartCallback = b1.registerTableFillStartCallback = function (fn) { this.fill = fn; };
    await withFreshBroker('two-signals', a1, ({ broker, fakeWindow }) => {
        const events = [];
        const offUpdate = broker.subscribeTableUpdate((v) => events.push(v));
        const offFill = broker.subscribeTableFillStart(() => events.push('fill'));
        fakeWindow.AutoCardUpdaterAPI = b1;
        assert.equal(broker.ensureTableUpdateListenerCurrent(), true);
        assert.equal(typeof b1.fill, 'function');
        a1.emit('stale');
        a1.fill();
        b1.fill();
        b1.emit('fresh');
        assert.deepEqual(events, ['fill', 'fresh']);

        const origFill = a1.fill;
        fakeWindow.AutoCardUpdaterAPI = a1;
        const another = broker.subscribeTableUpdate(() => {});
        a1.fill();
        assert.equal(events.at(-1), 'fill');
        assert.equal(a1.fill, origFill);
        assert.equal(a1.registerCalls.length, 1);
        another();

        fakeWindow.AutoCardUpdaterAPI = b1;
        broker.ensureTableUpdateListenerCurrent();
        let removed;
        b1.unregisterTableFillStartCallback = (fn) => { removed = fn; };
        broker.unregisterTableFillStartListener();
        assert.equal(removed, undefined);
        offFill();
        offUpdate();
        fakeWindow.AutoCardUpdaterAPI = a1;
        broker.unregisterTableFillStartListener();
        broker.unregisterTableUpdateListener();
        assert.equal(removed, b1.fill);
        assert.deepEqual(b1.unregisterCalls, b1.registerCalls);
    });

    // 2. API owner rebind on new subscribe & explicit ensure (with/without old unregister, empty no-op)
    const apiA = createFakeCallbackApi('A');
    const apiB = createFakeCallbackApi('B');
    await withFreshBroker('owner-rebind', apiA, ({ broker, fakeWindow }) => {
        const r1 = [];
        const r2 = [];
        const off1 = broker.subscribeTableUpdate((p) => r1.push(p));
        fakeWindow.AutoCardUpdaterAPI = apiB;
        const off2 = broker.subscribeTableUpdate((p) => r2.push(p));
        assert.deepEqual(apiA.unregisterCalls, apiA.registerCalls);
        assert.equal(apiB.registerCalls.length, 1);
        apiA.emit({ owner: 'A' });
        apiB.emit({ owner: 'B' });
        assert.deepEqual(r1, [{ owner: 'B' }]);
        assert.deepEqual(r2, [{ owner: 'B' }]);
        off2();
        off1();
        assert.equal(apiB.unregisterCalls.length, 0);
        broker.unregisterTableUpdateListener();
        assert.deepEqual(apiB.unregisterCalls, apiB.registerCalls);
    });

    const eA = createFakeCallbackApi('ensureA');
    const eB = createFakeCallbackApi('ensureB');
    await withFreshBroker('ensure-rebind', eA, ({ broker, fakeWindow }) => {
        const got = [];
        const off = broker.subscribeTableUpdate((p) => got.push(p));
        fakeWindow.AutoCardUpdaterAPI = eB;
        assert.equal(broker.ensureTableUpdateListenerCurrent(), true);
        assert.deepEqual(eA.unregisterCalls, eA.registerCalls);
        eA.emit('old');
        eB.emit('new');
        assert.deepEqual(got, ['new']);
        assert.equal(broker.ensureTableUpdateListenerCurrent(), true);
        assert.equal(eB.registerCalls.length, 1);
        off();
        broker.unregisterTableUpdateListener();
        assert.deepEqual(eB.unregisterCalls, eB.registerCalls);
    });

    const emptyApi = createFakeCallbackApi('empty');
    await withFreshBroker('ensure-empty', emptyApi, ({ broker }) => {
        assert.equal(broker.ensureTableUpdateListenerCurrent(), false);
        assert.equal(emptyApi.registerCalls.length, 0);
        assert.equal(emptyApi.unregisterCalls.length, 0);
    });

    const noUnregA = createFakeCallbackApi('noUnregA');
    const noUnregB = createFakeCallbackApi('noUnregB');
    delete noUnregA.unregisterTableUpdateCallback;
    await withFreshBroker('ensure-best-effort', noUnregA, ({ broker, fakeWindow }) => {
        const got = [];
        const off = broker.subscribeTableUpdate((p) => got.push(p));
        fakeWindow.AutoCardUpdaterAPI = noUnregB;
        assert.equal(broker.ensureTableUpdateListenerCurrent(), true);
        noUnregB.emit('ok');
        assert.deepEqual(got, ['ok']);
        off();
        broker.unregisterTableUpdateListener();
        assert.deepEqual(noUnregB.unregisterCalls, noUnregB.registerCalls);
    });

    // 3. Single disposer isolation, legacy listener isolation, owner-based unregister, error isolation
    const isoApi = createFakeCallbackApi('iso');
    await withFreshBroker('disposer-iso', isoApi, ({ broker }) => {
        const counts = { review: 0, overlay: 0, legacy: 0 };
        const offR = broker.subscribeTableUpdate(() => { counts.review += 1; });
        const offO = broker.subscribeTableUpdate(() => { counts.overlay += 1; });
        assert.equal(broker.registerTableUpdateListener(() => { counts.legacy += 1; }), true);
        isoApi.emit(1);
        broker.unregisterTableUpdateListener();
        assert.equal(isoApi.unregisterCalls.length, 0);
        isoApi.emit(2);
        assert.deepEqual(counts, { review: 2, overlay: 2, legacy: 1 });
        offR();
        assert.equal(isoApi.unregisterCalls.length, 0);
        offO();
        assert.equal(isoApi.unregisterCalls.length, 0);
        broker.unregisterTableUpdateListener();
        assert.equal(isoApi.unregisterCalls.length, 1);
    });

    const ownA = createFakeCallbackApi('ownA');
    const ownB = createFakeCallbackApi('ownB');
    await withFreshBroker('owner-unreg', ownA, ({ broker, fakeWindow }) => {
        assert.equal(broker.registerTableUpdateListener(() => {}), true);
        fakeWindow.AutoCardUpdaterAPI = ownB;
        broker.unregisterTableUpdateListener();
        assert.deepEqual(ownA.unregisterCalls, ownA.registerCalls);
        assert.equal(ownB.unregisterCalls.length, 0);
    });

    const errApi = createFakeCallbackApi('err');
    await withFreshBroker('sub-error', errApi, ({ broker }) => {
        let healthy = 0;
        const offBad = broker.subscribeTableUpdate(() => { throw new Error('subscriber boom'); });
        const offGood = broker.subscribeTableUpdate(() => { healthy += 1; });
        assert.doesNotThrow(() => errApi.emit(1));
        assert.equal(healthy, 1);
        offBad();
        offGood();
    });
}

runSuite('table-update-review-contract', [
    ['row target resolution & interactive/readonly templates', testRowTargetResolutionAndTemplates],
    ['review wiring, interactions, session & intent source contracts', testReviewWiringAndSourceContracts],
    ['background lifecycle ownership & chat-change retention', testBackgroundLifecycleOwnership],
    ['table-update callback broker owner rebind & isolation', testTableUpdateCallbackBroker],
]);
