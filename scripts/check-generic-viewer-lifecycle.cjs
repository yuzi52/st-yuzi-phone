const { assert, importModule, readSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

function collapseWs(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function assertNormalizedIncludes(source, snippet, message) {
    assert.ok(collapseWs(source).includes(collapseWs(snippet)), message);
}

function extractCallBlock(source, callee) {
    const start = source.indexOf(`${callee}(`);
    assert.ok(start >= 0, `未找到 ${callee}(`);
    let depth = 0;
    for (let i = start + callee.length; i < source.length; i += 1) {
        if (source[i] === '(') depth += 1;
        else if (source[i] === ')') {
            depth -= 1;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error(`${callee} 调用括号不平衡`);
}

async function testRowDeleteLifecycleAndPartialSelection() {
    await withGlobals({ window: {} }, async () => {
        const { createRowDeleteController } = await importModule('modules/table-viewer/row-delete-controller.js');

        // 1. Partial delete remaps view indexes & keeps unattempted/failed rows selected
        const rows = [['甲'], ['乙'], ['丙']];
        let selected;
        const { deleteRowsFromList } = createRowDeleteController({
            sheetKey: 'sheet_test',
            rows,
            getSheetDataByKey: () => ({ tableName: '示例表', rows }),
            deleteSheetRows: async () => ({ ok: false, deletedRowIndexes: [0], failedRowIndexes: [1] }),
            syncRowsFromSheet: () => { rows.shift(); return true; },
            state: { setSelectedDeleteRowIndexes: (indexes) => { selected = indexes; } },
        });
        const result = await deleteRowsFromList([0, 1, 2]);
        assert.deepEqual(result.failedRowIndexes, [1]);
        assert.deepEqual(result.unattemptedRowIndexes, [2]);
        assert.deepEqual(result.failedViewRowIndexes, [0]);
        assert.deepEqual(result.unattemptedViewRowIndexes, [1]);
        assert.deepEqual(selected, [0, 1]);

        // 2. Disposed viewer skips old UI sync, toast & state updates
        let disposed = false;
        let syncCalls = 0;
        let toastCalls = 0;
        let stateUpdated = false;
        const disposedCtrl = createRowDeleteController({
            sheetKey: 'sheet_disposed_test',
            rows: [['甲'], ['乙']],
            viewerRuntime: { isDisposed: () => disposed },
            getSheetDataByKey: () => ({ tableName: '示例表', rows: [['甲'], ['乙']] }),
            deleteSheetRows: async () => { disposed = true; return { ok: true, deletedRowIndexes: [0], deletedCount: 1 }; },
            syncRowsFromSheet: () => { syncCalls += 1; return true; },
            showInlineToast: () => { toastCalls += 1; },
            state: {
                batchUpdate: () => { stateUpdated = true; },
                setSelectedDeleteRowIndexes: () => { stateUpdated = true; },
                clearDeleteSelection: () => { stateUpdated = true; },
            },
        });
        const disposedRes = await disposedCtrl.deleteRowsFromList([0]);
        assert.equal(disposedRes.ok, true);
        assert.equal(disposedRes.deleted, true);
        assert.equal(disposedRes.viewSynced, null);
        assert.equal(syncCalls, 0);
        assert.equal(toastCalls, 0);
        assert.equal(stateUpdated, false);
    });
}

function testViewerLifecycleGuardContracts() {
    const addRowModal = readSource('modules/table-viewer/add-row-modal.js');
    const listRenderer = readSource('modules/table-viewer/list-page-renderer.js');
    const genericRuntime = readSource('modules/table-viewer/generic-runtime.js');
    const rowDelete = readSource('modules/table-viewer/row-delete-controller.js');
    const listController = readSource('modules/table-viewer/list-page-controller.js');
    const detailEdit = readSource('modules/table-viewer/detail-edit-controller.js');

    const reconcileBody = extractFunctionBody(addRowModal, 'reconcileInsertedRow', /async\s+function\s+reconcileInsertedRow\s*\([^)]*\)\s*{/);
    const retryLoop = extractFunctionBody(reconcileBody, 'reconcileInsertedRow retry loop', /for\s*\(const\s+waitMs\s+of\s+retryWaits\)\s*{/);
    assert.ok(!retryLoop.includes('refreshTableProjection'), '默认三轮只读对账不得主动刷新投影');
    assert.equal(reconcileBody.split('refreshTableProjection()').length - 1, 1, 'reconcile 必须恰好保留一次 recovery refresh');
    assert.match(extractCallBlock(addRowModal, 'reconcileInsertedRow'), /\bviewerRuntime\b/);
    assert.match(extractCallBlock(listRenderer, 'showGenericAddRowModal'), /\bviewerRuntime\b/);
    assert.match(extractCallBlock(genericRuntime, 'createRowDeleteController'), /\bviewerRuntime\b/);

    const checks = [
        [addRowModal, "function isRuntimeDisposed(runtime) { return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed()); }"],
        [addRowModal, 'viewerRuntime: providedViewerRuntime,'],
        [addRowModal, 'const result = await insertTableRow(tableName, newData); if (!isViewerActive()) return;'],
        [reconcileBody, 'if (!isRuntimeActive(viewerRuntime)) { return { reachedExpected, latestSummary, aborted: true, recoveryRefreshed, }; }'],
        [reconcileBody, 'if (!reachedExpected && isRuntimeActive(viewerRuntime)) { recoveryRefreshed = await refreshTableProjection(); if (!isRuntimeActive(viewerRuntime)) {'],
        [addRowModal, 'if (!isViewerActive()) return; showInlineToast(container, t`新增异常: ${err?.message || t("未知错误")}`);'],
        [rowDelete, 'const isViewerActive = () => isRuntimeActive(viewerRuntime);'],
        [rowDelete, 'if (!result.ok && !hasDeletion) { const message = result.message || t("删除失败"); if (isViewerActive()) { syncRowsFromSheet(); showInlineToast(container, message, true); }'],
        [rowDelete, 'if (hasDeletion && isViewerActive()) { remapTableLockStateAfterRowsDelete(sheetKey, deletedRowIndexes, { beforeState: lockStateBeforeDelete }); } if (!isViewerActive()) {'],
        [listController, 'function isGenericListContextActive(context) {'],
        [listController, 'deleteOutcome = normalizeDeleteOutcome(await context.deleteRowsFromList(rowIndexes)); if (deleteOutcome.deleted && isGenericListContextActive(context)) {'],
        [listController, "if (typeof nextContext.setSuppressExternalTableUpdate === 'function') { nextContext.setSuppressExternalTableUpdate(false); } if (!isGenericListContextActive(nextContext)) return;"],
        [detailEdit, "const isViewerActive = () => !(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());"],
        [detailEdit, 'const result = await updateTableRow(liveTableName, dataRowIndex, updateData); if (!isViewerActive()) return;'],
        [detailEdit, 'runtime.setSuppressExternalTableUpdate(true); suppressExternalTableUpdate = true;'],
        [detailEdit, "if (suppressExternalTableUpdate && typeof runtime?.setSuppressExternalTableUpdate === 'function') { runtime.setSuppressExternalTableUpdate(false); } if (isViewerActive()) {"],
        [detailEdit, 'if (isViewerActive()) { showInlineToast(container, t`保存异常: ${err?.message || t("未知错误")}`); } } finally {'],
        [detailEdit, 'if (isViewerActive()) { state.setSaving(false); renderKeepScroll(); if (deferredToast) {'],
    ];
    for (const [src, snippet] of checks) {
        assertNormalizedIncludes(src, snippet, `缺少 lifecycle guard: ${snippet.slice(0, 60)}`);
    }
}

async function testViewerRuntimeSessionLeaseAndSuppress() {
    const env = installFakeDom();
    try {
        const runtimeMod = await importModule('modules/table-viewer/runtime.js');
        const callbacksMod = await importModule('modules/phone-core/callbacks.js');
        const { removeRoutePage } = await importModule('modules/phone-core/route-page-lifecycle.js');
        const { resetPhoneCoreState } = await importModule('modules/phone-core/state.js');

        // 1. Start session order & dispose cleanup
        const order = [];
        const container = env.document.createElement('div');
        env.document.body.appendChild(container);
        const origObserve = env.FakeMutationObserver.prototype.observe;
        const origDisconnect = env.FakeMutationObserver.prototype.disconnect;
        env.FakeMutationObserver.prototype.observe = function (target, opts) {
            order.push(`observe:${target.tagName.toLowerCase()}`);
            return origObserve.call(this, target, opts);
        };
        env.FakeMutationObserver.prototype.disconnect = function () {
            order.push('observer-disconnect');
            return origDisconnect.call(this);
        };
        try {
            const rt = runtimeMod.createViewerRuntime({
                container,
                sheetKey: 'sheet_runtime',
                rerenderViewer: () => {},
                runtimeDeps: {
                    acquireCurrentViewingSheet: (sk) => { order.push(`acquire:${sk}`); return { sheetKey: sk }; },
                    releaseCurrentViewingSheet: (owner) => order.push(`release:${owner.sheetKey}`),
                    resetDataVersion: () => order.push('reset'),
                    bindTemplateDraftPreviewForViewer: (host, sk) => {
                        order.push(`draft:${sk}`);
                        host.__yuziDraftPreviewCleanup = () => order.push('draft-cleanup');
                    },
                    getObserverRoot: () => env.document.body,
                },
            });
            assert.equal(rt.startViewerSession(), true);
            assert.deepEqual(order.slice(0, 4), ['acquire:sheet_runtime', 'reset', 'draft:sheet_runtime', 'observe:body']);
            rt.dispose();
            assert.ok(order.includes('draft-cleanup'));
            assert.ok(order.includes('observer-disconnect'));
            assert.ok(order.includes('release:sheet_runtime'));
        } finally {
            env.FakeMutationObserver.prototype.observe = origObserve;
            env.FakeMutationObserver.prototype.disconnect = origDisconnect;
        }

        // 2. Cancelled unconnected candidate page stops RAF polling & leaves unrelated modal intact
        const frames = new Set();
        env.window.requestAnimationFrame = (fn) => { frames.add(fn); return fn; };
        env.window.cancelAnimationFrame = (fn) => frames.delete(fn);
        let releases = 0;
        let unrelatedModalClosed = false;
        const origGetById = env.document.getElementById.bind(env.document);
        env.document.getElementById = () => ({ __yuziCleanup() { unrelatedModalClosed = true; } });
        try {
            const page = env.document.createElement('div');
            const rt = runtimeMod.createViewerRuntime({
                container: page,
                sheetKey: 'sheet_pending',
                runtimeDeps: { acquireCurrentViewingSheet: () => ({}), releaseCurrentViewingSheet: () => { releases += 1; } },
            });
            rt.startViewerSession();
            removeRoutePage(page);
            assert.equal(frames.size, 0);
            assert.equal(rt.isDisposed(), true);
            rt.dispose();
            assert.equal(releases, 1);
            assert.equal(unrelatedModalClosed, false);
        } finally {
            env.document.getElementById = origGetById;
        }

        // 3. Viewing sheet lease race & resetPhoneCoreState cleanup
        callbacksMod.setCurrentViewingSheet(null);
        const ownerA = callbacksMod.acquireCurrentViewingSheet('sheet_a');
        const ownerB = callbacksMod.acquireCurrentViewingSheet('sheet_b');
        assert.equal(callbacksMod.getCurrentViewingSheet(), 'sheet_b');
        assert.equal(callbacksMod.releaseCurrentViewingSheet(ownerA), false);
        assert.equal(callbacksMod.releaseCurrentViewingSheet(ownerB), true);
        assert.equal(callbacksMod.getCurrentViewingSheet(), null);
        assert.equal(callbacksMod.releaseCurrentViewingSheet(ownerA), false);

        const visible = callbacksMod.acquireCurrentViewingSheet('visible');
        const first = callbacksMod.acquireCurrentViewingSheet('first');
        const second = callbacksMod.acquireCurrentViewingSheet('second');
        assert.equal(callbacksMod.releaseCurrentViewingSheet(first), false);
        assert.equal(callbacksMod.releaseCurrentViewingSheet(second), true);
        assert.equal(callbacksMod.getCurrentViewingSheet(), 'visible');
        assert.equal(callbacksMod.isCurrentViewingSheetOwner(visible), true);
        resetPhoneCoreState();
        assert.equal(callbacksMod.releaseCurrentViewingSheet(visible), false);
        assert.equal(callbacksMod.getCurrentViewingSheet(), null);

        // 4. Suppress external table update depth counter (nested + underflow safe)
        const suppressRt = runtimeMod.createViewerRuntime({
            container,
            sheetKey: 'sheet_suppress',
            rerenderViewer: () => {},
        });
        assert.equal(suppressRt.isSuppressingExternalTableUpdate(), false);
        suppressRt.setSuppressExternalTableUpdate(true);
        suppressRt.setSuppressExternalTableUpdate(true);
        assert.equal(suppressRt.isSuppressingExternalTableUpdate(), true);
        suppressRt.setSuppressExternalTableUpdate(false);
        assert.equal(suppressRt.isSuppressingExternalTableUpdate(), true);
        suppressRt.setSuppressExternalTableUpdate(false);
        assert.equal(suppressRt.isSuppressingExternalTableUpdate(), false);
        suppressRt.setSuppressExternalTableUpdate(false);
        assert.equal(suppressRt.isSuppressingExternalTableUpdate(), false);
    } finally {
        env.restore();
    }
}

async function testGenericRuntimeRefreshAndDetailSnapshots() {
    const env = installFakeDom();
    try {
        const genericMod = await importModule('modules/table-viewer/generic-runtime.js');
        const { renderGenericListPage } = await importModule('modules/table-viewer/list-page-renderer.js');
        const { renderGenericDetailPage } = await importModule('modules/table-viewer/detail-page-renderer.js');
        const locks = await importModule('modules/phone-core/data-api/lock-repository.js');

        // 1. Generic runtime start order: bind then render
        const order = [];
        const startRt = genericMod.createGenericTableViewerRuntime(
            env.document.createElement('div'),
            { sheetKey: 'sheet_generic', tableName: 'Generic', headers: [], rawHeaders: [], rows: [], genericMatch: null },
            {
                viewerRuntime: { addRowModalId: 'modal-generic', bindExternalTableUpdate: () => order.push('bind'), setSuppressExternalTableUpdate() {} },
                renderListPage: () => order.push('render'),
            },
        );
        assert.equal(startRt.start(), true);
        assert.deepEqual(order, ['bind', 'render']);

        // 2. Refresh coalescing, single lock read, detail update, missing-handler fallback
        let lockReads = 0;
        let lockedRows = [];
        env.window.AutoCardUpdaterAPI = {
            exportTableAsJson: () => ({ sheet_refresh: { name: 'Refresh', content: [['name'], ['fresh']] } }),
            getTableLockState: () => { lockReads += 1; return { rows: lockedRows, cols: [], cells: [] }; },
        };
        let listRenders = 0;
        let detailRenders = 0;
        let patches = 0;
        let setListRefreshHandler;
        const frames = new Map();
        let nextFrame = 0;
        const rt = genericMod.createGenericTableViewerRuntime(env.document.createElement('div'), {
            sheetKey: 'sheet_refresh', tableName: 'Refresh', headers: ['name'], rawHeaders: ['name'], rows: [['old']],
        }, {
            viewerRuntime: {
                requestAnimationFrame: (cb) => { const id = ++nextFrame; frames.set(id, cb); return id; },
                cancelAnimationFrame: (id) => frames.delete(id),
            },
            renderListPage(options) {
                listRenders += 1;
                setListRefreshHandler = options.setListRefreshHandler;
                renderGenericListPage({
                    ...options,
                    setListRefreshHandler: (refresh) => setListRefreshHandler((keys) => { patches += 1; refresh(keys); }),
                });
            },
            renderDetailPage() { detailRenders += 1; },
        });
        rt.start();
        lockReads = 0;
        rt.refreshListAfterDataMutation();
        assert.equal(patches, 1);
        assert.equal(lockReads, 1);
        lockReads = 0;
        lockedRows = [0];
        rt.handleTableUpdate();
        assert.equal(patches, 2);
        assert.equal(lockReads, 1);
        assert.deepEqual(rt.state.lockState.rows, [0]);

        rt.state.set('listSearchQuery', 'a');
        rt.state.set('listSearchQuery', 'ab');
        assert.equal(frames.size, 1);
        const [frameCb] = frames.values();
        frames.clear();
        frameCb();
        assert.equal(patches, 3);

        rt.state.enterDetailMode(0);
        rt.handleTableUpdate();
        assert.equal(detailRenders, 1);
        assert.equal(patches, 3);
        rt.state.returnToListMode();
        setListRefreshHandler(null);
        rt.handleTableUpdate();
        assert.equal(listRenders, 2);
        assert.equal(patches, 3);

        // 3. 80-field detail render reads lock snapshot once & lazy-reads DDL only in edit mode
        const headers = Array.from({ length: 80 }, (_, i) => `field_${i}`);
        const rows = [headers.map((_, i) => `value_${i}`)];
        for (const [lockState, expectedLocked] of [
            [{ rows: [], cols: [1], cells: ['0:2'] }, 2],
            [{ rows: [0], cols: [], cells: [] }, 80],
        ]) {
            let reads = 0;
            env.window.AutoCardUpdaterAPI = { getTableLockState: () => { reads += 1; return lockState; } };
            const container = env.document.createElement('div');
            renderGenericDetailPage({
                container,
                state: { rowIndex: 0, draftValues: {}, syncLockState(v) { this.lockState = v; } },
                sheetKey: 'sheet_locks',
                headers,
                rawHeaders: headers,
                rows,
                ddlFieldMetadata: { byRawIndex: { 0: { type: 'text' } } },
                getTableLockState: locks.getTableLockState,
                isTableRowLocked: locks.isTableRowLocked,
                isTableCellLocked: locks.isTableCellLocked,
            });
            assert.equal(reads, 1);
            assert.equal((container.innerHTML.match(/phone-generic-slot-detail-field is-locked/g) || []).length, expectedLocked);
        }

        const sample = JSON.parse(readSource('docs/reference/merged-template-sample.json'));
        const [invHeaders, ...invRows] = sample.sheet_inventory.content;
        let tableReads = 0;
        env.window.AutoCardUpdaterAPI = { exportTableAsJson: () => { tableReads += 1; return sample; } };
        const detailOpts = {
            container: env.document.createElement('div'),
            state: { rowIndex: 0, editMode: false, draftValues: {}, syncLockState() {} },
            sheetKey: 'sheet_inventory',
            headers: invHeaders,
            rawHeaders: invHeaders,
            rows: invRows,
            getTableLockState: locks.getTableLockState,
        };
        renderGenericDetailPage(detailOpts);
        assert.equal(tableReads, 0);
        detailOpts.state.editMode = true;
        renderGenericDetailPage(detailOpts);
        assert.equal(tableReads, 1);
        assert.match(detailOpts.container.innerHTML, /<option value="材料"/);
    } finally {
        env.restore();
    }
}

runSuite('generic-viewer-lifecycle', [
    ['row-delete partial selection & disposed guard', testRowDeleteLifecycleAndPartialSelection],
    ['viewer lifecycle guard contracts (add/delete/list/detail)', testViewerLifecycleGuardContracts],
    ['viewer runtime session, cancelled candidate, lease race & suppress depth', testViewerRuntimeSessionLeaseAndSuppress],
    ['generic runtime refresh coalescing & detail lock/DDL snapshot', testGenericRuntimeRefreshAndDetailSnapshots],
]);
