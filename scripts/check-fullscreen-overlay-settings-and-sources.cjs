const {
    assert,
    importFresh,
    readSource,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');

// --- 1. Settings Model & Palette Normalization ---

async function testFullscreenOverlaySettingsModelAndPalette() {
    const mod = await importFresh('modules/fullscreen-overlay/settings.js');

    assert.equal(mod.FULLSCREEN_OVERLAY_SETTING_KEY, 'fullscreenOverlay', '全屏浮层设置必须拥有稳定的 settings facade key');
    assert.equal(mod.SCROLLING_BARRAGE_MODEL_ID, 'scrolling-barrage', '滚动弹幕模型必须拥有稳定的公共 model id');
    assert.equal(mod.TABLE_POPUP_MODEL_ID, 'table-popup', '普通表格弹窗必须拥有稳定的公共 model id');
    assert.deepEqual(mod.FULLSCREEN_OVERLAY_DEFAULTS, {
        enabled: false,
        sourceEnabledBySheetKey: {},
        sourceOrder: [],
        sourceModelBySheetKey: {},
        models: {
            'inline-table-popup': { columnCount: 2, sizePreset: 'compact', borderRadiusPx: 20, backgroundColor: '#FFFFFF', opacity: 0.94 },
            'scrolling-barrage': {
                maxConcurrent: 3,
                intervalMs: 1600,
                durationMs: 8000,
                fontSizePx: 14,
                opacity: 0.86,
                areaPercent: 75,
                eternalEnabled: false,
                palette: ['#FFFFFF'],
            },
            'table-popup': {
                maxConcurrent: 1,
                placementMode: 'center',
                areaPercent: 25,
                intervalMs: 200,
                durationMs: 4000,
                columnCount: 2,
                sizePreset: 'compact',
                borderRadiusPx: 20,
                backgroundColor: '#FFFFFF',
                opacity: 0.94,
            },
        },
    }, '公共默认值必须完整表达第一版全屏浮层配置');

    // Top-level normalization & defensive cloning
    const normalized = mod.normalizeFullscreenOverlaySettings({
        enabled: true,
        sourceEnabledBySheetKey: { sheet_live: true, sheet_disabled: false, sheet_invalid: 'false' },
        sourceOrder: ['sheet_live', ' sheet_diary ', 'sheet_live', '', 42],
        sourceModelBySheetKey: { sheet_live: 'scrolling-barrage', sheet_diary: ' popup ', sheet_empty: '   ', sheet_invalid: false },
    });
    assert.deepEqual(
        {
            enabled: normalized.enabled,
            sourceEnabledBySheetKey: normalized.sourceEnabledBySheetKey,
            sourceOrder: normalized.sourceOrder,
            sourceModelBySheetKey: normalized.sourceModelBySheetKey,
        },
        {
            enabled: true,
            sourceEnabledBySheetKey: { sheet_live: true, sheet_disabled: false },
            sourceOrder: ['sheet_live', 'sheet_diary'],
            sourceModelBySheetKey: { sheet_live: 'scrolling-barrage', sheet_diary: 'popup' },
        },
        '顶层设置必须保留显式 false，并清理来源顺序与模型映射',
    );
    const firstDefaults = mod.normalizeFullscreenOverlaySettings(null);
    const secondDefaults = mod.normalizeFullscreenOverlaySettings([]);
    firstDefaults.sourceOrder.push('sheet_live');
    firstDefaults.models['scrolling-barrage'].palette.push('#000000');
    firstDefaults.models['table-popup'].backgroundColor = '#000000';
    assert.deepEqual(secondDefaults, mod.FULLSCREEN_OVERLAY_DEFAULTS, '每次默认归一化必须返回独立副本，调用方修改不得污染公共默认值');

    // Table popup normalization
    assert.deepEqual(
        mod.normalizeFullscreenOverlaySettings({
            models: {
                'table-popup': {
                    maxConcurrent: 99,
                    placementMode: 'random',
                    areaPercent: '50',
                    intervalMs: -1,
                    durationMs: 20000,
                    columnCount: 2.6,
                    sizePreset: 'large',
                    borderRadiusPx: 40,
                    backgroundColor: ' #123abc ',
                    opacity: 0.2,
                },
            },
        }).models['table-popup'],
        {
            maxConcurrent: 6,
            placementMode: 'random',
            areaPercent: 50,
            intervalMs: 0,
            durationMs: 15000,
            columnCount: 3,
            sizePreset: 'large',
            borderRadiusPx: 32,
            backgroundColor: '#123ABC',
            opacity: 0.72,
        },
        '普通表格弹窗设置必须按已确认的手机安全范围归一化',
    );
    assert.deepEqual(
        mod.normalizeFullscreenOverlaySettings({
            models: {
                'table-popup': {
                    maxConcurrent: 'many',
                    areaPercent: 33,
                    intervalMs: null,
                    durationMs: {},
                    columnCount: false,
                    sizePreset: 'giant',
                    borderRadiusPx: Number.NaN,
                    backgroundColor: '#fff',
                    opacity: Number.POSITIVE_INFINITY,
                },
            },
        }).models['table-popup'],
        mod.FULLSCREEN_OVERLAY_DEFAULTS.models['table-popup'],
        '非法弹窗设置必须逐项回落到公共默认值',
    );
    const centered = mod.normalizeFullscreenOverlaySettings({
        models: { 'table-popup': { maxConcurrent: 6, placementMode: 'center', areaPercent: 25 } },
    }).models['table-popup'];
    assert.deepEqual(
        { maxConcurrent: centered.maxConcurrent, placementMode: centered.placementMode, areaPercent: centered.areaPercent },
        { maxConcurrent: 1, placementMode: 'center', areaPercent: 25 },
        '居中弹窗必须保留区域并强制一次只显示一张',
    );

    // Scrolling barrage numeric, area, eternal
    assert.deepEqual(
        mod.normalizeFullscreenOverlaySettings({
            models: { 'scrolling-barrage': { maxConcurrent: 99, intervalMs: '499', durationMs: 20001, fontSizePx: 17.6, opacity: 0.2 } },
        }).models['scrolling-barrage'],
        { maxConcurrent: 6, intervalMs: 500, durationMs: 20000, fontSizePx: 18, opacity: 0.3, areaPercent: 75, eternalEnabled: false, palette: ['#FFFFFF'] },
        '弹幕数值设置必须夹紧到手机安全范围',
    );
    assert.deepEqual(
        mod.normalizeFullscreenOverlaySettings({
            models: { 'scrolling-barrage': { maxConcurrent: 'many', intervalMs: null, durationMs: Number.NaN, fontSizePx: {}, opacity: Number.POSITIVE_INFINITY } },
        }).models['scrolling-barrage'],
        mod.FULLSCREEN_OVERLAY_DEFAULTS.models['scrolling-barrage'],
        '非法弹幕数值必须逐项回落到公共默认值',
    );
    assert.equal(mod.normalizeFullscreenOverlaySettings({ models: { 'scrolling-barrage': { areaPercent: '50' } } }).models['scrolling-barrage'].areaPercent, 50);
    assert.equal(mod.normalizeFullscreenOverlaySettings({ models: { 'scrolling-barrage': { areaPercent: 60 } } }).models['scrolling-barrage'].areaPercent, 75);
    assert.equal(mod.normalizeFullscreenOverlaySettings({ models: { 'scrolling-barrage': { eternalEnabled: true } } }).models['scrolling-barrage'].eternalEnabled, true);
    assert.equal(mod.normalizeFullscreenOverlaySettings({ models: { 'scrolling-barrage': { eternalEnabled: 'true' } } }).models['scrolling-barrage'].eternalEnabled, false);

    // Hex, palette, color picking
    assert.equal(mod.normalizeOverlayHexColor(' #a1b2c3 ', '#000000'), '#A1B2C3');
    assert.equal(mod.normalizeOverlayHexColor('#fff', '#123abc'), '#123ABC');
    assert.equal(mod.normalizeOverlayHexColor('not-a-color', 'also-invalid'), '#FFFFFF');
    assert.deepEqual(
        mod.normalizeFullscreenOverlaySettings({
            models: {
                'scrolling-barrage': {
                    palette: [
                        '#ff0000', 'invalid', '#00ff00', '#ff0000',
                        '#000001', '#000002', '#000003', '#000004',
                        '#000005', '#000006', '#000007', '#000008',
                        '#000009', '#00000a', '#00000b', '#00000c',
                        '#00000d', '#00000e',
                    ],
                },
            },
        }).models['scrolling-barrage'].palette,
        [
            '#FF0000', '#00FF00', '#FF0000', '#000001',
            '#000002', '#000003', '#000004', '#000005',
            '#000006', '#000007', '#000008', '#000009',
            '#00000A', '#00000B', '#00000C', '#00000D',
        ],
        '调色板必须保留重复栏位，并只保留前 16 个合法完整 HEX',
    );
    assert.deepEqual(
        mod.normalizeFullscreenOverlaySettings({ models: { 'scrolling-barrage': { palette: ['#fff', '', null] } } }).models['scrolling-barrage'].palette,
        ['#FFFFFF'],
    );
    assert.equal(mod.pickOverlayPaletteColor(['#ff0000', '#00ff00', '#ff0000'], '', () => 0.4), '#00FF00');
    assert.equal(mod.pickOverlayPaletteColor(['#ff0000', '#00ff00', '#ff0000'], '', () => 0.99), '#FF0000');
    const draws = [0, 0];
    assert.equal(mod.pickOverlayPaletteColor(['#ff0000', '#00ff00', '#ff0000'], '#FF0000', () => draws.shift()), '#00FF00');
    assert.equal(mod.pickOverlayPaletteColor(['#abcdef', '#ABCDEF'], '#abcdef', () => 0.7), '#ABCDEF');
    assert.equal(mod.pickOverlayPaletteColor(['invalid'], null, () => 0.5), '#FFFFFF');
}

// --- 2. Settings Integration, Inline Settings/Host, and Master Switch ---

async function testSettingsAppIntegration() {
    const state = readSource('modules/settings-app/state-machine.js');
    const primitives = readSource('modules/settings-app/layout/primitives.js');
    const builders = readSource('modules/settings-app/layout/page-builders.js');
    const overviewBuilders = readSource('modules/settings-app/layout/page-builders/overview-builders.js');
    const frame = readSource('modules/settings-app/layout/frame.js');
    const render = readSource('modules/settings-app/render.js');
    const contexts = readSource('modules/settings-app/page-renderers/page-context-builders.js');
    const renderers = readSource('modules/settings-app/page-renderers.js');
    const personalization = readSource('modules/settings-app/page-renderers/personalization-renderers.js');

    assert.match(state, /fullscreenOverlayScrollTop:\s*0/u);
    assert.match(primitives, /fullscreen_overlay:\s*\{/u);
    assert.match(primitives, /get title\(\) \{ return t\("弹幕设置"\)/u);
    assert.match(builders, /export function buildFullscreenOverlayPageHtml/u);
    assert.match(frame, /buildFullscreenOverlayPageHtml/u);
    assert.match(overviewBuilders, /['"]fullscreen_overlay['"]/u, '弹幕设置入口应由 overview builders 的正式 entries/groups 数据声明');
    assert.doesNotMatch(builders, /appendFullscreenOverlayHomeEntry|indexOf\(|lastIndexOf\(/u, 'page-builders 聚合层不应通过 HTML 字符串查找/注入设置入口');

    assert.match(render, /createFullscreenOverlaySettingsService/u);
    assert.match(render, /rerenderFullscreenOverlayKeepScroll/u);
    assert.match(render, /fullscreenOverlay:\s*fullscreenOverlaySettingsService/u);
    assert.match(render, /pageRenderers\.pages\[nextMode\]/u);

    assert.match(contexts, /fullscreenOverlay:\s*ensureObject\(deps\.fullscreenOverlay\)/u);
    assert.match(contexts, /rerenderFullscreenOverlayKeepScroll:\s*services\.scroll\.rerenderFullscreenOverlayKeepScroll/u);
    assert.match(contexts, /showToast:\s*services\.feedback\.showToast/u);
    assert.match(contexts, /fullscreenOverlaySettingsService:\s*services\.fullscreenOverlay/u);
    assert.match(contexts, /fullscreenOverlay:\s*buildFullscreenOverlayPageContextFromServices\(services\)/u);

    assert.match(renderers, /assertObjectDep\('fullscreenOverlay', deps\.fullscreenOverlay\)/u);
    assert.doesNotMatch(renderers, /assertFunctionDeps\('fullscreenOverlay'/u, '全屏浮层设置页应注入深 service');

    assert.match(personalization, /createFullscreenOverlayPage/u);
    assert.match(personalization, /fullscreen_overlay:\s*\{/u);
    assert.match(personalization, /return createFullscreenOverlayPage\(fullscreenOverlayContext\)/u);

    const { createPersonalizationPageRenderers } = await importFresh('modules/settings-app/page-renderers/personalization-renderers.js');
    const overlayPage = createPersonalizationPageRenderers().pages.fullscreen_overlay.createPage();
    for (const method of ['mount', 'update', 'dispose']) {
        assert.equal(typeof overlayPage[method], 'function', `弹幕设置注册页必须提供 ${method} 生命周期`);
    }

    const { buildSettingsHomePageHtml } = await importFresh('modules/settings-app/layout/page-builders.js');
    for (const contentPresetFullPageRuntimeEnabled of [true, false]) {
        const homeHtml = buildSettingsHomePageHtml({ contentPresetFullPageRuntimeEnabled });
        const overlayMatches = homeHtml.match(/data-entry="fullscreen_overlay"/gu) || [];
        assert.equal(overlayMatches.length, 1, '弹幕设置入口应且仅应渲染一次');
        assert.match(homeHtml, />弹幕设置</u);

        const groupStarts = [...homeHtml.matchAll(/class="phone-settings-profile-action-group"/gu)].map((m) => m.index);
        const replacementIndex = homeHtml.indexOf('data-entry="table_content_replacement"');
        const overlayIndex = homeHtml.indexOf('data-entry="fullscreen_overlay"');
        const groupIndexFor = (idx) => groupStarts.findLastIndex((start) => start < idx);

        assert.ok(replacementIndex >= 0);
        assert.ok(overlayIndex > replacementIndex, '弹幕设置应排在表格内容词汇替换之后');
        assert.equal(groupIndexFor(overlayIndex), groupIndexFor(replacementIndex), '弹幕设置应保持在表格工具所在的末尾分组');
    }
}

async function testMasterSwitchDisabledInlineSettingsAndHost() {
    // Master switch disabled -> stop / restart lifecycle
    const { createFullscreenOverlayRuntime } = await importFresh('modules/fullscreen-overlay/runtime.js');
    const { normalizeFullscreenOverlaySettings: normalize } = await importFresh('modules/fullscreen-overlay/settings.js');
    let config = { enabled: false };
    let creates = 0;
    let disposes = 0;
    let reads = 0;
    const runtime = createFullscreenOverlayRuntime({
        normalizeSettings: normalize,
        getSettings: () => config,
        readSnapshot: () => { reads += 1; return {}; },
        buildSourceCatalog: () => [],
        createLayerRuntime: () => { creates += 1; return { dispose() { disposes += 1; } }; },
        createRendererRegistry: () => new Map(),
        createScheduler: () => ({ dispose() {}, replace() { return true; } }),
        createCoordinator: () => ({ start: () => true, stop() {}, resumeWithBaseline: () => true }),
    });
    runtime.start();
    assert.equal(creates, 0, '默认关闭不建立浮层运行时资源');
    assert.equal((await runtime.testSelectedSources()).reason, 'disabled', '测试不能绕过总开关');
    assert.equal(reads, 0);
    config = { enabled: true };
    runtime.refreshSettings();
    assert.equal(creates, 1);
    config = { enabled: false };
    runtime.refreshSettings();
    assert.equal(disposes, 1, '关闭销毁而非暂停');
    assert.equal(runtime.getState().scheduler, null);
    config = { enabled: true };
    runtime.refreshSettings();
    assert.equal(creates, 2, '重新开启建立新资源');
    runtime.stop();
    assert.equal(disposes, 2);

    // Inline settings migration & schema preservation
    const value = normalize({ enabled: false, models: { 'table-popup': { columnCount: 3, backgroundColor: '#123456' } } });
    assert.equal(value.enabled, false);
    assert.equal(value.models['inline-table-popup']?.columnCount, 3, '首次正文设置复制浮窗外观');
    assert.equal(value.models['inline-table-popup'].backgroundColor, '#123456');
    value.models['table-popup'].columnCount = 1;
    assert.equal(normalize(value).models['inline-table-popup'].columnCount, 3, '迁移后设置独立');
    assert.equal(normalize().enabled, false);
    assert.equal(normalize({ enabled: true }).enabled, true);

    const [{ createGenericTableSourceAdapter }, { createLiveTableSourceAdapter }, { validateSettings }] = await Promise.all([
        importFresh('modules/fullscreen-overlay/sources/generic-table.js'),
        importFresh('modules/fullscreen-overlay/sources/live-table.js'),
        importFresh('modules/settings/schema.js'),
    ]);
    assert.deepEqual(createGenericTableSourceAdapter().modelIds, ['table-popup', 'inline-table-popup']);
    assert.deepEqual(createLiveTableSourceAdapter().modelIds, ['scrolling-barrage', 'table-popup', 'inline-table-popup']);
    const rows = createLiveTableSourceAdapter().readEvents({ modelId: 'inline-table-popup', sheetKey: 'sheet_live', headers: ['内容'], rows: [['你好']] });
    assert.equal(rows[0]?.cells[0].value, '你好');
    const persisted = validateSettings({ fullscreenOverlay: { enabled: false, models: { 'table-popup': { borderRadiusPx: 30 } } } });
    persisted.fullscreenOverlay.models['table-popup'].borderRadiusPx = 8;
    assert.equal(validateSettings(persisted).fullscreenOverlay.models['inline-table-popup'].borderRadiusPx, 30);
    assert.equal(persisted.fullscreenOverlay.enabled, false);

    // Inline host message bridge
    const { getInlineMessageTarget } = await importFresh('modules/integration/inline-message-bridge.js');
    let chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '你好' }];
    await withGlobals({ window: { SillyTavern: { getContext: () => ({ chat }) } } }, () => {
        const greeting = {};
        const latest = {};
        const nodes = new Map([['#chat > .mes[mesid="0"]', { getClientRects: () => [1], querySelector: () => greeting }]]);
        const doc = { querySelector: (key) => nodes.get(key) };
        assert.equal(getInlineMessageTarget(doc).element, greeting, '开场白是合法 AI 楼层，不选择末尾用户楼');
        chat = [...chat, { is_user: false, mes: '新正文' }];
        nodes.set('#chat > .mes[mesid="2"]', { getClientRects: () => [1], querySelector: () => latest });
        assert.equal(getInlineMessageTarget(doc).element, latest, '每次读取 fresh context');
        assert.equal(getInlineMessageTarget(doc).text, '新正文');
        chat = [{ is_user: true, mes: '无 AI 开场' }];
        assert.equal(getInlineMessageTarget(doc), null);
    });
}

// --- 3. Source Registry, Catalog & Built-in Adapters ---

async function testSourceRegistryAndCatalogContracts() {
    const [
        { createOverlaySourceRegistry },
        { buildOverlaySourceCatalog },
        { QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, createQQFullscreenOverlaySourceAdapter },
    ] = await Promise.all([
        importFresh('modules/fullscreen-overlay/source-registry.js'),
        importFresh('modules/fullscreen-overlay/source-catalog.js'),
        importFresh('modules/fullscreen-overlay/sources/qq.js'),
    ]);

    const liveAdapter = Object.freeze({
        id: 'live-table',
        modelId: 'scrolling-barrage',
        modelIds: ['scrolling-barrage', 'table-popup'],
        defaultEnabled: true,
        matches: (ctx) => ctx?.tableName === '直播表',
        getSignature: (ctx) => ctx?.tableName || '',
        readEvents: () => [],
    });
    const genericAdapter = Object.freeze({
        id: 'generic-table',
        modelId: 'table-popup',
        modelIds: ['table-popup'],
        defaultEnabled: false,
        matches: (ctx) => ctx?.tableName === '通用表',
        getSignature: (ctx) => ctx?.tableName || '',
        readEvents: () => [],
    });

    const registry = createOverlaySourceRegistry([liveAdapter, null, genericAdapter]);
    assert.deepEqual(registry.list(), [liveAdapter, genericAdapter]);
    assert.equal(registry.get('live-table'), liveAdapter);
    assert.equal(registry.get('missing'), null);
    assert.equal(registry.match({ tableName: '直播表' }), liveAdapter);
    assert.equal(registry.match({ tableName: '未适配表' }), null);
    assert.throws(() => createOverlaySourceRegistry([liveAdapter, { ...liveAdapter }]), /duplicate overlay source adapter id: live-table/);
    assert.throws(
        () => createOverlaySourceRegistry([{ id: 'broken-table', modelId: 'popup', matches: () => true }]),
        /invalid overlay source adapter "broken-table": missing getSignature, readEvents/,
    );
    assert.throws(
        () => createOverlaySourceRegistry([{ id: 'broken-model', modelId: false, matches: () => true, getSignature: () => '', readEvents: () => [] }]),
        /invalid overlay source adapter "broken-model": missing modelId/,
    );
    const throwingAdapter = Object.freeze({
        id: 'throwing-table',
        modelId: 'popup',
        matches() { throw new Error('matcher failed'); },
        getSignature: () => '',
        readEvents: () => [],
    });
    assert.equal(createOverlaySourceRegistry([throwingAdapter, liveAdapter]).match({ tableName: '直播表' }), liveAdapter);

    // Source catalog ordering, explicit enabled/disabled, legacy ignore, freeze
    const qqAdapter = createQQFullscreenOverlaySourceAdapter({
        getFacade: () => null,
        subscribeProactiveMessages: () => () => {},
    });
    const catalogRegistry = createOverlaySourceRegistry([liveAdapter, qqAdapter, genericAdapter]);
    const rawData = {
        metadata: { ignored: true },
        sheet_unknown: { name: '未适配表', orderNo: 1, content: [['内容'], ['保留可见']] },
        sheet_live: { name: '直播表', orderNo: 2, content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], ['A', 'B', 'C']] },
        sheet_generic: { name: '通用表', orderNo: 3, content: [['内容'], ['弹窗']] },
    };
    const catalog = buildOverlaySourceCatalog(rawData, {
        sourceOrder: ['sheet_live', QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, 'missing', 'sheet_unknown', 'sheet_live'],
        sourceEnabledBySheetKey: { sheet_live: false, sheet_generic: true },
        sourceModelBySheetKey: { sheet_live: ' table-popup ', sheet_generic: 'scrolling-barrage' },
    }, catalogRegistry);

    assert.deepEqual(catalog.map((i) => i.sheetKey), ['sheet_live', QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, 'sheet_unknown', 'sheet_generic']);
    assert.deepEqual(
        catalog.map(({ sheetKey, supported, disabled, enabled, sourceId, modelId, modelIds }) => ({
            sheetKey, supported, disabled, enabled, sourceId, modelId, modelIds,
        })),
        [
            { sheetKey: 'sheet_live', supported: true, disabled: false, enabled: false, sourceId: 'live-table', modelId: 'table-popup', modelIds: ['scrolling-barrage', 'table-popup'] },
            { sheetKey: QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, supported: true, disabled: false, enabled: true, sourceId: 'qq', modelId: 'table-popup', modelIds: ['table-popup'] },
            { sheetKey: 'sheet_unknown', supported: false, disabled: true, enabled: false, sourceId: '', modelId: '', modelIds: [] },
            { sheetKey: 'sheet_generic', supported: true, disabled: false, enabled: true, sourceId: 'generic-table', modelId: 'table-popup', modelIds: ['table-popup'] },
        ],
    );
    const defaultCatalog = buildOverlaySourceCatalog(rawData, {}, catalogRegistry);
    assert.equal(defaultCatalog.at(-1)?.sheetKey, QQ_FULLSCREEN_OVERLAY_SOURCE_KEY);
    assert.equal(defaultCatalog.at(-1)?.tableName, 'QQ');
    assert.equal(defaultCatalog.at(-1)?.enabled, true);
    assert.equal(defaultCatalog.find((i) => i.sheetKey === 'sheet_live')?.enabled, true);
    assert.equal(defaultCatalog.find((i) => i.sheetKey === 'sheet_generic')?.enabled, false);
    const legacyEnabledCatalog = buildOverlaySourceCatalog(rawData, { enabledSourceSheetKeys: ['sheet_generic'] }, catalogRegistry);
    assert.equal(legacyEnabledCatalog.find((i) => i.sheetKey === 'sheet_live')?.enabled, true);
    assert.equal(legacyEnabledCatalog.find((i) => i.sheetKey === 'sheet_generic')?.enabled, false);
    assert.ok(Object.isFrozen(defaultCatalog));
    assert.ok(defaultCatalog.every(Object.isFrozen));
}

async function testLiveGenericAndQQSourceAdapters() {
    const [
        { createLiveTableSourceAdapter },
        { createGenericTableSourceAdapter },
        { QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, createQQFullscreenOverlaySourceAdapter },
    ] = await Promise.all([
        importFresh('modules/fullscreen-overlay/sources/live-table.js'),
        importFresh('modules/fullscreen-overlay/sources/generic-table.js'),
        importFresh('modules/fullscreen-overlay/sources/qq.js'),
    ]);

    // Live table adapter
    const liveAdapter = createLiveTableSourceAdapter();
    const liveSheet = {
        name: '直播表',
        content: [
            ['推角弹幕串', '无关字段', '剧情弹幕串', '对线弹幕串'],
            ['推甲；推乙', '忽略一', '牌子：剧情甲;剧情乙', '对线甲；；对线乙'],
            ['', '只有无关字段有值', ' ', ''],
            ['推三', '忽略二', 'none', '对线三'],
        ],
    };
    const liveCtx = {
        sheetKey: 'sheet_livestream_rooms',
        tableName: liveSheet.name,
        sheet: liveSheet,
        headers: liveSheet.content[0],
        rows: liveSheet.content.slice(1),
    };
    assert.equal(liveAdapter.id, 'live-table');
    assert.equal(liveAdapter.modelId, 'scrolling-barrage');
    assert.deepEqual(liveAdapter.modelIds, ['scrolling-barrage', 'table-popup', 'inline-table-popup']);
    assert.equal(liveAdapter.defaultEnabled, true);
    assert.equal(liveAdapter.matches(liveCtx), true);
    assert.equal(liveAdapter.matches({ ...liveCtx, tableName: '直播表副本' }), false);
    assert.equal(liveAdapter.matches({ ...liveCtx, headers: ['剧情弹幕串', '推角弹幕串'], sheet: { ...liveSheet, content: [['剧情弹幕串', '推角弹幕串']] } }), false);

    const liveEvents = liveAdapter.readEvents(liveCtx);
    assert.ok(liveEvents.every((e) => !Object.prototype.hasOwnProperty.call(e, 'modelId')));
    assert.deepEqual(liveEvents.map((e) => ({ sourceId: e.sourceId, sheetKey: e.sheetKey, text: e.text })), [
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '牌子：剧情甲' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '剧情乙' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '推甲' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '推乙' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '对线甲' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '对线乙' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '推三' },
        { sourceId: 'live-table', sheetKey: 'sheet_livestream_rooms', text: '对线三' },
    ]);
    assert.ok(Object.isFrozen(liveEvents) && liveEvents.every(Object.isFrozen));

    const liveSig = liveAdapter.getSignature(liveCtx);
    assert.deepEqual(
        liveAdapter.readEvents({ ...liveCtx, rowSelection: { rowIndexes: [2], rowIds: [] } }).map((e) => ({ text: e.text, rowIndex: e.rowIndex })),
        [{ text: '推三', rowIndex: 2 }, { text: '对线三', rowIndex: 2 }],
    );
    assert.deepEqual(liveAdapter.readEvents({ ...liveCtx, rowSelection: { rowIndexes: [], rowIds: [] } }), []);

    const rowIdSheet = {
        name: '直播表',
        content: [
            ['row_id', '剧情弹幕串', '推角弹幕串', '对线弹幕串'],
            ['101', '第一行剧情', '', ''],
            ['102', '第二行剧情', '', ''],
        ],
    };
    assert.deepEqual(
        liveAdapter.readEvents({ sheetKey: liveCtx.sheetKey, tableName: rowIdSheet.name, sheet: rowIdSheet, rowSelection: { rowIndexes: [0], rowIds: ['102'] } })
            .map((e) => ({ text: e.text, rowIndex: e.rowIndex })),
        [{ text: '第二行剧情', rowIndex: 1 }],
    );
    assert.equal(liveAdapter.getSignature({ ...liveCtx, rowSelection: { rowIndexes: [2], rowIds: [] } }), liveSig);

    const irrelevantChange = structuredClone(liveSheet);
    irrelevantChange.content[1][1] = '无关字段已修改';
    assert.equal(liveAdapter.getSignature({ ...liveCtx, sheet: irrelevantChange, headers: irrelevantChange.content[0], rows: irrelevantChange.content.slice(1) }), liveSig);

    const semanticEquivalent = {
        ...liveSheet,
        content: [
            [...liveSheet.content[0]],
            ['', '新增空白物理行', '； ; ；', ''],
            ['推甲 ; 推乙；；', '无关字段可变化', '牌子：剧情甲； 剧情乙 ; ', '对线甲 ;； 对线乙'],
            [' ; ', '原空白行仍无弹幕', '', '；'],
            ['推三', '忽略二', ' NONE ;； ', '对线三'],
        ],
    };
    assert.deepEqual(
        liveAdapter.readEvents({ ...liveCtx, sheet: semanticEquivalent, headers: semanticEquivalent.content[0], rows: semanticEquivalent.content.slice(1) }).map((e) => e.text),
        liveEvents.map((e) => e.text),
    );
    assert.equal(liveAdapter.getSignature({ ...liveCtx, sheet: semanticEquivalent, headers: semanticEquivalent.content[0], rows: semanticEquivalent.content.slice(1) }), liveSig);

    const barrageChange = structuredClone(liveSheet);
    barrageChange.content[1][2] = '牌子：新的剧情弹幕';
    assert.notEqual(
        liveAdapter.getSignature({ ...liveCtx, sheet: barrageChange, headers: barrageChange.content[0], rows: barrageChange.content.slice(1), rowSelection: { rowIndexes: [2], rowIds: [] } }),
        liveSig,
    );
    const manyBarrages = {
        ...liveSheet,
        content: [['剧情弹幕串', '推角弹幕串', '对线弹幕串'], [Array.from({ length: 40 }, (_, i) => `弹幕${i + 1}`).join(';'), '', '']],
    };
    assert.equal(liveAdapter.readEvents({ sheetKey: liveCtx.sheetKey, tableName: manyBarrages.name, sheet: manyBarrages }).length, 40);

    assert.deepEqual(
        liveAdapter.readEvents({ ...liveCtx, modelId: 'table-popup', rowSelection: { rowIndexes: [1], rowIds: [] } }),
        [{
            sourceId: 'live-table',
            sheetKey: 'sheet_livestream_rooms',
            rowIndex: 1,
            cells: [
                { label: '推角弹幕串', value: '' },
                { label: '无关字段', value: '只有无关字段有值' },
                { label: '剧情弹幕串', value: ' ' },
                { label: '对线弹幕串', value: '' },
            ],
        }],
    );
    assert.notEqual(
        liveAdapter.getSignature({ ...liveCtx, modelId: 'table-popup', sheet: irrelevantChange, headers: irrelevantChange.content[0], rows: irrelevantChange.content.slice(1) }),
        liveSig,
    );

    // Generic table adapter
    const genericAdapter = createGenericTableSourceAdapter();
    const genericSheet = {
        name: '广场表',
        content: [
            ['row_id', '标题', '内容', '备注'],
            ['101', '第一条', '完整正文', ''],
            ['102', '第二条', '后续正文', '空值也保留'],
        ],
    };
    const genericCtx = { sheetKey: 'sheet_square', tableName: genericSheet.name, sheet: genericSheet, headers: genericSheet.content[0], rows: genericSheet.content.slice(1) };
    assert.equal(genericAdapter.id, 'generic-table');
    assert.equal(genericAdapter.modelId, 'table-popup');
    assert.deepEqual(genericAdapter.modelIds, ['table-popup', 'inline-table-popup']);
    assert.equal(genericAdapter.defaultEnabled, true);
    assert.equal(genericAdapter.matches(genericCtx), true);
    assert.deepEqual(genericAdapter.readEvents(genericCtx), [{
        sourceId: 'generic-table',
        sheetKey: 'sheet_square',
        rowIndex: 0,
        cells: [{ label: '标题', value: '第一条' }, { label: '内容', value: '完整正文' }, { label: '备注', value: '' }],
    }]);
    assert.deepEqual(genericAdapter.readEvents({ ...genericCtx, rowSelection: { rowIndexes: [1], rowIds: [] } }), [{
        sourceId: 'generic-table',
        sheetKey: 'sheet_square',
        rowIndex: 1,
        cells: [{ label: '标题', value: '第二条' }, { label: '内容', value: '后续正文' }, { label: '备注', value: '空值也保留' }],
    }]);
    assert.deepEqual(genericAdapter.readEvents({ ...genericCtx, rowSelection: { rowIndexes: [0], rowIds: ['102'] } }).map((e) => e.rowIndex), [1]);
    assert.equal(genericAdapter.readEvents({ ...genericCtx, rowSelection: { rowIndexes: [], rowIds: [] } }).length, 0);
    const genericSig = genericAdapter.getSignature(genericCtx);
    const changedGeneric = structuredClone(genericSheet);
    changedGeneric.content[2][2] = '修改后的完整正文';
    assert.notEqual(genericAdapter.getSignature({ ...genericCtx, sheet: changedGeneric, headers: changedGeneric.content[0], rows: changedGeneric.content.slice(1) }), genericSig);

    // QQ source adapter
    let proactiveListener = null;
    const conversations = [
        { conversationId: 'conversation-1', kind: 'private', status: 'active', title: '林知夏', formalName: '林知夏', avatarAssetId: 'avatar-1' },
        { conversationId: 'conversation-2', kind: 'private', status: 'active', title: '周予安', formalName: '周予安', avatarAssetId: 'avatar-2' },
        { conversationId: 'group-1', kind: 'group', status: 'active', title: '周末群', group: { selfExited: false } },
        { conversationId: 'group-exited', kind: 'group', status: 'exited', title: '已退出群', group: { selfExited: true } },
    ];
    const qqAdapter = createQQFullscreenOverlaySourceAdapter({
        getFacade: () => ({ query: { async conversations() { return { ok: true, conversations }; } } }),
        subscribeProactiveMessages(listener) {
            proactiveListener = listener;
            return () => { proactiveListener = null; };
        },
        random: () => 0.99,
    });
    assert.equal(qqAdapter.id, 'qq');
    assert.equal(qqAdapter.modelId, 'table-popup');
    assert.deepEqual(qqAdapter.modelIds, ['table-popup']);
    assert.equal(qqAdapter.defaultEnabled, true);
    assert.equal(qqAdapter.matches({ sheetKey: QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, sourceKind: 'qq' }), true);
    assert.deepEqual(qqAdapter.readEvents({
        events: [
            { senderName: '林知夏', avatarAssetId: 'avatar-1' },
            { senderName: '林知夏', avatarAssetId: 'avatar-1' },
            { senderName: '周予安', avatarAssetId: '' },
            { conversationId: 'group-1', conversationKind: 'group', senderName: '周末群', avatarAssetId: '' },
            { conversationId: 'group-1', conversationKind: 'group', senderName: '周末群', avatarAssetId: '' },
        ],
    }), [
        { kind: 'message-notification', sourceId: 'qq', sheetKey: QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, senderName: '林知夏', avatarAssetId: 'avatar-1', text: '林知夏给你发了1条消息' },
        { kind: 'message-notification', sourceId: 'qq', sheetKey: QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, senderName: '周予安', avatarAssetId: '', text: '周予安给你发了1条消息' },
        { kind: 'message-notification', sourceId: 'qq', sheetKey: QQ_FULLSCREEN_OVERLAY_SOURCE_KEY, conversationId: 'group-1', senderName: '周末群', avatarAssetId: '', text: '周末群发送了1条消息' },
    ]);
    assert.deepEqual(await qqAdapter.readTestEvents(), [{ conversationId: 'group-1', conversationKind: 'group', senderName: '周末群', avatarAssetId: '' }]);

    const automaticEvents = [];
    const unsubscribe = qqAdapter.subscribe((events) => automaticEvents.push(events));
    await proactiveListener({ conversationIds: ['conversation-1', 'conversation-1', 'conversation-2', 'group-1', 'group-1', 'group-exited'] });
    assert.deepEqual(automaticEvents, [[
        { conversationId: 'conversation-1', conversationKind: 'private', senderName: '林知夏', avatarAssetId: 'avatar-1' },
        { conversationId: 'conversation-2', conversationKind: 'private', senderName: '周予安', avatarAssetId: 'avatar-2' },
        { conversationId: 'group-1', conversationKind: 'group', senderName: '周末群', avatarAssetId: '' },
    ]]);
    unsubscribe();
    assert.equal(proactiveListener, null);
}

// --- 4. Content Presets Catalog & Display Source Adapter ---

async function testContentPresetsCatalogAndDisplaySourceAdapter() {
    const [
        { buildActiveContentPresetDisplayDirectory },
        { buildOverlaySourceCatalog },
        { createContentPresetDisplaySourceAdapter },
    ] = await Promise.all([
        importFresh('modules/content-presets/display-directory.js'),
        importFresh('modules/fullscreen-overlay/source-catalog.js'),
        importFresh('modules/fullscreen-overlay/sources/content-preset-display.js'),
    ]);

    const rawData = {
        sheet_profile: { name: '人物表', content: [['角色ID', '姓名'], ['a', 'Alice']] },
        sheet_task: { name: '任务表', content: [['任务ID', '标题'], ['t', '找猫']] },
    };
    const single = {
        id: 'single', name: '人物正文', kind: 'inline',
        targets: [{ tableName: '人物表', fields: ['角色ID', '姓名'] }], entry: { mount: 'x.mjs' }, assets: [], activatable: true,
    };
    const combo = {
        id: 'combo', name: '人物任务总览', kind: 'popup',
        targets: [
            { tableName: '人物表', fields: ['角色ID', '姓名'] },
            { tableName: '任务表', fields: ['任务ID', '标题'] },
        ], entry: { mount: 'y.mjs' }, assets: [], activatable: true,
    };
    const directory = buildActiveContentPresetDisplayDirectory(rawData, new Map([
        ['sheet_profile', { sheetKey: 'sheet_profile', presetId: 'preset', displays: [single, combo] }],
        ['sheet_task', { sheetKey: 'sheet_task', presetId: 'preset', displays: [combo] }],
    ]));
    const registry = {
        get(id) {
            if (id === 'content-preset-display') {
                return { id, modelId: 'content-preset-display', modelIds: [], defaultEnabled: true, matches: () => true, getSignature: () => 'custom', readEvents: () => [{ custom: true }] };
            }
            return null;
        },
        match(context) {
            if (context.sheetKey === 'sheet_profile' || context.sheetKey === 'sheet_task') {
                return { id: 'generic-table', modelId: 'table-popup', modelIds: ['table-popup', 'inline-table-popup'], defaultEnabled: true, matches: () => true, getSignature: () => 'generic', readEvents: () => [{ cells: [] }] };
            }
            return null;
        },
    };
    const singleModel = directory.singleBySheetKey.get('sheet_profile')[0].modelId;
    const comboModel = directory.virtualSources[0].modelId;
    const catalog = buildOverlaySourceCatalog(rawData, {
        sourceModelBySheetKey: { sheet_profile: singleModel, [comboModel]: comboModel },
    }, registry, { contentPresetDisplayDirectory: directory });

    const profile = catalog.find((entry) => entry.sheetKey === 'sheet_profile');
    assert.ok(profile.modelIds.includes(singleModel), '单表自定义展示必须追加到原表模型选项');
    assert.equal(profile.modelId, singleModel, '用户选择的单表自定义样式必须保留');
    assert.equal(profile.customDisplay.modelId, singleModel);
    assert.equal(profile.modelLabels[singleModel], '人物正文', '下拉框必须拥有作者可见的自定义样式名称');

    const combined = catalog.find((entry) => entry.sheetKey === comboModel);
    assert.ok(combined, '有效组合展示必须作为独立来源进入设置目录');
    assert.equal(combined.sourceId, 'content-preset-display');
    assert.equal(combined.modelId, comboModel);
    assert.deepEqual(combined.targetSheetKeys, ['sheet_profile', 'sheet_task']);
    assert.equal(combined.customDisplay.modelId, comboModel);
    assert.equal(combined.modelLabels[comboModel], '人物任务总览');

    // Display source adapter
    const displayAdapter = createContentPresetDisplaySourceAdapter();
    const displayCtx = {
        sheetKey: 'content-preset-display:preset:combo',
        sourceId: 'content-preset-display',
        sourceKind: 'content-preset-display',
        rawData: {
            sheet_people: { name: '人物表', content: [['ID', '姓名'], ['p1', 'Alice']] },
            sheet_tasks: { name: '任务表', content: [['ID', '标题'], ['t1', '找猫']] },
        },
        customDisplay: {
            modelId: 'content-preset-display:preset:combo',
            presetId: 'preset',
            displayId: 'combo',
            display: { id: 'combo', kind: 'popup', name: '人物任务总览' },
            targetSheetKeys: ['sheet_people', 'sheet_tasks'],
        },
    };
    assert.equal(displayAdapter.matches(displayCtx), true, '组合虚拟来源必须由自定义展示 Adapter 接管');
    const displayEvents = displayAdapter.readEvents(displayCtx);
    assert.equal(displayEvents.length, 1, '组合展示一次调度只交付一个完整事件');
    assert.deepEqual(displayEvents[0].tables.map((t) => t.sheetKey), ['sheet_people', 'sheet_tasks']);
    assert.deepEqual(displayEvents[0].tables[0].headers, ['ID', '姓名']);
    assert.equal(displayEvents[0].customDisplay, displayCtx.customDisplay);
    const sigBefore = displayAdapter.getSignature(displayCtx);
    const changedCtx = structuredClone(displayCtx);
    changedCtx.rawData.sheet_tasks.content[1][1] = '找狗';
    assert.notEqual(displayAdapter.getSignature(changedCtx), sigBefore, '任一依赖表变化都必须改变组合签名');
    assert.equal(displayAdapter.readEvents({ ...displayCtx, customDisplay: null }).length, 0, '缺少展示定义时不得产生伪事件');
}

runSuite('fullscreen-overlay-settings-and-sources', [
    ['settings defaults, normalization, and palette picking', testFullscreenOverlaySettingsModelAndPalette],
    ['settings app central render loop and home entry integration', testSettingsAppIntegration],
    ['master switch disabled lifecycle, inline settings migration, and inline host bridge', testMasterSwitchDisabledInlineSettingsAndHost],
    ['source registry validation and catalog ordering/defaults', testSourceRegistryAndCatalogContracts],
    ['live-table, generic-table, and QQ source adapters', testLiveGenericAndQQSourceAdapters],
    ['content preset display catalog and source adapter', testContentPresetsCatalogAndDisplaySourceAdapter],
]);
