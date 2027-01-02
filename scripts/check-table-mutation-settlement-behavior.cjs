const {
    assert,
    importModule,
    importFresh,
    createFakeClock,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const LEGACY_TIMEOUT_MS = 5000;

function delay(ms = 0) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function settlementState(promise, waitMs = 20) {
    return Promise.race([
        Promise.resolve(promise).then(() => 'fulfilled', () => 'rejected'),
        delay(waitMs).then(() => 'pending'),
    ]);
}

function makeWindowApi(api) {
    return { window: { parent: { AutoCardUpdaterAPI: api }, AutoCardUpdaterAPI: null } };
}

function createSqlDeleteSnapshot(rowIds = [7]) {
    return {
        sheet_1: {
            name: '测试表',
            content: [['row_id', '内容'], ...rowIds.map((id) => [id, `记录${id}`])],
            sourceData: { ddl: 'CREATE TABLE test_table (row_id INTEGER PRIMARY KEY, content TEXT)' },
        },
    };
}

function createSqlQueryResult(rowIds = [], overrides = {}) {
    const ids = rowIds.map((id) => Number(id));
    return {
        columns: ['row_id'],
        values: ids.map((id) => [id]),
        rowCount: ids.length,
        rows: ids.map((id) => ({ row_id: id })),
        ...overrides,
    };
}

function createSqlDeleteApi({ rowIds = [7], mutationResult, queryResult, includeMutation = true, includeSnapshot = true, includeQuery = true } = {}) {
    const calls = { snapshots: 0, mutation: 0, query: 0, deleteRow: 0, mutationArgs: [], queryArgs: [], deleteRowArgs: [] };
    const api = {};
    if (includeSnapshot) {
        api.exportTableAsJson = () => { calls.snapshots += 1; return createSqlDeleteSnapshot(rowIds); };
    }
    if (includeMutation) {
        api.executeSqlMutation = (sql, params) => {
            calls.mutation += 1;
            calls.mutationArgs.push({ sql, params: Array.isArray(params) ? [...params] : params });
            return mutationResult instanceof Error ? Promise.reject(mutationResult) : mutationResult;
        };
    }
    if (includeQuery) {
        api.querySql = (sql, params) => {
            calls.query += 1;
            calls.queryArgs.push({ sql, params: Array.isArray(params) ? [...params] : params });
            return queryResult instanceof Error ? Promise.reject(queryResult) : queryResult;
        };
    }
    api.deleteRow = (tableName, rowIndex) => {
        calls.deleteRow += 1;
        calls.deleteRowArgs.push({ tableName, rowIndex });
        return true;
    };
    return { api, calls };
}

function assertExplicitFailureContract(result, rawResult, label) {
    assert.equal(result.ok, false, `${label} 必须保持失败`);
    assert.equal(result.changes, null, `${label} 顶层 changes 必须为 null`);
    assert.equal(result.result, rawResult, `${label} 必须保留原始 result`);
    assert.equal(result.result.changes, rawResult.changes);
    assert.ok(Array.isArray(result.errors));
    assert.deepEqual(result.errors, rawResult.errors);
}

async function testSharedSqlMutationSettlementNormalizer() {
    const { normalizeSqlMutationSettlement } = await importModule('modules/phone-core/data-api/mutation-settlement.js');
    assert.equal(typeof normalizeSqlMutationSettlement, 'function');

    const malformed = [
        [null, 'mutation_result_null', null],
        [undefined, 'mutation_result_invalid', null],
        [false, 'mutation_result_invalid', 'raw'],
        ['invalid', 'mutation_result_invalid', 'raw'],
        [[], 'mutation_result_invalid', 'raw'],
        [{}, 'mutation_result_invalid', 'obj'],
        [{ saved: true }, 'mutation_result_invalid', 'obj'],
        [{ success: true }, 'mutation_result_invalid', 'obj'],
        [{ changes: 0 }, 'mutation_result_invalid', 'obj'],
        [{ errors: [] }, 'mutation_result_invalid', 'obj'],
        [{ changes: 0, errors: 'invalid' }, 'mutation_result_invalid', 'obj'],
        [{ changes: '1', errors: [] }, 'mutation_result_invalid', 'obj'],
        [{ changes: Number.NaN, errors: [] }, 'mutation_result_invalid', 'obj'],
        [{ changes: Number.POSITIVE_INFINITY, errors: [] }, 'mutation_result_invalid', 'obj'],
        [{ changes: -1, errors: [] }, 'mutation_result_invalid', 'obj'],
        [{ changes: 1.5, errors: [] }, 'mutation_result_invalid', 'obj'],
    ];
    for (const [value, code, kind] of malformed) {
        const res = normalizeSqlMutationSettlement(value);
        assert.equal(res.ok, false);
        assert.equal(res.code, code);
        assert.equal(res.changes, null);
        assert.ok(Array.isArray(res.errors));
        if (kind === 'obj') assert.equal(res.result, value);
        if (kind === 'raw') assert.equal(res.rawResult, value);
    }

    const explicitCases = [
        [{ changes: 0, errors: [new Error('sql failed')], message: '底层写入失败' }, 'mutation_failed', '底层写入失败'],
        [{ changes: 0, errors: [], saved: false, message: '保存未完成' }, 'save_failed', '保存未完成'],
        [{ ok: false, code: 'db_declined', message: '数据库拒绝写入', changes: 0, errors: [] }, 'db_declined', '数据库拒绝写入'],
        [{ success: false, code: 'transaction_aborted', message: '事务已中止', changes: 0, errors: [] }, 'transaction_aborted', '事务已中止'],
        [{ ok: false, code: 'ok', changes: 0, errors: [] }, 'mutation_failed', null],
        [{ success: false, code: 'ok', changes: 0, errors: [] }, 'mutation_failed', null],
    ];
    for (const [raw, code, msg] of explicitCases) {
        const res = normalizeSqlMutationSettlement(raw);
        assertExplicitFailureContract(res, raw, code);
        assert.equal(res.code, code);
        if (msg) assert.equal(res.message, msg);
    }

    const ok = normalizeSqlMutationSettlement({ changes: 0, errors: [] });
    assert.equal(ok.ok, true);
    assert.equal(ok.code, 'ok');
    assert.equal(ok.changes, 0);
    assert.deepEqual(ok.errors, []);
}

async function testSettlementHelperWatchdogRejectAndNull() {
    const bridge = await importModule('modules/phone-core/db-bridge.js');
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args);
    const clock = createFakeClock(1000);
    const restoreClock = clock.install({ patchDateNow: true });

    try {
        // 1. Waits past legacy 5000ms timeout; watchdog logs once without settling early
        const pendingWrite = createDeferred();
        const startedAt = Date.now();
        let settled = false;
        const call = bridge.callMutationApiToSettlement(() => pendingWrite.promise, 'settlementTest', { watchdogMs: 10 });
        call.finally(() => { settled = true; });
        clock.advance(LEGACY_TIMEOUT_MS + 80);
        await Promise.resolve();
        assert.equal(settled, false, 'watchdog 到时不得让 mutation 提前 settle');
        pendingWrite.resolve({ saved: true, success: true, changes: 1, errors: [] });
        const result = await call;
        assert.ok(Date.now() - startedAt > LEGACY_TIMEOUT_MS);
        assert.equal(result.changes, 1);
        assert.equal(warnings.filter((a) => String(a[0] || '').includes('[settlementTest.mutation_pending_long]')).length, 1);

        // 2. Late reject, sync throw & null pass-through
        const lateFailure = createDeferred();
        const expectedError = new Error('late mutation rejection');
        let rejectSettled = false;
        const rejectedCall = bridge.callMutationApiToSettlement(() => lateFailure.promise, 'lateRejectTest', { watchdogMs: 5 });
        rejectedCall.catch(() => {}).finally(() => { rejectSettled = true; });
        clock.advance(20);
        await Promise.resolve();
        assert.equal(rejectSettled, false);
        lateFailure.reject(expectedError);
        await assert.rejects(rejectedCall, (err) => err === expectedError);

        const syncError = new Error('sync mutation exception');
        await assert.rejects(
            bridge.callMutationApiToSettlement(() => { throw syncError; }, 'syncThrowTest', { watchdogMs: 10 }),
            (err) => err === syncError,
        );
        assert.equal(await bridge.callMutationApiToSettlement(() => null, 'nullResultTest', { watchdogMs: 10 }), null);
        assert.equal(warnings.filter((a) => String(a[0] || '').includes('[lateRejectTest.mutation_reject]')).length, 1);
        assert.equal(warnings.filter((a) => String(a[0] || '').includes('[syncThrowTest.mutation_exception]')).length, 1);
    } finally {
        restoreClock();
        console.warn = origWarn;
    }
}

