const fs = require('node:fs');
const path = require('node:path');
const { assert, ROOT, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

const FILES = {
    repository: 'modules/phone-core/data-api/table-repository.js',
    mutationSettlement: 'modules/phone-core/data-api/mutation-settlement.js',
    rowDelete: 'modules/table-viewer/row-delete-controller.js',
    listController: 'modules/table-viewer/list-page-controller.js',
    theaterDelete: 'modules/phone-theater/delete-service.js',
};

function assertOrdered(haystack, tokens, label) {
    let cursor = -1;
    for (const token of tokens) {
        const next = haystack.indexOf(token, cursor + 1);
        assert.ok(next !== -1, `${label} 缺少片段：${token}`);
        assert.ok(next > cursor, `${label} 片段顺序错误：${token}`);
        cursor = next;
    }
}

function evaluateNamedFunctions(source, names) {
    const body = names
        .map((name) => extractFunctionBody(source, name, new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*{`)))
        .join('\n');
    return Function(`${body}\nreturn { ${names.join(', ')} };`)();
}

function testPartialFailureAndSqlBatchContracts() {
    for (const legacy of [
        'modules/phone-core/chat-support/message-projection.js',
        'modules/table-viewer/special/message-viewer.js',
    ]) {
        assert.equal(fs.existsSync(path.join(ROOT, legacy)), false, `旧消息记录表模块必须保持删除：${legacy}`);
    }

    const src = Object.fromEntries(Object.entries(FILES).map(([k, p]) => [k, readSource(p)]));

    // 1. Repository batch delete matrix & diagnostics helpers
    const {
        normalizeDeleteRowIndexes,
        buildBatchDeleteRowIndexResult,
        buildDeleteBatchDiagnostics,
    } = evaluateNamedFunctions(src.repository, [
        'normalizeDeleteRowIndexes',
        'buildBatchDeleteRowIndexResult',
        'buildDeleteBatchDiagnostics',
    ]);

    assert.deepEqual(normalizeDeleteRowIndexes([1, '3', 3, 0, -1, 2.5, 'bad']), [3, 1, 0]);
    const preflightFail = buildBatchDeleteRowIndexResult({ requestedRowIndexes: [1, 2, 3] });
    assert.deepEqual(preflightFail.requestedRowIndexes, [3, 2, 1]);
    assert.deepEqual(preflightFail.attemptedRowIndexes, []);
    assert.deepEqual(preflightFail.deletedRowIndexes, []);
    assert.deepEqual(preflightFail.failedRowIndexes, []);
    assert.deepEqual(preflightFail.unattemptedRowIndexes, [3, 2, 1]);
    assert.deepEqual(preflightFail.notDeletedRowIndexes, [3, 2, 1]);

    const partialFail = buildBatchDeleteRowIndexResult({
        requestedRowIndexes: [5, 4, 3],
        attemptedRowIndexes: [5, 4],
        deletedRowIndexes: [5],
        failedRowIndexes: [4],
    });
    assert.deepEqual(partialFail.unattemptedRowIndexes, [3]);
    assert.deepEqual(partialFail.notDeletedRowIndexes, [4, 3]);

    const diag = buildDeleteBatchDiagnostics({
        tableName: 'messages',
        deleteStrategy: 'none',
        fallbackReason: 'empty_selection',
        requestedRowIndexes: [1, 3, 3],
    });
    assert.equal(diag.tableName, 'messages');
    assert.equal(diag.deleteStrategy, 'none');
    assert.equal(diag.fallbackReason, 'empty_selection');
    assert.deepEqual(diag.requestedRowIndexes, [3, 1]);

    // 2. Repository SQL fast-path + fail-closed reconciliation + legacy loop guardrails
    const repoBatch = extractFunctionBody(src.repository, 'deleteTableRowsBatch', /export\s+async\s+function\s+deleteTableRowsBatch\s*\([^)]*\)\s*{/);
    assert.ok(!repoBatch.includes('failedRowIndexes: normalizedRowIndexes'), '前置失败不得把 requested 写入 failedRowIndexes');
    assert.ok(src.repository.includes("return enqueueTableMutation('deleteTableRowsBatch', async () => {"));
    assert.ok(src.repository.includes('DELETE FROM') && src.repository.includes('WHERE row_id IN (') && src.repository.includes("Array(rowCount).fill('?').join(', ')"));
    assert.ok(src.repository.includes('content[rowIndex + 1]') && src.repository.includes('function isSafeSqlIdentifier('));
    assert.ok(src.repository.includes('const SQL_DELETE_MAX_BOUND_PARAMS = 900;') && src.repository.includes("fallbackReason: 'sql_param_limit_exceeded'"));
    assert.ok(src.repository.includes('shouldFallback: false') && src.repository.includes('partial_unknown'));
    assert.ok(src.repository.includes("from './mutation-settlement.js';") && src.repository.includes('normalizeSqlMutationSettlement(rawResult)'));
    assert.ok(!src.repository.includes('function normalizeSqlDeleteMutationResult('));
    assert.ok(!src.repository.includes('executeSqlBatch') && !src.repository.includes('executeSql('));

    const sqlDeleteBody = extractFunctionBody(src.repository, 'tryDeleteRowsViaSqlMutation', /function\s+tryDeleteRowsViaSqlMutation\s*\([^)]*\)\s*{/);
    assert.ok(sqlDeleteBody.includes('const changesMatchesRequest = mutationResult.ok && mutationResult.changes === rowIds.length;'));
    assert.ok(sqlDeleteBody.includes('const requiresReconciliation = !changesMatchesRequest;'));
    assert.ok(!sqlDeleteBody.includes('mutationResult.ok && !changesMatchesRequest'));
    assert.ok(sqlDeleteBody.includes('const partialUnknown = requiresReconciliation && queryResult?.ok !== true;'));

    const legacyLoop = extractFunctionBody(src.repository, 'deleteRowsViaLegacyDeleteRowLoop', /async\s+function\s+deleteRowsViaLegacyDeleteRowLoop\s*\([^)]*\)\s*{/);
    assertOrdered(legacyLoop, [
        'const attemptedRowIndexes = [];',
        'attemptedRowIndexes.push(uiRowIndex);',
        'failedRowIndexes.push(uiRowIndex);',
        'break;',
        'const batchRowIndexes = buildBatchDeleteRowIndexResult({',
        'const allDeleted = batchRowIndexes.notDeletedRowIndexes.length === 0 && failedRowIndexes.length === 0;',
    ], 'deleteRowsViaLegacyDeleteRowLoop');

    // 3. Viewer & theater propagation contracts
    const rowDeleteBody = extractFunctionBody(src.rowDelete, 'deleteRowsFromList', /const\s+deleteRowsFromList\s*=\s*async\s*\([^)]*\)\s*=>\s*{/);
    assertOrdered(rowDeleteBody, [
        'const failedRowIndexes = normalizeRowIndexes(result.failedRowIndexes || []);',
        'const notDeletedRowIndexes = normalizeRowIndexes(result.notDeletedRowIndexes',
        'const unattemptedRowIndexes = normalizeRowIndexes(result.unattemptedRowIndexes || notDeletedRowIndexes.filter((rowIndex) => !failedRowIndexes.includes(rowIndex)));',
        'const notDeletedViewRowIndexes = remapRemainingRowIndexes(notDeletedRowIndexes, deletedRowIndexes);',
        'state.setSelectedDeleteRowIndexes(notDeletedViewRowIndexes);',
    ], 'row-delete-controller');
    assert.ok(src.rowDelete.includes('const result = await deleteSheetRows(sheetKey, requestedRowIndexes, {'));

    const normalizeBody = extractFunctionBody(src.listController, 'normalizeDeleteOutcome', /function\s+normalizeDeleteOutcome\s*\([^)]*\)\s*{/);
    assertOrdered(normalizeBody, [
        'const notDeletedRowIndexes = normalizeRowIndexes(',
        'const notDeletedViewRowIndexes = normalizeRowIndexes(result.notDeletedViewRowIndexes || notDeletedRowIndexes);',
        'attemptedRowIndexes: normalizeRowIndexes(result.attemptedRowIndexes || []),',
        'unattemptedRowIndexes,',
        'notDeletedRowIndexes,',
        'notDeletedViewRowIndexes,',
    ], 'list-page-controller');
    assert.ok(src.listController.includes('|| deleteOutcome.notDeletedViewRowIndexes.length > 0;'));

    const theaterBody = extractFunctionBody(src.theaterDelete, 'executeTheaterDeletionPlans', /async\s+function\s+executeTheaterDeletionPlans\s*\([^)]*\)\s*{/);
    assertOrdered(theaterBody, [
        'const notDeletedPlans = [',
        '...collectTheaterNotDeletedPlans(results),',
        '...collectUnattemptedTheaterNotDeletedPlans(orderedPlans.slice(planIndex + 1)),',
        'notDeletedPlans,',
        'notDeletedRowsBySheetKey: buildTheaterNotDeletedRowsBySheetKey(notDeletedPlans),',
    ], 'theater delete-service');
    assert.ok(src.theaterDelete.includes('attempted: false,') && src.theaterDelete.includes("reason: 'unattempted_after_previous_failure'"));
    assert.ok(src.theaterDelete.includes('const result = await deleteTableRowsBatch(plan.tableName, plan.rowIndexes);'));
    assert.ok(!src.theaterDelete.includes('refreshProjection'));
}

async function testBatchDeleteLifecycleAndRefreshBudget() {
    const env = installFakeDom();
    const timers = new Map();
    let timerId = 0;
    env.window.setTimeout = (fn) => { const id = ++timerId; timers.set(id, fn); return id; };
    env.window.clearTimeout = (id) => timers.delete(id);

    // Confirm dialog sets innerHTML without a full HTML parser; lazily materialize its cancel/confirm buttons on query.
    const origCreateElement = env.document.createElement.bind(env.document);
    env.document.createElement = (tag) => {
        const el = origCreateElement(tag);
        const origQuery = el.querySelector.bind(el);
        el.querySelector = (sel) => {
            const found = origQuery(sel);
            if (found) return found;
            if (sel === '.phone-confirm-dialog-cancel' || sel === '.phone-confirm-dialog-confirm') {
                const btn = origCreateElement('button');
                btn.className = sel.slice(1);
                el.appendChild(btn);
                return btn;
            }
            return null;
        };
        return el;
    };

    const triggerConfirmDelete = (container) => {
        const deleteBtn = env.document.createElement('button');
        deleteBtn.dataset.action = 'delete-selected-rows';
        container.appendChild(deleteBtn);
        deleteBtn.click();
        const overlay = container.querySelector('.phone-confirm-dialog-overlay');
        assert.ok(overlay, '点击批量删除应打开确认弹窗');
        overlay.querySelector('.phone-confirm-dialog-confirm').click();
    };
    const settleTicks = async () => {
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
    };

    try {
        const { createGenericTableViewerRuntime } = await importModule('modules/table-viewer/generic-runtime.js');
        const { renderGenericListPage } = await importModule('modules/table-viewer/list-page-renderer.js');
        const { bindGenericListPageController } = await importModule('modules/table-viewer/list-page-controller.js');
        const { createTableViewerState } = await importModule('modules/table-viewer/state.js');
        const { createRuntimeScope } = await importModule('modules/runtime-manager.js');

        // 1. 1000-row table: full delete, partial failure, full failure each recompute once post-delete without swallowing subscriptions
        const sheetKey = 'sheet_batch_perf';
        const headers = ['row_id', '名称'];
        let dbRows = Array.from({ length: 1000 }, (_, i) => [String(i + 1), `条目_${i}`]);
        let lockState = { rows: [1], cols: [], cells: [] };
        let deleteHandler = null;

        env.window.AutoCardUpdaterAPI = {
            exportTableAsJson: () => ({ [sheetKey]: { name: '千行测试表', content: [headers, ...dbRows.map((r) => [...r])] } }),
            getTableLockState: () => ({ rows: [...lockState.rows], cols: [...lockState.cols], cells: [...lockState.cells] }),
            setTableLockState: (_k, next) => {
                lockState = { rows: [...(next?.rows || [])], cols: [...(next?.cols || [])], cells: [...(next?.cells || [])] };
                return true;
            },
            deleteRow: async (_name, rowIndex) => deleteHandler(rowIndex),
        };

        const container = env.document.createElement('div');
        env.document.body.appendChild(container);
        const viewerScope = createRuntimeScope('batch-delete-perf-check');
        const viewerRuntime = Object.assign(viewerScope, {
            addRowModalId: 'modal-batch-perf',
            bindExternalTableUpdate() {},
            setSuppressExternalTableUpdate() {},
        });
        let listRecomputeCount = 0;
        const rows = dbRows.map((r) => [...r]);
        const runtime = createGenericTableViewerRuntime(container, {
            sheetKey, tableName: '千行测试表', headers, rawHeaders: headers, rows, genericMatch: null,
        }, {
            viewerRuntime,
            renderListPage(options) {
                const origRead = options.listProjection.read;
                options.listProjection.read = (...args) => { listRecomputeCount += 1; return origRead(...args); };
                renderGenericListPage(options);
            },
        });
        runtime.start();

        assert.equal(typeof runtime.state.beginNotificationBatch, 'undefined');
        assert.equal(typeof runtime.state.endNotificationBatch, 'undefined');
        const emittedKeys = [];
        runtime.state.subscribe((keys) => emittedKeys.push([...keys]));

        // 1a. Full delete [0, 2, 3, 4, 5] (row 1 locked -> remaps to 0)
        runtime.state.setDeleteManageMode(true);
        runtime.state.setSelectedDeleteRowIndexes([0, 2, 3, 4, 5]);
        deleteHandler = async (dbRowIndex) => { dbRows.splice(dbRowIndex - 1, 1); return true; };
        emittedKeys.length = 0;
        listRecomputeCount = 0;
        triggerConfirmDelete(container);
        await settleTicks();
        assert.equal(listRecomputeCount, 2);
        assert.equal(rows.length, 995);
        assert.equal(runtime.state.deletingSelection, false);
        assert.deepEqual(runtime.state.selectedDeleteRowIndexes, []);
        assert.deepEqual(runtime.state.lockState.rows, [0]);
        const flatKeys = emittedKeys.flat();
        assert.ok(flatKeys.includes('deletingSelection') && flatKeys.includes('lockState') && flatKeys.includes('selectedDeleteRowIndexes'));

        // 1b. Partial failure: UI row 2 (dbRowIndex 3) deleted, UI row 0 (dbRowIndex 1) fails
        lockState = { rows: [1], cols: [], cells: [] };
        runtime.state.syncLockState({ rows: [1], cols: [], cells: [] });
        runtime.state.setSelectedDeleteRowIndexes([0, 2]);
        deleteHandler = async (dbRowIndex) => {
            if (dbRowIndex === 3) { dbRows.splice(dbRowIndex - 1, 1); return true; }
            return false;
        };
        listRecomputeCount = 0;
        triggerConfirmDelete(container);
        await settleTicks();
        assert.equal(listRecomputeCount, 2);
        assert.equal(runtime.state.deletingSelection, false);
        assert.deepEqual(runtime.state.selectedDeleteRowIndexes, [0]);

        // 1c. All failure keeps selection intact
        runtime.state.setSelectedDeleteRowIndexes([0, 2]);
        deleteHandler = async () => false;
        listRecomputeCount = 0;
        triggerConfirmDelete(container);
        await settleTicks();
        assert.equal(listRecomputeCount, 2);
        assert.equal(runtime.state.deletingSelection, false);
        assert.deepEqual(runtime.state.selectedDeleteRowIndexes, [0, 2]);
        viewerScope.dispose();

        // 1d. Lock-remap boundary: row 0 deleted, old lock 1 -> 0, failed row 2 -> view index 1 must NOT be filtered by old lock [1]
        const remapContainer = env.document.createElement('div');
        env.document.body.appendChild(remapContainer);
        const remapRuntime = createRuntimeScope('remap-lock-boundary');
        const remapState = createTableViewerState('sheet_remap');
        remapState.setDeleteManageMode(true);
        remapState.syncLockState({ rows: [1], cols: [], cells: [] });
        remapState.setSelectedDeleteRowIndexes([0, 2]);
        let currentRemapLock = { rows: [1], cols: [], cells: [] };
        let remapRefreshes = 0;
        bindGenericListPageController({
            container: remapContainer,
            state: remapState,
            sheetKey: 'sheet_remap',
            runtime: remapRuntime,
            getVisibleDeleteRowIndexes: (_q, candidates) => {
                const locked = new Set(remapState.lockState?.rows || []);
                return (candidates || [0, 1, 2]).filter((idx) => !locked.has(idx));
            },
            getTableLockState: () => ({ rows: [...currentRemapLock.rows], cols: [], cells: [] }),
            setSuppressExternalTableUpdate: () => {},
            showInlineToast: () => {},
            refreshListAfterDataMutation: () => { remapRefreshes += 1; },
            deleteRowsFromList: async () => {
                currentRemapLock = { rows: [0], cols: [], cells: [] };
                return {
                    ok: false, deleted: true, deletedCount: 1,
                    deletedRowIndexes: [0], failedRowIndexes: [2],
                    notDeletedRowIndexes: [2], notDeletedViewRowIndexes: [1],
                    viewSynced: true, pendingStatePatch: { selectedDeleteRowIndexes: [1] },
                };
            },
        });
        triggerConfirmDelete(remapContainer);
        await settleTicks();
        assert.deepEqual(remapState.lockState.rows, [0]);
        assert.deepEqual(remapState.selectedDeleteRowIndexes, [1]);
        assert.equal(remapRefreshes, 1);
        remapRuntime.dispose();

        // 2. Switching table A -> B mid-delete restores A's suppress without polluting B's state/suppress/refresh
        const sharedContainer = env.document.createElement('div');
        env.document.body.appendChild(sharedContainer);
        const runtimeA = createRuntimeScope('table-a');
        const runtimeB = createRuntimeScope('table-b');
        const stateA = createTableViewerState('sheet_a');
        const stateB = createTableViewerState('sheet_b');
        stateA.setDeleteManageMode(true);
        stateA.setSelectedDeleteRowIndexes([0]);
        stateB.setDeleteManageMode(true);
        stateB.setSelectedDeleteRowIndexes([1]);
        stateB.syncLockState({ rows: [2], cols: [], cells: [] });

        let stateBNotifications = 0;
        stateB.subscribe(() => { stateBNotifications += 1; });
        const suppressA = [];
        const suppressB = [];
        let refreshBCalls = 0;
        let resolveDeleteA;
        bindGenericListPageController({
            container: sharedContainer, state: stateA, sheetKey: 'sheet_a', runtime: runtimeA,
            getVisibleDeleteRowIndexes: (_q, candidates) => candidates || [0],
            getTableLockState: () => ({ rows: [], cols: [], cells: [] }),
            setSuppressExternalTableUpdate: (v) => suppressA.push(v),
            showInlineToast: () => {},
            refreshListAfterDataMutation: () => {},
            deleteRowsFromList: () => new Promise((resolve) => {
                resolveDeleteA = () => resolve({ ok: true, deleted: true, deletedCount: 1, viewSynced: true, pendingStatePatch: { selectedDeleteRowIndexes: [] } });
            }),
        });
        triggerConfirmDelete(sharedContainer);
        assert.deepEqual(suppressA, [true]);

        bindGenericListPageController({
            container: sharedContainer, state: stateB, sheetKey: 'sheet_b', runtime: runtimeB,
            getVisibleDeleteRowIndexes: (_q, candidates) => candidates || [1],
            getTableLockState: () => ({ rows: [9], cols: [], cells: [] }),
            setSuppressExternalTableUpdate: (v) => suppressB.push(v),
            showInlineToast: () => {},
            refreshListAfterDataMutation: () => { refreshBCalls += 1; },
            deleteRowsFromList: async () => ({ ok: true, deleted: false }),
        });

        resolveDeleteA();
        await settleTicks();
        assert.deepEqual(suppressA, [true, false]);
        assert.deepEqual(suppressB, []);
        assert.equal(stateBNotifications, 0);
        assert.deepEqual(stateB.selectedDeleteRowIndexes, [1]);
        assert.deepEqual(stateB.lockState.rows, [2]);
        assert.equal(refreshBCalls, 0);
        runtimeA.dispose();
        runtimeB.dispose();
    } finally {
        env.restore();
    }
}

runSuite('table-delete-partial-failure-contract', [
    ['batch delete index matrix, SQL fast-path & theater propagation contracts', testPartialFailureAndSqlBatchContracts],
    ['1000-row refresh budget, lock-remap boundary & mid-delete table switch', testBatchDeleteLifecycleAndRefreshBudget],
]);
