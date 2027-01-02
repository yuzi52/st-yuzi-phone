const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

function createDetailState(overrides = {}) {
    return {
        mode: 'detail',
        rowIndex: 0,
        editMode: true,
        saving: false,
        cellLockManageMode: false,
        draftValues: { 0: '新值' },
        pendingExternalTableUpdate: { reason: 'dirty_detail_draft' },
        set(key, value) { this[key] = value; },
        setSaving(value) { this.saving = !!value; },
        setEditMode(enabled) {
            this.editMode = !!enabled;
            if (!enabled) {
                this.draftValues = {};
                this.pendingExternalTableUpdate = null;
            }
        },
        setCellLockManageMode(enabled) {
            this.cellLockManageMode = !!enabled;
            if (enabled) {
                this.editMode = false;
                this.draftValues = {};
                this.pendingExternalTableUpdate = null;
            }
        },
        syncLockState(lockState) { this.lockState = lockState; },
        clearPendingExternalTableUpdate() { this.pendingExternalTableUpdate = null; },
        returnToListMode() {
            this.mode = 'list';
            this.rowIndex = -1;
            this.editMode = false;
            this.cellLockManageMode = false;
            this.draftValues = {};
            this.pendingExternalTableUpdate = null;
        },
        ...overrides,
    };
}

function makeClickTarget(doc, spec) {
    const el = doc.createElement('button');
    if (typeof spec === 'string') {
        if (spec.startsWith('#')) el.id = spec.slice(1);
        else if (spec.startsWith('.')) el.className = spec.slice(1);
        else {
            const match = spec.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            if (match) el.setAttribute(match[1], match[2] ?? '');
        }
    } else if (spec && typeof spec === 'object') {
        for (const [k, v] of Object.entries(spec)) el.setAttribute(k, v);
    }
    return el;
}

async function setupControllerHarness(options = {}) {
    const env = installFakeDom();
    const { bindGenericDetailEditController } = await importModule('modules/table-viewer/detail-edit-controller.js');
    const container = env.document.createElement('div');
    env.document.body.appendChild(container);
    const state = options.state || createDetailState();
    const rows = options.rows || [['行0'], ['行1']];
    const events = [];
    const toasts = [];
    let disposed = false;

    const runtime = {
        isDisposed: () => disposed,
        setSuppressExternalTableUpdate(flag) { events.push(['suppress', !!flag]); },
    };

    bindGenericDetailEditController({
        container,
        state,
        rowLocked: false,
        rowIndexForLock: state.rowIndex,
        sheetKey: options.sheetKey || 'sheet_detail_test',
        rawHeaders: ['名称'],
        rows,
        ddlFieldMetadata: null,
        shouldHideLeadingPlaceholder: false,
        shouldSkipColumn: () => false,
        toLockColIndex: (v) => v,
        render: () => events.push(`render:${state.rowIndex}`),
        restoreListScroll: () => events.push('restore-list'),
        captureDetailScroll: () => events.push(`capture-detail:${state.rowIndex}`),
        restoreDetailScroll: () => events.push(`restore-detail:${state.rowIndex}`),
        renderKeepScroll: () => events.push('render-keep-scroll'),
        getTableLockState: () => ({ rows: [], cells: {} }),
        isTableRowLocked: () => false,
        toggleTableCellLock: () => ({ ok: true, locked: false }),
        isTableCellLocked: () => false,
        getLiveTableName: options.getLiveTableName ?? (() => '测试表'),
        updateTableRow: Object.hasOwn(options, 'updateTableRow')
            ? options.updateTableRow
            : async (tableName, dataRowIndex, updateData) => {
                events.push(['updateTableRow', tableName, dataRowIndex, { ...updateData }]);
                return { ok: true };
            },
        buildMutationDiagnostics: () => ({}),
        syncRowsFromSheet: options.syncRowsFromSheet ?? (() => {
            events.push('syncRowsFromSheet');
            return true;
        }),
        showInlineToast: (_c, message, warning) => {
            events.push(['toast', message, !!warning]);
            toasts.push({ message, warning: !!warning });
        },
        runtime,
    });

    async function click(spec) {
        const target = makeClickTarget(env.document, spec);
        container.appendChild(target);
        const listener = container._listeners.get('click')?.[0]?.listener;
        assert.equal(typeof listener, 'function');
        await listener({ target, preventDefault() {}, stopPropagation() {} });
    }

    return { env, container, state, rows, events, toasts, click, dispose: () => { disposed = true; } };
}

