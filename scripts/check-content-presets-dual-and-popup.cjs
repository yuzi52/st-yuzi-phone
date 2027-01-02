const {
    assert,
    importModule,
    importFresh,
    waitUntil,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeEvent, installFakeDom } = require('./helpers/fake-dom.cjs');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');

const immediateTurn = () => new Promise((resolve) => setImmediate(resolve));

function createDualAppFiles() {
    return {
        'pages/page.html': { mimeType: 'text/html', encoding: 'text', content: '<main></main>' },
        'pages/page.css': { mimeType: 'text/css', encoding: 'text', content: ':host{}' },
        'pages/page.mjs': { mimeType: 'text/javascript', encoding: 'text', content: 'export function mount(context) {}' },
        'popups/card.html': { mimeType: 'text/html', encoding: 'text', content: '<article></article>' },
        'popups/card.css': { mimeType: 'text/css', encoding: 'text', content: ':host{}' },
        'popups/card.mjs': { mimeType: 'text/javascript', encoding: 'text', content: 'export function mount(context) {}' },
    };
}

function createBottomPresetRecord(id) {
    const manifestItem = {
        id: 'page',
        name: 'page',
        target: { tableName: '测试表', fields: ['字段'] },
        entry: { mount: 'pages/main.mjs' },
        assets: [],
    };
    const manifestDisplay = {
        id: 'popup',
        name: '测试弹窗',
        kind: 'inline',
        targets: [{ tableName: '测试表', fields: ['字段'] }],
        entry: { mount: 'pages/main.mjs' },
        assets: [],
    };
    return {
        id,
        name: id,
        version: '1.0.0',
        author: 'test',
        format: 'yuzi-beautify-preset',
        formatVersion: 3,
        apiVersion: 2,
        manifest: {
            id,
            name: id,
            version: '1.0.0',
            author: 'test',
            items: [manifestItem],
            displays: [manifestDisplay],
        },
        files: {
            'pages/main.mjs': {
                path: 'pages/main.mjs',
                mimeType: 'text/javascript',
                encoding: 'text',
                content: `export function mount(context) {
                    context.root.dataset.preset = "${id}";
                    const render = state => { context.root.dataset.value = state.rows[0]?.[1] || "empty"; };
                    render(context.getState());
                    const off = context.subscribe(render);
                    return () => off();
                }`,
            },
        },
        items: [{ ...manifestItem, target: { ...manifestItem.target, fields: ['字段'] }, entry: { ...manifestItem.entry }, assets: [], issues: [], activatable: true }],
        displays: [{ ...manifestDisplay, issues: [], activatable: true }],
        issues: [],
        importedAt: '2025-01-01T00:00:00.000Z',
    };
}