async function testSqlRepositoryErrorCodesAndQueueSerialization() {
    const sqlRepo = await importModule('modules/phone-core/data-api/sql-repository.js');
    const queue = await importModule('modules/phone-core/data-api/mutation-queue.js');
    const origWarn = console.warn;
    console.warn = () => {};

    try {
        await withGlobals(makeWindowApi(null), async () => {
            assert.equal((await sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 1')).code, 'api_unavailable');
        });
        await withGlobals(makeWindowApi({}), async () => {
            assert.equal((await sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 1')).code, 'method_missing');
        });

        const rejErr = new Error('db rejected');
        await withGlobals(makeWindowApi({ executeSqlMutation: () => Promise.reject(rejErr) }), async () => {
            const rejected = await sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 1');
            assert.equal(rejected.code, 'mutation_rejected');
            assert.equal(rejected.errors[0], rejErr);
        });

        const cases = [
            [null, 'mutation_result_null'],
            [undefined, 'mutation_result_invalid'],
            [false, 'mutation_result_invalid'],
            ['invalid', 'mutation_result_invalid'],
            [[], 'mutation_result_invalid'],
            [{}, 'mutation_result_invalid'],
            [{ saved: true }, 'mutation_result_invalid'],
            [{ success: true }, 'mutation_result_invalid'],
            [{ changes: 0 }, 'mutation_result_invalid'],
            [{ errors: [] }, 'mutation_result_invalid'],
            [{ changes: 0, errors: 'invalid' }, 'mutation_result_invalid'],
            [{ changes: '1', errors: [] }, 'mutation_result_invalid'],
            [{ changes: Number.NaN, errors: [] }, 'mutation_result_invalid'],
            [{ changes: Number.POSITIVE_INFINITY, errors: [] }, 'mutation_result_invalid'],
            [{ changes: -1, errors: [] }, 'mutation_result_invalid'],
            [{ changes: 1.5, errors: [] }, 'mutation_result_invalid'],
            [{ changes: 0, errors: [new Error('sql failed')] }, 'mutation_failed', true],
            [{ changes: 0, errors: [], success: false }, 'mutation_failed', true],
            [{ changes: 0, errors: [], saved: false }, 'save_failed', true],
            [{ changes: 0, errors: [], ok: false, code: 'db_declined', message: '数据库拒绝写入' }, 'db_declined', true, '数据库拒绝写入'],
            [{ changes: 0, errors: [], ok: false, code: 'ok' }, 'mutation_failed', true],
            [{ changes: 0, errors: [], success: false, code: 'ok' }, 'mutation_failed', true],
        ];
        for (const [value, code, failContract, message] of cases) {
            await withGlobals(makeWindowApi({ executeSqlMutation: () => value }), async () => {
                const res = await sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 1');
                assert.equal(res.code, code);
                if (message) assert.equal(res.message, message);
                if (failContract) assertExplicitFailureContract(res, value, code);
            });
        }

        await withGlobals(makeWindowApi({ executeSqlMutation: () => ({ changes: 0, errors: [] }) }), async () => {
            const ok = await sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 1');
            assert.equal(ok.ok, true);
            assert.equal(ok.changes, 0);
        });

        // Queue serializes SQL mutations and recovers after late reject
        const firstWrite = createDeferred();
        const calls = [];
        await withGlobals(makeWindowApi({
            executeSqlMutation(sql) {
                calls.push(sql);
                return calls.length === 1 ? firstWrite.promise : { saved: true, success: true, changes: 1, errors: [] };
            },
        }), async () => {
            const p1 = sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 1');
            const p2 = sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 2');
            await delay(15);
            assert.deepEqual(calls, ['UPDATE t SET a = 1']);
            assert.equal(queue.hasPendingTableMutations(), true);
            assert.equal(queue.getPendingTableMutationCount(), 2);
            firstWrite.resolve({ saved: true, success: true, changes: 1, errors: [] });
            const [r1, r2] = await Promise.all([p1, p2]);
            assert.equal(r1.ok, true);
            assert.equal(r2.ok, true);
            assert.deepEqual(calls, ['UPDATE t SET a = 1', 'UPDATE t SET a = 2']);
            assert.equal(queue.hasPendingTableMutations(), false);
            assert.equal(queue.getPendingTableMutationCount(), 0);
        });

        const lateFail = createDeferred();
        const expectedErr = new Error('queued late rejection');
        const lateCalls = [];
        await withGlobals(makeWindowApi({
            executeSqlMutation(sql) {
                lateCalls.push(sql);
                return lateCalls.length === 1 ? lateFail.promise : { saved: true, success: true, changes: 1, errors: [] };
            },
        }), async () => {
            const p1 = sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 3');
            const p2 = sqlRepo.executeSqlMutationViaApi('UPDATE t SET a = 4');
            await delay(15);
            assert.deepEqual(lateCalls, ['UPDATE t SET a = 3']);
            lateFail.reject(expectedErr);
            const [r1, r2] = await Promise.all([p1, p2]);
            assert.equal(r1.code, 'mutation_rejected');
            assert.equal(r1.errors[0], expectedErr);
            assert.equal(r2.ok, true);
            assert.deepEqual(lateCalls, ['UPDATE t SET a = 3', 'UPDATE t SET a = 4']);
            assert.equal(queue.getPendingTableMutationCount(), 0);
        });
    } finally {
        console.warn = origWarn;
    }
}

async function testTableRepositoryCrudQueueAndRollback() {
    const repository = await importModule('modules/phone-core/data-api/table-repository.js');
    const importExport = await importModule('modules/phone-core/data-api/import-export-repository.js');
    const queue = await importModule('modules/phone-core/data-api/mutation-queue.js');

    // No whole-DB saveTableData export
    assert.equal(typeof repository.saveTableData, 'undefined', 'table-repository 不再导出 saveTableData');

    // 1. All CRUD + import + refresh serialize on the shared queue without duplicate phone refresh
    const gate = createDeferred();
    const events = [];
    let dupRefresh = 0;
    await withGlobals(makeWindowApi({
        updateCell() { events.push('updateCell'); return gate.promise; },
        updateRow() { events.push('updateRow'); return true; },
        insertRow() { events.push('insertRow'); return 1; },
        deleteRow() { events.push('deleteRow'); return true; },
        importTemplateFromData() { events.push('importTemplate'); return true; },
        refreshDataAndWorldbook() { dupRefresh += 1; events.push('refresh'); return true; },
    }), async () => {
        const pCell = repository.updateTableCell('测试表', 1, '内容', 'A');
        const pRow = repository.updateTableRow('测试表', 1, { 内容: 'B' });
        const pIns = repository.insertTableRow('测试表', { 内容: 'C' });
        const pDel = repository.deleteTableRowViaApi('测试表', 1);
        const pImp = importExport.importTemplateFromDataViaApi({ sheet_1: { name: '测试表', content: [['row_id']] } });
        const pRef = importExport.refreshDatabaseProjectionViaApi();
        await delay(15);
        assert.deepEqual(events, ['updateCell']);
        assert.equal(queue.getPendingTableMutationCount(), 6);
        assert.equal(dupRefresh, 0);

        gate.resolve(true);
        const results = await Promise.all([pCell, pRow, pIns, pDel, pImp, pRef]);
        assert.equal(results[0].ok, true);
        assert.equal(results[0].refreshed, true);
        assert.equal(results[1].ok, true);
        assert.equal(results[2].ok, true);
        assert.equal(results[3].ok, true);
        assert.equal(results[5].ok, true);
        assert.deepEqual(events, ['updateCell', 'updateRow', 'insertRow', 'deleteRow', 'importTemplate', 'refresh']);
        assert.equal(dupRefresh, 1, '只有显式 refreshDatabaseProjectionViaApi 调用一次 refreshDataAndWorldbook');
        assert.equal(queue.getPendingTableMutationCount(), 0);
    });

    // 2. Boolean CRUD error codes & lazy failure-only snapshot on insertTableRow
    for (const [fn, code] of [
        [() => null, 'mutation_result_null'],
        [() => undefined, 'mutation_result_invalid'],
        [() => false, 'mutation_failed'],
        [() => Promise.reject(new Error('update rejected')), 'mutation_rejected'],
    ]) {
        const origWarn = console.warn;
        console.warn = () => {};
        try {
            await withGlobals(makeWindowApi({ updateCell: fn }), async () => {
                assert.equal((await repository.updateTableCell('测试表', 1, '内容', 'A')).code, code);
            });
        } finally {
            console.warn = origWarn;
        }
    }

    let snapshotReads = 0;
    const insertApi = { insertRow: () => 1, exportTableAsJson: () => { snapshotReads += 1; return createSqlDeleteSnapshot(); } };
    await withGlobals(makeWindowApi(insertApi), async () => {
        assert.equal((await repository.insertTableRow('测试表', {})).rowIndex, 1);
        assert.equal(snapshotReads, 0);
        insertApi.insertRow = () => false;
        const failed = await repository.insertTableRow('测试表', {});
        assert.equal(failed.code, 'mutation_failed');
        assert.equal(failed.diagnostics.afterSnapshot.rowCount, 1);
        assert.equal(snapshotReads, 1);
    });

    // 3. Batch insert ignores legacy insertTimeoutMs and rolls back only confirmed inserted rows
    const slowInsert = createDeferred();
    let insertCalls = 0;
    const rollbackIndexes = [];
    await withGlobals(makeWindowApi({
        insertRow() { insertCalls += 1; return insertCalls === 1 ? slowInsert.promise : false; },
        deleteRow(_table, idx) { rollbackIndexes.push(idx); return true; },
    }), async () => {
        const batchPromise = repository.insertTableRowsBatch('测试表', [{ 内容: '第一行' }, { 内容: '第二行' }], { insertTimeoutMs: 5 });
        let settled = false;
        batchPromise.finally(() => { settled = true; });
        await delay(15);
        assert.equal(settled, false);
        assert.deepEqual(rollbackIndexes, []);
        slowInsert.resolve(1);
        const batchRes = await batchPromise;
        assert.equal(batchRes.ok, false);
        assert.equal(batchRes.failureCode, 'mutation_failed');
        assert.equal(batchRes.code, 'mutation_failed_rolled_back');
        assert.deepEqual(batchRes.rowIndexes, [1]);
        assert.deepEqual(rollbackIndexes, [1]);
        assert.equal(batchRes.rollback.ok, true);
    });
}

async function testSqlDeleteReconciliationAndFallbackBoundaries() {
    const repository = await importModule('modules/phone-core/data-api/table-repository.js');
    const origWarn = console.warn;
    console.warn = () => {};

    try {
        const mutationErr = new Error('底层删除失败');
        const settlementCases = [
            [{ changes: 0, errors: [] }, 'ok', 'mutation_failed', null, true],
            [{ changes: 2, errors: [] }, 'ok', 'mutation_failed', null, true],
            [{ changes: 1, errors: [mutationErr], message: '底层删除失败' }, 'mutation_failed', 'mutation_failed', '底层删除失败', false],
            [{ changes: 1, errors: [], saved: false, message: '保存失败' }, 'save_failed', 'save_failed', '保存失败', false],
            [{ ok: false, code: 'db_declined', message: '数据库拒绝删除', changes: 1, errors: [] }, 'db_declined', 'db_declined', '数据库拒绝删除', false],
            [{ success: false, code: 'transaction_aborted', message: '事务中止', changes: 1, errors: [] }, 'transaction_aborted', 'transaction_aborted', '事务中止', false],
            [null, 'mutation_result_null', 'mutation_result_null', null, false],
            [undefined, 'mutation_result_invalid', 'mutation_result_invalid', null, false],
            [false, 'mutation_result_invalid', 'mutation_result_invalid', null, false],
            ['invalid', 'mutation_result_invalid', 'mutation_result_invalid', null, false],
            [[], 'mutation_result_invalid', 'mutation_result_invalid', null, false],
            [{ changes: 1 }, 'mutation_result_invalid', 'mutation_result_invalid', null, false],
            [{ changes: '1', errors: [] }, 'mutation_result_invalid', 'mutation_result_invalid', null, false],
            [new Error('sql rejected after dispatch'), 'mutation_rejected', 'mutation_rejected', 'sql rejected after dispatch', false],
        ];

        for (const [mutationResult, mutationCode, failCode, failMsg, mutationOk] of settlementCases) {
            // Reconcile confirms row gone -> ok
            let s = createSqlDeleteApi({ mutationResult, queryResult: createSqlQueryResult([]) });
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [0]);
                assert.equal(res.ok, true);
                assert.equal(res.code, 'ok');
                assert.equal(res.deletedCount, 1);
                assert.deepEqual(res.deletedRowIndexes, [0]);
                assert.equal(res.refreshed, mutationOk);
                assert.equal(res.diagnostics.reconciliationRequired, true);
                assert.equal(res.diagnostics.queryConfirmed, true);
                assert.equal(res.diagnostics.mutationCode, mutationCode);
                assert.equal(s.calls.mutation, 1);
                assert.equal(s.calls.query, 1);
                assert.equal(s.calls.deleteRow, 0);
                assert.match(s.calls.mutationArgs[0].sql, /^DELETE FROM test_table WHERE row_id IN \(\?\)$/);
                assert.deepEqual(s.calls.mutationArgs[0].params, [7]);
                assert.match(s.calls.queryArgs[0].sql, /^SELECT row_id FROM test_table WHERE row_id IN \(\?\)$/);
            });

            // Reconcile confirms row still exists -> fail with preserved code/message, no fallback
            s = createSqlDeleteApi({ mutationResult, queryResult: createSqlQueryResult([7]) });
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [0]);
                assert.equal(res.ok, false);
                assert.equal(res.code, failCode);
                if (failMsg) assert.equal(res.message, failMsg);
                assert.equal(res.deletedCount, 0);
                assert.deepEqual(res.failedRowIndexes, [0]);
                assert.equal(s.calls.deleteRow, 0);
            });

            // querySql disappears after dispatch -> partial_unknown fail-closed
            s = createSqlDeleteApi({ mutationResult, includeQuery: false });
            Object.defineProperty(s.api, 'querySql', { get: () => (s.calls.mutation === 0 ? () => null : undefined) });
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [0]);
                assert.equal(res.ok, false);
                assert.equal(res.code, 'partial_unknown');
                assert.deepEqual(res.notDeletedRowIndexes, [0]);
                assert.equal(res.diagnostics.queryConfirmed, false);
                assert.equal(s.calls.deleteRow, 0);
            });
        }

        // Exact-match success skips reconciliation query
        let exact = createSqlDeleteApi({ mutationResult: { changes: 1, errors: [] }, queryResult: { malformed: true } });
        await withGlobals(makeWindowApi(exact.api), async () => {
            const res = await repository.deleteTableRowsBatch('测试表', [0]);
            assert.equal(res.ok, true);
            assert.equal(res.diagnostics.reconciliationRequired, false);
            assert.equal(exact.calls.query, 0);
        });

        // Malformed/error reconciliation queries always fail-closed as partial_unknown
        const badQueries = [
            new Error('reconciliation rejected'), null, undefined, [], 'invalid', {},
            { columns: ['row_id'], values: [], rowCount: 0 },
            { columns: ['row_id'], rows: [], rowCount: 0 },
            { columns: ['row_id'], values: [], rows: [], rowCount: 1 },
            createSqlQueryResult([], { errors: 'invalid' }),
            createSqlQueryResult([], { errors: [new Error('query failed')] }),
            createSqlQueryResult([], { saved: false }),
            createSqlQueryResult([], { ok: false }),
            createSqlQueryResult([], { success: false }),
            { columns: ['row_id'], values: [['bad']], rowCount: 1, rows: [{ row_id: 'bad' }] },
            createSqlQueryResult([7, 7]),
            createSqlQueryResult([99]),
        ];
        for (const queryResult of badQueries) {
            const s = createSqlDeleteApi({ mutationResult: { changes: 0, errors: [] }, queryResult });
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [0]);
                assert.equal(res.ok, false);
                assert.equal(res.code, 'partial_unknown');
                assert.equal(res.diagnostics.queryConfirmed, false);
                assert.equal(s.calls.deleteRow, 0);
            });
        }

        // Partial deletion confirmed by reconciliation (both ok-with-fewer-changes & explicit ok:false)
        for (const [mut, expectedRefreshed] of [
            [{ changes: 1, errors: [] }, true],
            [{ ok: false, code: 'db_declined', message: '数据库拒绝删除', changes: 2, errors: [] }, false],
        ]) {
            const s = createSqlDeleteApi({ rowIds: [7, 8], mutationResult: mut, queryResult: createSqlQueryResult([8]) });
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [0, 1]);
                assert.equal(res.ok, false);
                assert.equal(res.code, 'partial_failed');
                assert.equal(res.refreshed, expectedRefreshed);
                assert.deepEqual(res.deletedRowIndexes, [0]);
                assert.deepEqual(res.failedRowIndexes, [1]);
                assert.equal(s.calls.deleteRow, 0);
            });
        }

        // Preflight fallbacks (missing mutation API, missing snapshot API, >900 params limit)
        for (const [opts, expectedReason] of [
            [{ includeMutation: false, queryResult: createSqlQueryResult([]) }, 'executeSqlMutation_missing'],
            [{ includeSnapshot: false, mutationResult: { changes: 1, errors: [] }, queryResult: createSqlQueryResult([]) }, 'snapshot_api_missing'],
        ]) {
            const s = createSqlDeleteApi(opts);
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [0]);
                assert.equal(res.ok, true);
                assert.equal(res.deleteStrategy, 'legacy_deleteRow_loop');
                assert.equal(res.fallbackReason, expectedReason);
                assert.equal(s.calls.mutation, 0);
                assert.equal(s.calls.deleteRow, 1);
            });
        }

        for (const size of [900, 901]) {
            const indexes = Array.from({ length: size }, (_, i) => i);
            const s = createSqlDeleteApi({ rowIds: indexes.map((i) => i + 1), mutationResult: { changes: size, errors: [] } });
            await withGlobals(makeWindowApi(s.api), async () => {
                const res = await repository.deleteTableRowsBatch('测试表', [...indexes, 0]);
                assert.equal(res.ok, true);
                assert.equal(s.calls.snapshots, size === 900 ? 1 : 0);
                assert.equal(s.calls.mutation, size === 900 ? 1 : 0);
                assert.deepEqual(s.calls.deleteRowArgs.map((c) => c.rowIndex), size === 900 ? [] : indexes.map((i) => size - i));
            });
        }
    } finally {
        console.warn = origWarn;
    }
}

