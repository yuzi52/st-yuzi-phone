const { assert, importModule, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const titles = (snapshot) => snapshot.books.map((book) => book.name);

async function makeSourceFixture(overrides = {}) {
    const { createSillyTavernWorldbookReadingCatalog } = await importModule('modules/worldbook-reading/st-catalog-adapter.js');
    const { validateSetting, validateSettings } = await importModule('modules/settings/schema.js');
    let settings = validateSettings({ worldbookReadingSelection: { 主书: { 2: false } } });
    const context = { characterId: 0, characters: [{ avatar: '甲.png' }], chatId: '存档 A' };
    let binding = '聊天设定';
    const open = () => createSillyTavernWorldbookReadingCatalog({
        getContext: () => context,
        getCurrentCharacterWorldbooks: () => ({ primary: '主书', additional: ['附加书'] }),
        getCurrentChatWorldbook: () => binding,
        getWorldbook: (name) => [{ uid: 2, comment: name, content: name, constant: true }],
        getPhoneSettings: () => settings,
        savePhoneSetting(key, value) {
            const result = validateSetting(key, value);
            if (!result.valid) return false;
            settings = validateSettings(JSON.parse(JSON.stringify({ ...settings, [key]: result.value })));
            return true;
        },
        ...overrides,
    });
    return { open, context, rebind(name) { binding = name; } };
}

async function testBlockedKeywordDefaultsAndNormalization() {
    const {
        defaultSettings,
        normalizeWorldbookReadingBlockedKeywordsSettings,
    } = await importModule('modules/settings/schema.js');
    const expectedDefaults = [
        '规则', '思维链', 'cot', '变量', '状态', 'Status', 'Rule', 'rule',
        '检定', '判断', '叙事', '文风', 'InitVar', '格式',
    ];
    assert.deepEqual(defaultSettings.worldbookReadingBlockedKeywords, expectedDefaults);
    assert.deepEqual(normalizeWorldbookReadingBlockedKeywordsSettings(undefined), expectedDefaults);
    assert.deepEqual(normalizeWorldbookReadingBlockedKeywordsSettings([
        ' MVU ', '规则', '', '  ', '自定义阶段',
    ]), ['MVU', '规则', '自定义阶段']);
    assert.deepEqual(normalizeWorldbookReadingBlockedKeywordsSettings([]), []);
}

async function testCatalogDefaultsFilteringAndOverrides() {
    const { createWorldbookReadingCatalog } = await importModule('modules/worldbook-reading/catalog.js');
    const noopPrefs = { async read() { return {}; }, async write() {} };

    // Default selection of enabled primary + additional entries
    const bound = createWorldbookReadingCatalog({
        source: {
            async load() {
                return [
                    { name: '角色主书', sourceRole: 'primary', entries: [{ uid: 1, comment: '主书启用条目' }, { uid: 2, comment: '主书禁用条目', disable: true }] },
                    { name: '角色附加书', sourceRole: 'additional', entries: [{ uid: 7, comment: '附加书启用条目' }] },
                ];
            },
        },
        preferences: noopPrefs,
    });
    assert.deepEqual((await bound.load()).entries.map((entry) => ({
        ref: entry.ref, sourceRole: entry.sourceRole, enabled: entry.enabled, selected: entry.selected,
    })), [
        { ref: { bookName: '角色主书', uid: '1' }, sourceRole: 'primary', enabled: true, selected: true },
        { ref: { bookName: '角色主书', uid: '2' }, sourceRole: 'primary', enabled: false, selected: false },
        { ref: { bookName: '角色附加书', uid: '7' }, sourceRole: 'additional', enabled: true, selected: true },
    ]);

    // Hides QQ v2 projection entries
    const hidden = createWorldbookReadingCatalog({
        source: {
            async load() {
                return [{
                    name: '角色主书',
                    sourceRole: 'primary',
                    entries: [
                        { uid: 1, comment: '普通设定' },
                        { uid: 2, comment: 'YuziQQ｜私聊｜林知夏｜private-00000000-0000-4000-8000-000000000001' },
                        { uid: 3, comment: '外部重写后仍有 v2 标记的 QQ 投影', extensions: { yuziPhoneQQV2: { version: 2 } } },
                    ],
                }];
            },
        },
        preferences: noopPrefs,
    });
    assert.deepEqual((await hidden.load()).entries.map((entry) => entry.ref.uid), ['1']);

    // Blocked keywords filter comment only, not content, and normalize persisted edits
    let storedKeywords = ['MVU', '规则'];
    const blocked = createWorldbookReadingCatalog({
        source: {
            async load() {
                return [{
                    name: '角色主书',
                    sourceRole: 'primary',
                    entries: [
                        { uid: 1, comment: 'MVU 阶段开关', content: '应被排除' },
                        { uid: 2, comment: '普通剧情条目', content: '正文包含 MVU，但不应被排除' },
                        { uid: 3, comment: '规则说明', content: '应被排除' },
                    ],
                }];
            },
        },
        preferences: noopPrefs,
        blockedKeywords: {
            async read() { return storedKeywords; },
            async write(next) { storedKeywords = [...next]; },
        },
    });
    const blockedSnapshot = await blocked.load();
    assert.deepEqual(blockedSnapshot.entries.map((entry) => ({ uid: entry.ref.uid, selected: entry.selected })), [
        { uid: '1', selected: false },
        { uid: '2', selected: true },
        { uid: '3', selected: false },
    ]);
    assert.deepEqual(blockedSnapshot.blockedKeywords, ['MVU', '规则']);
    await blocked.setBlockedKeywords([' MVU ', '规则', 'MVU', '', '自定义阶段']);
    assert.deepEqual(storedKeywords, ['MVU', '规则', '自定义阶段']);

    // Sparse false override persistence and cleanup on reselect
    let storedSelection = {};
    const sparse = createWorldbookReadingCatalog({
        source: { async load() { return []; } },
        preferences: {
            async read() { return structuredClone(storedSelection); },
            async write(next) { storedSelection = structuredClone(next); },
        },
    });
    await sparse.setSelected([{ bookName: '角色主书', uid: 12 }], false);
    assert.deepEqual(storedSelection, { 角色主书: { 12: false } });
    await sparse.setSelected([{ bookName: '角色主书', uid: 12 }], true);
    assert.deepEqual(storedSelection, {});

    // Scope request forwarding on load and setSelected
    const request = Object.freeze({ scopeId: 'scope-a', scopeSession: 9 });
    const received = [];
    const scoped = createWorldbookReadingCatalog({
        source: { async load(input) { received.push(['source', input]); return []; } },
        preferences: {
            async read(input) { received.push(['read', input]); return {}; },
            async write(next, input) { received.push(['write', next, input]); },
        },
    });
    await scoped.load(request);
    await scoped.setSelected([{ bookName: '角色主书', uid: 12 }], false, request);
    assert.deepEqual(received, [
        ['source', request],
        ['read', request],
        ['read', request],
        ['write', { 角色主书: { 12: false } }, request],
    ]);
}

async function testSillyTavernAdapterBehavior() {
    const { createSillyTavernWorldbookReadingCatalog } = await importModule('modules/worldbook-reading/st-catalog-adapter.js');

    // Primary + deduplicated additional books with strict request forwarding
    const request = Object.freeze({ scopeId: 'scope-a', scopeSession: 9 });
    const calls = [];
    const adapter = createSillyTavernWorldbookReadingCatalog({
        async getCurrentCharacterWorldbooks(options) {
            calls.push(['bindings', options]);
            return { primary: '角色主书', additional: ['角色附加书', '角色主书', '角色附加书'] };
        },
        async getWorldbook(bookName, options) {
            calls.push(['book', bookName, options]);
            return [{ uid: bookName === '角色主书' ? 1 : 7, comment: `${bookName}条目` }];
        },
        getPhoneSettings: () => ({ worldbookReadingSelection: {} }),
        savePhoneSetting: () => true,
        async onWorldInfoUpdated() { return () => {}; },
    });
    assert.deepEqual((await adapter.load(request)).books, [
        { name: '角色主书', sourceRole: 'primary' },
        { name: '角色附加书', sourceRole: 'additional' },
    ]);
    assert.deepEqual(calls, [
        ['bindings', { strict: true, silent: true, request }],
        ['book', '角色主书', { strict: true, silent: true, request }],
        ['book', '角色附加书', { strict: true, silent: true, request }],
    ]);

    // Blocked keywords read & persist
    const keywordWrites = [];
    let storedKeywords = ['MVU'];
    const kwAdapter = createSillyTavernWorldbookReadingCatalog({
        async getCurrentCharacterWorldbooks() { return { primary: '角色主书', additional: [] }; },
        async getWorldbook() { return [{ uid: 1, comment: 'MVU 阶段开关' }, { uid: 2, comment: '普通剧情条目' }]; },
        getPhoneSettings: () => ({ worldbookReadingSelection: {}, worldbookReadingBlockedKeywords: storedKeywords }),
        savePhoneSetting(key, value) {
            keywordWrites.push([key, value]);
            if (key === 'worldbookReadingBlockedKeywords') storedKeywords = [...value];
            return true;
        },
        async onWorldInfoUpdated() { return () => {}; },
    });
    const kwSnapshot = await kwAdapter.load();
    assert.deepEqual(kwSnapshot.blockedKeywords, ['MVU']);
    assert.deepEqual(kwSnapshot.entries.map((entry) => entry.selected), [false, true]);
    await kwAdapter.setBlockedKeywords([' MVU ', '规则', 'MVU']);
    assert.deepEqual(keywordWrites, [['worldbookReadingBlockedKeywords', ['MVU', '规则']]]);

    // Sparse false override cleanup + worldbook invalidation subscription
    const writes = [];
    let hostListener = null;
    let disposeCount = 0;
    const events = [];
    const subAdapter = createSillyTavernWorldbookReadingCatalog({
        async getCurrentCharacterWorldbooks() { return { primary: null, additional: [] }; },
        async getWorldbook() { return []; },
        getPhoneSettings: () => ({
            worldbookReadingSelection: {
                角色主书: { 1: false, 2: true, ' ': false },
                空覆盖书: { 9: true },
            },
        }),
        savePhoneSetting(key, value) { writes.push([key, value]); return true; },
        async onWorldInfoUpdated(listener) {
            hostListener = listener;
            return () => { disposeCount += 1; };
        },
        onChatChanged: () => () => {},
    });
    await subAdapter.setSelected([{ bookName: '角色附加书', uid: 7 }], false);
    assert.deepEqual(writes, [['worldbookReadingSelection', { 角色主书: { 1: false }, 角色附加书: { 7: false } }]]);
    const dispose = await subAdapter.subscribe((event) => events.push(event));
    hostListener({ bookName: '角色主书' });
    dispose();
    assert.deepEqual(events, [{ bookName: '角色主书' }]);
    assert.equal(disposeCount, 1);

    // Silent degrade when worldbook API is missing
    const { clearTavernHelperCache } = await importModule('modules/integration/tavern-helper-bridge.js');
    const { Logger } = await importModule('modules/error-handler.js');
    const originalWarn = Logger.warn;
    const warnings = [];
    await withGlobals({ window: undefined }, async () => {
        try {
            clearTavernHelperCache();
            Logger.warn = (...args) => warnings.push(args);
            const degraded = createSillyTavernWorldbookReadingCatalog({
                getPhoneSettings: () => ({ worldbookReadingSelection: {} }),
                savePhoneSetting: () => true,
                onWorldInfoUpdated: async () => () => {},
            });
            const snapshot = await degraded.load();
            assert.deepEqual(snapshot.issues, [{ code: 'character' }]);
            assert.deepEqual(snapshot.entries, []);
            assert.deepEqual(warnings, []);
        } finally {
            Logger.warn = originalWarn;
            clearTavernHelperCache();
        }
    });
}

async function testReadingSourcesAndSettingsPage() {
    // 1) Follow chat binding & per-chat/character isolation
    const follow = await makeSourceFixture();
    const followCatalog = follow.open();
    const start = await followCatalog.load();
    assert.deepEqual(titles(start), ['主书', '附加书']);
    assert.equal(start.entries[0].selected, false);
    await followCatalog.setSource(start.chatKey, { mode: 'chat' });
    assert.deepEqual(titles(await follow.open().load()), ['聊天设定']);
    follow.rebind('随剧情修改的名字');
    assert.deepEqual(titles(await followCatalog.load()), ['随剧情修改的名字']);
    follow.context.chatId = '存档 B';
    assert.deepEqual(titles(await followCatalog.load()), ['主书', '附加书']);
    follow.context.chatId = '存档 A';
    follow.context.characters[0].avatar = '乙.png';
    assert.equal((await followCatalog.load()).readingSource.mode, 'character');
    follow.context.characters[0].avatar = '甲.png';
    assert.equal((await followCatalog.load()).readingSource.mode, 'chat');
    await followCatalog.setSource(start.chatKey, { mode: 'character' });
    assert.equal((await follow.open().load()).entries[0].selected, false);

    // 2) Combined books, dedupe & missing/unbound issues
    const combined = await makeSourceFixture({
        getCurrentCharacterWorldbooks: () => ({ primary: '主书', additional: ['附加书', '主书', '被删除的书'] }),
        getWorldbook(name) {
            if (name === '被删除的书') throw new Error('unavailable');
            return [{ uid: 2, comment: '同名条目', constant: true, content: name }];
        },
    });
    const combinedCatalog = combined.open();
    await combinedCatalog.setSource((await combinedCatalog.load()).chatKey, { mode: 'combined' });
    const snapshot = await combinedCatalog.load();
    assert.deepEqual(titles(snapshot), ['主书', '附加书', '聊天设定']);
    assert.deepEqual(snapshot.issues, [{ code: 'book', name: '被删除的书' }]);
    assert.deepEqual(snapshot.entries.map((entry) => entry.selected), [false, true, true]);
    combined.rebind('附加书');
    assert.deepEqual(titles(await combinedCatalog.load()), ['主书', '附加书']);
    combined.rebind(null);
    const unbound = await combinedCatalog.load();
    assert.deepEqual(titles(unbound), ['主书', '附加书']);
    assert.ok(unbound.issues.some((item) => item.code === 'unbound'));
    await combinedCatalog.setSource(snapshot.chatKey, { mode: 'chat' });
    assert.deepEqual(titles(await combinedCatalog.load()), []);

    // 3) Custom selection without eagerly listing books
    let listed = false;
    const custom = await makeSourceFixture({
        getWorldbookNames: () => { listed = true; return [' 独立书 ', '独立书', '空白书', '额外书', '']; },
        getCurrentCharacterWorldbooks: () => { throw new Error('没有角色绑定'); },
    });
    const customCatalog = custom.open();
    const customStart = await customCatalog.load();
    assert.equal(listed, false);
    assert.deepEqual(await customCatalog.listBookNames(), ['独立书', '空白书', '额外书']);
    listed = false;
    await customCatalog.setSource(customStart.chatKey, { mode: 'custom', names: [' 额外书 ', '独立书', '额外书', ''] });
    const customResult = await custom.open().load();
    assert.deepEqual(titles(customResult), ['额外书', '独立书']);
    assert.deepEqual(customResult.issues, []);
    assert.equal(listed, false);
    await assert.rejects(customCatalog.setSource(customStart.chatKey, { mode: 'custom', names: ['  '] }));
    assert.deepEqual(titles(await customCatalog.load()), ['额外书', '独立书']);

    // 4) Switch chat during in-flight read & subscription invalidation
    const entered = createDeferred();
    const pending = createDeferred();
    let onChat = null;
    const switching = await makeSourceFixture({
        getCurrentChatWorldbook: () => { entered.resolve(); return pending.promise; },
        onChatChanged: (listener) => { onChat = listener; return () => { onChat = null; }; },
        onWorldInfoUpdated: () => () => {},
    });
    const switchCatalog = switching.open();
    const { chatKey } = await switchCatalog.load();
    await switchCatalog.setSource(chatKey, { mode: 'chat' });
    const late = switchCatalog.load();
    await entered.promise;
    switching.context.chatId = '存档 B';
    pending.resolve('旧存档');
    await assert.rejects(late, /聊天已切换/);
    await assert.rejects(switchCatalog.setSource(chatKey, { mode: 'combined' }), /聊天已切换/);
    assert.equal((await switchCatalog.load()).readingSource.mode, 'character');
    const chatEvents = [];
    const disposeChat = await switchCatalog.subscribe((event) => chatEvents.push(event));
    onChat('存档 C');
    assert.deepEqual(chatEvents, [{ chatChanged: true }]);
    disposeChat();
    assert.equal(onChat, null);

    // 5) Settings page HTML escaping & labels
    const { buildWorldbookReadingPageHtml } = await importModule('modules/settings-app/pages/worldbook-reading.js');
    const pageFixture = await makeSourceFixture();
    const pageCatalog = pageFixture.open();
    const pageStart = await pageCatalog.load();
    const renderHtml = async () => buildWorldbookReadingPageHtml({ snapshot: await pageCatalog.load() });
    assert.match(await renderHtml(), /选择世界书/);
    await pageCatalog.setSource(pageStart.chatKey, { mode: 'combined' });
    assert.match(await renderHtml(), /聊天设定 · 聊天世界书/);
    pageFixture.rebind(null);
    const combinedHtml = await renderHtml();
    assert.match(combinedHtml, /当前聊天未绑定世界书/);
    assert.match(combinedHtml, /主书 · 主世界书/);
    await pageCatalog.setSource(pageStart.chatKey, { mode: 'custom', names: ['<自选>'] });
    const customHtml = await renderHtml();
    assert.match(customHtml, /&lt;自选&gt; · 自定义/);
    assert.doesNotMatch(customHtml, /<自选>|当前角色主世界书和附加世界书/);

    // 6) Chat identity integrity & empty chat guard
    const identity = await makeSourceFixture();
    identity.context.chatMetadata = { integrity: 'chat-1' };
    const idCatalog = identity.open();
    const original = await idCatalog.load();
    await idCatalog.setSource(original.chatKey, { mode: 'chat' });
    identity.context.chatId = '改名后的存档';
    assert.deepEqual(titles(await identity.open().load()), ['聊天设定']);
    identity.context.chatMetadata = { integrity: 'chat-2' };
    assert.deepEqual(titles(await idCatalog.load()), ['主书', '附加书']);
    identity.context.chatMetadata = { integrity: 'chat-1' };
    identity.context.groupId = '酒馆群聊';
    assert.deepEqual(titles(await idCatalog.load()), ['主书', '附加书']);
    await assert.rejects(idCatalog.load({ scopeSession: { scopeId: original.chatKey } }), /聊天已切换/);
    identity.context.chatId = '';
    assert.equal((await idCatalog.load()).chatKey, '');
    await assert.rejects(idCatalog.setSource('', { mode: 'chat' }), /请先打开/);
}

async function testHostBridgeAndPhoneSettings() {
    const { createSillyTavernWorldbookReadingCatalog } = await importModule('modules/worldbook-reading/st-catalog-adapter.js');
    const { getPhoneSettings, flushPhoneSettingsSave, waitForPhoneSettingsSave } = await importModule('modules/settings.js');
    const { clearTavernHelperCache } = await importModule('modules/integration/tavern-helper-bridge.js');
    const { clearSillyTavernContextCache } = await importModule('modules/integration/context-bridge.js');
    const context = {
        extensionSettings: {},
        saveSettingsDebounced() {},
        characterId: 0,
        chatId: 'A',
        chatMetadata: { world_info: '宿主聊天书' },
    };
    const helper = {
        getCharWorldbookNames: () => ({ primary: '主书', additional: [] }),
        getChatWorldbookName: (chat) => (chat === 'current' ? '助手聊天书' : null),
        getWorldbook: (name) => (name === '缺失书' ? null : [{ uid: 0, name, constant: true, content: name }]),
    };
    await withGlobals({
        window: Object.assign(new EventTarget(), {
            getContext: () => context,
            TavernHelper: helper,
            setTimeout,
            clearTimeout,
        }),
    }, async () => {
        try {
            const catalog = createSillyTavernWorldbookReadingCatalog();
            const { chatKey } = await catalog.load();
            await catalog.setSource(chatKey, { mode: 'chat' });
            assert.deepEqual(titles(await catalog.load()), ['助手聊天书']);
            delete helper.getChatWorldbookName;
            assert.deepEqual(titles(await catalog.load()), ['宿主聊天书']);
            context.chatMetadata = { world_info: '重新绑定' };
            assert.deepEqual(titles(await catalog.load()), ['重新绑定']);
            await catalog.setSource(chatKey, { mode: 'custom', names: ['缺失书', '可读书'] });
            flushPhoneSettingsSave();
            await waitForPhoneSettingsSave();
            assert.deepEqual(context.extensionSettings.YuziPhone.worldbookReadingSources[chatKey], {
                mode: 'custom', names: ['缺失书', '可读书'],
            });
            const result = await catalog.load();
            assert.deepEqual(titles(result), ['可读书']);
            assert.equal(result.entries[0].ref.uid, '0');
            assert.deepEqual(result.issues, [{ code: 'book', name: '缺失书' }]);
            await catalog.setSource(chatKey, { mode: 'character' });
            assert.deepEqual(getPhoneSettings().worldbookReadingSources, {});
            assert.deepEqual(context.chatMetadata, { world_info: '重新绑定' });
        } finally {
            flushPhoneSettingsSave();
            await waitForPhoneSettingsSave();
            clearTavernHelperCache();
            clearSillyTavernContextCache();
        }
    });
}

runSuite('worldbook-reading-contract', [
    ['blocked keyword defaults & normalization', testBlockedKeywordDefaultsAndNormalization],
    ['catalog defaults, filtering & sparse overrides', testCatalogDefaultsFilteringAndOverrides],
    ['SillyTavern catalog adapter & silent degradation', testSillyTavernAdapterBehavior],
    ['reading sources, switch guards & settings page', testReadingSourcesAndSettingsPage],
    ['host bridge & phone settings persistence', testHostBridgeAndPhoneSettings],
]);
