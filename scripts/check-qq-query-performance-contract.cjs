const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = process.cwd();

function importModule(relativePath) {
    const href = pathToFileURL(path.join(ROOT, relativePath)).href;
    return import(`${href}?contract=${Date.now()}-${Math.random()}`);
}


async function testConversationReadsAndMessagePages() {
    const { createMemoryQQV2StateStore, createQQV2SharedResourceStorage } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const base = createMemoryQQV2StateStore();
    let reads = 0;
    let rowsRead = 0;
    let copiedConversations = 0;
    let mediaReads = 0;
    let resourceReads = 0;
    const stateStore = {
        ...base,
        async read() { reads += 1; return base.read(); },
        async readSlice(select) {
            reads += 1;
            const result = await base.readSlice(select);
            if (Array.isArray(result)) rowsRead += result.length;
            copiedConversations += Object.keys(result?.scope?.conversations || {}).length;
            return result;
        },
        async readMedia(key) { mediaReads += 1; return base.readMedia(key); },
    };
    const repository = createQQV2Repository({ stateStore });
    const sharedStorage = createQQV2SharedResourceStorage({ stateStore });
    const scopeId = 'st:character:alice:perf';
    const runtime = createQQV2ProductionRuntime({
        stateStore, repository,
        sharedStorage: {
            ...sharedStorage,
            get(key) { resourceReads++; return sharedStorage.get(key); },
            readSlice(key, select) { resourceReads++; return sharedStorage.readSlice(key, select); },
        },
        cryptoApi: require('node:crypto').webcrypto,
        host: {
            readScope: () => ({ scopeId, chatId: 'perf', chatFile: 'perf', hostType: 'character', hostId: 'alice' }),
            readUserIdentity: () => ({ name: '用户', avatar: '' }),
            readStoryTime: () => '', readStoryMessages: () => [],
            readRawContext: () => ({ getRequestHeaders: () => ({}) }),
        },
        backend: { async generate() {}, async loadModels() { return []; } },
        worldbookGateway: { async loadBook() { return { entries: {} }; }, async saveBook() {} },
    });
    try {
        await runtime.initialize();
        const { createQQV2PresetSettingsService } = await importModule('modules/settings-app/services/qq-v2-preset-facade.js');
        const service = createQQV2PresetSettingsService({ getFacade: () => runtime.getFacade() });
        await runtime.saveApiPreset({ preset: { name: '测试连接', endpoint: 'https://example.invalid/v1', model: 'test' } });
        const allResources = await service.readSharedResources();
        assert.ok(allResources.promptPresets.length);
        const groups = ['apiPresets', 'promptPresets', 'imageGenerationPresets', 'stickers'];
        for (const include of [['apiPresets'], ['promptPresets'], ['apiPresets', 'imageGenerationPresets'], ['apiPresets', 'promptPresets'], [], groups]) {
            resourceReads = 0;
            const result = await service.readSharedResources({ include });
            assert.equal(result.ok, true);
            assert.equal(resourceReads, include.length, '只读取指定目录 ' + include.join(', '));
            for (const group of groups) {
                assert.deepEqual(result[group], include.includes(group) ? allResources[group] : []);
            }
        }
        const names = { include: ['apiPresets', 'promptPresets'], presetNamesOnly: true };
        resourceReads = 0;
        const options = await service.readSharedResources(names);
        assert.equal(resourceReads, 2, '回复选项无需读取表情和生图预设');
        for (const key of names.include) {
            assert.deepEqual(options[key], allResources[key].map(({ presetId, name }) => ({ presetId, name })));
            assert.ok(Object.isFrozen(options[key][0]));
        }
        await runtime.savePromptPreset({ preset: { name: '自定义预设', messages: [{ name: '正文', role: 'user', content: '完整内容' }] } });
        const latest = (await service.readSharedResources(names)).promptPresets.at(-1);
        assert.equal(latest.name, '自定义预设');
        assert.equal(Object.hasOwn(latest, 'messages'), false);
        const full = await service.readSharedResources({ include: ['promptPresets'] });
        assert.equal(full.promptPresets.at(-1).messages[0].content, '完整内容', '名称列表不影响编辑页回读');
        const alice = await repository.createPrivateConversation(scopeId, { name: 'Alice' });
        const bob = await repository.createPrivateConversation(scopeId, { name: 'Bob' });
        const group = await repository.createGroupConversation(scopeId, {
            name: '群', memberIds: [alice.person.personId, bob.person.personId], ownerId: alice.person.personId,
        });
        reads = 0;
        const conversations = await runtime.listConversations({ scopeId });
        assert.equal(reads, 1, '整个会话列表连同群成员只读一次状态');
        const summary = conversations.find(item => item.conversationId === group.conversation.conversationId);
        const expectedMembers = await Promise.all(group.group.memberIds.map(id => repository.getPerson(scopeId, id)));
        assert.deepEqual(summary.group.members, expectedMembers, '成员顺序和空成员语义保持不变');
        reads = 0;
        assert.deepEqual(await runtime.getConversation({ scopeId, conversationId: summary.conversationId }), summary);
        assert.equal(reads, 1, '群详情连同成员只读一次状态');

        const wechat = await repository.createPrivateConversation(scopeId, { name: '微信好友', platform: 'wechat' });
        const query = runtime.getFacade().query;
        reads = copiedConversations = 0;
        const initial = await query.bootstrap();
        const singleReadCount = reads;
        assert.ok(initial.ok && singleReadCount > 0);
        assert.equal(copiedConversations, 0, '读取通讯设置无需复制会话');
        await repository.updateWorldbookSettings(scopeId, { channelName: '新的通讯名' });
        reads = 0;
        const [bootstrap, global] = await Promise.all([query.bootstrap(), query.globalSettings()]);
        assert.equal(reads, singleReadCount, '同一轮设置查询与单次读取开销相同');
        assert.deepEqual(global.settings, bootstrap.globalSettings);
        assert.equal(global.settings.worldbook.channelName, '新的通讯名', '下一轮不复用旧设置');
        assert.notEqual(initial.globalSettings.worldbook.channelName, '新的通讯名');
        await query.proactiveState();
        assert.equal(copiedConversations, 0, '查询主动设置也不复制会话');
        const allChats = (await query.conversations()).conversations;
        assert.equal(allChats.length, 4, '跨平台迁移仍可查到全部普通会话');
        const first = await repository.openAssistant(scopeId, { name: 'Alice' });
        const second = await repository.openAssistant(scopeId, { name: '陪聊' });
        await repository.appendMessages(scopeId, second.conversation.conversationId, [{
            senderType: 'self', senderId: '__self__', type: 'text', content: '你好', storyTime: '',
        }]);
        rowsRead = 0;
        const assistants = await query.assistantConversations();
        assert.deepEqual(assistants.conversations.map(c => c.conversationId), [
            second.conversation.conversationId, first.conversation.conversationId,
        ], '助手独立按最近消息排序，不混入同名好友');
        assert.equal(rowsRead, 2, '助手列表不复制普通私聊和群聊摘要');
        const bindings = await query.voiceBindings();
        assert.equal(copiedConversations, 0, '音色绑定无需复制会话或群成员');
        const chat = await query.chatContext({ conversationId: first.conversation.conversationId });
        assert.deepEqual(bindings.bindings, chat.bindings, '设置与聊天使用相同的音色绑定');
        assert.equal(bindings.bindings.filter(person => person.isAssistant).length, 2);
        rowsRead = 0;
        assert.deepEqual((await query.conversations()).conversations, allChats);
        assert.equal(rowsRead, 4, '普通会话列表不复制陪聊摘要');
        assert.equal((await runtime.listConversations({ scopeId })).length, 6, '运行时不指定筛选条件仍可读全部会话');
        reads = 0;
        assert.deepEqual(await runtime.listConversations({ scopeId: 'missing', assistant: true }), []);
        assert.equal(reads, 1, '缺失作用域直接返回空列表，不重复检查');
        reads = 0;
        const own = await query.conversations({ platform: '微信' });
        assert.deepEqual(own.conversations.map(item => item.conversationId), [wechat.conversation.conversationId]);
        assert.equal(reads, 1);
        assert.deepEqual((await query.conversations({ platform: 'qq' })).conversations, allChats.filter(item => item.platform === 'qq'));
        assert.deepEqual((await query.conversations({ platform: 'line' })).conversations, []);
        rowsRead = 0;
        const candidates = await query.conversations({ kind: 'private', platform: 'qq' });
        assert.deepEqual(candidates.conversations.map(c => c.personId), [alice.person.personId, bob.person.personId]);
        assert.equal(rowsRead, 2, '建群和邀请成员不复制群聊或其他平台的摘要');
        const { addOrMigratePrivateContact } = await import('../modules/qq-v2/ui/platform-chat-core.js');
        rowsRead = 0;
        const migration = await addOrMigratePrivateContact({ facade: runtime.getFacade(), name: ' 微信好友 ' });
        assert.equal(migration.existingPlatform, 'wechat', '无弹窗容器时仍识别跨平台同名好友并取消迁移');
        assert.equal(migration.cancelled, true);
        assert.equal(rowsRead, 1, '迁移只复制同名私聊');

        const { createQQHomeUnreadProjection } = await import('../modules/phone-home/qq-unread.js');
        const { createQQFullscreenOverlaySourceAdapter } = await import('../modules/fullscreen-overlay/sources/qq.js');
        const { patchConvPrefs } = await import('../modules/qq-v2/storage/ux-state-store.js');
        const home = createQQHomeUnreadProjection({ facade: runtime.getFacade() });
        const wxId = wechat.conversation.conversationId;
        await repository.incrementConversationUnread(scopeId, wxId, 4);
        await repository.incrementConversationUnread(scopeId, group.conversation.conversationId, 2);
        patchConvPrefs(scopeId, wxId, { muted: true });
        try {
            let notify;
            const source = createQQFullscreenOverlaySourceAdapter({
                getFacade: () => runtime.getFacade(),
                subscribeProactiveMessages(listener) { notify = listener; return () => {}; },
            });
            const events = [];
            const unsubscribe = source.subscribe(items => events.push(...items));
            const groupId = group.conversation.conversationId;
            const aliceId = alice.conversation.conversationId;
            rowsRead = reads = 0;
            await notify({ scopeId, conversationIds: [groupId, wxId, aliceId, 'missing', groupId, first.conversation.conversationId] });
            unsubscribe();
            assert.deepEqual(events.map(item => item.conversationId), [groupId, aliceId], '通知去重并保留事件顺序，跳过静音、陪聊和无效编号');
            assert.equal(reads, 1, '同一批通知只读取一次会话');
            assert.equal(rowsRead, 2, '通知只复制相关的普通会话摘要');
            await home.start();
            assert.deepEqual(home.getByPlatform(), { qq: 2, wechat: 0, line: 0, whatsapp: 0, kakaotalk: 0 });
            assert.equal(home.getAllTotal(), 2);
            patchConvPrefs(scopeId, wxId, { muted: false });
            await new Promise(setImmediate);
            assert.equal(home.getPlatformTotal('wechat'), 4);
            await repository.updateConversationPlatform(scopeId, wxId, 'line');
            reads = 0;
            await home.refresh();
            assert.deepEqual(home.getByPlatform(), { qq: 2, wechat: 0, line: 4, whatsapp: 0, kakaotalk: 0 });
            assert.equal(reads, 1, '主屏角标从同一次读取取得平台和未读数');
            assert.deepEqual((await query.unreadByPlatform()).unread, { total: 6, byPlatform: home.getByPlatform() });
        } finally {
            home.destroy();
        }

        const conversationId = alice.conversation.conversationId;
        const inputs = Array.from({ length: 273 }, (_, i) => ({
            senderId: '__self__', senderType: 'self', type: 'text', content: '消息' + i, storyTime: '',
        }));
        const inserted = await repository.appendMessages(scopeId, conversationId, inputs);
        await repository.appendMessages(scopeId, conversationId, [{ ...inputs[0], quoteMessageId: inserted[0].messageId }]);
        const all = await repository.listMessages(scopeId, conversationId);
        reads = 0;
        assert.deepEqual(await repository.findMessageFacts(scopeId, [
            inserted[1].messageId, 'missing', inserted[0].messageId, inserted[1].messageId,
        ]), all.slice(0, 2).map(({ messageId, conversationId, senderType }) => ({
            messageId, conversationId, senderType,
        })), '提交消息按 ID 查询、去重并维持会话历史顺序');
        assert.equal(reads, 1, '批量定位已提交消息只读一次状态，不构建完整历史和引用');

        const scopeAsset = await repository.saveScopeAsset(scopeId, { kind: 'avatar', blob: new Blob(['avatar']) });
        const libraryAsset = await repository.saveImageLibraryAsset(scopeId, { library: 'avatar', blob: new Blob(['library']) });
        const [voiceMessage] = await repository.appendMessages(scopeId, bob.conversation.conversationId, [{
            senderId: bob.person.personId, senderType: 'person', type: 'voice', content: '语音', storyTime: '',
        }]);
        const voice = await repository.saveMessageVoice(scopeId, bob.conversation.conversationId, voiceMessage.messageId, {
            blob: new Blob(['voice'], { type: 'audio/mpeg' }), mimeType: 'audio/mpeg', generatedAt: 1700000000000,
        });
        reads = 0;
        mediaReads = 0;
        const existingAssets = [
            { kind: 'media', assetId: scopeAsset.assetId },
            { kind: 'media', assetId: libraryAsset.assetId },
            { kind: 'voice', assetId: voice.voiceAssetId },
        ];
        assert.deepEqual(await repository.listExistingMediaAssets(scopeId, [
            ...existingAssets,
            { kind: 'voice', assetId: scopeAsset.assetId },
            { kind: 'media', assetId: voice.voiceAssetId },
            { kind: 'media', assetId: 'missing' },
        ]), existingAssets, '批量存在性查询覆盖作用域图片、共享图片及语音，并区分类型');
        assert.equal(reads, 1, '资源租约存在性批量查询只读一次状态');
        assert.equal(mediaReads, 0, '资源租约存在性批量查询不读取 Blob');
        const collected = [];
        let beforeSequence;
        do {
            reads = 0;
            const page = await runtime.listMessages({ scopeId, conversationId, beforeSequence });
            assert.equal(reads, 1, '消息页不得先读会话再读取消息');
            const expected = all.filter(m => beforeSequence === undefined || m.sequence < beforeSequence).slice(-50);
            assert.deepEqual(page.items, expected, '分页与原全量模型一致，包括页外引用');
            collected.unshift(...page.items);
            beforeSequence = page.nextBeforeSequence;
            if (!page.hasMore) break;
        } while (true);
        assert.deepEqual(collected, all, '翻页无遗漏或重复');
        for (const limit of [1, 200, 500, 0, -1, 2.5]) {
            const page = await runtime.listMessages({ scopeId, conversationId, limit });
            const size = Math.max(1, Math.min(200, Number(limit) || 50));
            assert.deepEqual(page.items, all.slice(-size));
        }
        reads = 0;
        const window = await runtime.listMessages({ scopeId, conversationId, fromSequence: all[1].sequence });
        assert.deepEqual(window.items, all.slice(1), '展开窗口超过200条也不能被分页上限截断');
        assert.equal(reads, 1, '窗口刷新只读一次根状态，不逐页重读');
        assert.equal(window.hasMore, true);
        await assert.rejects(repository.listMessagePage(scopeId, conversationId, { fromSequence: -1 }));
        await assert.rejects(repository.listMessagePage(scopeId, conversationId, { fromSequence: 1, beforeSequence: 3 }));
        const empty = { items: [], hasMore: false, nextBeforeSequence: null };
        assert.deepEqual(await runtime.listMessages({ scopeId, conversationId, beforeSequence: 0 }), empty);
        assert.deepEqual(await runtime.listMessages({ scopeId, conversationId: 'missing' }), empty);
        await repository.deleteMessages(scopeId, conversationId, [inserted[0].messageId]);
        const page = await runtime.listMessages({ scopeId, conversationId, limit: 1 });
        assert.equal(page.items[0].quote.status, 'deleted');
        assert.equal(page.items[0].quote.content, '');
        assert.equal((await repository.listMessages(scopeId, conversationId)).length, all.length - 1,
            '完整业务历史不受 UI 分页限制');
        const cutoff = all.at(-10).sequence;
        await repository.deleteMessages(scopeId, conversationId, all.filter(message => message.sequence >= cutoff).map(message => message.messageId));
        const survivors = await repository.listMessages(scopeId, conversationId);
        reads = 0;
        const fallback = await runtime.listMessages({ scopeId, conversationId, fromSequence: cutoff });
        assert.deepEqual(fallback.items, survivors.slice(-50), '整个窗口删除后回退到剩余最新页');
        assert.equal(reads, 1, '删除回退也不能额外读一次状态');
        await repository.deleteMessages(scopeId, conversationId, survivors.map(message => message.messageId));
        assert.deepEqual(await runtime.listMessages({ scopeId, conversationId, fromSequence: cutoff }), empty);
    } finally {
        runtime.destroy();
    }
}

