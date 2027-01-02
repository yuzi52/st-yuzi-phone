const { webcrypto } = require('node:crypto');
const { assert, importModule, readSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');
const { FakeElement, installFakeDom, flushUi, privateConversation, createFakeFacade } = require('./helpers/qq-ui-fixture.cjs');

const flushLong = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
const flushAppUi = async () => { for (let i = 0; i < 12; i += 1) await flushUi(); };

function makeHost(scopeId, overrides = {}) {
    return {
        readScope: () => ({ scopeId, chatId: scopeId, chatFile: scopeId, hostType: 'character', hostId: 'test' }),
        readUserIdentity: () => ({ name: '用户', avatar: '' }),
        readStoryTime: () => '2026-09-04 09:30',
        readStoryMessages: () => [],
        readRawContext: () => ({}),
        ...overrides,
    };
}

async function testAddContactAndFriendSeparation() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');

    // 1) Literal names, exact dedupe & UI header entry boundary
    const repo = createQQV2Repository({ stateStore: createMemoryQQV2StateStore() });
    const scopeId = 'scope:add-contact';
    const rawName = '  Alice   Bob  ';
    const created = await repo.createPrivateConversation(scopeId, { name: rawName });
    assert.equal(created.created, true, 'the first literal name must create a contact');
    assert.equal(created.person.formalName, rawName, 'contact names must preserve the submitted literal text');

    const reused = await repo.createPrivateConversation(scopeId, { name: rawName });
    assert.equal(reused.created, false, 'only the same exact raw name must reuse an existing contact');
    assert.equal(reused.person.formalName, rawName, 'a reused contact must retain its original literal name');
    assert.equal(reused.conversation.conversationId, created.conversation.conversationId);

    const variants = ['Alice Bob', '  alice   bob  ', '  \uFF21lice   Bob  '];
    const createdVariants = [];
    for (const name of variants) {
        const result = await repo.createPrivateConversation(scopeId, { name });
        assert.equal(result.created, true, 'whitespace, case, and full-width variants must stay distinct contacts');
        assert.equal(result.person.formalName, name, 'distinct contact names must preserve their literal text');
        createdVariants.push(result);
    }
    assert.equal(new Set(createdVariants.map((r) => r.conversation.conversationId)).size, variants.length);
    for (const name of ['', ' \t\n', '\u3000']) {
        await assert.rejects(() => repo.createPrivateConversation(scopeId, { name }), 'all-whitespace names must be rejected');
    }

    const appSource = readSource('modules/qq-v2/ui/app.js');
    assert.match(appSource, /data-qq-add-contact/);
    const contactsRootSource = appSource.slice(appSource.indexOf('const renderContactsRoot'), appSource.indexOf('const getMentionDraft'));
    assert.match(contactsRootSource, /const contactPack = createButton\('', 'yuzi-qq-icon-button yuzi-qq-identity-action yuzi-qq-contact-root-pack-action'/, 'contacts header must expose the real import/export entry');
    assert.match(contactsRootSource, /data-qq-contact-pack-menu/, 'contacts header entry must open the contact import/export menu');
    assert.doesNotMatch(contactsRootSource, /data-qq-add-contact/, 'contacts header must not reuse the Messages-only add-contact action');

    // 2) Friend vs conversation separation on delete & restore
    const sepScope = 'st:friend-conversation-separation';
    const alice = await repo.createPrivateConversation(sepScope, { name: 'Alice' });
    await repo.appendMessages(sepScope, alice.conversation.conversationId, [{
        senderId: '__self__', senderType: 'self', type: 'text', content: 'History is removable.',
    }]);
    await repo.deleteConversation(sepScope, alice.conversation.conversationId);
    const retained = await repo.getConversation(sepScope, alice.conversation.conversationId);
    assert.equal(retained.status, 'contact', 'Deleting a chat must retain the independent friend relation');
    assert.equal((await repo.listMessages(sepScope, alice.conversation.conversationId)).length, 0);
    assert.equal((await repo.getPerson(sepScope, alice.person.personId)).formalName, 'Alice');
    const restored = await repo.createPrivateConversation(sepScope, { name: 'Alice' });
    assert.equal(restored.restored, true);
    assert.equal(restored.conversation.conversationId, alice.conversation.conversationId);
    assert.equal(restored.conversation.status, 'active');
}

async function testPrivateAndGroupUiBoundary() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const scopeId = 'st:private-ui-boundary';
    const stateStore = createMemoryQQV2StateStore();
    const repository = createQQV2Repository({ stateStore });
    const runtime = createQQV2ProductionRuntime({
        host: makeHost(scopeId, { readUserIdentity: () => ({ name: 'User', avatar: '' }) }),
        stateStore, repository, cryptoApi: webcrypto,
        backend: { async generate() {}, async loadModels() { return []; } },
        worldbookGateway: { async loadBook() { return { entries: {} }; }, async saveBook() {} },
    });
    try {
        await runtime.initialize();
        const friend = await runtime.createPrivateConversation({ scopeId, name: 'Alice' });
        const secondFriend = await runtime.createPrivateConversation({ scopeId, name: 'Bob' });
        const group = await repository.createGroupConversation(scopeId, {
            name: 'Visible group',
            memberIds: [friend.person.personId, secondFriend.person.personId],
        });
        await repository.appendMessages(scopeId, group.conversation.conversationId, [{
            senderId: friend.person.personId, senderType: 'person', type: 'text',
            content: 'This group history is public through QQ v2.', storyTime: '2026-09-04 09:30',
        }]);
        await repository.incrementConversationUnread(scopeId, group.conversation.conversationId, 7);
        const facade = runtime.getFacade();
        const settings = (await facade.query.globalSettings()).settings;
        assert.equal(settings.groupReplyPresetId, 'builtin-group-reply');
        assert.equal(settings.groupProactivePresetId, 'builtin-group-proactive');
        const conversations = await facade.query.conversations();
        assert.equal(conversations.ok, true);
        assert.equal(conversations.conversations.some((item) => item.conversationId === group.conversation.conversationId && item.kind === 'group'), true, 'Facade exposes active groups beside private conversations');
        assert.equal((await facade.query.conversation({ conversationId: group.conversation.conversationId })).conversation.kind, 'group');
        assert.equal((await facade.query.messages({ conversationId: group.conversation.conversationId })).page.items[0].content, 'This group history is public through QQ v2.');
        assert.equal((await facade.query.unread()).unread.byConversationId[group.conversation.conversationId], 7);
        assert.equal((await facade.intent.openConversation({ conversationId: group.conversation.conversationId })).ok, true);
        assert.equal((await facade.query.unread()).unread.byConversationId[group.conversation.conversationId], 0);
        assert.equal((await facade.intent.createGroupConversation({ name: 'Another group', memberIds: [friend.person.personId, secondFriend.person.personId] })).ok, true);
        assert.equal((await facade.intent.manageGroup({ groupId: group.group.groupId, action: 'rename', value: 'Renamed group' })).ok, true);
        assert.equal((await facade.intent.updateGroupProfile({ conversationId: group.conversation.conversationId, profile: { backgroundAssetId: '' } })).ok, true);
        assert.equal((await facade.intent.deleteConversation({ conversationId: group.conversation.conversationId })).ok, true);
        const retainedGroup = await repository.getConversation(scopeId, group.conversation.conversationId);
        assert.equal(retainedGroup?.kind, 'group');
        assert.equal(retainedGroup?.hiddenFromMessages, true);
        assert.deepEqual(await repository.listMessages(scopeId, group.conversation.conversationId), []);
        for (const attempt of [
            () => facade.intent.updatePrivateProfile({ conversationId: group.conversation.conversationId, profile: {} }),
            () => facade.intent.removePrivateFriend({ conversationId: group.conversation.conversationId }),
        ]) {
            assert.equal((await attempt()).status, 'not-found', 'private-profile actions remain private-only');
        }
    } finally {
        runtime.destroy();
    }
}

