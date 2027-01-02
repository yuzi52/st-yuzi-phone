const {
    assert,
    importModule,
    importFresh,
    readSource,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

function createRawData() {
    return {
        sheet_1: {
            name: '纪要',
            sourceData: {
                ddl: `CREATE TABLE chronicle ( -- 纪要\n  row_id INTEGER PRIMARY KEY, -- 行号\n  content TEXT, -- 内容\n  quantity INTEGER -- 数量\n);`,
            },
            content: [['row_id', '内容', '数量'], [1, '你好你好', 7]],
        },
        sheet_2: {
            name: '其他',
            content: [['row_id', '内容'], [1, '你好']],
        },
    };
}

async function testConfigAndSchema() {
    const {
        TABLE_CONTENT_REPLACEMENT_DEFAULTS,
        normalizeTableContentReplacementSettings,
    } = await importModule('modules/table-content-replacement/config.js');
    const { defaultSettings, validateSetting, validateSettings } = await importModule('modules/settings/schema.js');

    assert.deepEqual(TABLE_CONTENT_REPLACEMENT_DEFAULTS, { global: { enabled: false, rules: [] }, tableRules: [] });

    const normalized = normalizeTableContentReplacementSettings({
        global: { enabled: 1, rules: [{ id: 'global-1', source: '  你好  ', target: '不好' }] },
        tableRules: [{
            mappingId: 'mapping-1',
            sheetKey: 'sheet_1',
            tableNameSnapshot: '纪要',
            enabled: true,
            rules: [{ id: 'table-1', source: '\n旧词', target: '新词\n' }],
        }],
    });
    assert.deepEqual(normalized, {
        global: { enabled: true, rules: [{ id: 'global-1', source: '  你好  ', target: '不好' }] },
        tableRules: [{
            mappingId: 'mapping-1',
            sheetKey: 'sheet_1',
            tableNameSnapshot: '纪要',
            enabled: true,
            rules: [{ id: 'table-1', source: '\n旧词', target: '新词\n' }],
        }],
    });

    const dedup = normalizeTableContentReplacementSettings({
        tableRules: [
            { mappingId: 'same', sheetKey: 'sheet_1', tableNameSnapshot: '纪要', rules: [] },
            { mappingId: 'same', sheetKey: 'sheet_2', tableNameSnapshot: '其他', rules: [] },
            { mappingId: 'other', sheetKey: 'sheet_1', tableNameSnapshot: '纪要', rules: [] },
        ],
    });
    assert.deepEqual(dedup.tableRules.map((a) => [a.mappingId, a.sheetKey]), [['same', 'sheet_1']]);
    assert.deepEqual(defaultSettings.tableContentReplacement, TABLE_CONTENT_REPLACEMENT_DEFAULTS);
    assert.deepEqual(validateSettings({ tableContentReplacement: normalized }).tableContentReplacement, normalized);
    assert.deepEqual(validateSetting('tableContentReplacement', normalized).value, normalized);
    assert.deepEqual(normalizeTableContentReplacementSettings(null), TABLE_CONTENT_REPLACEMENT_DEFAULTS);
}

async function testRulesAndSql() {
    const {
        validateReplacementRule,
        validateReplacementRules,
        applyLiteralRulesToRow,
    } = await importModule('modules/table-content-replacement/rules.js');
    const { buildTableReplacementMutation } = await importModule('modules/table-content-replacement/sql.js');

    assert.deepEqual(validateReplacementRule({ source: '你好', target: '你好' }), { valid: false, code: 'source_target_equal' });
    assert.deepEqual(validateReplacementRule({ source: '你好', target: '你好呀' }), { valid: false, code: 'target_contains_source' });
    assert.equal(validateReplacementRule({ source: '  ', target: '' }).valid, true);
    assert.deepEqual(
        validateReplacementRules([
            { id: 'a', source: '同名', target: '一' },
            { id: 'b', source: '同名', target: '二' },
        ]).map((e) => e.code),
        ['duplicate_source', 'duplicate_source'],
    );
    assert.deepEqual(
        applyLiteralRulesToRow(['你好你好', 42, 'row-1'], ['内容', '数量', 'row_id'], [{ source: '你好', target: '不好' }]),
        { row: ['不好不好', 42, 'row-1'], changedCellCount: 1 },
    );

    const mutation = buildTableReplacementMutation({
        tableName: 'sheet_1',
        headers: ['内容', '数量', 'row_id', '备注'],
        textColumnIndexes: [0, 3],
        rules: [{ source: '你好', target: '不好' }, { source: '：', target: ':' }],
    });
    assert.deepEqual(mutation.columns, ['内容', '备注']);
    assert.deepEqual(mutation.params, ['你好', '不好', '：', ':', '你好', '不好', '：', ':', '你好', '：', '你好', '：']);
    assert.ok(mutation.sql.includes('UPDATE "sheet_1" SET'));
    assert.ok(mutation.sql.includes('CASE WHEN typeof("内容") = \'text\''));
    assert.ok(mutation.sql.includes('REPLACE(REPLACE("内容", ?, ?), ?, ?)'));
    assert.ok(mutation.sql.includes('typeof("内容") = \'text\' AND instr("内容", ?) > 0'));
    assert.ok(!mutation.sql.includes('row_id'));

    const mapped = buildTableReplacementMutation({
        tableName: 'sheet_OptionsNew',
        headers: ['row_id', '选项一', '选项二', '选项三'],
        textColumnIndexes: [1, 2, 3],
        ddl: `CREATE TABLE options ( -- 选项表\n  row_id INTEGER PRIMARY KEY, -- 行号\n  option_1 TEXT NOT NULL, -- 选项一\n  option_2 TEXT NOT NULL, -- 选项二\n  option_3 TEXT NOT NULL -- 选项三\n);`,
        rules: [{ source: '。', target: '，' }],
    });
    assert.deepEqual(mapped.columns, ['option_1', 'option_2', 'option_3']);
    assert.ok(mapped.sql.includes('"option_1"') && !mapped.sql.includes('"选项一"'));
    assert.equal(buildTableReplacementMutation({ tableName: 'sheet_1', headers: ['内容'], textColumnIndexes: [0], rules: [] }), null);
}

async function testServiceApplyAndLifecycle() {
    const { createTableContentReplacementService } = await importModule('modules/table-content-replacement/service.js');
    const updates = new Set();
    const fills = new Set();
    const mutations = [];
    const settings = {
        tableContentReplacement: {
            global: { enabled: true, rules: [{ id: 'g1', source: '你好', target: '不好' }] },
            tableRules: [{
                mappingId: 'm1',
                sheetKey: 'sheet_1',
                tableNameSnapshot: '纪要',
                enabled: true,
                rules: [{ id: 't1', source: '不好', target: '欢迎' }],
            }],
        },
    };
    const makeSub = (set) => (cb) => { set.add(cb); return () => set.delete(cb); };

    const service = createTableContentReplacementService({
        getSettings: () => settings,
        getTableData: () => createRawData(),
        executeSqlMutation: async (sql, params, options) => {
            mutations.push({ sql, params, options });
            return { ok: true, changes: 1 };
        },
        subscribeTableUpdate: makeSub(updates),
        subscribeTableFillStart: makeSub(fills),
        setTimeout: (cb) => { cb(); return 1; },
        clearTimeout: () => {},
        debounceMs: 0,
    });

    assert.deepEqual(await service.applyArea({ kind: 'table', mappingId: 'm1' }), { ok: true, changedCellCount: 1, tableCount: 1 });
    assert.equal(mutations.length, 1);
    assert.ok(mutations[0].sql.includes('UPDATE "sheet_1"') && mutations[0].sql.includes('REPLACE(REPLACE("content"'));
    assert.deepEqual(mutations[0].options, { targetSheetKeys: ['sheet_1'], silent: true });

    mutations.length = 0;
    assert.deepEqual(await service.applyArea({ kind: 'global' }), { ok: true, changedCellCount: 2, tableCount: 2 });
    assert.deepEqual(mutations.map((item) => item.options?.targetSheetKeys), [['sheet_1'], ['sheet_2']]);

    // Debounce + fill-in-progress guard + subscription cleanup
    let rawData = createRawData();
    const queuedTimers = [];
    mutations.length = 0;
    const eventService = createTableContentReplacementService({
        getSettings: () => settings,
        getTableData: () => rawData,
        executeSqlMutation: async (sql, params, options) => {
            mutations.push({ sql, params, options });
            return { ok: true, changes: 1 };
        },
        subscribeTableUpdate: makeSub(updates),
        subscribeTableFillStart: makeSub(fills),
        setTimeout: (callback) => { const t = { callback, active: true }; queuedTimers.push(t); return t; },
        clearTimeout: (t) => { if (t) t.active = false; },
        debounceMs: 50,
    });
    eventService.start();
    const updateListener = [...updates].at(-1);
    const fillListener = [...fills].at(-1);
    fillListener();
    rawData = createRawData();
    rawData.sheet_2.content[1][1] = '新的你好';
    updateListener(rawData);
    assert.equal(mutations.length, 0);
    assert.equal(queuedTimers.length, 1);
    updateListener(rawData);
    assert.equal(queuedTimers.length, 2);
    if (queuedTimers.at(-1).active) queuedTimers.at(-1).callback();
    await new Promise((r) => setImmediate(r));
    assert.equal(mutations.length, 1);
    eventService.stop();

    service.start();
    assert.equal(updates.size, 1);
    assert.equal(fills.size, 1);
    service.stop();
    assert.equal(updates.size, 0);
    assert.equal(fills.size, 0);

    const silentFailure = createTableContentReplacementService({
        getSettings: () => settings,
        getTableData: () => createRawData(),
        executeSqlMutation: async () => { throw new Error('expected failure'); },
    });
    const failed = await silentFailure.applyArea({ kind: 'table', mappingId: 'm1' });
    assert.equal(failed.ok, false);
    assert.equal(failed.error, undefined);
}

async function testServiceConcurrencyAndOverrides() {
    const { createTableContentReplacementService } = await importModule('modules/table-content-replacement/service.js');
    const { enqueueTableMutation, getPendingTableMutationCount } = await importModule('modules/phone-core/data-api/mutation-queue.js');

    // 1. Targeted tracking (no serialization of unrelated sheets, rename fallback, global expansion)
    const trackedData = createRawData();
    let unrelatedReads = 0;
    trackedData.sheet_2.content.toJSON = function () { unrelatedReads += 1; return [...this]; };
    const rule = { source: '你好', target: '欢迎' };
    const trackedConfig = { tableRules: [{ enabled: true, sheetKey: 'sheet_1', tableNameSnapshot: '纪要', rules: [rule] }] };
    let onUpdate, onSettings;
    const trackedService = createTableContentReplacementService({
        getSettings: () => ({ tableContentReplacement: trackedConfig }),
        getTableData: () => trackedData,
        subscribeTableUpdate(fn) { onUpdate = fn; return () => {}; },
        subscribeSettings(fn) { onSettings = fn; return () => {}; },
        subscribeTableFillStart: () => () => {},
        setTimeout: () => 1,
        clearTimeout() {},
    });
    trackedService.start();
    onUpdate(trackedData);
    onUpdate({ sheetKey: 'sheet_2', content: trackedData.sheet_2.content });
    assert.deepEqual(trackedService.getState().pendingSheetKeys, []);
    assert.equal(unrelatedReads, 0);
    trackedData.sheet_new = trackedData.sheet_1;
    delete trackedData.sheet_1;
    onUpdate(trackedData);
    assert.deepEqual(trackedService.getState().pendingSheetKeys, ['sheet_new']);
    trackedConfig.global = { enabled: true, rules: [rule] };
    onSettings({ key: 'tableContentReplacement' });
    trackedData.sheet_2.content[1][1] = '新的你好';
    onUpdate(trackedData);
    assert.ok(trackedService.getState().pendingSheetKeys.includes('sheet_2'));
    trackedService.stop();

    // 2. Stop cancels queued mutation before hitting DB
    const gate = createDeferred();
    let dbWrites = 0;
    await withGlobals({
        window: { AutoCardUpdaterAPI: { executeSqlMutation() { dbWrites += 1; return { changes: 1, errors: [] }; } } },
    }, async () => {
        const queuedService = createTableContentReplacementService({
            getSettings: () => ({ tableContentReplacement: { global: { enabled: true, rules: [rule] } } }),
            getTableData: createRawData,
            subscribeTableUpdate: () => () => {},
            subscribeTableFillStart: () => () => {},
            subscribeSettings: () => () => {},
        });
        try {
            queuedService.start();
            const blocked = enqueueTableMutation('hold', () => gate.promise);
            const result = queuedService.applyArea({ kind: 'global' });
            await new Promise((r) => setImmediate(r));
            assert.equal(getPendingTableMutationCount(), 2);
            queuedService.stop();
            gate.resolve();
            await blocked;
            assert.equal((await result).code, 'cancelled');
            assert.equal(dbWrites, 0);
        } finally {
            gate.resolve();
            queuedService.stop();
        }
    });

    // 3. Fill starting mid-replacement invalidates stale snapshot and retries next sheet
    const fillData = createRawData();
    const writes = [];
    let update, fill, timer;
    const fillService = createTableContentReplacementService({
        getSettings: () => ({ tableContentReplacement: { global: { enabled: true, rules: [rule] } } }),
        getTableData: () => fillData,
        subscribeTableUpdate(fn) { update = fn; return () => {}; },
        subscribeTableFillStart(fn) { fill = fn; return () => {}; },
        subscribeSettings: () => () => {},
        setTimeout(fn) { timer = fn; return 1; },
        clearTimeout() { timer = null; },
        async executeSqlMutation(_sql, _params, options, canWrite) {
            const [key] = options.targetSheetKeys;
            if (key === 'sheet_2' && !writes.includes('paused')) {
                fill();
                assert.equal(canWrite(), false);
                update(fillData);
                assert.equal(canWrite(), false);
                writes.push('paused');
                return { ok: false, code: 'cancelled', cancelledBeforeStart: true };
            }
            writes.push(key);
            fillData[key].content[1][1] = fillData[key].content[1][1].replaceAll('你好', '欢迎');
            return { ok: true };
        },
    });
    fillService.start();
    for (const sheet of Object.values(fillData)) sheet.content[1][1] += '你好';
    update(fillData);
    timer();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(fillService.getState().pendingSheetKeys, ['sheet_2']);
    timer();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(writes, ['sheet_1', 'paused', 'sheet_2']);
    fillService.stop();

    // 4. Overlapping global + table rules: table rule overrides same source; disabled table falls back to global
    const overlapMutations = [];
    const overlapConfig = {
        global: { enabled: true, rules: [{ id: 'g1', source: '你好', target: '欢迎' }, { id: 'g2', source: '世界', target: '天下' }] },
        tableRules: [{
            mappingId: 'm_overlap',
            sheetKey: 'sheet_1',
            tableNameSnapshot: '纪要',
            enabled: true,
            rules: [{ id: 't1', source: '你好', target: '您好' }, { id: 't2', source: '旧词', target: '新词' }],
        }],
    };
    const overlapData = createRawData();
    overlapData.sheet_1.content[1][1] = '你好世界旧词';
    overlapData.sheet_2.content[1][1] = '你好世界';
    const overlapService = createTableContentReplacementService({
        getSettings: () => ({ tableContentReplacement: overlapConfig }),
        getTableData: () => overlapData,
        executeSqlMutation: async (sql, params, options) => {
            overlapMutations.push({ sql, params, options });
            return { ok: true, changes: 1 };
        },
    });
    assert.deepEqual(await overlapService.applyArea({ kind: 'table', mappingId: 'm_overlap' }), { ok: true, changedCellCount: 1, tableCount: 1 });
    assert.deepEqual(overlapMutations[0].params.slice(0, 6), ['世界', '天下', '你好', '您好', '旧词', '新词']);

    overlapMutations.length = 0;
    assert.deepEqual(await overlapService.applyArea({ kind: 'global' }), { ok: true, changedCellCount: 2, tableCount: 2 });
    const s2 = overlapMutations.find((m) => m.options?.targetSheetKeys?.[0] === 'sheet_2');
    assert.deepEqual(s2.params.slice(0, 4), ['你好', '欢迎', '世界', '天下']);

    overlapMutations.length = 0;
    overlapConfig.tableRules[0].enabled = false;
    assert.deepEqual(await overlapService.applyArea({ kind: 'global' }), { ok: true, changedCellCount: 2, tableCount: 2 });
    const s1Fallback = overlapMutations.find((m) => m.options?.targetSheetKeys?.[0] === 'sheet_1');
    assert.deepEqual(s1Fallback.params.slice(0, 4), ['你好', '欢迎', '世界', '天下']);
}

async function testBackgroundIsolation() {
    const background = await importFresh('modules/phone-core/background-services.js', 'tcr-bg');
    const logs = [];
    try {
        background.__test__setPhoneBackgroundServiceDeps({
            startChronicle: () => true,
            stopChronicle: () => true,
            startSmallCalendar: () => true,
            stopSmallCalendar: () => true,
            startTableContentReplacement: () => { throw new Error('replacement start failure'); },
            stopTableContentReplacement: () => { throw new Error('replacement stop failure'); },
            logger: { warn: (e) => logs.push(e), debug: (e) => logs.push(e) },
        });
        assert.equal(background.startPhoneBackgroundServices('silent-replacement'), true);
        assert.equal(background.isPhoneBackgroundServicesStarted(), true);
        background.stopPhoneBackgroundServices('silent-replacement');
        assert.equal(background.isPhoneBackgroundServicesStarted(), false);
        assert.equal(logs.some((e) => String(e?.action || '').includes('table-content-replacement')), false);
    } finally {
        background.__test__resetPhoneBackgroundServices();
    }
}

async function testSettingsServiceAndIntegration() {
    const { createTableContentReplacementSettingsService } = await importModule('modules/settings-app/services/table-content-replacement.js');
    let storedConfig = {
        global: { enabled: true, rules: [{ id: 'g1', source: '你好', target: '不好' }] },
        tableRules: [
            { mappingId: 'm1', sheetKey: 'sheet_1', tableNameSnapshot: '纪要', enabled: false, rules: [{ id: 't1', source: '旧词', target: '新词' }] },
            { mappingId: 'm2', sheetKey: 'sheet_missing', tableNameSnapshot: '未来表', enabled: true, rules: [] },
        ],
    };
    const saved = [];
    const applied = [];
    const service = createTableContentReplacementSettingsService({
        getPhoneSettings: () => ({ tableContentReplacement: storedConfig }),
        savePhoneSetting: (key, value) => { saved.push({ key, value }); storedConfig = value; return true; },
        tableReader: async () => ({
            sheet_1: { name: '纪要', content: [['row_id', '内容'], [1, '你好']], orderNo: 2 },
            sheet_2: { name: '其他', content: [['row_id', '内容'], [1, '别动']], orderNo: 3 },
        }),
        replacementService: {
            applyArea: async (area) => { applied.push(area); return { ok: true, changedCellCount: 3, tableCount: area.kind === 'global' ? 2 : 1 }; },
        },
    });

    const vm = await service.loadViewModel();
    assert.equal(vm.status, 'ready');
    assert.deepEqual(vm.tables.map((t) => [t.sheetKey, t.tableName, t.status]), [['sheet_1', '纪要', 'available'], ['sheet_2', '其他', 'available']]);
    assert.equal(vm.tableRules[1].status, 'missing');

    const draft = {
        ...vm.config,
        tableRules: vm.config.tableRules.map((a) => (a.mappingId === 'm1' ? { ...a, enabled: true, rules: [{ id: 't1', source: '旧词', target: '新词' }] } : a)),
    };
    assert.equal((await service.saveArea({ kind: 'table', mappingId: 'm1', config: draft })).ok, true);
    assert.deepEqual(saved.map((i) => i.key), ['tableContentReplacement']);
    assert.deepEqual(applied, [{ kind: 'table', mappingId: 'm1' }]);
    assert.equal(storedConfig.tableRules.find((a) => a.mappingId === 'm1').enabled, true);

    const invalid = await service.saveArea({
        kind: 'global',
        config: { ...storedConfig, global: { enabled: true, rules: [{ id: 'bad', source: '同', target: '同名' }] } },
    });
    assert.equal(invalid.ok, false);
    assert.equal(saved.length, 1);
    assert.equal(applied.length, 1);

    const disabled = await service.saveArea({
        kind: 'table',
        mappingId: 'm1',
        config: { ...storedConfig, tableRules: storedConfig.tableRules.map((a) => (a.mappingId === 'm1' ? { ...a, enabled: false } : a)) },
    });
    assert.equal(disabled.ok, true);
    assert.equal(applied.length, 1);

    const deleted = await service.deleteArea({
        mappingId: 'm1',
        config: { ...storedConfig, tableRules: storedConfig.tableRules.filter((a) => a.mappingId !== 'm1') },
    });
    assert.equal(deleted.ok, true);
    assert.equal(applied.length, 1);
    assert.equal(storedConfig.tableRules.some((a) => a.mappingId === 'm1'), false);

    const added = await service.saveArea({
        kind: 'table',
        mappingId: 'm3',
        config: {
            ...storedConfig,
            tableRules: [...storedConfig.tableRules, { mappingId: 'm3', sheetKey: 'sheet_2', tableNameSnapshot: '其他', enabled: false, rules: [{ id: 't3', source: '旧', target: '新' }] }],
        },
    });
    assert.equal(added.ok, true);
    assert.equal(storedConfig.tableRules.some((a) => a.mappingId === 'm3'), true);

    // Settings home integration & page lifecycle contract
    const { createTableContentReplacementPageRenderers } = await importModule('modules/settings-app/page-renderers/table-content-replacement-renderers.js');
    const replacementPage = createTableContentReplacementPageRenderers().pages.table_content_replacement.createPage();
    for (const method of ['mount', 'update', 'dispose']) {
        assert.equal(typeof replacementPage[method], 'function');
    }

    const { buildSettingsHomePageHtml } = await importModule('modules/settings-app/layout/page-builders/overview-builders.js');
    const homeHtml = buildSettingsHomePageHtml({ contentPresetFullPageRuntimeEnabled: true });
    const order = [
        'appearance', 'beautify', 'button_style', 'worldbook_reading',
        'image_generation', 'api_presets', 'ai_instruction_presets', 'table_content_replacement',
    ].map((entry) => homeHtml.indexOf(`data-entry="${entry}"`));
    assert.ok(order.every((i) => i >= 0));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.equal((homeHtml.match(/phone-settings-profile-action-group"/g) || []).length, 3);
    const disabledHomeHtml = buildSettingsHomePageHtml({ contentPresetFullPageRuntimeEnabled: false });
    assert.equal((disabledHomeHtml.match(/phone-settings-profile-action-group"/g) || []).length, 3);
    assert.match(disabledHomeHtml, /data-entry="table_content_replacement"/u);

    const pageSrc = readSource('modules/settings-app/pages/table-content-replacement.js');
    assert.match(pageSrc, /state\.activeConfig\s*=\s*cloneConfig\(viewModel\?\.config/u);
    assert.match(pageSrc, /state\.activeConfig\s*=\s*mergeSavedScope/u);
    const bgSrc = readSource('modules/phone-core/background-services.js');
    assert.match(bgSrc, /runtime\.running = chronicleStarted && smallStarted/u);
    assert.match(bgSrc, /export function applyTableContentReplacementArea/u);
}

runSuite('table-content-replacement-contract', [
    ['config & settings schema normalization', testConfigAndSchema],
    ['rule validation & SQL generation', testRulesAndSql],
    ['service apply, debounce & lifecycle', testServiceApplyAndLifecycle],
    ['targeted tracking, queue cancel, fill guard & rule override', testServiceConcurrencyAndOverrides],
    ['background service silent isolation', testBackgroundIsolation],
    ['settings service & home integration', testSettingsServiceAndIntegration],
]);