async function testHomeSwitchDuringUnreadRead() {
    const { createQQHomeUnreadProjection } = await import('../modules/phone-home/qq-unread.js');
    const { createDeferred } = require('./helpers/deferred.cjs');
    const pending = createDeferred(), started = createDeferred();
    let scopeId = 'before';
    const painted = [];
    const home = createQQHomeUnreadProjection({
        facade: { query: {
            currentContext: async () => ({ ok: true, context: { scopeId } }),
            unread() {
                if (scopeId === 'before') { started.resolve(); return pending.promise; }
                return { ok: true, unread: { total: 2, byConversationId: { next: 2 } } };
            },
            conversations: async () => ({ ok: true, conversations: [{ conversationId: 'next', platform: 'line' }] }),
        } },
        onChange: (_, counts) => painted.push(counts.total),
    });
    try {
        const first = home.start();
        await started.promise;
        scopeId = 'after';
        pending.resolve({ ok: true, unread: { total: 9, byConversationId: { old: 9 }, platformById: { old: 'qq' } } });
        await first;
        await new Promise(setImmediate);
        assert.equal(painted.includes(9), false, '切聊时迟到的未读数不得画到新主屏');
        assert.equal(home.getPlatformTotal('line'), 2, '旧门面缺平台信息时补查当前聊天的列表');
    } finally {
        home.destroy();
    }
}

async function main() {
    await testHomeSwitchDuringUnreadRead();
    await testConversationReadsAndMessagePages();
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2GlobalRuntimeSettings } = await importModule(
        'modules/qq-v2/application/global-runtime-settings.js',
    );
    const baseStore = createMemoryQQV2StateStore();
    let reads = 0;
    let writes = 0;
    const stateStore = {
        async read() {
            reads += 1;
            return baseStore.read();
        },
        transact(mutator) {
            writes += 1;
            return baseStore.transact(mutator);
        },
    };
    const settings = createQQV2GlobalRuntimeSettings({ stateStore });
    await settings.get('scope-a');
    reads = 0;
    writes = 0;
    await settings.get('scope-a');
    assert.equal(reads, 1, '普通全局设置查询只读一次根状态');
    assert.equal(writes, 0, '已迁移的全局设置查询不得再写回整份根状态');

    console.log('[qq-query-performance-contract] passed');
}

main().catch((error) => {
    console.error('[qq-query-performance-contract] failed');
    console.error(error);
    process.exitCode = 1;
});