async function testHiddenRefreshLifecycleAndActivity() {
    const { createQQRouteLifecycle } = await importModule('modules/qq-v2/ui/route-lifecycle.js');
    let visible = true;
    let notify;
    let activity;
    let reads = 0;
    let renders = 0;
    let mounts = 0;
    let suspends = 0;
    let unsubscribed = 0;
    let slow = null;
    const facade = {
        query: { async bootstrap() { reads += 1; return slow ? slow.promise : { ok: true, context: { scopeId: 'a' } }; } },
        subscribe(fn) { notify = fn; return () => { unsubscribed += 1; }; },
    };
    const lifecycle = createQQRouteLifecycle({
        page: { isConnected: true }, facade,
        isVisible: () => visible,
        subscribeActivity(fn) { activity = fn; return () => { unsubscribed += 1; }; },
        createApp: () => ({ mount() { mounts += 1; }, refresh() { renders += 1; }, suspend() { suspends += 1; }, destroy() {} }),
    });
    await lifecycle.mount(); await flushLong();
    visible = false; activity(false);
    const before = reads;
    for (let i = 0; i < 3; i += 1) await notify({ scopeId: 'a' });
    assert.equal(reads, before, '隐藏通知不得读取UI快照');
    assert.equal(renders, 0);
    visible = true; activity(true); await flushLong();
    assert.equal(reads, before + 1);
    assert.equal(renders, 1);
    assert.equal(mounts, 1);
    visible = false; activity(false); visible = true; activity(true); await flushLong();
    assert.equal(renders, 1, '无变化不补刷');
    slow = createDeferred();
    const old = slow;
    const work = notify({ scopeId: 'a' });
    visible = false; activity(false); visible = true; slow = null; activity(true);
    old.resolve({ ok: true, context: { scopeId: 'a' } }); await work; await flushLong();
    assert.equal(renders, 2, '快速隐藏恢复后只提交新一轮，不提交旧查询');
    assert.ok(suspends >= 3);
    lifecycle.destroy();
    assert.equal(unsubscribed, 2);
    await notify({ scopeId: 'a' }); activity(true); await flushLong();
    assert.equal(renders, 2);

    visible = false; reads = 0; mounts = 0;
    const initial = createQQRouteLifecycle({
        page: { isConnected: true }, facade, isVisible: () => visible,
        subscribeActivity(fn) { activity = fn; return () => {}; },
        createApp: () => ({ mount() { mounts += 1; }, destroy() {} }),
    });
    await initial.mount(); assert.equal(reads, 0); assert.equal(mounts, 0);
    visible = true; activity(true); await flushLong(); assert.equal(mounts, 1);
    initial.destroy();

    visible = true; slow = createDeferred(); const coldRead = slow; mounts = 0;
    const cold = createQQRouteLifecycle({
        page: { isConnected: true }, facade, isVisible: () => visible,
        subscribeActivity(fn) { activity = fn; return () => {}; },
        createApp: () => ({ mount() { mounts += 1; }, destroy() {} }),
    });
    const mounting = cold.mount(); visible = false; activity(false);
    slow = null; coldRead.resolve({ ok: true, context: { scopeId: 'a' } }); await mounting;
    assert.equal(mounts, 0, 'bootstrap进行中隐藏，不得在后台挂载App');
    visible = true; activity(true); await flushLong(); assert.equal(mounts, 1);
    cold.destroy();

    const detached = createQQRouteLifecycle({
        page: { isConnected: false }, facade,
        createApp: () => ({ mount() { mounts += 1; }, destroy() {} }),
    });
    assert.equal(await detached.mount(), true, '初始页面尚未由路由提交DOM，不得因此永远停在骨架');
    detached.destroy();

    const { getPhoneCoreState, subscribePhoneActivity, notifyPhoneActivity, resetPhoneCoreState } = await importModule('modules/phone-core/state.js');
    const { onPhoneDeactivated } = await importModule('modules/phone-core/lifecycle.js');
    const { initSmartRefreshListener, unregisterTableUpdateListener } = await importModule('modules/phone-core/callbacks.js');
    const state = getPhoneCoreState();
    const states = [];
    const stop = subscribePhoneActivity((value) => states.push(value));
    let tableUpdate = null;
    const fakeWin = {
        AutoCardUpdaterAPI: {
            registerTableUpdateCallback(fn) { tableUpdate = fn; return true; },
            unregisterTableUpdateCallback() { return true; },
        },
    };
    fakeWin.parent = fakeWin;
    await withGlobals({ window: fakeWin }, async () => {
        try {
            state.isPhoneActive = true;
            onPhoneDeactivated(); assert.deepEqual(states, [false], '外壳停用必须真正发出通知');
            state.isPhoneActive = true; notifyPhoneActivity(); assert.deepEqual(states, [false, true]);
            stop(); notifyPhoneActivity(); assert.equal(states.length, 2);
            state.isPhoneActive = false; state.currentRoute = 'qq';
            assert.equal(initSmartRefreshListener(), true);
            tableUpdate({}); assert.equal(state.pendingRouteRefresh, false, '无关表格更新不能在恢复时重建QQ页面栈');
            state.currentRoute = 'home'; tableUpdate({}); assert.equal(state.pendingRouteRefresh, true, '首页的表格刷新保持原行为');
        } finally {
            unregisterTableUpdateListener();
            resetPhoneCoreState();
        }
    });
}

