const { webcrypto } = require('node:crypto');
const { assert, importModule, waitUntil, withGlobals, runSuite } = require('./helpers/test-env.cjs');

async function createWorldbookRuntime({
    scopeId,
    chatId,
    storyMessages = () => [],
    rawContext = () => ({ getRequestHeaders: () => ({}) }),
    backendReply = '<qq><message conversation="P1" type="text">收到</message></qq>',
    extraRuntimeOptions = {},
    settingsPatch = {},
} = {}) {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const stateStore = createMemoryQQV2StateStore();
    const repository = createQQV2Repository({ stateStore });
    const generatedPrompts = [];
    const runtime = createQQV2ProductionRuntime({
        host: {
            readScope: () => ({ scopeId, chatId, chatFile: chatId, hostType: 'character', hostId: 'alice' }),
            readUserIdentity: () => ({ name: '旅行者', avatar: '' }),
            readStoryTime: () => '2042-05-20 09:30',
            readStoryMessages: storyMessages,
            readRawContext: rawContext,
        },
        stateStore, repository, cryptoApi: webcrypto,
        backend: {
            async generate({ messages }) { generatedPrompts.push(messages); return { content: backendReply }; },
            async loadModels() { return []; },
        },
        actionService: { async execute() { return { applied: [], createdConversationIds: [] }; } },
        projectionService: {
            async reconcileScope() { return []; },
            async retryPending() {},
            async syncConversation() { return { status: 'empty' }; },
        },
        worldbookGateway: { async getCurrentCharacterBookNames() { return { primary: null, additional: [] }; } },
        ...extraRuntimeOptions,
    });
    await runtime.initialize();
    const privateChat = await runtime.createPrivateConversation({ scopeId, name: '林知夏' });
    const apiPreset = await runtime.saveApiPreset({
        preset: { name: '世界书读取 API', endpoint: 'https://api.example.test/v1', apiKey: 'wb-secret', model: 'wb-model' },
    });
    const promptPreset = await runtime.savePromptPreset({
        preset: { name: '世界书读取指令', messages: [{ id: 'worldbook-content', name: '世界书内容', role: 'system', content: '{{世界书内容}}' }] },
    });
    await runtime.updateGlobalSettings({
        scopeId,
        settings: { activeApiPresetId: apiPreset.id, privateReplyPresetId: promptPreset.id, ...settingsPatch },
    });
    return { runtime, repository, privateChat, generatedPrompts, promptPreset };
}