async function testTableCandidateSnapshotPreflight() {
    const repository = await importModule('modules/phone-core/data-api/table-repository.js');
    const resolver = await importModule('modules/phone-core/derived-fields/table-candidate-resolver.js');

    const snapshot = {
        sheet_summary: {
            uid: 'sheet_summary',
            name: '纪要表',
            sourceData: { ddl: 'CREATE TABLE chronicle (row_id INTEGER PRIMARY KEY, time_span TEXT, today_relation TEXT);' },
            content: [['row_id', '编码索引', '时间跨度', '概览', '纪要']],
        },
    };
    const expectedAvail = { status: 'present', columns: ['row_id', '编码索引', '时间跨度', '概览', '纪要'] };

    let snapshotReads = 0;
    let ddlReads = 0;
    let otherReads = 0;
    const source = snapshot.sheet_summary.sourceData;
    const ddl = source.ddl;
    Object.defineProperty(source, 'ddl', { get() { ddlReads += 1; return ddl; } });
    source.tableAliases = [' Archive ', 'CHRONICLE'];
    const api = {
        exportTableAsJson: () => {
            snapshotReads += 1;
            const other = { name: 'archive', content: [['other']], get ddl() { otherReads += 1; return ''; } };
            return { ...snapshot, sheet_other: other };
        },
    };

    await withGlobals(makeWindowApi(api), async () => {
        const round = {};
        assert.deepEqual(repository.getTableAvailabilityViaApi('chronicle', round), expectedAvail);
        assert.equal(otherReads, 0);
        for (const name of ['missing', 'archive', 'sheet_summary', '纪要表']) {
            assert.deepEqual(repository.getTableAvailabilityViaApi(name, round), name === 'missing' ? { status: 'absent' } : expectedAvail);
        }
        assert.equal(snapshotReads, 1);
        assert.equal(ddlReads, 1);
        api.exportTableAsJson = () => ({});
        assert.deepEqual(repository.getTableAvailabilityViaApi('archive', {}), { status: 'absent' });
    });

    const columnAliases = {
        row_id: ['row_id', '行号'],
        time_span: ['time_span', '时间跨度'],
        today_relation: ['today_relation', '与今天的关系'],
    };
    let missingCalls = 0;
    const missing = await resolver.resolveFirstAvailableTableCandidate({
        deps: {
            getTableAvailability: async () => expectedAvail,
            queryTableRows: async () => { missingCalls += 1; return { ok: true }; },
        },
        tableNames: ['chronicle'],
        columns: ['row_id', 'time_span', 'today_relation'],
        columnAliases,
    });
    assert.equal(missing.status, 'schema-blocked');
    assert.equal(missingCalls, 0);

    let completeCalls = 0;
    const complete = await resolver.resolveFirstAvailableTableCandidate({
        deps: {
            getTableAvailability: async () => ({ ...expectedAvail, columns: [...expectedAvail.columns, '与今天的关系'] }),
            queryTableRows: async (opts) => {
                completeCalls += 1;
                assert.deepEqual(opts, { tableName: 'chronicle', columns: ['row_id', 'time_span', 'today_relation'], limit: 1 });
                return { ok: true };
            },
        },
        tableNames: ['chronicle'],
        columns: ['row_id', 'time_span', 'today_relation'],
        columnAliases,
    });
    assert.deepEqual(complete, { status: 'ready', tableName: 'chronicle' });
    assert.equal(completeCalls, 1);
}