async function testDualApplicationBehaviorAndContext() {
    const [{ createBeautifyPageBehavior }, { buildBeautifyTemplatePageContext }] = await Promise.all([
        importFresh('modules/settings-app/pages/beautify-behavior.js'),
        importFresh('modules/settings-app/page-renderers/page-context-builders.js'),
    ]);

    // Context wiring check
    const pageMethods = {
        applyPreset() {},
        setQQActive() {},
        setPageActive() {},
        clearPageActive() {},
        clearAllPageActive() {},
        setPopupActive() {},
        clearPopupActive() {},
        clearAllPopupActive() {},
    };
    const context = buildBeautifyTemplatePageContext({
        common: {},
        navigation: {},
        scroll: { rerenderBeautifyKeepScroll() {} },
        feedback: { showToast() {} },
        appearance: {},
        qqV2Presets: {},
        buttonStyle: {},
        contentPresetWorkshop: {
            getSnapshot() {}, subscribe() {}, getViewModel() {}, prepareImport() {}, importPrepared() {},
            exportPreset() {}, deletePreset() {}, ...pageMethods,
        },
        worldbookReading: {},
        imageGeneration: {},
        tableContentReplacement: {},
        fullscreenOverlay: {},
    });
    for (const [name, method] of Object.entries(pageMethods)) {
        assert.equal(context.contentPresetWorkshopService[name], method, `模板工坊页面上下文必须暴露 ${name}`);
    }

    // Select change & combination conflict confirmation behavior
    const makeSelect = ({ application, sheetKey, presetId = '', itemId = '', currentValue = '' }) => ({
        dataset: { contentPresetApplication: application, sheetKey, contentPresetCurrentValue: currentValue },
        value: presetId ? (application === 'popup' ? presetId : `${presetId}:${itemId}`) : '',
        selectedOptions: presetId ? [{ dataset: { presetId, ...(application === 'page' ? { itemId } : {}) } }] : [],
        disabled: false,
        isConnected: true,
    });

    const handlers = new Map();
    const calls = [];
    const container = {
        addEventListener(type, listener) { handlers.set(type, listener); },
        removeEventListener(type) { handlers.delete(type); },
    };
    const service = {
        setPageActive: async (...args) => calls.push(['set-page', ...args]),
        clearPageActive: async (...args) => calls.push(['clear-page', ...args]),
        setPopupActive: async (...args) => {
            calls.push(['set-popup', ...args]);
            if (String(args[1]).startsWith('popup-conflict') && args[2]?.replace !== true) {
                const error = new Error('组合展示会替换其他表的弹窗美化来源，需要确认');
                error.code = 'CONTENT_PRESET_POPUP_REPLACE_CONFIRMATION_REQUIRED';
                error.conflicts = [{ sheetKey: 'sheet-tasks', previousPresetId: 'other-preset' }];
                throw error;
            }
        },
        clearPopupActive: async (...args) => calls.push(['clear-popup', ...args]),
    };
    const messages = [];
    const confirmations = [];
    const behavior = createBeautifyPageBehavior({
        container,
        runtime: { isDisposed: () => false },
        waitForCommittedRefresh: async () => {},
    }, {
        contentPresetWorkshopService: service,
        showConfirmDialog: (_container, title, message, onConfirm, confirmText, _cancelText, _runtime, options) => confirmations.push({
            title, message, onConfirm, confirmText, onCancel: options?.onCancel,
        }),
        showToast: (_container, message, isError) => messages.push([message, isError]),
    });
    const detach = behavior.attachPageInteractions();
    assert.equal(typeof handlers.get('change'), 'function');

    handlers.get('change')({ target: makeSelect({ application: 'page', sheetKey: 'sheet-square', presetId: 'page-preset', itemId: 'page-item' }) });
    await immediateTurn();
    await immediateTurn();
    assert.deepEqual(calls, [['set-page', 'sheet-square', 'page-preset', 'page-item']]);
    assert.deepEqual(messages, [['已设为当前页面美化', false]]);

    handlers.get('change')({ target: makeSelect({ application: 'popup', sheetKey: 'sheet-square', presetId: 'popup-preset', itemId: 'popup-item' }) });
    await immediateTurn();
    await immediateTurn();
    assert.deepEqual(calls.at(-1), ['set-popup', 'sheet-square', 'popup-preset']);
    assert.deepEqual(messages.at(-1), ['已设为当前弹窗美化', false]);

    handlers.get('change')({ target: makeSelect({ application: 'popup', sheetKey: 'sheet-square' }) });
    await immediateTurn();
    await immediateTurn();
    assert.deepEqual(calls.at(-1), ['clear-popup', 'sheet-square']);
    assert.deepEqual(messages.at(-1), ['该表已恢复内置展示', false]);

    const toastCountBeforeConflict = messages.length;
    const conflictSelect = makeSelect({ application: 'popup', sheetKey: 'sheet-people', presetId: 'popup-conflict', currentValue: 'popup-existing' });
    handlers.get('change')({ target: conflictSelect });
    await immediateTurn();
    await immediateTurn();
    assert.deepEqual(calls.at(-1), ['set-popup', 'sheet-people', 'popup-conflict']);
    assert.equal(confirmations.length, 1);
    assert.match(confirmations[0].title, /组合|替换/);
    assert.match(confirmations[0].message, /一起|关联|组合/);
    assert.equal(confirmations[0].confirmText, '确认一起替换');
    assert.equal(messages.length, toastCountBeforeConflict);

    confirmations[0].onCancel();
    assert.equal(conflictSelect.value, 'popup-existing');
    assert.deepEqual(calls.at(-1), ['set-popup', 'sheet-people', 'popup-conflict']);

    const confirmSelect = makeSelect({ application: 'popup', sheetKey: 'sheet-people', presetId: 'popup-conflict-confirm', currentValue: 'popup-existing' });
    handlers.get('change')({ target: confirmSelect });
    await immediateTurn();
    await immediateTurn();
    assert.equal(confirmations.length, 2);

    await confirmations[1].onConfirm();
    await immediateTurn();
    await immediateTurn();
    assert.deepEqual(calls.at(-1), ['set-popup', 'sheet-people', 'popup-conflict-confirm', { replace: true }]);
    assert.deepEqual(messages.at(-1), ['已设为当前弹窗美化', false]);

    detach();
    assert.equal(handlers.size, 0);
}

