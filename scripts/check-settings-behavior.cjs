const {
    assert,
    createFakeClock,
    importFresh,
    importModule,
    runSuite,
    withGlobals,
} = require('./helpers/test-env.cjs');
const { FakeEvent, installFakeDom } = require('./helpers/fake-dom.cjs');

async function testRemovedLegacySettings() {
    const {
        defaultSettings,
        REMOVED_SETTING_KEYS,
        validateSetting,
        validateSettings,
    } = await importModule('modules/settings/schema.js');
    const { migrateLegacyPhoneSettingsWith } = await importModule('modules/settings/migration.js');

    const stripped = validateSettings({
        phoneChat: { apiPresetName: 'legacy-preset' },
        phoneAiInstruction: { currentPresetName: 'legacy-preset' },
        worldbookSelection: { sourceMode: 'manual', selectedWorldbook: '旧工作台数据', entries: { '旧工作台数据': { 1: true } } },
    });
    assert.equal(Object.hasOwn(defaultSettings, 'worldbookSelection'), false);
    for (const key of ['phoneChat', 'phoneAiInstruction', 'worldbookSelection']) {
        assert.equal(Object.hasOwn(stripped, key), false);
        assert.deepEqual(validateSetting(key, {}), { valid: true, value: undefined, removed: true });
    }

    let saveCount = 0;
    const context = {
        extensionSettings: {
            YuziPhone: {
                enabled: false,
                dbConfigPresets: [{ name: '旧数据库配置' }],
                activeDbConfigPreset: '旧数据库配置',
            },
        },
        saveSettingsDebounced() { saveCount += 1; },
    };
    migrateLegacyPhoneSettingsWith({
        getContext: () => context,
        extensionName: 'YuziPhone',
        defaultSettings,
        removedSettingKeys: REMOVED_SETTING_KEYS,
        clone: (value) => JSON.parse(JSON.stringify(value)),
        validateSettings,
    });
    const migrated = context.extensionSettings.YuziPhone;
    assert.equal(migrated.enabled, false);
    assert.equal(Object.hasOwn(migrated, 'dbConfigPresets'), false);
    assert.equal(Object.hasOwn(migrated, 'activeDbConfigPreset'), false);
    assert.deepEqual(validateSetting('dbConfigPresets', []), { valid: true, value: undefined, removed: true });
    assert.deepEqual(validateSetting('activeDbConfigPreset', ''), { valid: true, value: undefined, removed: true });
    assert.equal(saveCount, 1, '清理已有用户设置后必须持久保存一次');
}