function testSaveRowSourceGuardrails() {
    const source = readSource('modules/table-viewer/detail-edit-controller.js');
    assert.ok(!source.includes('function cloneTableDataForSave'), '详情保存禁止恢复整库保存快照 helper');
    assert.ok(!source.includes('saveTableData'), '详情保存禁止调用整库保存入口');
    assert.ok(!source.includes('getTableData'), '详情保存不应直接读取整库快照');

    const saveBody = extractFunctionBody(source, 'handleSaveRow', /async\s+function\s+handleSaveRow\s*\([^)]*\)\s*{/);
    assert.ok(!saveBody.includes('rows[state.rowIndex]'), '禁止用可变 state.rowIndex 回写本地 rows');
    assert.ok(!/updateTableRow\([^,]+,\s*state\.rowIndex/.test(saveBody), '禁止用可变 state.rowIndex 定位数据库行');
    assert.ok(!/rows\[\s*\w+\s*\]\[\s*\w+\s*\]\s*=/.test(saveBody), '保存后禁止直接 patch 本地 rows，必须从 sheet 对账');
}

async function testSaveRowLifecycleReconcileAndErrors() {
    // 1. Captured rowIndex, suppress ordering, reconcile via syncRowsFromSheet
    const pending = createDeferred();
    const s1 = await setupControllerHarness({
        state: createDetailState({ rowIndex: 1 }),
        updateTableRow: async (tableName, dataRowIndex, updateData) => {
            s1.events.push(['updateTableRow', tableName, dataRowIndex, { ...updateData }]);
            return pending.promise;
        },
        syncRowsFromSheet: () => {
            s1.events.push('syncRowsFromSheet');
            s1.rows[1] = ['已对账值'];
            return true;
        },
    });
    try {
        const clickPromise = s1.click('#phone-save-row');
        await Promise.resolve();
        assert.equal(s1.state.saving, true);
        s1.state.rowIndex = 0; // simulate external rowIndex change during await
        pending.resolve({ ok: true });
        await clickPromise;

        assert.deepEqual(
            s1.events.find((e) => Array.isArray(e) && e[0] === 'updateTableRow'),
            ['updateTableRow', '测试表', 2, { 名称: '新值' }],
        );
        const onIdx = s1.events.findIndex((e) => Array.isArray(e) && e[0] === 'suppress' && e[1] === true);
        const updIdx = s1.events.findIndex((e) => Array.isArray(e) && e[0] === 'updateTableRow');
        const offIdx = s1.events.findIndex((e) => Array.isArray(e) && e[0] === 'suppress' && e[1] === false);
        assert.ok(onIdx >= 0 && onIdx < updIdx && updIdx < offIdx);
        assert.equal(s1.state.editMode, false);
        assert.equal(s1.state.saving, false);
        assert.equal(s1.state.pendingExternalTableUpdate, null);
        assert.deepEqual(s1.rows[1], ['已对账值']);
        assert.ok(s1.toasts.some((t) => t.message === '保存成功' && !t.warning));
    } finally {
        s1.env.restore();
    }

    // 2. Sync failure & missing row return to list
    const missing = await setupControllerHarness({
        state: createDetailState({ rowIndex: 1 }),
        syncRowsFromSheet: () => { missing.rows.length = 1; return true; },
    });
    try {
        await missing.click('#phone-save-row');
        assert.equal(missing.state.mode, 'list');
        assert.ok(missing.toasts.some((t) => t.message === '保存成功，但当前行已不存在，已返回列表' && t.warning));
    } finally {
        missing.env.restore();
    }

    const syncFail = await setupControllerHarness({
        state: createDetailState({ rowIndex: 1 }),
        syncRowsFromSheet: () => false,
    });
    try {
        await syncFail.click('#phone-save-row');
        assert.equal(syncFail.state.mode, 'list');
        assert.ok(syncFail.toasts.some((t) => t.message === '保存成功，但刷新数据失败，已返回列表' && t.warning));
    } finally {
        syncFail.env.restore();
    }

    // 3. Structured failure & thrown exception restore saving & suppress
    for (const [updateTableRow, expectedEditMode, expectedSubstr] of [
        [async () => ({ ok: false, message: '权限拒绝' }), true, '权限拒绝'],
        [async () => { throw new Error('网络中断'); }, true, '网络中断'],
    ]) {
        const s = await setupControllerHarness({ state: createDetailState({ rowIndex: 1 }), updateTableRow });
        try {
            await s.click('#phone-save-row');
            assert.equal(s.state.editMode, expectedEditMode);
            assert.equal(s.state.saving, false);
            assert.deepEqual(s.events.filter((e) => Array.isArray(e) && e[0] === 'suppress'), [['suppress', true], ['suppress', false]]);
            assert.ok(s.toasts.some((t) => t.message.includes(expectedSubstr)));
        } finally {
            s.env.restore();
        }
    }

    // 4. Preflight validations
    for (const [opts, expectedMsg] of [
        [{ state: createDetailState({ rowIndex: -1 }) }, '保存失败：行索引无效'],
        [{ state: createDetailState({ rowIndex: 1 }), getLiveTableName: () => '   ' }, '保存失败：缺少表格名称'],
        [{ state: createDetailState({ rowIndex: 1 }), updateTableRow: null }, '保存失败：数据库行级更新接口不可用'],
    ]) {
        const s = await setupControllerHarness(opts);
        try {
            await s.click('#phone-save-row');
            assert.ok(s.toasts.some((t) => t.message === expectedMsg));
        } finally {
            s.env.restore();
        }
    }
}

async function testExternalConsistencyBehavior() {
    // 1. State module pendingExternalTableUpdate lifecycle + generic runtime dirty draft defer & missing row
    const env = installFakeDom();
    env.window.setTimeout = () => 1;
    env.window.clearTimeout = () => {};
    try {
        const { createTableViewerState } = await importModule('modules/table-viewer/state.js');
        const st = createTableViewerState('sheet_ext_state');
        assert.equal(st.pendingExternalTableUpdate, null);
        st.enterDetailMode(0);
        st.setEditMode(true);
        st.setPendingExternalTableUpdate({ reason: 'dirty_detail_draft' });
        assert.deepEqual(st.pendingExternalTableUpdate, { reason: 'dirty_detail_draft' });
        st.setEditMode(false);
        assert.equal(st.pendingExternalTableUpdate, null, '退出 editMode 必须清理 pendingExternalTableUpdate');
        st.setEditMode(true);
        st.setPendingExternalTableUpdate({ reason: 'dirty_detail_draft' });
        st.setCellLockManageMode(true);
        assert.equal(st.pendingExternalTableUpdate, null, '进入字段锁管理必须清理 pendingExternalTableUpdate');
        st.setPendingExternalTableUpdate({ reason: 'x' });
        st.clearPendingExternalTableUpdate();
        assert.equal(st.pendingExternalTableUpdate, null);

        const { createGenericTableViewerRuntime } = await importModule('modules/table-viewer/generic-runtime.js');
        const { renderGenericDetailPage } = await importModule('modules/table-viewer/detail-page-renderer.js');
        let sheetRows = [['old']];
        env.window.AutoCardUpdaterAPI = {
            exportTableAsJson: () => ({ sheet_dirty: { name: 'DirtyTable', content: [['name'], ...sheetRows] } }),
            getTableLockState: () => ({ rows: [], cols: [], cells: [] }),
        };
        const container = env.document.createElement('div');
        env.document.body.appendChild(container);
        let detailRenders = 0;
        const rows = [['old']];
        const runtime = createGenericTableViewerRuntime(container, {
            sheetKey: 'sheet_dirty',
            tableName: 'DirtyTable',
            headers: ['name'],
            rawHeaders: ['name'],
            rows,
        }, {
            renderListPage: () => {},
            renderDetailPage: () => { detailRenders += 1; },
        });
        runtime.start();
        runtime.state.enterDetailMode(0);
        runtime.state.setEditMode(true);
        runtime.state.draftValues = { 0: 'unsaved' };
        sheetRows = [['external_fresh']];
        runtime.handleTableUpdate({ source: 'external' });
        assert.ok(runtime.state.pendingExternalTableUpdate, '脏草稿期间外部更新必须挂起');
        assert.deepEqual(rows, [['old']], '脏草稿期间不得覆盖本地 rows');
        assert.equal(detailRenders, 0);

        // Clean edit mode applies external update and clears pending
        runtime.state.draftValues = {};
        runtime.handleTableUpdate({ source: 'external' });
        assert.equal(runtime.state.pendingExternalTableUpdate, null);
        assert.deepEqual(rows, [['external_fresh']]);
        assert.equal(detailRenders, 1);

        // Missing row in detail-page-renderer returns to list and shows toast
        const missContainer = env.document.createElement('div');
        env.document.body.appendChild(missContainer);
        const missState = createDetailState({ rowIndex: 5, editMode: false });
        let fallbackRenders = 0;
        renderGenericDetailPage({
            container: missContainer,
            state: missState,
            sheetKey: 'sheet_dirty',
            headers: ['name'],
            rawHeaders: ['name'],
            rows: [['only']],
            render: () => { fallbackRenders += 1; },
            getTableLockState: () => ({ rows: [], cols: [], cells: [] }),
        });
        assert.equal(missState.mode, 'list');
        assert.equal(fallbackRenders, 1);
    } finally {
        env.restore();
    }

    // 3. Leaving edit mode / entering cell-lock mode consumes pending update (sync ok, deleted row, sync fail)
    const consumeOk = await setupControllerHarness({
        rows: [['old']],
        syncRowsFromSheet: () => { consumeOk.rows.splice(0, consumeOk.rows.length, ['fresh']); return true; },
    });
    try {
        await consumeOk.click('#phone-toggle-edit-mode');
        assert.equal(consumeOk.state.editMode, false);
        assert.equal(consumeOk.state.pendingExternalTableUpdate, null);
        assert.deepEqual(consumeOk.rows, [['fresh']]);
        assert.ok(consumeOk.toasts.some((t) => t.message === '已同步外部表更新'));
    } finally {
        consumeOk.env.restore();
    }

    const consumeDeleted = await setupControllerHarness({
        rows: [['old']],
        syncRowsFromSheet: () => { consumeDeleted.rows.length = 0; return true; },
    });
    try {
        await consumeDeleted.click('#phone-cell-lock-mode-btn');
        assert.equal(consumeDeleted.state.mode, 'list');
        assert.ok(consumeDeleted.toasts.some((t) => t.message === '外部表更新后当前行已不存在，已返回列表' && t.warning));
    } finally {
        consumeDeleted.env.restore();
    }

    const consumeFail = await setupControllerHarness({
        rows: [['old']],
        syncRowsFromSheet: () => false,
    });
    try {
        await consumeFail.click('#phone-toggle-edit-mode');
        assert.equal(consumeFail.state.mode, 'list');
        assert.ok(consumeFail.toasts.some((t) => t.message === '外部表更新同步失败，已返回列表' && t.warning));
    } finally {
        consumeFail.env.restore();
    }
}

async function testSiblingNavigationAndScrollPreserver() {
    const cleanState = (extra = {}) => createDetailState({
        cellLockManageMode: true,
        draftValues: {},
        pendingExternalTableUpdate: null,
        ...extra,
    });
    const threeRows = () => [['row-0'], ['row-1'], ['row-2']];

    // 1. Sibling pager captures -> renders -> restores detail scroll and exits edit/lock modes
    const nav = await setupControllerHarness({ state: cleanState(), rows: threeRows() });
    try {
        await nav.click({ 'data-pager': '1', 'data-target-row-index': '2' });
        assert.equal(nav.state.rowIndex, 2);
        assert.equal(nav.state.editMode, false);
        assert.equal(nav.state.cellLockManageMode, false);
        assert.deepEqual(nav.events, ['capture-detail:0', 'render:2', 'restore-detail:2']);
    } finally {
        nav.env.restore();
    }

    // 2. Detail back restores list scroll only; generic .phone-nav-back does not trigger detail back
    const back = await setupControllerHarness({ state: cleanState(), rows: threeRows() });
    try {
        await back.click('.phone-nav-back');
        assert.equal(back.state.mode, 'detail');
        assert.deepEqual(back.events, []);
        await back.click('[data-action="detail-back"]');
        assert.equal(back.state.mode, 'list');
        assert.equal(back.state.rowIndex, -1);
        assert.deepEqual(back.events, ['render:-1', 'restore-list']);
    } finally {
        back.env.restore();
    }

    // 3. Invalid target, saving state, and single-row table all skip sibling navigation
    for (const [opts, target] of [
        [{ state: cleanState(), rows: threeRows() }, { 'data-pager': '1', 'data-target-row-index': '99' }],
        [{ state: cleanState({ saving: true }), rows: threeRows() }, { 'data-pager': '1', 'data-target-row-index': '1' }],
        [{ state: cleanState(), rows: [['only']] }, { 'data-pager': '1', 'data-target-row-index': '0' }],
    ]) {
        const h = await setupControllerHarness(opts);
        try {
            await h.click(target);
            assert.equal(h.state.rowIndex, 0);
            assert.deepEqual(h.events, []);
        } finally {
            h.env.restore();
        }
    }

    // 4. Scroll preserver capture, clamp on shorter detail, RAF stability, and missing body no-op
    const env = installFakeDom();
    env.window.setTimeout = () => 1;
    env.window.clearTimeout = () => {};
    try {
        const { createRuntimeScrollPreserver } = await importModule('modules/ui-runtime/scroll-preserver-core.js');
        const frames = [];
        const runtime = { requestAnimationFrame(cb) { frames.push(cb); return frames.length; } };
        const container = env.document.createElement('div');
        const body = env.document.createElement('div');
        body.className = 'phone-app-body';
        body.scrollTop = 180;
        body.scrollHeight = 520;
        body.clientHeight = 120;
        container.appendChild(body);
        env.document.body.appendChild(container);

        const state = { detailScrollTop: 0 };
        const preserver = createRuntimeScrollPreserver(container, state, '.phone-app-body', runtime);
        preserver.captureScroll('detailScrollTop');
        assert.equal(state.detailScrollTop, 180);

        body.scrollTop = 0;
        body.scrollHeight = 240;
        body.clientHeight = 120;
        state.detailScrollTop = 300;
        preserver.restoreScroll('detailScrollTop');
        assert.equal(body.scrollTop, 120);
        while (frames.length > 0) frames.shift()();
        assert.equal(body.scrollTop, 120);

        const emptyContainer = env.document.createElement('div');
        env.document.body.appendChild(emptyContainer);
        const noBodyState = { detailScrollTop: 77 };
        const noBodyPreserver = createRuntimeScrollPreserver(emptyContainer, noBodyState, '.phone-app-body', runtime);
        noBodyPreserver.captureScroll('detailScrollTop');
        noBodyPreserver.restoreScroll('detailScrollTop');
        assert.equal(noBodyState.detailScrollTop, 77);
    } finally {
        env.restore();
    }
}

runSuite('generic-detail-behavior', [
    ['save-row source guardrails', testSaveRowSourceGuardrails],
    ['save-row capture, suppress ordering, reconcile & error cleanup', testSaveRowLifecycleReconcileAndErrors],
    ['external consistency: dirty draft defer, consume & missing row', testExternalConsistencyBehavior],
    ['sibling navigation, detail back & scroll preserver clamp', testSiblingNavigationAndScrollPreserver],
]);
