const {
    assert,
    importModule,
    runSuite,
    withGlobals,
} = require('./helpers/test-env.cjs');

async function testLanguageSettingsAndSurfaceIsolation() {
    const host = { extensionSettings: {}, saveSettingsDebounced() {} };
    const contextBridge = await importModule('modules/integration/context-bridge.js');
    await withGlobals({
        window: Object.assign(new EventTarget(), { getContext: () => host, setTimeout, clearTimeout }),
    }, async () => {
        contextBridge.clearSillyTavernContextCache();
        const settings = await importModule('modules/settings.js');
        try {
            assert.equal(settings.getPhoneSettings().phoneLanguage, 'zh-CN', '未选择时默认中文');
            const before = structuredClone(settings.getPhoneSettings());
            assert.equal(settings.savePhoneSetting('phoneLanguage', 'en'), true);
            assert.equal(settings.getPhoneSettings().phoneLanguage, 'en', '重新读取保留英文选择');
            assert.deepEqual(settings.getPhoneSettings(), { ...before, phoneLanguage: 'en' }, '不改其他设置');
            assert.equal(settings.savePhoneSetting('phoneLanguage', 'invalid'), true);
            assert.equal(settings.getPhoneSettings().phoneLanguage, 'zh-CN', '沿用设置接口的非法值归一化行为');

            const { validateSettings } = await importModule('modules/settings/schema.js');
            assert.equal(validateSettings({ phoneLanguage: 'invalid' }).phoneLanguage, 'zh-CN', '旧设置非法值回退中文');

            const { buildAppearancePageHtml } = await importModule('modules/settings-app/layout/page-builders/appearance-builders.js');
            const view = () => buildAppearancePageHtml({
                layoutValues: settings.getPhoneSettings(),
                fontLibrary: { options: [{ id: 'user', name: '保存' }] },
            });
            assert.match(view(), /语言.*Language/, '语言入口无需识别中文');

            settings.savePhoneSetting('phoneLanguage', 'en');
            assert.match(view(), />Change home screen wallpaper</, '英文设置页面实际渲染英文');
            assert.doesNotMatch(view(), />更换首页壁纸</);
            assert.match(view(), /保存/, '用户名不能因与系统文案同名而翻译');

            const rawData = { sheet_settings: { name: '设置', content: [['保存', '删除'], ['<中文&>', '保存']] } };
            const rawBefore = structuredClone(rawData);
            const { buildHomeScreenViewModel } = await importModule('modules/phone-home/view-model.js');
            const { collectAppearanceIconSlots, getAppearanceIconDisplayName } = await importModule('modules/settings-app/services/appearance-settings/icon-slots.js');
            const englishHome = buildHomeScreenViewModel(rawData, settings.getPhoneSettings());
            assert.equal(englishHome.apps.find((app) => app.key === 'sheet_settings').name, '设置');
            assert.equal(englishHome.dockApps.find((app) => app.id === 'settings').name, 'Settings');
            const englishSlots = collectAppearanceIconSlots(rawData);
            assert.equal(getAppearanceIconDisplayName(englishSlots.find((slot) => slot.key === 'sheet_settings')), '设置');
            assert.equal(getAppearanceIconDisplayName(englishSlots.find((slot) => slot.key === 'dock_settings')), 'Settings');

            const { buildGenericDetailPageHtml } = await importModule('modules/table-viewer/detail-page-template.js');
            const detail = buildGenericDetailPageHtml({
                title: '设置<中文&>',
                kvPairs: [{ key: '保存', value: '删除<中文&>', rawColIndex: 0 }],
                state: {},
                genericStylePayload: {},
            });
            assert.match(detail, /aria-label="Field lock"/);
            const editing = buildGenericDetailPageHtml({ kvPairs: [], state: { editMode: true }, genericStylePayload: {} });
            assert.match(editing, /id="phone-save-row"[^>]*aria-label="Save"/);
            assert.match(detail, /设置&lt;中文&amp;&gt;/);
            assert.match(detail, /保存/);
            assert.match(detail, /删除&lt;中文&amp;&gt;/);
            assert.deepEqual(rawData, rawBefore);

            const { updateTableRow } = await importModule('modules/phone-core/data-api.js');
            const invalid = await updateTableRow('保存', -1, {});
            assert.equal(invalid.code, 'row_index_invalid');
            assert.equal(invalid.message, 'Row update failed: invalid row index', '系统校验错误英译，错误码保持稳定');

            settings.savePhoneSetting('phoneLanguage', 'zh-CN');
            assert.deepEqual(collectAppearanceIconSlots(rawData), englishSlots, '图标身份、匹配名称、类型不随语言改变');
            assert.match(view(), />更换首页壁纸</, '切回中文恢复原文');
        } finally {
            settings.flushPhoneSettingsSave();
            await settings.waitForPhoneSettingsSave();
            contextBridge.clearSillyTavernContextCache();
        }
    });
}