async function testDeepSchemaNormalizers() {
    const schema = await importModule('modules/settings/schema.js');
    const {
        APPEARANCE_FONT_LIBRARY_LIMITS,
        normalizeAppIconOriginsSettings,
        validateSetting,
        validateSettings,
    } = schema;

    assert.equal(Object.hasOwn(schema, 'normalizeWorldbookSelectionSettings'), false);
    assert.equal(typeof schema.normalizeAppearanceResourcePoolSettings, 'function');
    assert.equal(typeof schema.normalizeAppearanceFontLibrarySettings, 'function');

    // appearanceResourcePool
    const pngDataUrl = `data:image/png;base64,${Buffer.from('png-a').toString('base64')}`;
    const jpegDataUrl = `data:image/jpeg;base64,${Buffer.from('jpeg-a').toString('base64')}`;
    const poolRes = validateSetting('appearanceResourcePool', {
        wallpapers: [
            { id: '  wall-1  ', name: '  Wall 1  ', mime: 'IMAGE/PNG', dataUrl: pngDataUrl, hash: ' hash-wall-1 ', bytes: '999999', width: '1920.8', height: '1080.2', source: ' import ', extraKey: 'drop' },
            { id: 'duplicate-wall', name: 'Duplicate Wall', mime: 'image/png', dataUrl: pngDataUrl, hash: 'hash-wall-1' },
            { id: 'bad-wall', mime: 'text/plain', dataUrl: 'data:text/plain;base64,AAAA' },
        ],
        icons: [
            { id: 'icon-1', name: 'Icon 1', mime: 'image/jpeg', dataUrl: jpegDataUrl, hash: '', bytes: 1, width: -5, height: Infinity, source: 'pack' },
            null,
            { id: 'bad-icon', mime: 'image/png', dataUrl: 'not-a-data-url' },
        ],
        unknownRootKey: 'drop',
    });
    assert.equal(poolRes.valid, true);
    assert.deepEqual(Object.keys(poolRes.value).sort(), ['icons', 'wallpapers']);
    assert.equal(poolRes.value.wallpapers.length, 1);
    assert.equal(poolRes.value.wallpapers[0].id, 'wall-1');
    assert.equal(poolRes.value.wallpapers[0].name, 'Wall 1');
    assert.equal(poolRes.value.wallpapers[0].mime, 'image/png');
    assert.equal(poolRes.value.wallpapers[0].hash, 'hash-wall-1');
    assert.equal(poolRes.value.wallpapers[0].width, 1921);
    assert.equal(poolRes.value.wallpapers[0].height, 1080);
    assert.equal(Object.hasOwn(poolRes.value.wallpapers[0], 'extraKey'), false);
    assert.equal(poolRes.value.icons.length, 1);
    assert.equal(poolRes.value.icons[0].id, 'icon-1');
    assert.equal(poolRes.value.icons[0].mime, 'image/jpeg');
    assert.equal(poolRes.value.icons[0].width, 0);
    assert.equal(poolRes.value.icons[0].height, 0);
    assert.ok(poolRes.value.icons[0].hash.startsWith('djb2:'));
    assert.deepEqual(validateSettings({ appearanceResourcePool: [] }).appearanceResourcePool, { wallpapers: [], icons: [] });

    // appearanceFontLibrary
    const woff2DataUrl = `data:font/woff2;base64,${Buffer.from('font-a').toString('base64')}`;
    const secondWoffDataUrl = `data:font/woff;base64,${Buffer.from('font-c').toString('base64')}`;
    const ttfDataUrl = `data:application/octet-stream;base64,${Buffer.from('font-b').toString('base64')}`;
    const cssUrl = 'https://fontsapi.zeoseven.com/3/main/result.css';
    assert.equal(APPEARANCE_FONT_LIBRARY_LIMITS.singleFontBytes, 15 * 1024 * 1024);
    assert.equal(APPEARANCE_FONT_LIBRARY_LIMITS.totalFontBytes, 30 * 1024 * 1024);
    assert.equal(APPEARANCE_FONT_LIBRARY_LIMITS.urlLength, 2048);

    const fontRes = validateSetting('appearanceFontLibrary', {
        activeFontId: 'css-font-1',
        userFonts: [
            { id: ' user-font-1 ', name: '  Font A  ', family: ' Bad;Family"Name ', mime: 'FONT/WOFF2', format: 'woff2', dataUrl: woff2DataUrl, hash: ' hash-font-a ', bytes: 1234, source: ' import ', createdAt: '123.6', extraKey: 'drop' },
            { id: 'duplicate-font', name: 'Duplicate Font', mime: 'font/woff2', format: 'woff2', dataUrl: woff2DataUrl, hash: 'hash-font-a', bytes: 1234 },
            { id: 'font-ttf', name: 'Font TTF', format: 'ttf', dataUrl: ttfDataUrl, bytes: APPEARANCE_FONT_LIBRARY_LIMITS.singleFontBytes + 1 },
            { id: 'bad-font', mime: 'text/plain', format: 'txt', dataUrl: 'data:text/plain;base64,AAAA' },
            { id: ' css-font-1 ', name: '  寒蝉全圆体  ', family: ' 寒蝉全圆体 ', cssUrl, sourceType: 'css-url', bytes: 999999, source: ' remote ', createdAt: '456.2', extraKey: 'drop' },
            { id: 'duplicate-css-font', name: 'Duplicate Css Font', family: '寒蝉全圆体', cssUrl, sourceType: 'css-url' },
            { id: 'second-css-font', name: 'Second Css Font', family: '第二字体', cssUrl, sourceType: 'css-url' },
            { id: 'bad-css-font', family: 'Bad Font', cssUrl: 'http://fontsapi.zeoseven.com/3/main/result.css', sourceType: 'css-url' },
            { id: 'missing-family-css-font', cssUrl: 'https://fontsapi.zeoseven.com/3/main/missing-family.css', sourceType: 'css-url' },
        ],
        unknownRootKey: 'drop',
    });
    assert.equal(fontRes.valid, true);
    assert.deepEqual(Object.keys(fontRes.value).sort(), ['activeFontId', 'userFonts']);
    assert.equal(fontRes.value.activeFontId, 'css-font-1');
    assert.equal(fontRes.value.userFonts.length, 3);
    assert.equal(fontRes.value.userFonts[0].id, 'user-font-1');
    assert.equal(fontRes.value.userFonts[0].name, 'Font A');
    assert.equal(fontRes.value.userFonts[0].mime, 'font/woff2');
    assert.equal(fontRes.value.userFonts[0].format, 'woff2');
    assert.equal(fontRes.value.userFonts[0].sourceType, 'data-url');
    assert.equal(fontRes.value.userFonts[0].family.includes(';'), false);
    assert.equal(Object.hasOwn(fontRes.value.userFonts[0], 'extraKey'), false);
    assert.equal(fontRes.value.userFonts[1].id, 'css-font-1');
    assert.equal(fontRes.value.userFonts[1].name, '寒蝉全圆体');
    assert.equal(fontRes.value.userFonts[1].family, '寒蝉全圆体');
    assert.equal(fontRes.value.userFonts[1].cssUrl, cssUrl);
    assert.equal(fontRes.value.userFonts[1].format, 'css');
    assert.equal(fontRes.value.userFonts[1].bytes, 0);
    assert.equal(fontRes.value.userFonts[1].sourceType, 'css-url');
    assert.equal(Object.hasOwn(fontRes.value.userFonts[1], 'extraKey'), false);
    assert.equal(fontRes.value.userFonts[2].id, 'second-css-font');
    assert.equal(fontRes.value.userFonts[2].family, '第二字体');
    assert.equal(fontRes.value.userFonts[2].cssUrl, cssUrl);
    assert.equal(fontRes.value.userFonts.reduce((sum, f) => sum + (Number(f.bytes) || 0), 0), 1234);

    const totalLimitRes = validateSetting('appearanceFontLibrary', {
        activeFontId: 'builtin.system-ui',
        userFonts: [
            { id: 'font-1', family: 'Font One', format: 'woff2', dataUrl: woff2DataUrl, bytes: APPEARANCE_FONT_LIBRARY_LIMITS.totalFontBytes },
            { id: 'font-2', family: 'Font Two', format: 'woff', dataUrl: secondWoffDataUrl, bytes: 1 },
        ],
    });
    assert.equal(totalLimitRes.value.userFonts.length, 1);
    assert.equal(validateSetting('appearanceFontLibrary', { activeFontId: 'missing-font', userFonts: [] }).value.activeFontId, 'builtin.system-ui');
    assert.equal(validateSetting('appearanceFontLibrary', {
        activeFontId: 'missing-css-font',
        userFonts: [{ id: 'css-fallback', family: '回退字体', cssUrl, sourceType: 'css-url' }],
    }).value.activeFontId, 'builtin.system-ui');
    assert.deepEqual(validateSetting('appearanceFontLibrary', {
        activeFontId: 'builtin.system-ui',
        userFonts: [{ id: 'js-font', family: '危险字体', cssUrl: 'javascript:alert(1)', sourceType: 'css-url' }],
    }).value.userFonts, []);
    const inferred = validateSetting('appearanceFontLibrary', {
        activeFontId: 'css-inferred-font',
        userFonts: [{ id: 'css-inferred-font', family: '推断字体', cssUrl }],
    });
    assert.equal(inferred.value.userFonts[0].sourceType, 'css-url');
    assert.equal(inferred.value.activeFontId, 'css-inferred-font');
    assert.deepEqual(validateSettings({ appearanceFontLibrary: [] }).appearanceFontLibrary, {
        activeFontId: 'builtin.system-ui',
        userFonts: [],
    });

    // appearanceActivePackId & appIconOrigins
    assert.deepEqual(validateSetting('appearanceActivePackId', null), { valid: true, value: '' });
    assert.deepEqual(validateSetting('appearanceActivePackId', '  appearance_pack_123  '), { valid: true, value: 'appearance_pack_123' });
    assert.equal(validateSetting('appearanceActivePackId', 'a'.repeat(200)).value.length, 160);
    assert.equal(validateSettings({}).appearanceActivePackId, '');

    const rawOrigins = {
        '  table:one  ': '  appearance_pack_one  ',
        empty: '   ',
        constructor: 'appearance_pack_bad',
        prototype: 'appearance_pack_bad',
        valid: 'p'.repeat(200),
    };
    const expectedOrigins = { 'table:one': 'appearance_pack_one', valid: 'p'.repeat(160) };
    assert.deepEqual(normalizeAppIconOriginsSettings(rawOrigins), expectedOrigins);
    assert.deepEqual(validateSetting('appIconOrigins', []), { valid: false, value: {}, error: 'appIconOrigins 必须是对象' });
    assert.deepEqual(validateSettings({ appIconOrigins: rawOrigins }).appIconOrigins, expectedOrigins);
}