async function testWorldbookGatewayContract() {
    const { createQQV2SillyTavernWorldbookGateway } = await importModule('modules/qq-v2/worldbook/st-gateway.js');

    // 1) Fresh SillyTavern context on each load/save
    const calls = [];
    const contexts = [
        {
            async loadWorldInfo(name) { calls.push(['load', 'first', name]); return { entries: { 1: { uid: 1, content: '原条目' } } }; },
            async saveWorldInfo() { throw new Error('save must use the fresh second context'); },
        },
        {
            async loadWorldInfo() { throw new Error('load must use the fresh first context'); },
            async saveWorldInfo(name, data, immediate) { calls.push(['save', 'second', name, data, immediate]); },
        },
    ];
    let contextReads = 0;
    const freshGateway = createQQV2SillyTavernWorldbookGateway({ getContext: () => contexts[contextReads++] });
    assert.deepEqual(await freshGateway.loadBook('主书'), { entries: { 1: { uid: 1, content: '原条目' } } });
    await freshGateway.saveBook('主书', { entries: { 2: { uid: 2, content: 'QQ 条目' } } });
    assert.deepEqual(calls, [['load', 'first', '主书'], ['save', 'second', '主书', { entries: { 2: { uid: 2, content: 'QQ 条目' } } }, true]]);
    assert.equal(contextReads, 2);

    // 2) Rejects missing host worldbook methods & unavailable bindings
    const emptyGateway = createQQV2SillyTavernWorldbookGateway({ getContext: () => ({}) });
    await assert.rejects(emptyGateway.loadBook('主书'), (e) => e?.code === 'worldbook_host_unavailable');
    await assert.rejects(emptyGateway.saveBook('主书', { entries: {} }), (e) => e?.code === 'worldbook_host_unavailable');
    await assert.rejects(createQQV2SillyTavernWorldbookGateway().getCurrentCharacterBookNames());

    // 3) Normalizes injected providers
    const normalized = createQQV2SillyTavernWorldbookGateway({
        getWorldbookNames: async () => [' 主书 ', '', '副书', '主书', null, '副书'],
        getCurrentCharacterWorldbooks: async () => ({ primary: ' 主书 ', additional: ['副书', '主书', ' ', '副书', '补充'] }),
    });
    assert.deepEqual(await normalized.listBookNames(), ['主书', '副书']);
    assert.deepEqual(await normalized.getCurrentCharacterBookNames(), { primary: '主书', additional: ['副书', '补充'] });

    // 4) Scope-change guard & explicit inactive scope cleanup
    let activeScopeId = 'scope-a';
    const guarded = createQQV2SillyTavernWorldbookGateway({
        getActiveScopeId: () => activeScopeId,
        getWorldbookNames: async () => { activeScopeId = 'scope-b'; return ['主书']; },
    });
    await assert.rejects(guarded.listBookNames('scope-a'), (e) => e?.code === 'worldbook_scope_inactive');

    const cleanupCalls = [];
    const book = { entries: { 7: { uid: 7, content: 'QQ 条目', extensions: { yuziPhoneQQV2: { version: 2, scopeId: 'scope-a', conversationId: 'conversation-a' } } } } };
    const cleanupGateway = createQQV2SillyTavernWorldbookGateway({
        getActiveScopeId: () => 'scope-b',
        getContext: () => ({
            async loadWorldInfo(name) { cleanupCalls.push(['native-load', name]); return book; },
            async saveWorldInfo(name, data, immediate) { cleanupCalls.push(['native-save', name, data, immediate]); },
        }),
    });
    await assert.rejects(cleanupGateway.loadBook('主书', 'scope-a'), (e) => e?.code === 'worldbook_scope_inactive');
    const loaded = await cleanupGateway.loadBook('主书', 'scope-a', { allowInactiveScope: true });
    await cleanupGateway.saveBook('主书', loaded, 'scope-a', { allowInactiveScope: true });
    assert.deepEqual(loaded.entries[7].extensions.yuziPhoneQQV2, { version: 2, scopeId: 'scope-a', conversationId: 'conversation-a' });
    assert.deepEqual(cleanupCalls, [['native-load', '主书'], ['native-save', '主书', book, true]]);

    // 5) Session identity rejects ABA writes
    let current = null;
    const createSession = (scopeId) => { const session = { scopeId, isCurrent: () => current === session }; return session; };
    const firstA = createSession('scope-a');
    current = firstA;
    const abaGateway = createQQV2SillyTavernWorldbookGateway({
        captureScopeSession: (scopeId) => (current?.scopeId === scopeId ? current : null),
        getContext: () => ({
            async loadWorldInfo() { current = createSession('scope-a'); return { entries: {} }; },
            async saveWorldInfo() {},
        }),
    });
    await assert.rejects(abaGateway.loadBook('主书', 'scope-a', { scopeSession: firstA }), (e) => e?.code === 'worldbook_scope_inactive');
}