async function testHungMutationKeepsIsolatedQueueClosed() {
    const bridge = await importModule('modules/phone-core/db-bridge.js');
    const isolatedQueue = await importFresh('modules/phone-core/data-api/mutation-queue.js', 'hung-queue');
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args);

    try {
        const neverSettles = new Promise(() => {});
        let secondTaskCalls = 0;
        const first = isolatedQueue.enqueueTableMutation(
            'hung-settlement-test',
            () => bridge.callMutationApiToSettlement(() => neverSettles, 'hungSettlementTest', { watchdogMs: 5 }),
        );
        const second = isolatedQueue.enqueueTableMutation('blocked-after-hung-test', async () => {
            secondTaskCalls += 1;
            return true;
        });
        await delay(25);
        assert.equal(await settlementState(first, 5), 'pending');
        assert.equal(await settlementState(second, 5), 'pending');
        assert.equal(secondTaskCalls, 0);
        assert.equal(isolatedQueue.getPendingTableMutationCount(), 2);
        assert.equal(warnings.filter((a) => String(a[0] || '').includes('[hungSettlementTest.mutation_pending_long]')).length, 1);
    } finally {
        console.warn = origWarn;
    }
}

runSuite('table-mutation-settlement-behavior', [
    ['shared SQL mutation settlement normalizer', testSharedSqlMutationSettlementNormalizer],
    ['settlement helper waits past 5s, watchdog, reject & null', testSettlementHelperWatchdogRejectAndNull],
    ['SQL repository error codes & queue serialization', testSqlRepositoryErrorCodesAndQueueSerialization],
    ['table repository CRUD/import/refresh queue & batch rollback', testTableRepositoryCrudQueueAndRollback],
    ['SQL batch delete reconciliation, malformed queries & fallback boundaries', testSqlDeleteReconciliationAndFallbackBoundaries],
    ['table candidate snapshot preflight & alias caching', testTableCandidateSnapshotPreflight],
    ['hung mutation keeps isolated queue fail-closed', testHungMutationKeepsIsolatedQueueClosed],
]);
