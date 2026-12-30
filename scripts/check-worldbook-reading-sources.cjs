const assert = require('node:assert/strict');
const { createDeferred } = require('./helpers/deferred.cjs');

async function makeFixture(overrides = {}) {
    const { createSillyTavernWorldbookReadingCatalog } = await import('../modules/worldbook-reading/st-catalog-adapter.js');
    const { validateSetting, validateSettings } = await import('../modules/settings/schema.js');
    let settings = validateSettings({ worldbookReadingSelection: { 主书: { 2: false } } });
    const context = { characterId: 0, characters: [{ avatar: '甲.png' }], chatId: '存档 A' };
    let binding = '聊天设定';
    const open = () => createSillyTavernWorldbookReadingCatalog({
        getContext: () => context,
        getCurrentCharacterWorldbooks: () => ({ primary: '主书', additional: ['附加书'] }),
        getCurrentChatWorldbook: () => binding,
        getWorldbook: name => [{ uid: 2, comment: name, content: name, constant: true }],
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

const titles = snapshot => snapshot.books.map(book => book.name);

async function testFollowChat() {
    const { open, context, rebind } = await makeFixture();
    const catalog = open();
    const start = await catalog.load();
    assert.deepEqual(titles(start), ['主书', '附加书']);
    assert.equal(start.entries[0].selected, false);
    await catalog.setSource(start.chatKey, { mode: 'chat' });
    assert.deepEqual(titles(await open().load()), ['聊天设定']);
    rebind('随剧情修改的名字');
    assert.deepEqual(titles(await catalog.load()), ['随剧情修改的名字']);
    context.chatId = '存档 B';
    assert.deepEqual(titles(await catalog.load()), ['主书', '附加书']);
    context.chatId = '存档 A';
    context.characters[0].avatar = '乙.png';
    assert.equal((await catalog.load()).readingSource.mode, 'character');
    context.characters[0].avatar = '甲.png';
    assert.equal((await catalog.load()).readingSource.mode, 'chat');
    await catalog.setSource(start.chatKey, { mode: 'character' });
    assert.equal((await open().load()).entries[0].selected, false);
}

async function testCombinedBooks() {
    const { open, rebind } = await makeFixture({
        getCurrentCharacterWorldbooks: () => ({ primary: '主书', additional: ['附加书', '主书', '被删除的书'] }),
        getWorldbook(name) {
            if (name === '被删除的书') throw new Error('unavailable');
            return [{ uid: 2, comment: '同名条目', constant: true, content: name }];
        },
    });
    const catalog = open();
    await catalog.setSource((await catalog.load()).chatKey, { mode: 'combined' });
    const snapshot = await catalog.load();
    assert.deepEqual(titles(snapshot), ['主书', '附加书', '聊天设定']);
    assert.deepEqual(snapshot.issues, [{ code: 'book', name: '被删除的书' }]);
    assert.deepEqual(snapshot.entries.map(entry => entry.selected), [false, true, true]);
    rebind('附加书');
    assert.deepEqual(titles(await catalog.load()), ['主书', '附加书']);
    rebind(null);
    const unbound = await catalog.load();
    assert.deepEqual(titles(unbound), ['主书', '附加书']);
    assert.ok(unbound.issues.some(item => item.code === 'unbound'));
    await catalog.setSource(snapshot.chatKey, { mode: 'chat' });
    assert.deepEqual(titles(await catalog.load()), []);
}

async function testCustomSelection() {
    let listed = false;
    const { open } = await makeFixture({
        getWorldbookNames: () => {
            listed = true;
            return [' 独立书 ', '独立书', '空白书', '额外书', ''];
        },
        getCurrentCharacterWorldbooks: () => { throw new Error('没有角色绑定'); },
    });
    const catalog = open();
    const start = await catalog.load();
    assert.equal(listed, false);
    assert.deepEqual(await catalog.listBookNames(), ['独立书', '空白书', '额外书']);
    listed = false;
    await catalog.setSource(start.chatKey, { mode: 'custom', names: [' 额外书 ', '独立书', '额外书', ''] });
    const result = await open().load();
    assert.deepEqual(titles(result), ['额外书', '独立书']);
    assert.deepEqual(result.issues, []);
    assert.equal(listed, false);
    await assert.rejects(catalog.setSource(start.chatKey, { mode: 'custom', names: ['  '] }));
    assert.deepEqual(titles(await catalog.load()), ['额外书', '独立书']);
}

async function testSwitchDuringRead() {
    const entered = createDeferred();
    const pending = createDeferred();
    let onChat;
    const { open, context } = await makeFixture({
        getCurrentChatWorldbook: () => { entered.resolve(); return pending.promise; },
        onChatChanged: listener => { onChat = listener; return () => { onChat = null; }; },
        onWorldInfoUpdated: () => () => {},
    });
    const catalog = open();
    const { chatKey } = await catalog.load();
    await catalog.setSource(chatKey, { mode: 'chat' });
    const late = catalog.load();
    await entered.promise;
    context.chatId = '存档 B';
    pending.resolve('旧存档');
    await assert.rejects(late, /聊天已切换/);
    await assert.rejects(catalog.setSource(chatKey, { mode: 'combined' }), /聊天已切换/);
    const updated = await catalog.load();
    assert.equal(updated.readingSource.mode, 'character');
    const events = [];
    const dispose = await catalog.subscribe(event => events.push(event));
    onChat('存档 C');
    assert.deepEqual(events, [{ chatChanged: true }]);
    dispose();
    assert.equal(onChat, null);
}

async function testSettingsPage() {
    const { buildWorldbookReadingPageHtml } = await import('../modules/settings-app/pages/worldbook-reading.js');
    const { open, rebind } = await makeFixture();
    const catalog = open();
    const start = await catalog.load();
    const html = async () => buildWorldbookReadingPageHtml({ snapshot: await catalog.load() });
    assert.match(await html(), /选择世界书/);
    await catalog.setSource(start.chatKey, { mode: 'combined' });
    assert.match(await html(), /聊天设定 · 聊天世界书/);
    rebind(null);
    const combined = await html();
    assert.match(combined, /当前聊天未绑定世界书/);
    assert.match(combined, /主书 · 主世界书/);
    await catalog.setSource(start.chatKey, { mode: 'custom', names: ['<自选>'] });
    const custom = await html();
    assert.match(custom, /&lt;自选&gt; · 自定义/);
    assert.doesNotMatch(custom, /<自选>|当前角色主世界书和附加世界书/);
}

async function testChatIdentity() {
    const { open, context } = await makeFixture();
    context.chatMetadata = { integrity: 'chat-1' };
    const catalog = open();
    const original = await catalog.load();
    await catalog.setSource(original.chatKey, { mode: 'chat' });
    context.chatId = '改名后的存档';
    assert.deepEqual(titles(await open().load()), ['聊天设定']);
    context.chatMetadata = { integrity: 'chat-2' };
    assert.deepEqual(titles(await catalog.load()), ['主书', '附加书']);
    context.chatMetadata = { integrity: 'chat-1' };
    context.groupId = '酒馆群聊';
    assert.deepEqual(titles(await catalog.load()), ['主书', '附加书']);
    await assert.rejects(catalog.load({ scopeSession: { scopeId: original.chatKey } }), /聊天已切换/);
    context.chatId = '';
    assert.equal((await catalog.load()).chatKey, '');
    await assert.rejects(catalog.setSource('', { mode: 'chat' }), /请先打开/);
}

async function testHostBridgeAndPhoneSettings() {
    const { createSillyTavernWorldbookReadingCatalog } = await import('../modules/worldbook-reading/st-catalog-adapter.js');
    const { getPhoneSettings, flushPhoneSettingsSave, waitForPhoneSettingsSave } = await import('../modules/settings.js');
    const { clearTavernHelperCache } = await import('../modules/integration/tavern-helper-bridge.js');
    const { clearSillyTavernContextCache } = await import('../modules/integration/context-bridge.js');
    const context = {
        extensionSettings: {}, saveSettingsDebounced() {},
        characterId: 0, chatId: 'A', chatMetadata: { world_info: '宿主聊天书' },
    };
    const helper = {
        getCharWorldbookNames: () => ({ primary: '主书', additional: [] }),
        getChatWorldbookName: chat => chat === 'current' ? '助手聊天书' : null,
        getWorldbook: name => name === '缺失书' ? null : [{ uid: 0, name, constant: true, content: name }],
    };
    global.window = Object.assign(new EventTarget(), {
        getContext: () => context, TavernHelper: helper, setTimeout, clearTimeout,
    });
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
        delete global.window;
        clearTavernHelperCache();
        clearSillyTavernContextCache();
    }
}

async function main() {
    await testFollowChat();
    await testCombinedBooks();
    await testCustomSelection();
    await testSwitchDuringRead();
    await testSettingsPage();
    await testChatIdentity();
    await testHostBridgeAndPhoneSettings();
    console.log('[worldbook-reading-sources] passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