async function testFlushTimerBehavior() {
    const clock = createFakeClock();
    const callbacks = [];
    await withGlobals({
        window: {
            setTimeout(callback, delay) {
                callbacks.push(callback);
                return clock.setTimeout(callback, delay);
            },
            clearTimeout: clock.clearTimeout,
        },
    }, async () => {
        const { createSettingsPersistenceTools } = await importModule('modules/settings/persistence.js');
        let saveCalls = 0;
        const ctx = { extensionSettings: {}, saveSettingsDebounced: () => { saveCalls += 1; } };
        const baseOpts = {
            ensureNamespace: () => ({}),
            validateSetting: (_key, value) => ({ valid: true, value }),
            defaultSettings: {},
            extensionName: 'YuziPhone',
            clone: (value) => ({ ...value }),
            showNotification: () => {},
        };

        const tools = createSettingsPersistenceTools({ ...baseOpts, getContext: () => ctx });
        assert.equal(tools.savePhoneSetting('enabled', true), true);
        assert.equal(clock.pendingCount(), 2, 'schedule 必须创建 debounce 与 maxWait timer');

        assert.equal(tools.flushPhoneSettingsSave(), true, 'flush 成功触发宿主保存请求时必须返回 true');
        assert.equal(saveCalls, 1, 'flush 应触发一次宿主保存请求');
        assert.equal(clock.pendingCount(), 0, 'flush 必须清理 debounce 与 maxWait timer');

        callbacks[1]();
        assert.equal(saveCalls, 1, 'flush 后旧 maxWait callback 不得二次保存旧 ctx');

        const unavailableTools = createSettingsPersistenceTools({ ...baseOpts, getContext: () => null });
        assert.equal(unavailableTools.flushPhoneSettingsSave(), false, 'flush 无法触发宿主保存请求时必须返回 false');
    });
}