async function testManualAndProactiveTypedWorldbookActivation() {
    const { createWorldbookContextResolver } = await importModule('modules/worldbook-reading/context-resolver.js');
    const { createSillyTavernWorldbookReadingCatalog } = await importModule('modules/worldbook-reading/st-catalog-adapter.js');

    // 1) Manual request uses typed voice semantics
    {
        const scopeId = 'st:character:alice:chat-worldbook-reading-manual';
        const f = await createWorldbookRuntime({
            scopeId, chatId: 'chat-worldbook-reading-manual',
            extraRuntimeOptions: {
                worldbookContextResolver: createWorldbookContextResolver({
                    async loadWorldbooks() {
                        return [{ name: '角色主书', entries: [{ uid: 7, content: '林知夏一直记得院子里的海棠花。', key: ['语音：今晚见'], constant: false, disable: false }] }];
                    },
                    async readSelection() { return {}; },
                }),
            },
        });
        try {
            await f.runtime.sendManual({ scopeId, conversationId: f.privateChat.conversation.conversationId, message: { type: 'voice', content: '今晚见' } });
            await waitUntil(() => f.generatedPrompts.length === 1, { timeoutMs: 1600, message: 'manual worldbook prompt' });
            assert.equal(f.generatedPrompts[0][0].content, '林知夏一直记得院子里的海棠花。');
        } finally { f.runtime.destroy(); }
    }

    // 2) Proactive request uses typed semantics & chat worldbook binding
    {
        const scopeId = 'st:character:alice:chat-worldbook-reading-proactive';
        let storyMessages = [];
        const f = await createWorldbookRuntime({
            scopeId, chatId: 'chat-worldbook-reading-proactive',
            storyMessages: () => storyMessages,
            backendReply: '<qq><none /></qq>',
            extraRuntimeOptions: {
                proactiveStorySettleDelayMs: 0,
                worldbookReadingCatalog: createSillyTavernWorldbookReadingCatalog({
                    getContext: () => ({ characterId: 'alice', chatId: 'chat-worldbook-reading-proactive' }),
                    getPhoneSettings: () => ({ worldbookReadingSources: { [scopeId]: { mode: 'chat' } } }),
                    getCurrentChatWorldbook: () => '当前聊天书',
                    getWorldbook: (name) => (name === '当前聊天书' ? [{ uid: 8, content: '林知夏会在雨天主动问候朋友。', key: ['语音：第三近况'] }] : []),
                }),
            },
        });
        try {
            await f.repository.appendMessages(scopeId, f.privateChat.conversation.conversationId, [
                { senderId: f.privateChat.person.personId, senderType: 'person', type: 'text', content: '过期近况' },
                { senderId: f.privateChat.person.personId, senderType: 'person', type: 'voice', content: '第三近况' },
                { senderId: f.privateChat.person.personId, senderType: 'person', type: 'text', content: '第二近况' },
                { senderId: f.privateChat.person.personId, senderType: 'person', type: 'text', content: '第一近况' },
            ]);
            await f.runtime.updateGlobalSettings({ scopeId, settings: { privateProactivePresetId: f.promptPreset.id, conversationHistoryLimit: 1 } });
            await f.runtime.configureProactive({ scopeId, settings: { enabled: true, everyTurns: 1, privateWeight: 100 } });
            storyMessages = [{ messageId: 'story-1', role: 'assistant', content: '窗外开始下雨。', isHidden: false, isSystem: false }];
            await f.runtime.handleMessageReceived('story-1', 'normal');
            await waitUntil(() => f.generatedPrompts.length === 1, { timeoutMs: 1600, message: 'proactive worldbook prompt' });
            assert.equal(f.generatedPrompts[0][0].content, '林知夏会在雨天主动问候朋友。');
        } finally { f.runtime.destroy(); }
    }
}