async function testMessageWindowAndViewSnapshotCache() {
    const { createMessageWindow, reconcileMessageScrollAnchor } = await importModule('modules/qq-v2/ui/message-window.js');
    let data = Array.from({ length: 280 }, (_, i) => ({ messageId: 'm' + i, sequence: i * 2, content: 'old' }));
    let active = true;
    let gate = null;
    let fail = false;
    const calls = [];
    const windows = createMessageWindow({
        canRead: () => active,
        query: async (input) => {
            calls.push(input);
            const matching = data.filter((m) => input.beforeSequence === undefined || m.sequence < input.beforeSequence);
            let items = input.fromSequence === undefined ? matching.slice(-50) : matching.filter((m) => m.sequence >= input.fromSequence);
            if (!items.length && input.fromSequence !== undefined) items = matching.slice(-50);
            const result = fail ? { ok: false } : { ok: true, page: { items, hasMore: matching.length > items.length, nextBeforeSequence: items[0]?.sequence ?? null } };
            if (gate) await gate.promise;
            return result;
        },
    });
    await windows.load('a'); assert.equal(windows.get('a').items.length, 50);
    gate = createDeferred(); const blocked = gate;
    const older = windows.load('a', { prepend: true });
    assert.equal(windows.load('a', { prepend: true }), older, '重复触顶复用同一个请求');
    await Promise.resolve();
    const refreshed = windows.load('a');
    data = data.filter((m) => m.messageId !== 'm270').map((m) => (m.messageId === 'm260' ? { ...m, content: 'edited' } : m));
    data.push({ messageId: 'new', sequence: 900, content: 'new' });
    gate = null; blocked.resolve(); await Promise.all([older, refreshed]);
    assert.equal(calls.length, 3);
    assert.ok(windows.get('a').items.some((m) => m.messageId === 'm180'));
    assert.ok(!windows.get('a').items.some((m) => m.messageId === 'm270'));
    assert.equal(windows.get('a').items.find((m) => m.messageId === 'm260').content, 'edited');
    while (windows.get('a').hasMore) await windows.load('a', { prepend: true });
    assert.equal(windows.get('a').items.length, 280);
    assert.equal(new Set(windows.get('a').items.map((m) => m.messageId)).size, 280);
    windows.reset('a'); await windows.load('a'); assert.equal(windows.get('a').items.length, 50);
    fail = true; const saved = windows.get('a'); await assert.rejects(windows.load('a', { prepend: true }));
    assert.equal(windows.get('a'), saved, '失败保留数据和游标');
    fail = false; await windows.load('a', { prepend: true }); assert.equal(windows.get('a').items.length, 100);
    gate = createDeferred(); const staleGate = gate; const stale = windows.load('a'); await Promise.resolve();
    active = false; assert.equal(windows.invalidate(), true, '暂停能检测进行中消息读取');
    active = true; windows.reset('a'); gate = null; await windows.load('a'); const fresh = windows.get('a');
    staleGate.resolve(); assert.equal(await stale, null); assert.equal(windows.get('a'), fresh, '旧浏览周期不能覆盖同名新会话窗口');
    let rejectRead;
    const rejected = createMessageWindow({ query: () => new Promise((_resolve, reject) => { rejectRead = reject; }) });
    const staleFailure = rejected.load('a'); await Promise.resolve(); rejected.invalidate();
    rejectRead(new Error('late failure'));
    assert.equal(await staleFailure, null, '旧浏览周期的迟到异常也不得污染新页面');
    data = []; await windows.load('a'); assert.equal(windows.get('a').items.length, 0);
    windows.clear(); assert.equal(windows.get('a').items.length, 0);
    const anchor = { registrationKey: 'private-chat', state: { mode: 'anchor', key: 'b', viewportOffset: 12 } };
    assert.equal(reconcileMessageScrollAnchor(anchor, ['a', 'b', 'c'], ['a', 'c']).state.key, 'c');
    assert.equal(reconcileMessageScrollAnchor(anchor, ['a', 'b'], ['a']).state.key, 'a');
    assert.equal(reconcileMessageScrollAnchor(anchor, ['b'], []), null);
    assert.equal(reconcileMessageScrollAnchor(anchor, ['a', 'b'], ['b']), anchor);

    // View snapshot cache & app.js wiring
    const { createViewSnapshotCache } = await importModule('modules/qq-v2/ui/view-snapshot-cache.js');
    const evicted = [];
    const cache = createViewSnapshotCache({ limit: 2, onEvict(snapshot) { evicted.push(snapshot.id); } });
    cache.store('messages', { id: 'messages-v1' });
    cache.store('chat:a', { id: 'chat-a-v1' });
    assert.equal(cache.take('messages').id, 'messages-v1', 'a stored view can be restored synchronously');
    assert.equal(cache.take('messages'), null, 'taking a view transfers ownership out of the cache');
    cache.store('messages', { id: 'messages-v2' });
    cache.store('settings:a', { id: 'settings-a-v1' });
    assert.deepEqual(evicted, ['chat-a-v1'], 'the least-recent stored view is evicted at the limit');
    cache.clear();
    assert.deepEqual(evicted, ['chat-a-v1', 'messages-v2', 'settings-a-v1'], 'clear releases every retained view');
    assert.equal(cache.take('settings:a'), null, 'cleared views cannot be restored');

    const appSource = readSource('modules/qq-v2/ui/app.js');
    assert.match(appSource, /createViewSnapshotCache\(\{[\s\S]*?limit:\s*4/, 'QQ keeps only a bounded set of recently visited view snapshots');
    assert.match(appSource, /const isBottomTabView = \(viewKey\) => viewKey\.startsWith\('tab:'\);/, 'QQ identifies bottom-tab views separately from detail pages');
    assert.match(appSource, /const immediateSnapshot = prepareImmediateView\(targetViewKey, scrollSnapshot\);[\s\S]*?const content = await renderPage\(token\);/, 'the immediate-view decision is made before asynchronous page reads');
    assert.match(appSource, /if \(isBottomTabView\(targetViewKey\) && displayedViewKey && !cached\) \{[\s\S]*?deferred: true/, 'an uncached bottom-tab switch defers replacing the current complete view');
    assert.match(appSource, /if \(immediateSnapshot\.deferred[\s\S]*?\)\s*\{[\s\S]*?viewSnapshotCache\.store\(displayedViewKey,[\s\S]*?viewport\.replaceChildren\(content\);/, 'a deferred switch stores the outgoing view only when the new page is ready');
    assert.match(appSource, /viewSnapshotCache\.clear\(\)/, 'QQ clears retained view snapshots during lifecycle resets');
}

async function testWindowVisibilityInApp() {
    const { createQQApp } = await importModule('modules/qq-v2/ui/app.js');
    for (const kind of ['private', 'group']) {
        await withGlobals({
            HTMLElement: FakeElement,
            Element: FakeElement,
            HTMLFormElement: class extends FakeElement {},
            document: undefined,
            window: undefined,
            requestAnimationFrame: undefined,
            cancelAnimationFrame: undefined,
            getComputedStyle: undefined,
        }, async () => {
            installFakeDom();
            const conversation = {
                ...privateConversation('测试', 'c1'),
                kind,
                group: kind === 'group' ? { members: [], selfRole: 'member' } : undefined,
                canSend: true,
                request: { phase: 'idle' },
                injection: {},
            };
            const { facade } = createFakeFacade({ initialConversations: [conversation] });
            facade.intent.openConversation = async () => ({ ok: true });
            let messages = Array.from({ length: 123 }, (_, i) => ({
                messageId: 'm' + (i + 1), conversationId: 'c1', sequence: i + 1,
                senderType: 'self', senderId: '__self__', type: 'text', content: '消息' + (i + 1), storyTime: '',
            }));
            const calls = [];
            facade.query.messages = async (input) => {
                calls.push({ ...input });
                const older = messages.filter((m) => !Number.isInteger(input.beforeSequence) || m.sequence < input.beforeSequence);
                let items = Number.isInteger(input.fromSequence) ? older.filter((m) => m.sequence >= input.fromSequence) : older.slice(-input.limit);
                if (!items.length && Number.isInteger(input.fromSequence)) items = older.slice(-50);
                return { ok: true, page: { items, hasMore: older.length > items.length, nextBeforeSequence: items[0]?.sequence ?? null } };
            };
            let visible = true;
            let dirty = 0;
            const errors = [];
            const app = createQQApp({
                facade, scopeId: 'scope-add-contact-ui', getSettings: () => ({}),
                isVisible: () => visible, onDeferredRender: () => { dirty += 1; }, onError: (e) => errors.push(e),
            });
            try {
                const root = new FakeElement();
                root._rootConnected = true;
                app.mount(root); await flushAppUi();
                const viewport = root.querySelector('.yuzi-qq-viewport');
                await root.dispatch('click', { target: root.querySelector('[data-qq-conversation-id="c1"]').querySelector('button') });
                await flushAppUi();
                const stream = () => root.querySelector('[data-qq-message-stream="c1"]');
                const ids = () => stream().querySelectorAll('[data-qq-scroll-key]').map((n) => n.dataset.qqScrollKey).filter((k) => k.startsWith('message:'));
                assert.equal(ids().length, 50);
                const firstCalls = calls.length;
                stream().scrollTop = 0; await stream().dispatch('scroll'); await flushAppUi();
                assert.equal(ids().length, 100, '翻页必须保留100条，而不是重新读最新50条');
                assert.equal(calls.length, firstCalls + 1, '一次上翻只查询一页');
                stream().scrollTop = 0; await stream().dispatch('scroll'); await flushAppUi();
                assert.equal(ids().length, 123);
                const exhaustedCalls = calls.length;
                await stream().dispatch('scroll'); await flushAppUi();
                assert.equal(calls.length, exhaustedCalls, '没有更多时不再查询');
                messages = messages.filter((m) => m.sequence !== 20).map((m) => (m.sequence === 30 ? { ...m, content: '已编辑' } : m));
                messages.push({ ...messages.at(-1), messageId: 'm124', sequence: 124, content: '新消息' });
                await app.refresh(); await flushAppUi();
                assert.equal(ids().length, 123);
                assert.ok(!ids().includes('message:m20'), '删除不能被旧缓存复活');
                assert.ok(root.querySelectorAll('*').some((node) => node.textContent === '已编辑'), '窗口刷新展示编辑后的事实');
                assert.ok(ids().includes('message:m1') && ids().includes('message:m124'), '通知刷新保留历史并补新消息');
                const input = root.querySelector('.yuzi-qq-composer-input');
                input.value = '未发送草稿'; await input.dispatch('input'); await flushAppUi();
                const originalStream = stream(); const beforeHideCalls = calls.length;
                visible = false; app.suspend();
                await app.refresh(); await app.refresh(); await flushAppUi();
                assert.equal(calls.length, beforeHideCalls, '隐藏不启动消息显示查询');
                assert.equal(stream(), originalStream, '隐藏不替换页面');
                assert.ok(dirty > 0);
                visible = true; await app.refresh(); await flushAppUi();
                assert.ok(ids().includes('message:m1'));
                assert.equal(root.querySelector('.yuzi-qq-composer-input').value, '未发送草稿', '恢复后保留草稿');

                const query = facade.query.messages;
                const started = createDeferred();
                const readGate = createDeferred();
                let slowOnce = true;
                facade.query.messages = async (req) => {
                    const result = await query(req);
                    if (slowOnce) { slowOnce = false; started.resolve(); await readGate.promise; }
                    return result;
                };
                let commits = 0;
                const replace = viewport.replaceChildren.bind(viewport);
                viewport.replaceChildren = (...nodes) => { commits += 1; return replace(...nodes); };
                const oldRefresh = app.refresh(); await started.promise;
                visible = false; app.suspend(); visible = true;
                messages = messages.filter((message) => message.messageId !== 'm1');
                const latestRefresh = app.refresh(); readGate.resolve();
                await Promise.all([oldRefresh, latestRefresh]); await flushAppUi();
                assert.equal(commits, 1, '隐藏前的迟到渲染不提交，只有恢复后的画面提交');
                assert.ok(!ids().includes('message:m1'));
                await root.dispatch('click', { target: root.querySelector('[data-qq-back]') }); await flushAppUi();
                await root.dispatch('click', { target: root.querySelector('[data-qq-conversation-id="c1"]').querySelector('button') }); await flushAppUi();
                assert.equal(ids().length, 50, '从列表重新打开使用新的最新页窗口');
                assert.deepEqual(errors, []);
            } finally {
                app.destroy();
            }
        });
    }
}

async function testSendButtonManualBatchBehavior() {
    const assistantXml = '<qq><message conversation="P1" sender="N1" type="text">收到这批消息</message></qq>';
    const noneXml = '<qq><none /></qq>';
    const readXml = '<qq><read conversation="P1" /></qq>';
    const xmlElement = (tagName, attributes = {}, children = [], textContent = '') => ({
        nodeType: 1, tagName, textContent, children,
        childNodes: children.length ? children : textContent ? [{ nodeType: 3, textContent }] : [],
        attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
        getAttribute: (name) => attributes[name] ?? null,
        hasAttribute: (name) => Object.hasOwn(attributes, name),
    });
    const waitFor = async (predicate) => {
        for (let i = 0; i < 400; i += 1) { if (await predicate()) return; await new Promise((resolve) => setTimeout(resolve, 5)); }
        assert.fail('等待请求状态超时');
    };
    const tick = () => new Promise((resolve) => setTimeout(resolve, 1200));

    await withGlobals({
        DOMParser: class {
            parseFromString(xml) {
                assert.ok([readXml, noneXml, assistantXml].includes(xml));
                const action = xml === assistantXml
                    ? xmlElement('message', { conversation: 'P1', sender: 'N1', type: 'text' }, [], '收到这批消息')
                    : xml === noneXml ? xmlElement('none') : xmlElement('read', { conversation: 'P1' });
                const root = xmlElement('qq', {}, [action]);
                return { documentElement: root, childNodes: [root], getElementsByTagName: () => [] };
            }
        },
    }, async () => {
        const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
        const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
        const { createComposerBatchSubmitter, composerAction } = await importModule('modules/qq-v2/ui/composer.js');
        const calls = [];
        let storyMessages = [];
        let hold = false;
        let backendXml = readXml;
        let release;
        let scopeId = 'send-button-test';
        const runtimeOptions = {
            stateStore: createMemoryQQV2StateStore(), cryptoApi: webcrypto, proactiveStorySettleDelayMs: 0,
            host: {
                readScope: () => ({ scopeId, chatId: scopeId, chatFile: scopeId, hostType: 'character', hostId: 'alice' }),
                readUserIdentity: () => ({ name: '用户' }),
                readStoryTime: () => '2042-05-20 09:30',
                readStoryMessages: () => storyMessages,
                readRawContext: () => ({}),
            },
            backend: {
                async generate(input) {
                    calls.push(input);
                    if (hold) await new Promise((resolve) => { release = resolve; });
                    return { content: backendXml };
                },
                async loadModels() { return []; },
            },
            worldbookGateway: {
                async getCurrentCharacterBookNames() { return { primary: '', additional: [] }; },
                async loadBook() { return { entries: {} }; },
                async saveBook() {},
            },
            worldbookContextResolver: { async resolve() { return ''; } },
        };
        let runtime = createQQV2ProductionRuntime(runtimeOptions);
        try {
            await runtime.initialize();
            let facade = runtime.getFacade();
            assert.equal((await facade.query.globalSettings()).settings.sendButtonEnabled, false, '新用户默认关闭');
            const api = await facade.intent.saveApiPreset({ preset: { name: 'Test', endpoint: 'https://example.test/v1', model: 'test', apiKey: 'test' } });
            assert.equal(api.ok, true);
            const created = await facade.intent.createPrivateConversation({ name: 'Alice' });
            assert.equal(created.ok, true);
            const conversationId = created.result.conversation.conversationId;
            const saved = await facade.intent.updateGlobalSettings({ settings: { activeApiPresetId: api.apiPreset.presetId, sendButtonEnabled: true } });
            assert.equal(saved.ok, true);
            assert.equal(saved.settings.sendButtonEnabled, true, '开启设置应通过应用入口保存并返回');
            assert.equal((await facade.intent.sendMessage({ conversationId, message: { type: 'text', content: '第一条' } })).ok, true);
            await tick();
            assert.equal(calls.length, 0, '空闲时只保存消息，不调用回复 API');
            assert.equal((await facade.query.messages({ conversationId })).page.items.at(-1).content, '第一条');

            const send = (content) => facade.intent.sendMessage({ conversationId, message: { type: 'text', content } });
            const phase = async () => (await facade.query.conversation({ conversationId })).conversation.request.phase;
            await send('第二条');
            assert.equal((await facade.intent.retryRequest({ conversationId })).ok, true);
            await waitFor(async () => calls.length === 1 && await phase() === 'idle');
            assert.ok(JSON.stringify(calls[0]).includes('第一条') && JSON.stringify(calls[0]).includes('第二条'), '一次请求包含整批消息');
            await facade.intent.retryRequest({ conversationId });
            await tick();
            assert.equal(calls.length, 1, '已读处理批次后空提交不请求');
            await send('第三条');
            await tick();
            assert.equal(calls.length, 1, '回复完成后重新等待手动提交');
            hold = true;
            await facade.intent.retryRequest({ conversationId });
            await waitFor(() => calls.length === 2);
            await facade.intent.cancelManualRequest({ conversationId });
            await send('终止后第四条');
            hold = false;
            release();
            await tick();
            assert.equal(calls.length, 2, '终止后马上继续发消息也不得自动重启请求');

            assert.equal(composerAction({ enabled: true, phase: 'idle' }), 'send');
            assert.equal(composerAction({ enabled: true, phase: 'failed' }), 'send');
            assert.equal(composerAction({ enabled: true, phase: 'queued' }), 'stop');
            assert.equal(composerAction({ enabled: true, phase: 'running' }), 'stop');
            assert.equal(composerAction({ enabled: false, phase: 'idle' }), null);
            assert.equal(composerAction({ enabled: false, phase: 'running' }), 'stop');

            const submitBatch = createComposerBatchSubmitter({
                facade,
                submitDraft: async (id, value) => (await facade.intent.sendMessage({ conversationId: id, message: { type: 'text', content: value } })).ok,
            });
            const submissions = await Promise.all([
                submitBatch(conversationId, '纸飞机里的第五条'),
                submitBatch(conversationId, '纸飞机里的第五条'),
            ]);
            assert.equal(submissions[0].ok, true);
            await waitFor(async () => calls.length === 3 && await phase() === 'idle');
            assert.equal((await facade.query.messages({ conversationId })).page.items.filter((item) => item.content === '纸飞机里的第五条').length, 1, '连续点击不重复保存草稿');
            assert.ok(JSON.stringify(calls[2]).includes('终止后第四条') && JSON.stringify(calls[2]).includes('纸飞机里的第五条'), '纸飞机先发送草稿再提交整批');
            await submitBatch(conversationId, '   ');
            await tick();
            assert.equal(calls.length, 3, '空白草稿且无未回复消息时不请求');
            await send('不能跨作用域提交');
            assert.equal((await facade.intent.retryRequest({ conversationId, scopeId: 'old-scope' })).status, 'stale', '纸飞机不得提交切换作用域后的同名会话');

            const bob = await facade.intent.createPrivateConversation({ name: 'Bob' });
            await facade.intent.updateGlobalSettings({ settings: { proactive: { enabled: true, everyTurns: 1, privateWeight: 100 } } });
            storyMessages = [{ messageId: 1, role: 'assistant', content: '故事继续', isHidden: false, isSystem: false }];
            await runtime.handleMessageReceived(1, 'normal');
            await waitFor(() => calls.length === 4);
            assert.equal(JSON.stringify(calls[3]).includes('不能跨作用域提交'), false, '主动消息不能读取并抢先处理尚未点纸飞机的会话');
            await facade.intent.updateGlobalSettings({ settings: { proactive: { enabled: false } } });

            hold = true;
            await submitBatch(conversationId, '');
            await waitFor(() => calls.length === 5);
            const oldRelease = release;
            await send('生成中追加');
            assert.equal(calls[4].signal.aborted, true, '生成中发送仍中止旧请求');
            await send('排队中追加');
            oldRelease();
            await waitFor(() => calls.length === 6);
            assert.ok(JSON.stringify(calls[5]).includes('生成中追加') && JSON.stringify(calls[5]).includes('排队中追加'), '自动重排包含排队期间的新消息');
            await facade.intent.retryRequest({ conversationId });
            hold = false;
            release();
            await tick();
            assert.equal(calls.length, 6, '生成期间重复提交不会启动第二次请求');

            const group = await facade.intent.createGroupConversation({ name: '测试群', memberIds: [created.result.person.personId, bob.result.person.personId] });
            assert.equal(group.ok, true);
            const library = await facade.query.assistantCharacters();
            const assistant = await facade.intent.openAssistant({ characterId: library.characters[0].characterId });
            assert.equal(assistant.ok, true);
            const groupId = group.result.conversation.conversationId;
            const assistantId = assistant.result.conversation.conversationId;
            for (const id of [conversationId, groupId, assistantId]) {
                for (const type of ['text', 'voice', 'image', 'video', 'transfer', 'sticker']) {
                    const result = await facade.intent.sendMessage({
                        conversationId: id,
                        message: {
                            type,
                            content: `等待提交的${type}`,
                            ...(type === 'sticker' ? { stickerId: 'test-sticker' } : {}),
                            ...(type === 'transfer' ? { transfer: { amount: '20', currency: '元', note: '等待提交的transfer', recipientId: id === assistantId ? assistant.result.conversation.personId : created.result.person.personId } } : {}),
                        },
                    });
                    assert.equal(result.ok, true, `${id} / ${type} 保存成功`);
                }
            }
            await tick();
            assert.equal(calls.length, 6, '私聊、群聊和助手的各类消息均不自动调用 API');

            runtime.destroy();
            runtime = createQQV2ProductionRuntime(runtimeOptions);
            await runtime.initialize();
            facade = runtime.getFacade();
            assert.equal((await facade.query.globalSettings()).settings.sendButtonEnabled, true, '重建运行时后设置保持开启');
            assert.equal((await facade.query.messages({ conversationId: assistantId })).page.items.at(-1).content, '等待提交的sticker', '刷新后助手消息仍保留');
            await tick();
            assert.equal(calls.length, 6, '刷新不会提交已有消息');
            scopeId = 'send-button-other-scope';
            await runtime.handleChatChanged();
            assert.equal((await facade.query.globalSettings()).settings.sendButtonEnabled, true, '切换酒馆聊天后仍使用同一开关');
            scopeId = 'send-button-test';
            await runtime.handleChatChanged();
            await facade.intent.updateGlobalSettings({ settings: { sendButtonEnabled: false } });
            await tick();
            assert.equal(calls.length, 6, '关闭开关本身不提交已有消息');

            backendXml = assistantXml;
            await facade.intent.sendMessage({ conversationId: assistantId, message: { type: 'text', content: '关闭后继续' } });
            await waitFor(() => calls.length === 7);
            assert.ok(JSON.stringify(calls[6]).includes('等待提交的text') && JSON.stringify(calls[6]).includes('关闭后继续'), '关闭后助手恢复自动提交整个未回复批次');
            await waitFor(async () => {
                const request = (await facade.query.conversation({ conversationId: assistantId })).conversation.request;
                assert.notEqual(request.phase, 'failed', request.error);
                return request.phase === 'idle';
            });

            await facade.intent.updateGlobalSettings({ settings: { sendButtonEnabled: true } });
            hold = true;
            backendXml = noneXml;
            const submitGroup = createComposerBatchSubmitter({
                facade,
                submitDraft: async (id, content) => (await facade.intent.sendMessage({ conversationId: id, message: { type: 'text', content } })).ok,
            });
            await submitGroup(groupId, '群聊纸飞机草稿');
            await waitFor(() => calls.length === 8);
            assert.ok(JSON.stringify(calls[7]).includes('等待提交的transfer') && JSON.stringify(calls[7]).includes('群聊纸飞机草稿'), '群聊提交包含类型消息和当前草稿');
            await facade.intent.updateGlobalSettings({ settings: { sendButtonEnabled: false } });
            await facade.intent.updateGlobalSettings({ settings: { sendButtonEnabled: true } });
            assert.equal(calls[7].signal.aborted, false, '生成中切换开关不取消现有请求');
            assert.equal(calls.length, 8, '切换开关不新增请求');
            hold = false;
            release();
            await waitFor(async () => (await facade.query.conversation({ conversationId: groupId })).conversation.request.phase === 'idle');
            assert.equal((await submitGroup('missing-conversation', '不能保存的草稿')).status, 'draft-failed');
            await tick();
            assert.equal(calls.length, 8, '草稿保存失败不继续提交请求');
        } finally {
            runtime.destroy();
        }
    });
}

async function testMessageEditAndRecallContract() {
    const { t } = await importModule('modules/i18n/index.js');
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const stateStore = createMemoryQQV2StateStore();
    const repository = createQQV2Repository({ stateStore });
    const scopeId = 'st:character:alice:edit-recall';
    const events = [];
    const runtime = createQQV2ProductionRuntime({
        stateStore, repository, cryptoApi: webcrypto,
        host: makeHost(scopeId, { readStoryTime: () => '2042-05-20 09:30', readRawContext: () => ({ getRequestHeaders: () => ({}) }) }),
        requestService: {
            cancelScope() {}, cancelProactive() {},
            enqueueProactive() { throw new Error('编辑或撤回不能排队生成'); },
            getConversationState: () => ({ phase: 'idle' }),
            async cancelConversation() { events.push('cancel'); },
            async reconcileConversation() { events.push('reconcile'); },
        },
        backend: { async generate() { throw new Error('编辑或撤回不能发起生成'); }, async loadModels() { return []; } },
        projectionService: { async retryPending() {}, async syncConversation() { events.push('sync'); } },
    });
    await runtime.initialize();
    try {
        const facade = runtime.getFacade();
        const { conversation, person } = await repository.createPrivateConversation(scopeId, { name: 'Alice' });
        const conversationId = conversation.conversationId;
        const self = (type, content, extra = {}) => ({ senderId: '__self__', senderType: 'self', type, content, ...extra });
        const npc = (content, extra = {}) => ({ senderId: person.personId, senderType: 'person', type: 'text', content, ...extra });
        const [first, reply, latest] = await repository.appendMessages(scopeId, conversationId, [self('text', '第一轮'), npc('第一轮回复'), self('text', '撤回原文')]);
        const [laterSelf] = await repository.appendMessages(scopeId, conversationId, [self('text', '更晚发送的用户消息')]);
        const tail = await repository.appendMessages(scopeId, conversationId, Array.from({ length: 70 }, (_, i) => npc(`后续回复 ${i}`)));
        const page = await facade.query.messages({ conversationId });
        assert.equal(page.page.items.length, 50);
        assert.equal(page.page.items.some((m) => m.messageId === latest.messageId), false, '待撤回旧消息不在当前末页');
        const older = await facade.query.messages({ conversationId, beforeSequence: tail[25].sequence });
        assert.equal(older.page.items.some((m) => m.messageId === latest.messageId), true, '加载历史页可找到待撤回的旧用户消息');

        events.length = 0;
        const edited = await facade.intent.editMessage({ conversationId, messageId: first.messageId, content: '  编辑后的原文\n第二行  ' });
        assert.equal(edited.ok, true);
        assert.equal(edited.result.message.messageId, first.messageId);
        assert.equal(edited.result.message.content, '  编辑后的原文\n第二行  ');
        assert.deepEqual(events, ['cancel', 'reconcile', 'sync']);
        assert.equal((await repository.listMessages(scopeId, conversationId)).length, 74);
        assert.equal((await facade.intent.editMessage({ conversationId, messageId: reply.messageId, content: '编辑 NPC' })).ok, true);
        assert.equal((await facade.intent.editMessage({ conversationId, messageId: reply.messageId, content: '  ' })).ok, false);
        assert.equal((await facade.intent.editMessage({ conversationId, messageId: reply.messageId, content: {} })).ok, false);

        assert.equal((await facade.intent.recallMessage({ conversationId, messageId: tail.at(-1).messageId })).ok, false);
        assert.equal((await repository.listMessages(scopeId, conversationId)).length, 74, '拒绝撤回 NPC 后原记录完整保留');
        events.length = 0;
        const recalled = await facade.intent.recallMessage({ conversationId, messageId: latest.messageId });
        assert.equal(recalled.ok, true);
        assert.equal(recalled.result.recalledMessage.content, '撤回原文');
        assert.equal(recalled.result.deletedMessageIds.length, 72, '撤回旧消息必须删除后续用户消息和超过一页的 NPC 回复');
        assert.equal(recalled.result.deletedMessageIds.includes(laterSelf.messageId), true);
        assert.deepEqual(events, ['cancel', 'reconcile', 'sync']);
        assert.deepEqual((await repository.listMessages(scopeId, conversationId)).map((m) => m.messageId), [first.messageId, reply.messageId]);
        assert.equal((await facade.intent.recallMessage({ conversationId, messageId: latest.messageId })).ok, false);

        const [transfer] = await repository.appendMessages(scopeId, conversationId, [self('transfer', '转账', { transfer: { amount: '10', currency: '元', note: '旧备注', status: 'accepted' } })]);
        const transferEdit = await facade.intent.editMessage({ conversationId, messageId: transfer.messageId, content: '' });
        assert.equal(transferEdit.ok, true, '转账备注可以清空');
        assert.deepEqual(transferEdit.result.message.transfer, { ...transfer.transfer, note: '' });
        const longNote = '  ' + '备注'.repeat(800) + '\n';
        assert.equal((await facade.intent.editMessage({ conversationId, messageId: transfer.messageId, content: longNote })).result.message.transfer.note, longNote, '编辑回读不能截断备注');
        const [system] = await repository.appendMessages(scopeId, conversationId, [npc('系统通知', { senderType: 'system', type: 'system' })]);
        assert.equal((await facade.intent.editMessage({ conversationId, messageId: system.messageId, content: '不能编辑系统通知' })).ok, false);
        assert.equal((await facade.intent.recallMessage({ conversationId, messageId: system.messageId })).ok, false, '系统通知不能作为撤回起点');
        const transferRecall = await facade.intent.recallMessage({ conversationId, messageId: transfer.messageId });
        assert.equal(transferRecall.result.recalledMessage.type, 'transfer');
        assert.deepEqual(transferRecall.result.deletedMessageIds, [transfer.messageId, system.messageId]);
        for (const type of ['image', 'video', 'voice', 'sticker']) {
            const [message] = await repository.appendMessages(scopeId, conversationId, [self(type, '旧描述')]);
            const result = await facade.intent.editMessage({ conversationId, messageId: message.messageId, content: '新描述' });
            assert.equal(result.ok, true, type);
            assert.equal(result.result.message.content, '新描述');
        }
        const another = await repository.createPrivateConversation(scopeId, { name: 'Bob' });
        assert.equal((await facade.intent.editMessage({ conversationId: another.conversation.conversationId, messageId: first.messageId, content: '越界' })).ok, false);
        assert.equal((await facade.intent.recallMessage({ conversationId: another.conversation.conversationId, messageId: first.messageId })).ok, false);
    } finally {
        runtime.destroy();
    }

    // UI draft-restoration & message editor failure preservation
    const source = readSource('modules/qq-v2/ui/app.js');
    const body = source.slice(source.indexOf('    const recallMessage ='), source.indexOf('    const openMessageQuickMenu ='));
    const drafts = new Map([['c', '现有草稿']]);
    let original = { type: 'text', content: '撤回正文' };
    const withLocalRefresh = (_conversationId, _reasons, task) => task();
    const recall = new Function('t', 'currentScopeKey', 'facade', 'disposed', 'drafts', 'clearOverlay', 'withLocalRefresh', body + '\nreturn recallMessage;')(
        t, () => 'scope', { intent: { recallMessage: async () => ({ ok: true, result: { recalledMessage: original } }) } }, false, drafts, () => {}, withLocalRefresh,
    );
    await recall('c', 'm');
    assert.equal(drafts.get('c'), '现有草稿\n撤回正文');
    drafts.clear();
    await recall('c', 'm');
    assert.equal(drafts.get('c'), '撤回正文');
    for (const type of ['voice', 'video', 'image', 'sticker', 'transfer']) {
        original = { type, content: '非文本不回填' };
        await recall('c', 'm');
        assert.equal(drafts.get('c'), '撤回正文');
    }
    const editorBody = source.slice(source.indexOf('    const openMessageEditor ='), source.indexOf('    const recallMessage ='));
    const elements = [];
    const saved = [];
    let dialog;
    let editorResult = { ok: false, error: { message: '模拟保存失败' } };
    let closes = 0;
    const makeElement = () => {
        const element = { value: '', handlers: {}, setAttribute() {}, append() {}, focus() {}, addEventListener(name, handler) { this.handlers[name] = handler; } };
        elements.push(element);
        return element;
    };
    const editor = new Function('t', 'createElement', 'createButton', 'clearOverlay', 'facade', 'withLocalRefresh', 'shouldSubmitComposerKey', 'showDialog', editorBody + '\nreturn openMessageEditor;')(
        t, makeElement, makeElement, () => { closes += 1; },
        { intent: { editMessage: async (input) => { saved.push(input); return editorResult; } } },
        withLocalRefresh, () => false, (value) => { dialog = value; },
    );
    editor('c', { messageId: 'm', type: 'text', content: '原文' });
    const input = elements[1];
    assert.equal(input.value, '原文');
    input.value = '修改后的内容';
    await dialog.actions[1].handlers.click();
    assert.equal(closes, 0, '失败不关闭弹窗');
    assert.equal(input.value, '修改后的内容', '失败不清空输入');
    assert.equal(input.disabled, false);
    assert.equal(elements[2].textContent, '模拟保存失败');
    editorResult = { ok: true };
    await dialog.actions[1].handlers.click();
    assert.equal(closes, 1);
    assert.deepEqual(saved.at(-1), { conversationId: 'c', messageId: 'm', content: '修改后的内容' });
}

runSuite('qq-ui-interactions-behavior', [
    ['add contact literal names & friend/conversation separation', testAddContactAndFriendSeparation],
    ['private vs group UI facade boundary', testPrivateAndGroupUiBoundary],
    ['hidden refresh lifecycle & phone activity', testHiddenRefreshLifecycleAndActivity],
    ['message window pagination & view snapshot cache', testMessageWindowAndViewSnapshotCache],
    ['window visibility & pagination in QQ app (private & group)', testWindowVisibilityInApp],
    ['send-button manual batching across private/group/assistant', testSendButtonManualBatchBehavior],
    ['message edit & recall contract + UI draft restoration', testMessageEditAndRecallContract],
]);