async function testSettingsPatchBehavior() {
    const clock = createFakeClock();
    const host = {
        extensionSettings: { YuziPhone: {} },
        saveSettingsDebounced() { throw new Error('测试不得保存真实宿主设置'); },
    };
    const fakeWindow = Object.assign(new EventTarget(), {
        getContext: () => host,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
    });
    const CustomEventStub = class extends Event {
        constructor(type, options) { super(type); this.detail = options?.detail; }
    };

    let bottom;
    let unsubscribe = () => {};
    const contextBridge = await importModule('modules/integration/context-bridge.js');
    await withGlobals({
        window: fakeWindow,
        document: { getElementById: () => null },
        CustomEvent: CustomEventStub,
    }, async () => {
        try {
            contextBridge.clearSillyTavernContextCache();
            const settings = await importModule('modules/settings.js');
            bottom = await importModule('modules/bottom-visualization/index.js');
            assert.equal(settings.getPhoneSettings().bottomVisualization.enabled, false);
            bottom.startBottomVisualization();

            const observed = [];
            unsubscribe = settings.subscribePhoneSettingsUpdates(({ key }) => {
                observed.push({ key, settings: structuredClone(settings.getPhoneSettings()) });
            });
            const image = (value) => 'data:image/png;base64,' + Buffer.from(value).toString('base64');
            const makePackPatch = (id) => ({
                backgroundImage: image(id + '-wallpaper'),
                appIcons: { dock_settings: image(id + '-settings'), qq: image(id + '-qq') },
                appIconOrigins: {},
                appearanceResourcePool: { wallpapers: [], icons: [] },
                appearanceActivePackId: id,
            });
            const applyAndCheck = (patch) => {
                observed.length = 0;
                assert.equal(settings.savePhoneSettingsPatch(patch), true);
                const current = settings.getPhoneSettings();
                for (const [key, value] of Object.entries(patch)) {
                    assert.deepEqual(current[key], value, '批量保存不能丢失字段：' + key);
                }
                assert.deepEqual(observed.map((event) => event.key), Object.keys(patch), '保留逐字段通知顺序和次数');
                for (const event of observed) {
                    for (const [key, value] of Object.entries(patch)) {
                        assert.deepEqual(event.settings[key], value, '每次通知都必须读到完整批次：' + event.key + ' / ' + key);
                    }
                }
            };

            for (const id of ['pack-a', 'pack-b', 'pack-a']) applyAndCheck(makePackPatch(id));
            applyAndCheck({ appIcons: { dock_settings: image('selected') }, appIconOrigins: { dock_settings: 'pack-a' } });
            applyAndCheck({ appIcons: {}, appIconOrigins: {}, appearanceActivePackId: '' });
            applyAndCheck({ phoneLanguage: 'en', ...makePackPatch('pack-c') });
            applyAndCheck({ phoneLanguage: 'zh-CN', ...makePackPatch('pack-a') });

            observed.length = 0;
            assert.equal(settings.savePhoneSettingsPatch({}), true);
            assert.equal(observed.length, 0, '空补丁不发通知');
            assert.equal(settings.savePhoneSetting('appearanceActivePackId', 'single'), true);
            assert.equal(settings.getPhoneSettings().appearanceActivePackId, 'single');
            assert.deepEqual(observed.map((event) => event.key), ['appearanceActivePackId'], '单项保存仍正常通知');
            assert.deepEqual(host.extensionSettings.YuziPhone, {}, '测试不修改宿主设置');
        } finally {
            unsubscribe();
            bottom?.stopBottomVisualization();
            contextBridge.clearSillyTavernContextCache();
        }
    });
}

