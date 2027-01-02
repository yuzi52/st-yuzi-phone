const {
    assert,
    importModule,
    readSource,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');

const okResp = () => ({ ok: true, code: 'ok', rows: [], columns: [], values: [], rowCount: 0 });
const failResp = (code, message = code) => ({ ok: false, code, message, rows: [], columns: [], values: [], rowCount: 0 });

async function runChronicleResolver(resolveContext, responses = {}, availabilityByTable = {}) {
    const calls = [];
    const result = await resolveContext({
        getTableAvailability: async (tableName) => availabilityByTable[tableName] || { status: 'present' },
        queryTableRows: async (options) => {
            calls.push({ ...options, columns: [...(options.columns || [])] });
            const resp = responses[options.tableName];
            if (typeof resp === 'function') return resp(options, calls);
            return resp || failResp('table_not_found', `${options.tableName} missing`);
        },
    });
    return { result, calls };
}

async function testChronicleContextResolverAndBoundaries() {
    const sourceMod = await importModule('modules/phone-core/derived-fields/chronicle-today-relation.js');
    const sqlMod = await importModule('modules/phone-core/derived-fields/chronicle-today-relation-sql.js');
    const resolveContext = sourceMod.resolveChronicleTodayRelationContext;

    assert.equal(typeof resolveContext, 'function');
    assert.deepEqual(sqlMod.CHRONICLE_TODAY_RELATION_ANCHOR_TABLES, ['quanjushujubiao', 'global_state', 'current_status', 'sheet_quan_ju_shu_ju_biao']);
    assert.deepEqual(sqlMod.CHRONICLE_TODAY_RELATION_TABLES, ['jiyaobiao', 'chronicle', 'sheet_ji_yao_biao']);
    assert.deepEqual(sqlMod.CHRONICLE_TODAY_RELATION_ANCHOR_REQUIRED_COLUMNS, ['row_id', 'cur_time']);
    assert.deepEqual(sqlMod.CHRONICLE_TODAY_RELATION_REQUIRED_COLUMNS, ['row_id', 'time_span', 'today_relation']);

    // 1. Pinyin preferred, stops before probing legacy tables
    const preferred = await runChronicleResolver(resolveContext, { jiyaobiao: okResp(), quanjushujubiao: okResp() });
    assert.deepEqual(preferred.result, { status: 'ready', context: { chronicleTable: 'jiyaobiao', anchorTable: 'quanjushujubiao' } });
    assert.deepEqual(preferred.calls, [
        { tableName: 'jiyaobiao', columns: [...sqlMod.CHRONICLE_TODAY_RELATION_REQUIRED_COLUMNS], limit: 1 },
        { tableName: 'quanjushujubiao', columns: [...sqlMod.CHRONICLE_TODAY_RELATION_ANCHOR_REQUIRED_COLUMNS], limit: 1 },
    ]);

    // 2. Column missing falls back to next candidate (chronicle / global_state)
    const targetFb = await runChronicleResolver(resolveContext, {
        jiyaobiao: failResp('column_not_resolved', 'jiyaobiao.time_span missing'),
        chronicle: okResp(),
        quanjushujubiao: okResp(),
    });
    assert.deepEqual(targetFb.result, { status: 'ready', context: { chronicleTable: 'chronicle', anchorTable: 'quanjushujubiao' } });
    assert.deepEqual(targetFb.calls.map((c) => c.tableName), ['jiyaobiao', 'chronicle', 'quanjushujubiao']);

    const anchorFb = await runChronicleResolver(resolveContext, {
        jiyaobiao: okResp(),
        quanjushujubiao: failResp('column_not_resolved', 'quanjushujubiao.cur_time missing'),
        global_state: okResp(),
    });
    assert.deepEqual(anchorFb.result, { status: 'ready', context: { chronicleTable: 'jiyaobiao', anchorTable: 'global_state' } });
    assert.deepEqual(anchorFb.calls.map((c) => c.tableName), ['jiyaobiao', 'quanjushujubiao', 'global_state']);

    // 3. Absent pinyin skipped silently without queryTableRows; sheet_* fallback works
    const legacyFb = await runChronicleResolver(
        resolveContext,
        { chronicle: okResp(), global_state: okResp() },
        { jiyaobiao: { status: 'absent' }, quanjushujubiao: { status: 'absent' } },
    );
    assert.deepEqual(legacyFb.result, { status: 'ready', context: { chronicleTable: 'chronicle', anchorTable: 'global_state' } });
    assert.deepEqual(legacyFb.calls.map((c) => c.tableName), ['chronicle', 'global_state']);

    const sheetFb = await runChronicleResolver(
        resolveContext,
        { sheet_ji_yao_biao: okResp(), sheet_quan_ju_shu_ju_biao: okResp() },
        {
            jiyaobiao: { status: 'absent' },
            chronicle: { status: 'absent' },
            quanjushujubiao: { status: 'absent' },
            global_state: { status: 'absent' },
            current_status: { status: 'absent' },
        },
    );
    assert.deepEqual(sheetFb.result, { status: 'ready', context: { chronicleTable: 'sheet_ji_yao_biao', anchorTable: 'sheet_quan_ju_shu_ju_biao' } });
    assert.deepEqual(sheetFb.calls.map((c) => c.tableName), ['sheet_ji_yao_biao', 'sheet_quan_ju_shu_ju_biao']);

    // 4. All anchors missing / chronicle missing / unavailable snapshot / runtime_not_ready / schema-blocked / transient error
    const noAnchors = await runChronicleResolver(
        resolveContext,
        { chronicle: okResp() },
        {
            jiyaobiao: { status: 'absent' },
            sheet_ji_yao_biao: { status: 'absent' },
            quanjushujubiao: { status: 'absent' },
            global_state: { status: 'absent' },
            current_status: { status: 'absent' },
            sheet_quan_ju_shu_ju_biao: { status: 'absent' },
        },
    );
    assert.deepEqual(noAnchors.result, { status: 'completed' });
    assert.deepEqual(noAnchors.calls.map((c) => c.tableName), ['chronicle']);

    const noChronicle = await runChronicleResolver(
        resolveContext,
        {},
        { jiyaobiao: { status: 'absent' }, chronicle: { status: 'absent' }, sheet_ji_yao_biao: { status: 'absent' } },
    );
    assert.deepEqual(noChronicle.result, { status: 'completed' });
    assert.deepEqual(noChronicle.calls, []);

    const unavail = await runChronicleResolver(resolveContext, {}, { jiyaobiao: { status: 'unavailable' } });
    assert.deepEqual(unavail.result, { status: 'runtime-not-ready' });
    assert.deepEqual(unavail.calls, []);

    const notReady = await runChronicleResolver(resolveContext, { jiyaobiao: failResp('runtime_not_ready', 'warming') });
    assert.deepEqual(notReady.result, { status: 'runtime-not-ready' });

    const blocked = await runChronicleResolver(
        resolveContext,
        {
            jiyaobiao: okResp(),
            global_state: failResp('column_not_resolved', 'cur_time missing'),
            current_status: failResp('alias_conflict', 'ambiguous'),
        },
        { quanjushujubiao: { status: 'absent' } },
    );
    assert.equal(blocked.result.status, 'completed');
    assert.equal(blocked.result.warning?.action, 'chronicle-today-relation.schema-blocked');
    assert.deepEqual(blocked.result.warning?.context?.failures?.map((f) => f.tableName), ['global_state', 'current_status']);

    const transient = failResp('query_failed', 'temporary read failure');
    const qFail = await runChronicleResolver(resolveContext, { jiyaobiao: okResp(), quanjushujubiao: transient });
    assert.equal(qFail.result.status, 'query-failed');
    assert.equal(qFail.result.result, transient);

    // Architectural isolation guardrails
    const src = readSource('modules/phone-core/derived-fields/chronicle-today-relation.js');
    const sqlSrc = readSource('modules/phone-core/derived-fields/chronicle-today-relation-sql.js');
    assert.ok(src.includes("from '../data-api.js'"));
    for (const forbidden of [
        'updateTableCell', 'date-relation.js', 'getTableData', 'processTableData',
        'collectChronicleUpdates', 'applyChronicleUpdates', 'AutoCardUpdaterAPI',
        'window.parent', 'executeSqlBatch', 'executeSql(', '小日历表',
    ]) {
        assert.ok(!src.includes(forbidden), `纪要派生器不得残留 ${forbidden}`);
    }
    for (const forbidden of [
        'sqlite_master', 'pragma_table_info', 'probeSqliteCapabilityViaApi',
        'buildChronicleTodayRelationSchemaGateSql', 'buildChronicleTodayRelationAnchorTableSql',
    ]) {
        assert.ok(!`${src}\n${sqlSrc}`.includes(forbidden), `纪要派生链路不得残留 ${forbidden}`);
    }
}

async function testChronicleSqlBuilderAndBucketContract() {
    const mod = await importModule('modules/phone-core/derived-fields/chronicle-today-relation-sql.js');
    const sigSql = mod.buildChronicleTodayRelationSignatureSql();
    const updSql = mod.buildChronicleTodayRelationUpdateSql();
    const dbgSql = mod.buildChronicleInvalidTimeSpanDebugSql();
    const curSigSql = mod.buildChronicleTodayRelationSignatureSql('current_status');
    const curUpdSql = mod.buildChronicleTodayRelationUpdateSql('current_status');
    const pySigSql = mod.buildChronicleTodayRelationSignatureSql('quanjushujubiao', 'jiyaobiao');
    const pyUpdSql = mod.buildChronicleTodayRelationUpdateSql('quanjushujubiao', 'jiyaobiao');
    const pyDbgSql = mod.buildChronicleInvalidTimeSpanDebugSql('jiyaobiao');
    const allSql = [sigSql, updSql, dbgSql, curSigSql, curUpdSql, pySigSql, pyUpdSql, pyDbgSql].join('\n');

    for (const [sql, anchor] of [[sigSql, 'global_state'], [curSigSql, 'current_status'], [pySigSql, 'quanjushujubiao']]) {
        for (const snippet of [
            `FROM ${anchor}`,
            'SELECT CAST(row_id AS TEXT) || char(31) || time_span AS source_part',
            'SELECT CAST(row_id AS TEXT) || char(31) || time_span || char(31) || today_relation AS signature_part',
            'pending_updates AS (',
            'COALESCE((SELECT COUNT(*) FROM pending_updates), 0) AS pending_update_count',
        ]) {
            assert.ok(sql.includes(snippet), `signature SQL (${anchor}) 缺少 ${snippet}`);
        }
    }
    assert.ok(pySigSql.includes('FROM jiyaobiao') && pyUpdSql.includes('UPDATE jiyaobiao') && pyDbgSql.includes('FROM jiyaobiao'));
    assert.ok(updSql.includes('row_id AS target_row_id') && updSql.includes('FROM computed_relation') && updSql.includes('WHERE row_id = computed_relation.target_row_id'));
    assert.ok(!updSql.includes('chronicle.row_id'));
    assert.ok(!/;\s*\S/.test(sigSql) && !/;\s*\S/.test(updSql) && !/;\s*\S/.test(dbgSql));
    assert.throws(() => mod.buildChronicleTodayRelationSignatureSql('行号'), /Unsupported chronicle today_relation anchor table/);
    assert.throws(() => mod.buildChronicleTodayRelationUpdateSql('chronicle; DROP TABLE chronicle'), /Unsupported chronicle today_relation anchor table/);

    const signedDateSql = (expr) => `date(SUBSTR(TRIM(${expr}), 1, CASE WHEN SUBSTR(TRIM(${expr}), 1, 1) = '-' THEN 11 ELSE 10 END))`;
    for (const snippet of [
        signedDateSql('cur_time'),
        `WHEN INSTR(time_span, '~') > 0 THEN ${signedDateSql("SUBSTR(time_span, INSTR(time_span, '~') + 1)")}`,
        signedDateSql('time_span'),
        '一周', '半个月', '三周', '半年',
    ]) {
        assert.ok(allSql.includes(snippet), `SQL builder 缺少 ${snippet}`);
    }
    for (const sql of [sigSql, updSql]) {
        for (const snippet of ['endpoint_relations AS (', 'julianday(COALESCE(start_date, target_date))', 'WHEN start_relation = end_relation THEN end_relation', "ELSE start_relation || ' ~ ' || end_relation"]) {
            assert.ok(sql.includes(snippet));
        }
    }

    const buckets = [
        [-720, '两年后'], [-540, '一年半后'], [-360, '一年后'], [-180, '半年后'], [-179, '五个半月后'],
        [-30, '一个月后'], [-29, '29天后'], [-22, '22天后'], [-21, '三周后'], [-20, '20天后'],
        [-16, '16天后'], [-15, '半个月后'], [-14, '14天后'], [-8, '8天后'], [-7, '一周后'],
        [-6, '6天后'], [-4, '4天后'], [-3, '3天后'], [-2, '后天'], [-1, '明天'], [0, '今天'],
        [1, '昨天'], [2, '前天'], [3, '3天前'], [4, '4天前'], [6, '6天前'], [7, '一周前'],
        [8, '8天前'], [14, '14天前'], [15, '半个月前'], [16, '16天前'], [20, '20天前'],
        [21, '三周前'], [22, '22天前'], [29, '29天前'], [30, '一个月前'], [45, '一个半月前'],
        [60, '两个月前'], [165, '五个半月前'], [179, '五个半月前'], [180, '半年前'],
        [359, '半年前'], [360, '一年前'], [540, '一年半前'], [720, '两年前'],
    ];
    for (const [diffDays, expected] of buckets) {
        const actual = diffDays === 0 ? '今天' : mod.formatRelativeDayNumberForContract(Math.abs(diffDays), diffDays > 0 ? '前' : '后');
        assert.equal(actual, expected, `diffDays=${diffDays}`);
    }
}

async function testSqlRepositoryBehaviorBoundaries() {
    const dataApi = await importModule('modules/phone-core/data-api.js');
    for (const fn of ['querySqlViaApi', 'queryTableRowsViaApi', 'executeSqlMutationViaApi']) {
        assert.equal(typeof dataApi[fn], 'function', `data-api facade 必须导出 ${fn}`);
    }

    // executeSqlQuery fallback when querySql absent
    await withGlobals({
        window: { AutoCardUpdaterAPI: { executeSqlQuery: () => ({ rows: [{ ok: 1 }], columns: ['ok'], values: [[1]], errors: [] }) } },
    }, async () => {
        const res = await dataApi.querySqlViaApi('SELECT 1 AS ok');
        assert.equal(res.ok, true);
        assert.equal(res.rowCount, 1);
    });

    // Rejects query results with non-empty errors, success:false, or saved:false with rowCount=0
    for (const badResult of [
        { rows: [], columns: [], values: [], errors: [new Error('bad query')] },
        { rows: [], columns: [], values: [], errors: [], success: false },
        { rows: [], columns: [], values: [], errors: [], saved: false },
    ]) {
        await withGlobals({ window: { AutoCardUpdaterAPI: { querySql: () => badResult } } }, async () => {
            const res = await dataApi.querySqlViaApi('SELECT 1');
            assert.equal(res.ok, false);
            assert.equal(res.rowCount, 0);
        });
    }

    // executeSqlMutationViaApi passes clean default options {} without silent/skipSave/trackingKeys and never calls refreshDataAndWorldbook
    const mutArgs = [];
    let refreshCalls = 0;
    await withGlobals({
        window: {
            AutoCardUpdaterAPI: {
                executeSqlMutation(...args) { mutArgs.push(args); return { changes: 1, errors: [] }; },
                refreshDataAndWorldbook() { refreshCalls += 1; return true; },
            },
        },
    }, async () => {
        const res = await dataApi.executeSqlMutationViaApi('UPDATE chronicle SET today_relation = ?', ['今天']);
        assert.equal(res.ok, true);
        assert.equal(mutArgs.length, 1);
        assert.deepEqual(mutArgs[0][2], {});
        assert.equal(refreshCalls, 0);
    });

    const repoSrc = readSource('modules/phone-core/data-api/sql-repository.js');
    for (const forbidden of ['probeSqliteCapabilityViaApi', 'SELECT 1 AS ok', 'executeSqlBatch', 'api.executeSql(', 'refreshDataAndWorldbook', 'silent: true']) {
        assert.ok(!repoSrc.includes(forbidden), `sql-repository 不得包含 ${forbidden}`);
    }
}

async function testDateRelationContract() {
    const mod = await importModule('modules/phone-core/date-relation.js');
    for (const name of [
        'extractFirstDateFromTimeSpan', 'parseFirstDateFromTimeSpan',
        'extractRelationDateFromTimeSpan', 'parseRelationDateFromTimeSpan',
        'parseLeadingDateFromText', 'parseDateText', 'calculateTodayRelation',
    ]) {
        assert.equal(typeof mod[name], 'function');
    }

    assert.equal(mod.extractFirstDateFromTimeSpan('2024-04-02 18:00 ~ 2024-04-03 10:30'), '2024-04-02');
    assert.equal(mod.parseFirstDateFromTimeSpan('2024-04-02 18:00 ~ 2024-04-03 10:30')?.key, '2024-04-02');

    for (const [span, expected] of [
        ['2024-04-02 18:00 ~ 2024-04-03 10:30', '2024-04-03'],
        ['2024-04-02 18:00 ~ 2024-04-03 00:00', '2024-04-03'],
        ['2024-04-02 18:00', '2024-04-02'],
        ['2024-04-02 18:00 ~ ', '2024-04-02'],
        ['2024-04-02 18:00 ~ 未知', '2024-04-02'],
        ['丰收纪-丰收月-08 18:00 ~ 丰收纪-丰收月-09 20:30', '丰收纪-丰收月-09'],
        ['丰收月-08 18:00 ~ 丰收月-09 20:30', ''],
    ]) {
        assert.equal(mod.extractRelationDateFromTimeSpan(span), expected);
    }

    assert.equal(mod.parseRelationDateFromTimeSpan('2024-04-02 18:00 ~ 2024-04-03 10:30')?.key, '2024-04-03');
    assert.equal(mod.parseRelationDateFromTimeSpan('2024-04-02 18:00')?.key, '2024-04-02');
    assert.equal(mod.parseRelationDateFromTimeSpan('丰收月-08 18:00 ~ 丰收月-09 20:30'), null);
    assert.equal(mod.parseRelationDateFromTimeSpan('2024-04-30 18:00 ~ 2024-04-32 20:00')?.key, '2024-05-02');
    assert.equal(mod.parseRelationDateFromTimeSpan('2024-04-31 18:00 ~ 2024-04-32 20:00')?.key, '2024-05-02');
    assert.equal(mod.parseLeadingDateFromText('2026-02-31 09:00')?.key, '2026-03-03');
    assert.equal(mod.parseLeadingDateFromText('二零二六-二-三十一 09:00')?.key, '2026-03-03');
    assert.equal(mod.parseLeadingDateFromText('丰收纪-丰收月-九 17:25')?.key, '2029-03-09');
    assert.equal(mod.parseLeadingDateFromText('丰收月-09 17:25'), null);

    const today = mod.parseDateText('2024-04-03');
    const target = mod.parseRelationDateFromTimeSpan('2024-04-02 18:00 ~ 2024-04-03 10:30');
    assert.equal(mod.calculateTodayRelation(today, target), '今天');
}

runSuite('chronicle-and-date-contract', [
    ['chronicle context resolver & architectural boundaries', testChronicleContextResolverAndBoundaries],
    ['chronicle SQL builder & 45-bucket relative day contract', testChronicleSqlBuilderAndBucketContract],
    ['SQL repository behavioral boundaries', testSqlRepositoryBehaviorBoundaries],
    ['date-relation extraction, overflow, Chinese numerals & calculation', testDateRelationContract],
]);