async function testDualApplicationsCatalogAndWorkshop() {
    const [
        { importContentPreset, exportContentPreset },
        matcher,
        { buildContentPresetCatalog },
        { __test__createContentPresetWorkshopService },
        indexState,
    ] = await Promise.all([
        importFresh('modules/content-presets/import-export.js'),
        importFresh('modules/content-presets/matcher.js'),
        importFresh('modules/content-presets/catalog.js'),
        importFresh('modules/content-presets/workshop-service.js'),
        importFresh('modules/content-presets/index-state.js'),
    ]);

    const files = createDualAppFiles();
    const bundle = (formatVersion, apiVersion, manifest) => ({ format: 'yuzi-beautify-preset', formatVersion, apiVersion, manifest, files });

    const legacy = importContentPreset(bundle(2, 1, {
        id: 'preset-legacy', name: '旧页面', version: '1.0.0', author: '测试者',
        items: [{ id: 'legacy-page', name: '旧页面', target: { tableName: '广场表', fields: ['内容'] }, entry: { html: 'pages/page.html', css: 'pages/page.css', mount: 'pages/page.mjs' }, assets: [] }],
    }));
    assert.equal(legacy.items[0].entry.mount, 'pages/page.mjs');
    assert.equal(matcher.listMatchingPageItems([legacy], { tableName: '广场表', headers: ['内容'] }).length, 1);
    assert.equal(matcher.listMatchingPopupDisplays([legacy], { tableName: '广场表', headers: ['内容'] }).length, 0);

    const popupOnly = importContentPreset(bundle(3, 2, {
        id: 'preset-popup', name: '正文卡片', version: '1.0.0', author: '测试者', items: [],
        displays: [
            { id: 'post-card', name: '帖子卡片', kind: 'inline', targets: [{ tableName: '广场表', fields: ['内容'] }], entry: { html: 'popups/card.html', css: 'popups/card.css', mount: 'popups/card.mjs' }, assets: [] },
            { id: 'post-detail', name: '帖子详情卡片', kind: 'inline', targets: [{ tableName: '广场表', fields: ['内容'] }], entry: { html: 'popups/card.html', css: 'popups/card.css', mount: 'popups/card.mjs' }, assets: [] },
        ],
    }));
    assert.equal(popupOnly.items.length, 0);
    assert.equal(matcher.listMatchingPageItems([popupOnly], { tableName: '广场表', headers: ['内容'] }).length, 0);
    assert.equal(matcher.listMatchingPopupDisplays([popupOnly], { tableName: '广场表', headers: ['内容'] }).length, 2);
    assert.deepEqual(importContentPreset(exportContentPreset(popupOnly)).displays, popupOnly.displays);

    const rawData = { sheet_a: { name: '广场表', content: [['内容']] } };
    const pageBinding = { sheetKey: 'sheet_a', presetId: legacy.id, itemId: 'legacy-page' };
    const popupBinding = { sheetKey: 'sheet_a', presetId: popupOnly.id };
    const [table] = buildContentPresetCatalog(rawData, [legacy, popupOnly], new Map([[pageBinding.sheetKey, pageBinding]]), new Map([[popupBinding.sheetKey, popupBinding]]));
    assert.deepEqual(table.pageCandidates.map((e) => e.itemId), ['legacy-page']);
    assert.deepEqual(table.popupCandidates.map((e) => e.presetId), ['preset-popup']);
    assert.deepEqual(table.popupCandidates[0].displays.map((e) => e.displayId), ['post-card', 'post-detail']);
    assert.deepEqual(table.pageActive, pageBinding);
    assert.deepEqual(table.popupActive, popupBinding);

    indexState.commitContentPresetIndex({ status: 'ready', metadata: new Map(), pageByTable: new Map(), popupByTable: new Map() });
    const service = __test__createContentPresetWorkshopService({
        isContentPresetFullPageRuntimeEnabled: () => true,
        enqueueContentPresetMutation: async (operation, buildPatch, afterCommit) => {
            const current = indexState.getContentPresetIndexSnapshot();
            const result = await operation();
            const patch = buildPatch(result, current);
            indexState.commitContentPresetIndex(patch.indexPatch);
            await afterCommit?.(result, current, patch);
            return result;
        },
        getContentPresetIndexSnapshot: indexState.getContentPresetIndexSnapshot,
        subscribeContentPresetIndex: indexState.subscribeContentPresetIndex,
        listPresetRecords: async () => [legacy, popupOnly],
        buildContentPresetCatalog,
        setPageActiveBinding: async (...args) => ({ sheetKey: args[0], presetId: args[1], itemId: args[2] }),
        setPopupActiveBinding: async (...args) => ({ sheetKey: args[0], presetId: args[1] }),
        clearPageActiveBinding: async () => true,
        clearPopupActiveBinding: async () => true,
        contentPresetScrollRegistry: { clearByBinding() {}, clearByPreset() {} },
        invalidateContentPresetInstances: () => {},
        convergeCurrentContentPresetRoute: async () => {},
    }, { getTableData: () => rawData });

    await service.setPageActive('sheet_a', legacy.id, 'legacy-page');
    await service.setPopupActive('sheet_a', popupOnly.id);
    const applicationView = await service.getViewModel();
    assert.equal(applicationView.tables[0].pageActive.itemId, 'legacy-page');
    assert.equal(applicationView.tables[0].popupActive.presetId, popupOnly.id);
    await service.clearPopupActive('sheet_a');
    assert.equal((await service.getViewModel()).tables[0].pageActive.itemId, 'legacy-page');
}