async function testSettingsPanelCleanupBehavior() {
    const clock = createFakeClock();
    const env = installFakeDom();
    const jqueryHandlers = new Map();
    const jqueryStub = () => ({
        find() { return this; },
        off(eventName) { jqueryHandlers.delete(eventName); return this; },
        on(eventName, handler) { jqueryHandlers.set(eventName, handler); return this; },
        is() { return false; },
        slideUp() { return this; },
        slideDown() { return this; },
        removeClass() { return this; },
        addClass() { return this; },
    });
    const contextBridge = await importModule('modules/integration/context-bridge.js');
    try {
        env.window.setTimeout = clock.setTimeout;
        env.window.clearTimeout = clock.clearTimeout;
        env.window.getContext = () => ({
            extensionSettings: { YuziPhone: { enabled: true, floatingToggleEnabled: true } },
            saveSettingsDebounced() {},
        });
        const hostContainer = env.document.createElement('div');
        hostContainer.id = 'extensions_settings';
        hostContainer.insertAdjacentHTML = () => {};
        env.document.body.appendChild(hostContainer);
        const panel = env.document.createElement('div');
        panel.id = 'yuzi-phone-settings';
        for (const id of ['yuzi-phone-enabled', 'yuzi-phone-floating-toggle-enabled', 'yuzi-phone-reset-position']) {
            const el = env.document.createElement('input');
            el.id = id;
            el.checked = true;
            panel.appendChild(el);
        }
        hostContainer.appendChild(panel);

        await withGlobals({ $: jqueryStub }, async () => {
            contextBridge.clearSillyTavernContextCache();
            const { createPhoneSettingsPanel, destroyPhoneSettingsPanel } = await importFresh('modules/settings-panel.js', 'panel-cleanup');
            const enabledCheckbox = env.document.getElementById('yuzi-phone-enabled');
            let callsA = 0;
            let callsB = 0;

            assert.equal(createPhoneSettingsPanel(() => { callsA += 1; }), true);
            enabledCheckbox.dispatchEvent(new FakeEvent('change', { target: enabledCheckbox }));
            assert.equal(callsA, 1, '首次绑定应触发 callbackA');

            assert.equal(createPhoneSettingsPanel(() => { callsB += 1; }), true);
            enabledCheckbox.dispatchEvent(new FakeEvent('change', { target: enabledCheckbox }));
            assert.equal(callsA, 1, '重绑后 callbackA 不应继续触发');
            assert.equal(callsB, 1, '重绑后应只触发 callbackB');
            assert.ok(jqueryHandlers.has('click.yuziPhoneSettings'), 'drawer click 应使用命名空间事件绑定');

            destroyPhoneSettingsPanel();
            enabledCheckbox.dispatchEvent(new FakeEvent('change', { target: enabledCheckbox }));
            assert.equal(callsB, 1, 'destroy 后旧 callback 不应触发');
            assert.equal(env.document.getElementById('yuzi-phone-settings'), null, 'destroy 应移除 settings panel');
            assert.equal(jqueryHandlers.has('click.yuziPhoneSettings'), false, 'destroy 应清理 drawer 命名空间事件');
        });
    } finally {
        contextBridge.clearSillyTavernContextCache();
        env.restore();
    }
}