async function testProductionRequestsFollowReadingSourceAndPlugins() {
    const { createSillyTavernWorldbookReadingCatalog } = await importModule('modules/worldbook-reading/st-catalog-adapter.js');
    const { getGlobalUxSettings, updateGlobalUxSettings } = await importModule('modules/qq-v2/storage/ux-state-store.js');

    // 1) All platforms, group, assistant, voice/video calls & social feed follow active reading source
    {
        const scopeId = 'st:character:alice:chat-worldbook-reading-production';
        const loadedBooks = [];
        const rawContext = { getRequestHeaders: () => ({}), characterId: 'alice', chatId: 'chat-worldbook-reading-production' };
        const phoneSettings = { worldbookReadingSelection: { 聊天档案: { 3: false } } };
        const catalog = createSillyTavernWorldbookReadingCatalog({
            getContext: () => rawContext,
            getCurrentChatWorldbook: () => '聊天档案',
            async getCurrentCharacterWorldbooks() { return { primary: '角色主书', additional: ['角色附加书'] }; },
            async getWorldbook(name) {
                loadedBooks.push(name);
                if (name === '独立设定') return [{ uid: 11, constant: true, content: '她住在海边。' }];
                if (name === '聊天档案') return [
                    { uid: 11, name: '聊天专属人设', constant: true, content: '聊天档案记载她是画师。' },
                    { uid: 2, name: '匹配词条', key: ['水彩'], content: '她喜欢画海棠。' },
                    { uid: 3, name: '取消项', constant: true, content: '取消勾选的内容' },
                    { uid: 4, name: 'YuziQQ｜旧消息', constant: true, content: '不能读回投影' },
                ];
                return name === '角色主书' ? [{
                    uid: 11, name: '主书蓝灯', enabled: true,
                    strategy: { type: 'constant', keys: [], keys_secondary: { logic: 'and_any', keys: [] }, scan_depth: 'same_as_global' },
                    position: { type: 'before_character_definition', role: 'system', depth: 0, order: 100 },
                    content: '默认生产读取器取得了主书蓝灯正文。',
                }] : [];
            },
            getPhoneSettings: () => phoneSettings,
            savePhoneSetting(key, value) { phoneSettings[key] = value; return true; },
            async onWorldInfoUpdated() { return () => {}; },
        });
        const f = await createWorldbookRuntime({
            scopeId, chatId: 'chat-worldbook-reading-production', rawContext: () => rawContext,
            extraRuntimeOptions: { worldbookReadingCatalog: catalog },
        });
        const originalUx = getGlobalUxSettings();
        try {
            await f.runtime.updateGlobalSettings({
                scopeId,
                settings: { groupReplyPresetId: f.promptPreset.id, assistantReplyPresetId: f.promptPreset.id },
            });
            await f.runtime.sendManual({ scopeId, conversationId: f.privateChat.conversation.conversationId, message: { type: 'text', content: '读取角色世界书。' } });
            await waitUntil(() => f.generatedPrompts.length === 1, { timeoutMs: 1600 });
            assert.deepEqual(loadedBooks, ['角色主书', '角色附加书']);
            assert.equal(f.generatedPrompts[0][0].content, '默认生产读取器取得了主书蓝灯正文。');

            const { chatKey } = await catalog.load();
            await catalog.setSource(chatKey, { mode: 'chat' });
            const checkChatPrompt = async ({ conversation }, scenario) => {
                const before = f.generatedPrompts.length;
                await f.runtime.sendManual({ scopeId, conversationId: conversation.conversationId, message: { type: 'text', content: '聊聊水彩吧。' } });
                await waitUntil(() => f.generatedPrompts.length > before, { timeoutMs: 1600, message: `${scenario} 的聊天世界书请求` });
                assert.equal(f.generatedPrompts[before][0].content, '聊天档案记载她是画师。\n\n她喜欢画海棠。', scenario);
            };
            for (const platform of ['qq', 'wechat', 'line', 'whatsapp', 'kakaotalk']) {
                const chat = await f.runtime.createPrivateConversation({ scopeId, platform, name: `新朋友${platform}` });
                assert.equal(chat.conversation.platform, platform);
                await checkChatPrompt(chat, platform);
                if (platform === 'qq') {
                    const group = await f.runtime.createGroupConversation({ scopeId, name: '画室', memberIds: [f.privateChat.person.personId, chat.person.personId] });
                    await checkChatPrompt(group, '群聊');
                }
            }
            const [assistant] = await f.runtime.listAssistantCharacters();
            await checkChatPrompt(await f.runtime.openAssistant({ scopeId, characterId: assistant.characterId }), '陪聊');

            const conversationId = f.privateChat.conversation.conversationId;
            await f.runtime.runCallTurn({ scopeId, conversationId, mode: 'voice', phase: 'ring' });
            assert.match(f.generatedPrompts.at(-1)[0].content, /聊天档案记载她是画师。/);
            assert.doesNotMatch(f.generatedPrompts.at(-1)[0].content, /主书蓝灯正文|取消勾选的内容|不能读回投影/);

            await catalog.setSource(chatKey, { mode: 'combined' });
            await f.runtime.runCallTurn({ scopeId, conversationId, mode: 'video', phase: 'turn', userLine: '你好' });
            assert.match(f.generatedPrompts.at(-1)[0].content, /默认生产读取器取得了主书蓝灯正文。\n\n聊天档案记载她是画师。/);
            assert.doesNotMatch(f.generatedPrompts.at(-1)[0].content, /取消勾选的内容|不能读回投影/);

            updateGlobalUxSettings({ socialFeedEnabled: true });
            await catalog.setSource(chatKey, { mode: 'custom', names: ['独立设定', '聊天档案'] });
            await f.runtime.runSocialFeedPrompt({ scopeId, platform: 'wechat', userPrompt: '写一条动态。' });
            assert.match(f.generatedPrompts.at(-1)[0].content, /她住在海边。\n\n聊天档案记载她是画师。\n\n她喜欢画海棠。/);
            assert.doesNotMatch(f.generatedPrompts.at(-1)[0].content, /主书蓝灯正文|取消勾选的内容|不能读回投影/);
        } finally {
            updateGlobalUxSettings(originalUx);
            f.runtime.destroy();
        }
    }

    // 2) Plugin-backed EJS / MVU / SQL worldbook rendering
    await withGlobals({
        EjsTemplate: {
            async prepareContext() { return { person: '林知夏' }; },
            async evalTemplate(template, context) {
                if (template.includes('!!(mvu.stage === 2)')) return String(context.mvu?.stage === 2);
                return template.replace('<%= person %>', context.person);
            },
        },
        Mvu: {
            getMvuData({ message_id: messageId }) { assert.equal(messageId, 7); return { stat_data: { stage: 2 } }; },
        },
        AutoCardUpdaterAPI: {
            async querySql(sql, params) {
                assert.equal(sql, 'SELECT stock');
                assert.deepEqual(params, []);
                return { columns: ['stock'], values: [[9]] };
            },
        },
    }, async () => {
        const scopeId = 'st:character:alice:chat-worldbook-reading-plugin-runtimes';
        const f = await createWorldbookRuntime({
            scopeId, chatId: 'chat-worldbook-reading-plugin-runtimes',
            storyMessages: () => [{ messageId: 7, role: 'assistant', content: '普通正文' }],
            extraRuntimeOptions: {
                worldbookReadingCatalog: {
                    async load() {
                        return {
                            entries: [{
                                ref: { bookName: '角色主书', uid: 21 }, enabled: true, selected: true,
                                value: { uid: 21, constant: true, content: '@@if mvu.stage === 2\n<%= person %>库存{[sql "SELECT stock"]}' },
                            }],
                        };
                    },
                },
            },
        });
        try {
            await f.runtime.sendManual({ scopeId, conversationId: f.privateChat.conversation.conversationId, message: { type: 'text', content: '读取插件渲染后的世界书。' } });
            await waitUntil(() => f.generatedPrompts.length === 1, { timeoutMs: 1600, message: 'plugin-rendered worldbook prompt' });
            assert.equal(f.generatedPrompts[0][0].content, '林知夏库存9');
        } finally {
            f.runtime.destroy();
        }
    });
}