async function testQQLanguageSnapshotAndPresetImmutability() {
    const settingsHost = { extensionSettings: {}, saveSettingsDebounced() {} };
    const contextBridge = await importModule('modules/integration/context-bridge.js');
    await withGlobals({
        window: Object.assign(new EventTarget(), { getContext: () => settingsHost, setTimeout, clearTimeout }),
    }, async () => {
        contextBridge.clearSillyTavernContextCache();
        const { savePhoneSetting, flushPhoneSettingsSave, waitForPhoneSettingsSave } = await importModule('modules/settings.js');
        const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
        const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
        const runtime = createQQV2ProductionRuntime({
            stateStore: createMemoryQQV2StateStore(),
            host: {
                readScope: () => ({ scopeId: 'language-test', hostType: 'character', hostId: 'test', chatId: 'language-test', chatFile: 'language-test' }),
                readUserIdentity: () => ({ name: '读者' }),
                readStoryTime: () => '2042-05-20 09:30',
                readStoryMessages: () => [],
            },
            backend: { generate: async () => { throw new Error('语言测试不允许 AI 调用'); }, loadModels: async () => [] },
            worldbookGateway: {
                getCurrentCharacterBookNames: async () => ({ primary: '', additional: [] }),
                loadBook: async () => ({ entries: {} }),
                saveBook: async () => { throw new Error('语言切换不写世界书'); },
            },
        });
        await runtime.initialize();
        try {
            const facade = runtime.getFacade();
            const presetsBefore = (await facade.query.sharedResources()).promptPresets;
            const a = await facade.intent.createPrivateConversation({ name: '保存' });
            const b = await facade.intent.createPrivateConversation({ name: '林月' });
            assert.equal(a.ok, true);
            assert.equal(b.ok, true);
            const result = await facade.intent.createGroupConversation({
                name: '中文群名',
                memberIds: [a.result.person.personId, b.result.person.personId],
                ownerId: '__self__',
            });
            assert.equal(result.ok, true, JSON.stringify(result));
            const { groupId } = result.result.group;
            const { conversationId } = result.result.conversation;

            savePhoneSetting('phoneLanguage', 'en');
            assert.equal((await facade.intent.manageGroup({ groupId, action: 'rename', value: '新的群名' })).ok, true);
            const englishMessages = (await facade.query.messages({ conversationId })).page.items;
            assert.equal(englishMessages.at(-1).content, 'User changed the group name', '新系统通知按产生时语言保存，名字原样保留');

            savePhoneSetting('phoneLanguage', 'zh-CN');
            assert.deepEqual((await facade.query.messages({ conversationId })).page.items, englishMessages, '切换不改已有消息');
            assert.equal((await facade.intent.manageGroup({ groupId, action: 'rename', value: '最后的群名' })).ok, true);
            assert.equal((await facade.query.messages({ conversationId })).page.items.at(-1).content, '用户修改了群名称');
            assert.deepEqual((await facade.query.sharedResources()).promptPresets, presetsBefore, '五套预设的名称、正文和消息块不因语言切换而保存新值');
        } finally {
            await runtime.destroy();
            flushPhoneSettingsSave();
            await waitForPhoneSettingsSave();
            contextBridge.clearSillyTavernContextCache();
        }
    });
}

runSuite('phone-language-contract', [
    ['语言设置默认、保存、回读、隔离与非法值保护', testLanguageSettingsAndSurfaceIsolation],
    ['QQ 系统通知使用产生时语言，旧消息和预设内容保持不变', testQQLanguageSnapshotAndPresetImmutability],
]);
