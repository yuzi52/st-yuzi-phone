const { assert, importFresh, withGlobals, runSuite } = require('./helpers/test-env.cjs');

const makeWin = (api) => ({ window: { parent: { AutoCardUpdaterAPI: api }, AutoCardUpdaterAPI: null } });

async function runReadBehaviorChecks() {
    const mod = await importFresh('modules/phone-core/data-api/sql-repository.js', 'sql-read');

    // 1. Missing read methods -> runtime_not_ready without reading sticky diagnostic
    let diagReads = 0;
    await withGlobals(makeWin({
        getLastSqlApiError() { diagReads += 1; return { method: 'querySql', code: 'stale_error', message: '不应读取', at: Date.now() }; },
    }), async () => {
        const sqlRes = await mod.querySqlViaApi('SELECT row_id FROM global_state');
        const tblRes = await mod.queryTableRowsViaApi({ tableName: 'global_state' });
        assert.equal(sqlRes.ok, false);
        assert.equal(sqlRes.code, 'runtime_not_ready');
        assert.equal(tblRes.ok, false);
        assert.equal(tblRes.code, 'runtime_not_ready');
        assert.equal(diagReads, 0);
    });

    // 2. queryTableRows binds `this` to api and passes options through (shallow copy)
    const options = {
        tableName: 'global_state',
        columns: ['row_id', 'cur_time'],
        where: { row_id: { operator: '>=', value: 1 } },
        orderBy: [{ column: 'row_id', direction: 'asc' }],
        limit: 20,
        offset: 0,
    };
    const rawResult = {
        rows: [{ row_id: 1, cur_time: '2026-08-09' }],
        columns: ['row_id', 'cur_time'],
        values: [[1, '2026-08-09']],
        errors: [],
        saved: true,
        success: true,
    };
    let receivedOptions = null;
    let boundThis = null;
    const passApi = {
        queryTableRows(received) { receivedOptions = received; boundThis = this; return rawResult; },
    };
    await withGlobals(makeWin(passApi), async () => {
        const res = await mod.queryTableRowsViaApi(options);
        assert.equal(boundThis, passApi);
        assert.deepEqual(receivedOptions, options);
        assert.notEqual(receivedOptions, options);
        assert.equal(res.ok, true);
        assert.equal(res.code, 'ok');
        assert.equal(res.result, rawResult);
        assert.deepEqual(res.rows, rawResult.rows);
        assert.deepEqual(res.columns, rawResult.columns);
        assert.deepEqual(res.values, rawResult.values);
        assert.equal(res.rowCount, 1);
    });

    // 3. Fresh matching diagnostic attached; stale old / wrong-method diagnostics isolated
    let calledAt = 0;
    let freshReads = 0;
    await withGlobals(makeWin({
        querySql() { calledAt = Date.now(); return null; },
        getLastSqlApiError() { freshReads += 1; return { method: 'querySql', code: 'alias_conflict', message: '表别名存在冲突', at: calledAt }; },
    }), async () => {
        const res = await mod.querySqlViaApi('SELECT row_id FROM global_state');
        assert.equal(freshReads, 1);
        assert.equal(res.ok, false);
        assert.equal(res.code, 'alias_conflict');
        assert.equal(res.message, '表别名存在冲突');
        assert.deepEqual(res.sqlApiError, { method: 'querySql', code: 'alias_conflict', message: '表别名存在冲突', at: calledAt });
    });

    await withGlobals(makeWin({
        queryTableRows: () => null,
        getLastSqlApiError: () => ({ method: 'queryTableRows', code: 'old_error', message: '上一次查询留下的错误', at: 1 }),
    }), async () => {
        const res = await mod.queryTableRowsViaApi({ tableName: 'global_state' });
        assert.equal(res.ok, false);
        assert.equal(res.code, 'query_failed');
        assert.equal(Object.hasOwn(res, 'sqlApiError'), false);
    });

    let wrongAt = 0;
    await withGlobals(makeWin({
        querySql() { wrongAt = Date.now(); return null; },
        getLastSqlApiError: () => ({ method: 'queryTableRows', code: 'wrong_method', message: '其他查询留下的错误', at: wrongAt }),
    }), async () => {
        const res = await mod.querySqlViaApi('SELECT cur_time FROM global_state');
        assert.equal(res.ok, false);
        assert.equal(res.code, 'query_failed');
        assert.equal(Object.hasOwn(res, 'sqlApiError'), false);
    });
}

runSuite('sql-repository-read-behavior', [
    ['readiness signal, declarative pass-through & sticky diagnostic isolation', runReadBehaviorChecks],
]);