async function testPopupCombinationAndSourceBinding() {
    const { __test__createContentPresetWorkshopService } = await importFresh('modules/content-presets/workshop-service.js');

    // 1. Multi-table popup combination application & conflict gate
    const combo = {
        displayId: 'combo',
        display: {
            id: 'combo',
            kind: 'popup',
            targets: [
                { tableName: '人物表', fields: ['ID'] },
                { tableName: '任务表', fields: ['ID'] },
            ],
        },
    };
    const makeComboTable = (sheetKey, tableName, presetId = 'preset-combo') => ({
        sheetKey,
        tableName,
        headers: ['ID'],
        pageCandidates: [],
        popupCandidates: [{ presetId, preset: { id: presetId }, displays: [combo] }],
    });
    const makeComboService = (initialBindings = new Map()) => {
        let snapshot = { status: 'ready', error: null, metadata: new Map(), pageByTable: new Map(), popupByTable: new Map(initialBindings), activeByTable: new Map(), revision: 0 };
        const writes = [];
        const service = __test__createContentPresetWorkshopService({
            isContentPresetFullPageRuntimeEnabled: () => true,
            getContentPresetIndexSnapshot: () => snapshot,
            subscribeContentPresetIndex: () => () => {},
            listPresetRecords: async () => [],
            buildContentPresetCatalog: () => [makeComboTable('sheet_people', '人物表'), makeComboTable('sheet_tasks', '任务表')],
            setPopupActiveBindings: async (bindings) => {
                writes.push(bindings);
                return bindings.map(({ sheetKey, presetId }) => ({ sheetKey, presetId }));
            },
            enqueueContentPresetMutation: async (operation, buildPatch, afterCommit) => {
                const current = snapshot;
                const result = await operation();
                const patch = buildPatch(result, current);
                snapshot = { ...current, ...patch.indexPatch, activeByTable: patch.indexPatch.activeByTable || current.activeByTable, revision: current.revision + 1 };
                await afterCommit?.(result, current, patch);
                return result;
            },
            invalidateContentPresetInstances: async () => {},
            convergeCurrentContentPresetRoute: async () => {},
        }, { getTableData: () => ({}) });
        return { service, writes: () => writes, snapshot: () => snapshot };
    };

    const fresh = makeComboService();
    await fresh.service.setPopupActive('sheet_people', 'preset-combo');
    assert.deepEqual(fresh.writes().map((batch) => batch.map(({ sheetKey, presetId }) => ({ sheetKey, presetId }))), [[
        { sheetKey: 'sheet_people', presetId: 'preset-combo' },
        { sheetKey: 'sheet_tasks', presetId: 'preset-combo' },
    ]]);
    assert.deepEqual([...fresh.snapshot().popupByTable.keys()].sort(), ['sheet_people', 'sheet_tasks']);

    const conflicted = makeComboService(new Map([['sheet_tasks', { sheetKey: 'sheet_tasks', presetId: 'other-preset', displays: [] }]]));
    await assert.rejects(
        () => conflicted.service.setPopupActive('sheet_people', 'preset-combo'),
        (error) => error?.code === 'CONTENT_PRESET_POPUP_REPLACE_CONFIRMATION_REQUIRED' && error?.conflicts?.[0]?.sheetKey === 'sheet_tasks',
    );
    assert.equal(conflicted.writes().length, 0);
    await conflicted.service.setPopupActive('sheet_people', 'preset-combo', { replace: true });
    assert.equal(conflicted.writes().length, 1);

    // 2. Single-table popup source binding preserves displays in memory without persisting displayId
    let sourceSnapshot = { status: 'ready', error: null, metadata: new Map(), pageByTable: new Map(), popupByTable: new Map(), activeByTable: new Map(), revision: 0 };
    const calls = [];
    const sourceService = __test__createContentPresetWorkshopService({
        isContentPresetFullPageRuntimeEnabled: () => true,
        getContentPresetIndexSnapshot: () => sourceSnapshot,
        subscribeContentPresetIndex: () => () => {},
        listPresetRecords: async () => [],
        buildContentPresetCatalog: () => [{
            sheetKey: 'sheet-square',
            tableName: '广场表',
            pageCandidates: [],
            popupCandidates: [{
                presetId: 'preset-square',
                preset: { id: 'preset-square', name: '广场展示' },
                displays: [
                    { id: 'inline-card', name: '正文卡片', kind: 'inline' },
                    { id: 'floating-card', name: '浮窗', kind: 'popup' },
                ],
            }],
        }],
        setPopupActiveBinding: async (...args) => { calls.push(args); return { sheetKey: args[0], presetId: args[1] }; },
        enqueueContentPresetMutation: async (operation, buildPatch, afterCommit) => {
            const current = sourceSnapshot;
            const result = await operation();
            const patch = buildPatch(result, current);
            sourceSnapshot = { ...current, ...patch.indexPatch, activeByTable: patch.indexPatch.activeByTable || patch.indexPatch.pageByTable || current.activeByTable, revision: current.revision + 1 };
            await afterCommit?.(result, current, patch);
            return result;
        },
        invalidateContentPresetInstances: async () => {},
        convergeCurrentContentPresetRoute: async () => {},
    }, { getTableData: () => ({}) });

    await sourceService.setPopupActive('sheet-square', 'preset-square');
    assert.deepEqual(calls, [['sheet-square', 'preset-square']]);
    assert.deepEqual(sourceSnapshot.popupByTable.get('sheet-square'), {
        sheetKey: 'sheet-square',
        presetId: 'preset-square',
        displays: [
            { id: 'inline-card', name: '正文卡片', kind: 'inline' },
            { id: 'floating-card', name: '浮窗', kind: 'popup' },
        ],
    });
}