async function testLiveStatusUserChatTrackingAndProjection() {
    const {
        getGlobalUxSettings, updateGlobalUxSettings, resetUxStateForTest,
        patchConversationActivity, getConversationActivity, getUxStorageStats,
    } = await importModule('modules/qq-v2/storage/ux-state-store.js');
    const { buildLiveStatusWorldbookContent } = await importModule('modules/qq-v2/worldbook/live-status-worldbook.js');

    resetUxStateForTest();
    try {
        // 1) 默认关闭：0 记录、0 写入，实时状态总览逐字保持原版
        assert.equal(getGlobalUxSettings().liveStatusUserChatEnabled, false, '同步主角刚聊手机子开关默认关闭');
        patchConversationActivity('s1', 'c1', { userChatFloor: 3, userChatSentCount: 2, userChatUsedVoice: true });
        assert.equal(getConversationActivity('s1', 'c1').userChatSentCount, 0, '双开关未开启时禁止写入主角聊天记录');
        assert.equal(getUxStorageStats('s1').scopeRecordBytes, 0, '关闭时零存储字节开销');

        updateGlobalUxSettings({ liveStatusWorldbookEnabled: true, liveStatusUserChatEnabled: false });
        patchConversationActivity('s1', 'c1', { userChatFloor: 3, userChatSentCount: 2 });
        assert.equal(getConversationActivity('s1', 'c1').userChatSentCount, 0, '仅开总开关未开子开关时依然零记录');

        const convs = [
            { conversationId: 'c1', kind: 'private', platform: 'wechat', status: 'active', title: '林月', unreadCount: 0 },
            { conversationId: 'c2', kind: 'group', platform: 'qq', status: 'active', title: '周末小队', unreadCount: 0 },
            { conversationId: 'c3', kind: 'private', platform: 'line', status: 'active', title: '玲奈', unreadCount: 0 },
        ];
        const actMap = {
            c1: { userChatFloor: 5, userChatSentCount: 2, userChatReplyCount: 1, userChatUsedVoice: false, readUnrepliedFloor: 5 },
            c2: { userChatFloor: 5, userChatSentCount: 1, userChatReplyCount: 0, userChatUsedVoice: true },
            c3: { userChatFloor: 5, userChatSentCount: 1, userChatReplyCount: 0, userChatUsedVoice: false },
        };
        const offText = buildLiveStatusWorldbookContent({ conversations: convs, activityByConv: actMap, currentFloor: 5, userChatEnabled: false });
        assert.equal(offText.includes('【刚刚使用手机】'), false, '子开关关闭时绝不注入主角使用手机状态');
        assert.ok(offText.includes('【静默·已读未回】'), '子开关关闭时原版已读未回行为完全不变');

        // 2) 开启子开关：delta === 0 生成单行客观状态（带名、防读心、无台词诱导、超 2 会话合并、不重复报同轮已读未回），delta >= 1 自动过期
        const onText = buildLiveStatusWorldbookContent({ conversations: convs, activityByConv: actMap, currentFloor: 5, userChatEnabled: true });
        assert.ok(onText.includes('【刚刚使用手机】'), '同轮间隙生成主角使用手机状态');
        assert.equal(onText.includes('【静默·已读未回】'), false, '同轮刚聊过的会话不重复输出静默已读未回');
        assert.ok(onText.includes('对着手机发过语音') && onText.includes('在微信与「林月」、在QQ群「周末小队」等处发了消息'), '体现语音并最多合并前两个会话');
        assert.ok(onText.includes('严禁生硬套话') && !onText.includes('和谁聊'), '不包含固定台词诱导');
        const nextFloorText = buildLiveStatusWorldbookContent({ conversations: convs, activityByConv: actMap, currentFloor: 6, userChatEnabled: true });
        assert.equal(nextFloorText.includes('【刚刚使用手机】'), false, '推进新楼后自动过期不复读');
        assert.ok(nextFloorText.includes('【静默·已读未回】'), '推进新楼后未回复状态恢复正常展示');

        // 3) 生产链路端到端：记录发消息/回复、排除陪聊与通话摘要、恢复 readonly 好友同步世界书
        const scopeId = 'st:character:alice:chat-user-chat-live-status';
        const books = new Map([['主书', { entries: {} }]]);
        const gateway = {
            async getCurrentCharacterBookNames() { return { primary: '主书', additional: [] }; },
            async loadBook(name) { return books.get(name) ? structuredClone(books.get(name)) : null; },
            async saveBook(name, data) { books.set(name, structuredClone(data)); },
            refreshEditors() {},
        };
        let prevFloor = globalThis.__YUZI_PREVIEW_STORY_FLOOR__;
        globalThis.__YUZI_PREVIEW_STORY_FLOOR__ = 4;
        const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
        const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
        const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
        const stateStore = createMemoryQQV2StateStore();
        const repository = createQQV2Repository({ stateStore });
        const runtime = createQQV2ProductionRuntime({
            host: {
                readScope: () => ({ scopeId, chatId: 'chat-user-chat-live-status', chatFile: 'chat-user-chat-live-status', hostType: 'character', hostId: 'alice' }),
                readUserIdentity: () => ({ name: '旅行者', avatar: '' }),
                readStoryTime: () => '2042-05-20 09:30',
                readStoryMessages: () => [],
                readRawContext: () => ({ getRequestHeaders: () => ({}) }),
            },
            stateStore, repository, worldbookGateway: gateway, cryptoApi: webcrypto,
            backend: { async generate() { return { content: '<qq>\n[text|嗯我刚看到]\n</qq>' }; }, async loadModels() { return []; } },
        });
        try {
            await runtime.initialize();
            updateGlobalUxSettings({ liveStatusWorldbookEnabled: true, liveStatusUserChatEnabled: true });
            const apiPreset = await runtime.saveApiPreset({ preset: { name: 'api', endpoint: 'https://api.example.test/v1', apiKey: 'k', model: 'm' } });
            await runtime.updateGlobalSettings({
                scopeId,
                settings: { activeApiPresetId: apiPreset.id, worldbook: { enabled: true, bookName: '主书', light: 'blue', depth: 4 } },
            });
            const created = await runtime.createPrivateConversation({ scopeId, platform: 'wechat', name: '林月' });
            const cid = created.conversation.conversationId;

            // 通话纪要回填与陪聊不计入主角打字聊天
            await runtime.sendManual({ scopeId, conversationId: cid, message: { type: 'text', content: '[语音通话 · 通话时长 00:30|id:call_1]' }, silent: true });
            const [assistant] = await runtime.listAssistantCharacters();
            const openedAssistant = await runtime.openAssistant({ scopeId, characterId: assistant.characterId });
            await runtime.sendManual({ scopeId, conversationId: openedAssistant.conversation.conversationId, message: { type: 'text', content: '陪聊测试' }, silent: true });
            assert.equal(getConversationActivity(scopeId, cid).userChatSentCount, 0, '通话纪要回填不计入打字聊天');
            assert.equal(getConversationActivity(scopeId, openedAssistant.conversation.conversationId).userChatSentCount, 0, '陪聊助手绝不计入实时状态');

            // 真实聊天消息落库 + 收到回复后同步到蓝灯总览
            await runtime.sendManual({ scopeId, conversationId: cid, message: { type: 'text', content: '晚上吃什么？' } });
            const readLiveEntry = () => Object.values(books.get('主书').entries).find((e) => e.comment === 'YuziQQ｜手机实时状态与防全知');
            await waitUntil(() => getConversationActivity(scopeId, cid).userChatReplyCount > 0 && readLiveEntry()?.content.includes('聊了一会儿'), { timeoutMs: 2500, message: 'wait reply live status sync' });
            const liveEntry = readLiveEntry();
            assert.ok(liveEntry?.content.includes('【刚刚使用手机】') && liveEntry.content.includes('在微信与「林月」发了消息'), '蓝灯总览同步主角刚聊手机状态');

            // 删好友后通过 createPrivateConversation 恢复好友，自动同步世界书中的“成为好友”系统消息
            await runtime.removePrivateFriend({ scopeId, conversationId: cid });
            const restored = await runtime.createPrivateConversation({ scopeId, platform: 'wechat', name: '林月' });
            assert.equal(restored.restored, true);
            const convEntry = Object.values(books.get('主书').entries).find((e) => String(e.comment || '').includes(cid));
            assert.ok(convEntry?.content.includes('成为好友'), '恢复 readonly 好友后自动将系统消息同步至世界书');
        } finally {
            globalThis.__YUZI_PREVIEW_STORY_FLOOR__ = prevFloor;
            runtime.destroy();
        }
    } finally {
        resetUxStateForTest();
    }
}

runSuite('qq-v2-worldbook-contract', [
    ['worldbook gateway context, normalization, scope guard & ABA safety', testWorldbookGatewayContract],
    ['manual & proactive typed semantics worldbook activation', testManualAndProactiveTypedWorldbookActivation],
    ['production reading sources across platforms + EJS/MVU/SQL plugin rendering', testProductionRequestsFollowReadingSourceAndPlugins],
    ['live status user-chat tracking, zero-overhead guards & restored friend worldbook sync', testLiveStatusUserChatTrackingAndProjection],
]);