async function testSettingsRouteLifecycleContract() {
    const [{ __test__loadRouteRenderer }, { disposeRoutePage }] = await Promise.all([
        importModule('modules/phone-core/route-renderer.js'),
        importModule('modules/phone-core/route-page-lifecycle.js'),
    ]);
    const page = {};
    let renderCalls = 0;
    let disposeCalls = 0;
    const routeRenderer = await __test__loadRouteRenderer('settings', 1, {
        renderSettings(receivedPage) {
            renderCalls += 1;
            assert.equal(receivedPage, page);
            return () => { disposeCalls += 1; };
        },
    });
    await routeRenderer.render(page);
    assert.equal(renderCalls, 1);
    assert.equal(disposeCalls, 0);
    assert.equal(disposeRoutePage(page), true);
    assert.equal(disposeCalls, 1, '移除设置 route page 时必须调用 renderSettings 返回的 disposer');
    assert.equal(disposeRoutePage(page), false, '设置 route disposer 必须只运行一次');
}

runSuite('settings-behavior', [
    ['已删除旧设置清理与持久化', testRemovedLegacySettings],
    ['深层 schema 归一化（资源池 / 字体库 / activePackId / appIconOrigins）', testDeepSchemaNormalizers],
    ['flushPhoneSettingsSave 清理 debounce 与 maxWait 定时器', testFlushTimerBehavior],
    ['savePhoneSettingsPatch 批量原子写入与通知一致性', testSettingsPatchBehavior],
    ['settings-panel 重复绑定与 destroy 清理', testSettingsPanelCleanupBehavior],
    ['settings route page 生命周期释放 renderSettings disposer', testSettingsRouteLifecycleContract],
]);