async function testHostAppearanceAndSettingsEvents() {
    const dom = installFakeDom();
    try {
        const [{ createContentPresetHostAppearance }, { PHONE_SETTINGS_UPDATED_EVENT }] = await Promise.all([
            importFresh('modules/content-presets/host-appearance.js'),
            importFresh('modules/settings.js'),
        ]);

        // 1. Direct settings harness (read, subscribe/unsubscribe, safe fallback)
        let settings = { phoneThemeMode: 'light', appearanceFontLibrary: { activeFontId: 'builtin.system-ui' } };
        let activeFont = { cssFamily: 'system-ui' };
        const listeners = new Set();
        const host = {
            getPhoneSettings: () => settings,
            getAppearanceFontFamily: () => activeFont.cssFamily,
            subscribeSettings(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        };
        const appearance = createContentPresetHostAppearance(host);
        assert.deepEqual(appearance.theme.getState(), { mode: 'light' });
        assert.deepEqual(appearance.font.getState(), { family: 'system-ui' });
        assert.equal(Object.isFrozen(appearance), true);

        const modes = [];
        const families = [];
        const stopTheme = appearance.theme.subscribe((state) => modes.push(state.mode));
        const stopFont = appearance.font.subscribe((state) => families.push(state.family));
        assert.equal(listeners.size, 2);
        settings = { phoneThemeMode: 'dark', appearanceFontLibrary: { activeFontId: 'user.font' } };
        activeFont = { cssFamily: '"Custom Font", sans-serif' };
        for (const listener of [...listeners]) listener();
        assert.deepEqual(modes, ['dark']);
        assert.deepEqual(families, ['"Custom Font", sans-serif']);
        stopTheme();
        stopFont();
        assert.equal(listeners.size, 0);

        const broken = createContentPresetHostAppearance({
            getPhoneSettings() { throw new Error('host unavailable'); },
            getAppearanceFontFamily() { throw new Error('font unavailable'); },
            subscribeSettings() { throw new Error('events unavailable'); },
        });
        assert.deepEqual(broken.theme.getState(), { mode: 'light' });
        assert.deepEqual(broken.font.getState(), { family: '' });
        assert.doesNotThrow(() => broken.theme.subscribe(() => {})());
        assert.doesNotThrow(() => broken.font.subscribe(null)());

        // 2. Window PHONE_SETTINGS_UPDATED_EVENT filtering
        let mode = 'light';
        let family = 'Alpha';
        const eventAppearance = createContentPresetHostAppearance({
            getPhoneSettings: () => ({ phoneThemeMode: mode }),
            getAppearanceFontFamily: () => family,
        });
        const themeStates = [];
        const fontStates = [];
        const stopEventTheme = eventAppearance.theme.subscribe((state) => themeStates.push(state));
        const stopEventFont = eventAppearance.font.subscribe((state) => fontStates.push(state));

        mode = 'dark';
        family = 'Beta';
        dom.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'phoneThemeMode' } }));
        assert.deepEqual(themeStates, [{ mode: 'dark' }]);
        assert.deepEqual(fontStates, []);

        dom.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'appearanceFontLibrary' } }));
        assert.deepEqual(fontStates, [{ family: 'Beta' }]);

        dom.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'phoneContainerX' } }));
        assert.equal(themeStates.length, 1);
        assert.equal(fontStates.length, 1);

        mode = 'light';
        family = 'Alpha';
        dom.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT));
        assert.deepEqual(themeStates.at(-1), { mode: 'light' });
        assert.deepEqual(fontStates.at(-1), { family: 'Alpha' });

        stopEventTheme();
        stopEventFont();
        dom.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT));
        assert.equal(themeStates.length, 2);
    } finally {
        dom.restore();
    }
}

async function testBottomContentPresetsEndToEnd() {
    let raw = {
        sheet_a: { name: '测试表', content: [['row_id', '字段'], [1, '旧数据']] },
        sheet_square: { name: '广场表', content: [['row_id', '正文']] },
    };
    let emit;
    const host = { extensionSettings: {}, saveSettingsDebounced() {}, chatId: 'test-chat' };
    const dom = installFakeDom({ globals: { indexedDB: createMemoryIndexedDB() } });
    try {
        dom.window.AutoCardUpdaterAPI = {
            exportTableAsJson: () => raw,
            registerTableUpdateCallback: (callback) => { emit = callback; },
            unregisterTableUpdateCallback() {},
        };
        dom.window.getContext = () => host;
        dom.window.setTimeout = setTimeout;
        dom.window.clearTimeout = clearTimeout;

        const [
            repository,
            { commitContentPresetIndex },
            { createContentPresetWorkshopService },
            { buildBeautifyTemplatePageContext },
            { createBeautifyPageBehavior },
            { buildBeautifyTemplatePageHtml },
            { tryRenderContentPreset },
            { createBottomContentRenderer },
        ] = await Promise.all([
            importModule('modules/content-presets/repository.js'),
            importModule('modules/content-presets/index-state.js'),
            importModule('modules/content-presets/workshop-service.js'),
            importModule('modules/settings-app/page-renderers/page-context-builders.js'),
            importModule('modules/settings-app/pages/beautify-behavior.js'),
            importModule('modules/settings-app/layout/page-builders/editor-builders.js'),
            importModule('modules/content-presets/renderer.js'),
            importModule('modules/bottom-visualization/content-renderer.js'),
        ]);

        await repository.replacePresetRecord(createBottomPresetRecord('A'));
        await repository.replacePresetRecord(createBottomPresetRecord('B'));

        const importModuleFromBlob = async (url) => import(`data:text/javascript;base64,${Buffer.from(await (await fetch(url)).text()).toString('base64')}`);
        commitContentPresetIndex({ status: 'ready', pageByTable: new Map(), popupByTable: new Map(), bottomByTable: new Map() });
        const service = createContentPresetWorkshopService({ getTableData: () => raw });

        const workshop = dom.document.createElement('div');
        dom.document.body.append(workshop);
        const toasts = [];
        let confirmReset;
        const cleanupWorkshop = createBeautifyPageBehavior({ container: workshop }, buildBeautifyTemplatePageContext({
            contentPresetWorkshop: service,
            common: {
                showConfirmDialog(_container, title, _message, callback) {
                    assert.equal(title, '全部恢复底部默认？');
                    confirmReset = callback;
                },
            },
            feedback: { showToast: (_container, message, isError) => toasts.push({ message, isError }) },
        })).attachPageInteractions();

        async function selectBottomApplication(sheetKey, value, dataset = {}) {
            const select = dom.document.createElement('select');
            Object.assign(select.dataset, { contentPresetApplication: 'bottom', sheetKey });
            select.value = value;
            select.selectedOptions = value ? [{ dataset }] : [];
            workshop.append(select);
            toasts.length = 0;
            workshop.dispatchEvent(new FakeEvent('change', { target: select, bubbles: false }));
            await waitUntil(() => toasts.length > 0, { timeoutMs: 1000, message: '底部选择保存超时' });
            assert.deepEqual(toasts, [{ message: '底部美化已保存，重开面板后生效', isError: false }]);
            select.remove();
        }

        await service.setPageActive('sheet_a', 'A', 'page');
        await service.setPopupActive('sheet_a', 'A');
        await selectBottomApplication('sheet_a', 'A:page', { presetId: 'A', itemId: 'page' });

        const phone = dom.document.createElement('div');
        const bottom = dom.document.createElement('div');
        dom.document.body.append(phone, bottom);
        await tryRenderContentPreset(phone, { sheetKey: 'sheet_a', route: 'table:sheet_a' }, { renderToken: 0, importModule: importModuleFromBlob });
        const renderer = createBottomContentRenderer(bottom, {
            importModule: importModuleFromBlob,
            onChange: () => { if (bottom.dataset.beautified === 'false') bottom.replaceChildren(); },
        });
        assert.equal(renderer.update('sheet_a', raw), true);
        await waitUntil(() => bottom.children[0]?.dataset.preset === 'A', { timeoutMs: 1000, message: '美化挂载 A 超时' });
        assert.equal(phone.children[0]?.dataset.preset, 'A', '两处挂载同表不能互相销毁');

        await selectBottomApplication('sheet_a', '');
        assert.equal((await service.getViewModel()).tables.find((t) => t.sheetKey === 'sheet_a').bottomActive, null);
        assert.equal(bottom.children[0].dataset.preset, 'A', '恢复默认也应延后到重开');

        await selectBottomApplication('sheet_a', 'B:page', { presetId: 'B', itemId: 'page' });
        renderer.update('sheet_a', raw);
        assert.equal(bottom.children[0].dataset.preset, 'A', '仅保存选择不立即换美化');

        raw.sheet_a.content[1][1] = '新数据';
        emit(raw);
        assert.equal(bottom.children[0].dataset.value, '新数据');
        assert.equal(phone.children[0].dataset.value, '新数据');

        renderer.update('', raw);
        renderer.update('sheet_a', raw);
        await waitUntil(() => bottom.children[0]?.dataset.preset === 'B', { timeoutMs: 1000, message: '美化挂载 B 超时' });
        assert.equal(phone.children[0].dataset.preset, 'A');

        await service.deletePreset('B');
        assert.equal(phone.children[0]?.dataset.preset, 'A', '删除底部使用的包不得影响手机使用的另一个包');
        assert.equal(bottom.children.length, 0, '删包立即停止正在显示的旧包');
        assert.equal(renderer.update('sheet_a', raw), false, '删包后静默回默认');

        assert.equal(renderer.update('sheet_square', raw), false, '小剧场默认也使用普通卡片');
        await selectBottomApplication('sheet_square', 'builtin:square', { builtinScene: 'square' });
        assert.equal(renderer.update('sheet_square', raw), false, '内置美化选择也延后到重新打开');

        await selectBottomApplication('sheet_a', 'A:page', { presetId: 'A', itemId: 'page' });
        const beforeReset = await service.getViewModel();
        assert.match(buildBeautifyTemplatePageHtml(beforeReset), /data-action="clear-all-bottom"[^>]*>全部恢复底部默认<\/button>/);
        const resetButton = dom.document.createElement('button');
        resetButton.dataset.action = 'clear-all-bottom';
        workshop.append(resetButton);
        toasts.length = 0;
        workshop.dispatchEvent(new FakeEvent('click', { target: resetButton, bubbles: false }));
        assert.equal(typeof confirmReset, 'function');
        assert.equal((await service.getViewModel()).tables.filter((t) => t.bottomActive).length, 2);
        await confirmReset();
        assert.deepEqual(toasts, [{ message: '全部底部可视化已恢复默认', isError: false }]);

        const afterReset = await service.getViewModel();
        assert.ok(afterReset.tables.every((t) => t.bottomActive === null));
        for (const field of ['pageActive', 'popupActive']) {
            assert.deepEqual(afterReset.tables.map((t) => t[field]), beforeReset.tables.map((t) => t[field]));
        }
        assert.deepEqual(afterReset.presets, beforeReset.presets);
        renderer.update('', raw);
        assert.equal(renderer.update('sheet_a', raw), false);
        assert.equal(renderer.update('sheet_square', raw), false);
        assert.equal(phone.children[0]?.dataset.preset, 'A');

        renderer.dispose();
        cleanupWorkshop();
        assert.equal(bottom.children.length, 0);
    } finally {
        dom.restore();
    }
}

async function testBottomStagingStyleDedupe() {
    const createDeferred = () => {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        return { promise, resolve };
    };
    const SHARED_CSS = '.shared-preset-card { color: #123456; padding: 12px; }';
    const SCOPED_CSS_A = '@scope ([data-yuzi-preset-scope="scope-a"]) { .card { opacity: 1; } }';
    const SCOPED_CSS_B = '@scope ([data-yuzi-preset-scope="scope-b"]) { .card { opacity: 1; } }';
    const OTHER_CSS = '.other-preset-card { background: #abcdef; }';

    const raw = {
        sheet_a: { name: '共享表A', content: [['row_id', '字段'], [1, 'A1']] },
        sheet_b: { name: '共享表B', content: [['row_id', '字段'], [1, 'B1']] },
        sheet_c: { name: '独立表C', content: [['row_id', '字段'], [1, 'C1']] },
    };
    const makePreset = (id, tables) => {
        const items = tables.map(([itemId, tableName]) => ({
            id: itemId,
            name: itemId,
            target: { tableName, fields: ['字段'] },
            entry: { mount: 'pages/main.mjs' },
            assets: [],
        }));
        return {
            id,
            name: id,
            version: '1.0.0',
            author: 'test',
            format: 'yuzi-beautify-preset',
            formatVersion: 3,
            apiVersion: 2,
            manifest: { id, name: id, version: '1.0.0', author: 'test', items, displays: [] },
            files: {
                'pages/main.mjs': {
                    path: 'pages/main.mjs',
                    mimeType: 'text/javascript',
                    encoding: 'text',
                    content: `export function mount(context) {} // ${id}`,
                },
            },
            items: items.map((item) => ({ ...item, target: { ...item.target, fields: ['字段'] }, entry: { ...item.entry }, assets: [], issues: [], activatable: true })),
            displays: [],
            issues: [],
            importedAt: '2025-01-01T00:00:00.000Z',
        };
    };

    const host = { extensionSettings: {}, saveSettingsDebounced() {}, chatId: 'test-chat-dedupe' };
    const dom = installFakeDom({ globals: { indexedDB: createMemoryIndexedDB() } });
    try {
        dom.window.AutoCardUpdaterAPI = {
            exportTableAsJson: () => raw,
            registerTableUpdateCallback() {},
            unregisterTableUpdateCallback() {},
        };
        dom.window.getContext = () => host;
        dom.window.setTimeout = setTimeout;
        dom.window.clearTimeout = clearTimeout;

        const [
            repository,
            { commitContentPresetIndex },
            { createBottomContentRenderer },
        ] = await Promise.all([
            importModule('modules/content-presets/repository.js'),
            importModule('modules/content-presets/index-state.js'),
            importModule('modules/bottom-visualization/content-renderer.js'),
        ]);

        await repository.replacePresetRecord(makePreset('shared-preset', [['item_a', '共享表A'], ['item_b', '共享表B']]));
        await repository.replacePresetRecord(makePreset('other-preset', [['item_c', '独立表C']]));
        commitContentPresetIndex({
            status: 'ready',
            pageByTable: new Map(),
            popupByTable: new Map(),
            bottomByTable: new Map([
                ['sheet_a', { sheetKey: 'sheet_a', presetId: 'shared-preset', itemId: 'item_a' }],
                ['sheet_b', { sheetKey: 'sheet_b', presetId: 'shared-preset', itemId: 'item_b' }],
                ['sheet_c', { sheetKey: 'sheet_c', presetId: 'other-preset', itemId: 'item_c' }],
            ]),
        });

        const mountGates = new Map();
        const mountRecords = [];
        const beforeChangeSnapshots = [];
        const createStyle = (css) => {
            const style = dom.document.createElement('style');
            style.textContent = css;
            style.sheet = { disabled: false };
            return style;
        };
        const importModuleCustom = async () => ({
            async mount(context) {
                const { sheetKey } = context.getState();
                context.root.dataset.sheet = sheetKey;
                const mainStyle = createStyle(sheetKey === 'sheet_c' ? OTHER_CSS : SHARED_CSS);
                const scopedStyle = sheetKey === 'sheet_a'
                    ? createStyle(SCOPED_CSS_A)
                    : sheetKey === 'sheet_b'
                        ? createStyle(SCOPED_CSS_B)
                        : null;
                context.root.append(mainStyle);
                if (scopedStyle) context.root.append(scopedStyle);
                const record = { sheetKey, root: context.root, mainStyle, scopedStyle, disposed: false };
                mountRecords.push(record);
                const gate = mountGates.get(sheetKey);
                if (gate) {
                    mountGates.delete(sheetKey);
                    gate.started.resolve(record);
                    await gate.release.promise;
                }
                return () => { record.disposed = true; };
            },
        });

        const bottom = dom.document.createElement('div');
        dom.document.body.append(bottom);
        const renderer = createBottomContentRenderer(bottom, {
            importModule: importModuleCustom,
            onBeforeChange: () => {
                beforeChangeSnapshots.push(
                    bottom.querySelectorAll('style').map((s) => ({
                        staging: Boolean(s.closest('[data-staging]')),
                        disabled: s.disabled,
                        sheetDisabled: s.sheet?.disabled,
                    })),
                );
            },
            onChange: () => { if (bottom.dataset.beautified === 'false') bottom.replaceChildren(); },
        });

        // 1. Mount initial sheet_a
        assert.equal(renderer.update('sheet_a', raw), true);
        await waitUntil(() => !renderer.pending && bottom.children[0]?.dataset.sheet === 'sheet_a', { timeoutMs: 1000, message: 'sheet_a 首次挂载超时' });
        const mountA = mountRecords[0];
        assert.equal(mountA.mainStyle.disabled, false);
        assert.equal(mountA.mainStyle.sheet.disabled, false);

        // 2. Switch sheet_a -> sheet_b (same preset, async mount gate)
        const gateB = { started: createDeferred(), release: createDeferred() };
        mountGates.set('sheet_b', gateB);
        assert.equal(renderer.update('sheet_b', raw), true);
        assert.equal(renderer.pending, true);
        const mountB = await gateB.started.promise;
        const stagingPageB = bottom.querySelector('[data-staging="true"]');
        assert.ok(stagingPageB, '切换期间应存在 staging 容器');
        assert.equal(mountA.root.isConnected, true, 'staging 期间旧页面必须保留');
        assert.equal(mountA.mainStyle.disabled, false, 'staging 期间旧样式必须保持启用');

        const observerB = dom.FakeMutationObserver.instances.find((o) => o.target === stagingPageB && !o.disconnected);
        assert.ok(observerB, 'staging 期间应挂载 MutationObserver');
        assert.deepEqual(observerB.options, { childList: true, subtree: true });
        observerB.trigger([{
            type: 'childList',
            target: mountB.root,
            addedNodes: [mountB.mainStyle, mountB.scopedStyle],
            removedNodes: [],
        }]);

        assert.equal(mountB.mainStyle.disabled, true, 'staging 重复 <style> 必须被临时禁用');
        assert.equal(mountB.mainStyle.sheet.disabled, true, 'staging 重复 <style>.sheet 必须被临时禁用');
        assert.equal(mountB.scopedStyle.disabled, false, '不同作用域 <style> 不得被误禁');
        assert.equal(mountB.scopedStyle.sheet.disabled, false);

        // Release gate -> atomic commit
        beforeChangeSnapshots.length = 0;
        gateB.release.resolve();
        await waitUntil(() => !renderer.pending && bottom.children[0]?.dataset.sheet === 'sheet_b', { timeoutMs: 1000, message: 'sheet_b 提交超时' });
        assert.equal(observerB.disconnected, true, '提交后应断开 staging MutationObserver');
        assert.equal(mountA.disposed, true, '提交后旧实例应释放');
        assert.equal(mountA.mainStyle.isConnected, false, '提交后旧 <style> 应移除');
        assert.equal(mountB.mainStyle.isConnected, true, '提交后新 <style> 应留在容器中');
        assert.equal(mountB.mainStyle.disabled, false, '提交后新 <style> 必须重新启用');
        assert.equal(mountB.mainStyle.sheet.disabled, false, '提交后新 <style>.sheet 必须重新启用');
        assert.equal(bottom.querySelector('[data-staging="true"]'), null);
        assert.ok(
            beforeChangeSnapshots.at(-1)?.some((s) => s.staging && s.disabled === true && s.sheetDisabled === true),
            'onBeforeChange 阶段 staging 重复样式仍处于禁用态',
        );

        // 3. Rapid switch / cancellation during staging cleans up observer & keeps current intact
        const gateA2 = { started: createDeferred(), release: createDeferred() };
        mountGates.set('sheet_a', gateA2);
        assert.equal(renderer.update('sheet_a', raw), true);
        const mountA2 = await gateA2.started.promise;
        const stagingPageA2 = bottom.querySelector('[data-staging="true"]');
        const observerA2 = dom.FakeMutationObserver.instances.find((o) => o.target === stagingPageA2 && !o.disconnected);
        assert.ok(observerA2);
        observerA2.trigger([{ type: 'childList', target: mountA2.root, addedNodes: [mountA2.mainStyle], removedNodes: [] }]);
        assert.equal(mountA2.mainStyle.disabled, true);
        assert.equal(mountB.mainStyle.disabled, false);

        // Rapidly switch to sheet_c before sheet_a finishes
        const gateC = { started: createDeferred(), release: createDeferred() };
        mountGates.set('sheet_c', gateC);
        assert.equal(renderer.update('sheet_c', raw), true);
        assert.equal(observerA2.disconnected, true, '快速切表取消过期挂载时必须断开其 MutationObserver');
        assert.equal(stagingPageA2.isConnected, false);
        assert.equal(mountB.root.isConnected, true);
        assert.equal(mountB.mainStyle.disabled, false);

        const mountC = await gateC.started.promise;
        const stagingPageC = bottom.querySelector('[data-staging="true"]');
        const observerC = dom.FakeMutationObserver.instances.find((o) => o.target === stagingPageC && !o.disconnected);
        assert.ok(observerC);
        observerC.trigger([{ type: 'childList', target: mountC.root, addedNodes: [mountC.mainStyle], removedNodes: [] }]);
        assert.equal(mountC.mainStyle.disabled, false, '不同预设的 <style> 不应被禁用');

        // Cancel staging by switching back to current sheet_b
        assert.equal(renderer.update('sheet_b', raw), true);
        assert.equal(renderer.pending, false);
        assert.equal(observerC.disconnected, true, '回切当前表取消挂载时必须断开 MutationObserver');
        assert.equal(stagingPageC.isConnected, false);
        assert.equal(mountB.root.isConnected, true, '取消 staging 后当前页必须保持完好');
        assert.equal(mountB.mainStyle.disabled, false);
        assert.equal(mountB.mainStyle.sheet.disabled, false);

        // Late resolution of cancelled gates must not affect current
        gateA2.release.resolve();
        gateC.release.resolve();
        await immediateTurn();
        await immediateTurn();
        assert.equal(bottom.children[0]?.dataset.sheet, 'sheet_b');
        assert.equal(mountB.mainStyle.disabled, false);

        renderer.dispose();
        assert.equal(bottom.children.length, 0);
    } finally {
        dom.restore();
    }
}

runSuite('content-presets-dual-and-popup', [
    ['dual application behavior and context', testDualApplicationBehaviorAndContext],
    ['dual applications catalog and workshop', testDualApplicationsCatalogAndWorkshop],
    ['popup combination and source binding', testPopupCombinationAndSourceBinding],
    ['host appearance and settings events', testHostAppearanceAndSettingsEvents],
    ['bottom content presets end-to-end', testBottomContentPresetsEndToEnd],
    ['bottom staging style deduplication and rapid switch cancel', testBottomStagingStyleDedupe],
]);
