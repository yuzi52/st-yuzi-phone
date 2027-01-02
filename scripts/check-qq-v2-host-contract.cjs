const { webcrypto } = require('node:crypto');
const { assert, importModule, importFresh, readSource, createFakeEventSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');

function makeContext(overrides = {}) {
    return {
        chatId: 'chat-a', chatFile: 'chat-a.jsonl', characterId: 'character-a',
        characters: [{ avatar: 'character-a.png', name: '角色 A' }],
        name1: '用户 A', user_avatar: 'user-a.png', chat: [], chatMetadata: {},
        ...overrides,
    };
}

const makeScope = (hostId, chatId) => ({
    scopeId: `st:character:${hostId}:${chatId}`, hostType: 'character', hostId, chatId, chatFile: chatId,
});

const makeMetadata = (overrides = {}) => ({
    scopeId: 'st:character:alice.png:chat-a.jsonl', hostType: 'character', hostId: 'alice.png',
    chatId: 'chat-a', chatFile: 'chat-a.jsonl', ...overrides,
});

const waitForAsyncEvents = () => new Promise((resolve) => setTimeout(resolve, 0));

async function testHostAdapterAndRuntimeLifecycle() {
    const { createQQV2HostAdapter, QQV2HostError } = await importModule('modules/qq-v2/host/adapter.js');
    const { createQQV2Runtime } = await importModule('modules/qq-v2/runtime/runtime.js');
    const { createQQV2RuntimeEntry } = await importModule('modules/qq-v2/runtime/default-runtime.js');

    // 1) Host facts always follow current context + chatMetadata.integrity rename stability + story time + listCharacterChatFiles
    {
        let current = makeContext();
        const host = createQQV2HostAdapter({ getContext: () => current, getStoryTime: () => '2042-05-01 09:30' });
        assert.deepEqual(host.readScope(), { scopeId: 'st:character:character-a:chat-a.jsonl', chatId: 'chat-a', chatFile: 'chat-a.jsonl', hostType: 'character', hostId: 'character-a' });
        assert.deepEqual(host.readUserIdentity(), { name: '用户 A', avatar: 'user-a.png' });
        assert.equal(host.readStoryTime(), '2042-05-01 09:30');

        current = makeContext({ chatId: 'chat-b', chatFile: 'chat-b.jsonl', groupId: 'group-b', characterId: '', name1: '用户 B', user_avatar: 'user-b.png' });
        assert.deepEqual(host.readScope(), { scopeId: 'st:group:group-b:chat-b.jsonl', chatId: 'chat-b', chatFile: 'chat-b.jsonl', hostType: 'group', hostId: 'group-b' });
        assert.deepEqual(host.readUserIdentity(), { name: '用户 B', avatar: 'user-b.png' });
        current = null;
        assert.throws(() => host.readScope(), QQV2HostError);

        current = makeContext({ chatFile: 'before-rename.jsonl', chatMetadata: { integrity: 'chat-integrity-a' } });
        const integrityHost = createQQV2HostAdapter({ getContext: () => current, getStoryTime: () => '' });
        const beforeRename = integrityHost.readScope();
        current = makeContext({ chatId: 'renamed-chat', chatFile: 'after-rename.jsonl', chatMetadata: { integrity: 'chat-integrity-a' } });
        const afterRename = integrityHost.readScope();
        assert.equal(beforeRename.scopeId, 'st:character:character-a:chat-integrity-a');
        assert.equal(afterRename.scopeId, beforeRename.scopeId);
        assert.equal(afterRename.chatFile, 'after-rename.jsonl');
        current = makeContext({ chatId: 'another-chat', chatFile: 'another-chat.jsonl', chatMetadata: { integrity: 'chat-integrity-b' } });
        assert.equal(integrityHost.readScope().scopeId, 'st:character:character-a:chat-integrity-b');

        const statusHost = createQQV2HostAdapter({
            getContext: () => makeContext(),
            getTableData: () => ({ value: 'story-time-source' }),
            resolveStatusBarData: (rawData) => ({ currentTime: rawData.value === 'story-time-source' ? '2042-05-01 09:30' : '' }),
        });
        assert.equal(statusHost.readStoryTime(), '2042-05-01 09:30');
        assert.equal(createQQV2HostAdapter({ getContext: () => makeContext(), getTableData: () => null, resolveStatusBarData: () => ({}) }).readStoryTime(), '');

        const requests = [];
        let response = { ok: true, async json() { return [{ file_name: 'shared-name.jsonl' }, { file_id: 'other-chat' }, { file_name: 'shared-name.jsonl' }]; } };
        const listHost = createQQV2HostAdapter({
            getContext: () => makeContext({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'token' }) }),
            getStoryTime: () => '',
            async fetchImpl(url, options) { requests.push([url, options]); return response; },
        });
        assert.deepEqual(await listHost.listCharacterChatFiles('character-a.png'), { status: 'resolved', hostId: 'character-a.png', chatFiles: ['shared-name', 'other-chat'] });
        assert.equal(requests[0][0], '/api/characters/chats');
        assert.deepEqual(requests[0][1], { method: 'POST', headers: { 'X-CSRF-Token': 'token' }, body: JSON.stringify({ avatar_url: 'character-a.png', simple: true }) });
        response = { ok: false, status: 503 };
        assert.deepEqual(await listHost.listCharacterChatFiles('character-a.png'), { status: 'unresolved', hostId: 'character-a.png', reason: 'request-failed', httpStatus: 503 });
    }

    // 2) Runtime lifecycle never retains old scope
    {
        let current = makeContext(), readScopeCalls = 0, destroyCalls = 0, destroyedDetails = null, runtime;
        const adapter = createQQV2HostAdapter({ getContext: () => current, getStoryTime: () => '' });
        const host = { ...adapter, readScope() { readScopeCalls += 1; return adapter.readScope(); } };
        const transitions = [], readySessions = [], unavailableEvents = [];
        runtime = createQQV2Runtime({
            host,
            onScopeChanged(scope, generation, scopeSession, previousSession) {
                transitions.push({ scope, generation, scopeSession, previousSession, previousAborted: previousSession?.signal.aborted ?? null, publishedScopeId: runtime.getActiveScope()?.scopeId || '', readyDuringTransition: scopeSession.isReady() });
            },
            onScopeReady(scopeSession) { readySessions.push(scopeSession); assert.equal(scopeSession.isReady(), true); },
            onUnavailable(details) { unavailableEvents.push(details); assert.equal(details.previous?.signal.aborted, true); },
            onDestroy(details) { destroyCalls += 1; destroyedDetails = details; },
        });

        assert.equal(runtime.getStatus().phase, 'idle');
        assert.equal(await runtime.handleCharacterMessageRendered('before-init', 'normal'), null);
        assert.equal(readScopeCalls, 0);

        await runtime.initialize();
        const firstSession = transitions[0].scopeSession;
        assert.deepEqual(runtime.getStatus(), { phase: 'ready', scopeId: 'st:character:character-a:chat-a.jsonl', epoch: firstSession.generation });
        assert.equal(firstSession.isReady() && !transitions[0].readyDuringTransition && transitions[0].publishedScopeId === firstSession.scopeId, true);
        assert.equal(runtime.captureScopeSession(firstSession.scopeId), firstSession);
        assert.equal(runtime.captureScopeSession('missing-scope'), null);
        assert.equal(await runtime.runHostMutation(() => 'host-mutation'), 'host-mutation');

        current = makeContext({ chatId: 'chat-a-renamed', chatFile: 'chat-a.jsonl' });
        await runtime.handleChatChanged();
        const sameScopeSession = transitions[1].scopeSession;
        assert.equal(transitions.length === 2 && sameScopeSession.scopeId === firstSession.scopeId && sameScopeSession !== firstSession, true);
        assert.equal(sameScopeSession.generation === firstSession.generation + 1 && firstSession.signal.aborted && !firstSession.isCurrent() && !firstSession.isReady(), true);
        assert.equal(runtime.captureScopeSession(firstSession.scopeId) === sameScopeSession && sameScopeSession.isReady(), true);
        assert.equal(runtime.getActiveScope().chatId, 'chat-a-renamed');

        current = makeContext({ chatId: 'chat-b', chatFile: 'chat-b.jsonl', groupId: 'group-b', characterId: '' });
        await runtime.handleChatChanged();
        const groupSession = transitions[2].scopeSession;
        assert.deepEqual(transitions.map(({ scope }) => scope.scopeId), ['st:character:character-a:chat-a.jsonl', 'st:character:character-a:chat-a.jsonl', 'st:group:group-b:chat-b.jsonl']);
        assert.equal(transitions[2].previousAborted && sameScopeSession.signal.aborted && !sameScopeSession.isCurrent() && groupSession.isReady(), true);
        assert.deepEqual(readySessions, [firstSession, sameScopeSession, groupSession]);

        runtime.destroy(); runtime.destroy();
        assert.equal(groupSession.signal.aborted && !groupSession.isCurrent() && runtime.getActiveScope() === null, true);
        assert.deepEqual(runtime.getStatus(), { phase: 'destroyed', scopeId: '', epoch: groupSession.generation });
        assert.equal(destroyCalls === 1 && destroyedDetails.previous === groupSession, true);
        assert.deepEqual(unavailableEvents, []);
        await assert.rejects(runtime.initialize(), /不能再次初始化/);
        assert.equal(await runtime.handleChatChanged(), null);
    }

    // 3) Runtime entry delivers current host lifecycle facts
    {
        let current = makeContext({ chat: [{ is_user: true, name: '用户 A', mes: '正文用户消息' }] });
        let contextReads = 0, readScopeCalls = 0;
        const adapter = createQQV2HostAdapter({ getContext: () => { contextReads += 1; return current; }, getStoryTime: () => '2042-05-01 09:30' });
        const host = { ...adapter, readScope() { readScopeCalls += 1; return adapter.readScope(); } };
        const scopeChanges = [], scopeSessions = [], characterEvents = [], receivedEvents = [];
        const entry = createQQV2RuntimeEntry({
            createHostAdapter: () => host,
            createRuntime: (options) => createQQV2Runtime({
                ...options,
                onScopeChanged(scope, _generation, scopeSession) { scopeChanges.push(scope.scopeId); scopeSessions.push(scopeSession); },
                onCharacterMessageRendered: (facts) => characterEvents.push(facts),
                onMessageReceived: (facts) => receivedEvents.push(facts),
            }),
        });
        await entry.initialize();
        await entry.initialize();
        assert.deepEqual(scopeChanges, ['st:character:character-a:chat-a.jsonl', 'st:character:character-a:chat-a.jsonl']);
        assert.equal(readScopeCalls, 2);
        const [firstSession, sameScopeSession] = scopeSessions;
        assert.equal(sameScopeSession !== firstSession && firstSession.signal.aborted && !firstSession.isCurrent() && sameScopeSession.isReady(), true);

        contextReads = 0;
        const characterFacts = await entry.handleCharacterMessageRendered('message-1', 'normal');
        assert.equal(contextReads, 1);
        assert.equal(characterFacts.scope.scopeId, 'st:character:character-a:chat-a.jsonl');
        assert.equal(characterFacts.scopeSession, sameScopeSession);
        assert.equal(characterFacts.storyMessages[0].content, '正文用户消息');
        assert.equal(characterEvents[0], characterFacts);
        assert.equal(readScopeCalls, 2);

        current.chat.push({ is_system: true, mes: '系统消息' }, { mes: '新内容' });
        const receivedFacts = await entry.handleMessageReceived('message-2', 'normal');
        assert.equal(contextReads, 2);
        assert.deepEqual(receivedFacts.storyMessages.map((m) => m.messageId), [0, 2]);
        assert.equal(characterFacts.storyMessages.length, 1);
        assert.equal(receivedEvents[0], receivedFacts);
        assert.equal(characterEvents.length, 1);

        current = makeContext({ chatId: 'chat-b', chatFile: 'chat-b.jsonl', groupId: 'group-b', characterId: '' });
        assert.equal((await entry.handleCharacterMessageRendered('message-before-switch', 'normal')).scopeSession, sameScopeSession);
        await entry.handleChatChanged();
        const groupSession = scopeSessions[2];
        assert.equal(readScopeCalls === 3 && groupSession.scopeId === 'st:group:group-b:chat-b.jsonl', true);
        entry.destroy();
        assert.equal(groupSession.signal.aborted && entry.getStatus().phase === 'idle', true);
        await entry.initialize();
        assert.equal(entry.getStatus().phase === 'ready' && scopeChanges.at(-1) === 'st:group:group-b:chat-b.jsonl', true);
        entry.destroy();
    }
}

async function testBootstrapEventsDefaultRecoveryAndLifecycleFacts() {
    // 1) Bootstrap event wiring & default-runtime host unavailability recovery
    const eventSource = createFakeEventSource();
    const calls = [];
    await withGlobals({ window: { eventSource, event_types: {} }, document: { getElementById: () => null } }, async () => {
        const { registerPhoneEventListeners } = await importFresh('modules/bootstrap/event-registry.js', 'host-events');
        let identity = { hostType: 'character', hostId: 'alice.png' };
        await registerPhoneEventListeners({
            onQQV2ChatChanged: (chatId) => calls.push(['chat', chatId]),
            onQQV2MessageReceived: (messageId, generationType) => calls.push(['received', messageId, generationType]),
            onQQV2ChatDeleted: (chatFile) => calls.push(['character-deleted', chatFile]),
            onQQV2GroupChatDeleted: (chatId) => calls.push(['group-deleted', chatId]),
            resolveQQV2HostIdentity: () => identity,
        });
        eventSource.emit('chat_id_changed', 'chat-v2');
        eventSource.emit('message_received', 'message-v2', 'normal');
        eventSource.emit('character_message_rendered', 'message-v2', 'normal');
        eventSource.emit('chat_deleted', 'private-chat-a');
        identity = { hostType: 'group', hostId: 'group-a' };
        eventSource.emit('group_chat_deleted', 'group-chat-a');
        await waitForAsyncEvents();
    });
    assert.deepEqual(calls, [
        ['chat', 'chat-v2'],
        ['received', 'message-v2', 'normal'],
        ['character-deleted', { kind: 'character-chat-deleted', hostType: 'character', hostId: 'alice.png', deletedChatId: 'private-chat-a', valid: true }],
        ['group-deleted', { kind: 'group-chat-deleted', hostType: 'group', hostId: 'group-a', deletedChatId: 'group-chat-a', valid: true }],
    ]);

    const indexSource = readSource('index.js');
    const runtimeSource = readSource('modules/qq-v2/runtime/default-runtime.js');
    for (const pattern of [
        /from '\.\/modules\/qq-v2\/runtime\/default-runtime\.js';/,
        /await initializeQQV2Runtime\(\);/,
        /destroyQQV2Runtime\(\);/,
        /requestCurrentPhoneRouteRender/,
        /async function handleQQV2ChatChangedAndRefreshRoute\(chatId\)/,
        /const scope = await handleQQV2ChatChanged\(chatId\);/,
        /if \(!scope\?\.scopeId \|\| isDestroying \|\| !isPhoneVisibleForHomeRefresh\(\)\) return scope;/,
        /if \(route !== 'qq' && !route\.startsWith\('qq:'\)\) return scope;/,
        /await requestCurrentPhoneRouteRender\(\{ reason: 'qq-chat-changed' \}\);/,
        /onQQV2ChatChanged: handleQQV2ChatChangedAndRefreshRoute/,
        /onQQV2MessageReceived: handleQQV2MessageReceived/,
    ]) assert.match(indexSource, pattern);
    assert.doesNotMatch(runtimeSource, /modules\/qq\//);

    // 2) Default runtime host unavailability & recovery
    let current = makeContext();
    let defaultRuntime = null;
    await withGlobals({ getContext: () => current }, async () => {
        try {
            defaultRuntime = await importFresh('modules/qq-v2/runtime/default-runtime.js', 'host-recovery');
            await defaultRuntime.initializeQQV2Runtime();
            assert.equal(defaultRuntime.getQQV2RuntimeStatus().phase, 'ready');
            current = null;
            assert.equal(await defaultRuntime.handleQQV2ChatChanged(), null);
            assert.deepEqual(defaultRuntime.getQQV2RuntimeStatus(), { phase: 'unavailable', scopeId: '', epoch: 1, errorCode: 'host_unavailable' });
            current = makeContext({ chatId: 'chat-recovered', chatFile: 'chat-recovered.jsonl', groupId: 'group-recovered', characterId: '' });
            const scope = await defaultRuntime.handleQQV2ChatChanged();
            assert.equal(scope.scopeId, 'st:group:group-recovered:chat-recovered.jsonl');
            assert.equal(defaultRuntime.getQQV2RuntimeStatus().phase, 'ready');
            assert.equal(defaultRuntime.getQQV2RuntimeStatus().epoch, 2);
        } finally {
            defaultRuntime?.destroyQQV2Runtime();
        }
    });

    // 3) Host lifecycle deletion resolution & chat-changed facts
    const { createHostChatDeletedFact, resolveDeletedQQV2Scope, createHostChatChangedFact } = await importModule('modules/qq-v2/host/lifecycle.js');
    const alice = makeMetadata();
    const bob = makeMetadata({ scopeId: 'st:character:bob.png:chat-a.jsonl', hostId: 'bob.png' });
    const group = makeMetadata({ scopeId: 'st:group:group-1:group-chat-1', hostType: 'group', hostId: 'group-1', chatId: 'group-chat-1', chatFile: 'group-chat-1' });

    const ambiguous = resolveDeletedQQV2Scope(createHostChatDeletedFact('character', 'chat-a'), [alice, bob, group]);
    assert.equal(ambiguous.status, 'ambiguous');
    assert.deepEqual(ambiguous.candidateScopeIds, [alice.scopeId, bob.scopeId]);
    assert.equal(ambiguous.deletedChatId, 'chat-a');
    assert.equal(Object.hasOwn(ambiguous, 'scope'), false);

    const preferred = resolveDeletedQQV2Scope(createHostChatDeletedFact('character', 'chat-a.jsonl', { hostId: 'bob.png' }), [alice, bob, group]);
    assert.equal(preferred.status, 'ambiguous');
    assert.deepEqual(preferred.preferredCandidateScopeIds, [bob.scopeId]);

    const staleHint = resolveDeletedQQV2Scope(createHostChatDeletedFact('character', 'chat-a.jsonl', { hostId: 'current-card.png' }), [alice, group]);
    assert.equal(staleHint.status === 'matched' && staleHint.match === 'unique-filename' && staleHint.scope.scopeId === alice.scopeId, true);
    assert.equal(resolveDeletedQQV2Scope(createHostChatDeletedFact('character', 'chat-a', { hostId: 'alice.png' }), [alice, alice]).status, 'matched');
    assert.equal(resolveDeletedQQV2Scope(createHostChatDeletedFact('character', 'chat'), [alice]).status, 'not-found');
    const exactGroup = resolveDeletedQQV2Scope(createHostChatDeletedFact('group', 'group-chat-1'), [alice, group]);
    assert.equal(exactGroup.status === 'matched' && exactGroup.scope.scopeId === group.scopeId, true);

    const nextScope = makeMetadata({ scopeId: 'st:character:alice.png:chat-b.jsonl', chatId: 'chat-b', chatFile: 'chat-b.jsonl' });
    const changed = createHostChatChangedFact({ chatId: 'chat-b', previousScope: alice, currentScope: nextScope });
    assert.deepEqual([changed.changed, changed.leftScopeId, changed.enteredScopeId, changed.currentScopeId], [true, alice.scopeId, nextScope.scopeId, nextScope.scopeId]);
    const unchanged = createHostChatChangedFact({ chatId: 'chat-b', previousScope: nextScope, currentScope: nextScope });
    assert.deepEqual([unchanged.changed, unchanged.leftScopeId, unchanged.enteredScopeId], [false, '', '']);
}

async function createHostDeleteFixture() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const stateStore = createMemoryQQV2StateStore();
    const baseRepository = createQQV2Repository({ stateStore });
    const current = { value: makeScope('alice.png', 'chat-a') };
    const events = [], chatFileQueries = [], deletedGeneratedImagePaths = [];
    const chatFilesByHost = new Map(), unresolvedHostIds = new Set();
    let projectionStatus = 'removed';
    const repository = Object.freeze({
        ...baseRepository,
        async deleteScope(scopeId) { events.push(['scope.delete', scopeId]); return baseRepository.deleteScope(scopeId); },
    });
    const runtime = createQQV2ProductionRuntime({
        host: {
            readScope: () => current.value, readUserIdentity: () => ({ name: '用户', avatar: '' }),
            readStoryTime: () => '', readStoryMessages: () => [], readRawContext: () => ({ getRequestHeaders: () => ({}) }),
            async listCharacterChatFiles(hostId) {
                chatFileQueries.push(hostId);
                if (unresolvedHostIds.has(hostId)) return { status: 'unresolved', hostId, reason: 'request-failed' };
                return { status: 'resolved', hostId, chatFiles: [...(chatFilesByHost.get(hostId) || [])] };
            },
        },
        stateStore, repository, cryptoApi: webcrypto,
        projectionService: {
            async reconcileScope() { return []; }, async retryPending() { return []; },
            async syncConversation() { return { status: 'synced' }; }, async removeConversationProjection() { return { status: 'removed' }; },
            async removeScopeProjections(input) { events.push(['projection.remove', input.scopeId]); return { status: projectionStatus }; },
        },
        worldbookGateway: { async getCurrentCharacterBookNames() { return { primary: null, additional: [] }; } },
        imageGenerationService: {
            async deleteStoredImage({ path: p }) { deletedGeneratedImagePaths.push(p); events.push(['generated-image.delete', p]); return { ok: true, status: 'deleted' }; },
        },
        backend: { async generate() {}, async loadModels() { return []; } },
    });
    await runtime.initialize();
    const sourceConv = await runtime.createPrivateConversation({ scopeId: current.value.scopeId, name: 'Alice' });
    const [sourceUnique, sourceShared] = await repository.appendMessages(current.value.scopeId, sourceConv.conversation.conversationId, [
        { senderId: '__self__', senderType: 'self', type: 'image', content: '源聊天独占图片' },
        { senderId: '__self__', senderType: 'self', type: 'image', content: '跨聊天共享图片' },
    ]);
    const uniquePath = 'user/images/yuzi-phone-generated/source-only.png';
    const sharedPath = 'user/images/yuzi-phone-generated/shared-across-scopes.png';
    await repository.replaceGeneratedMessageImage(current.value.scopeId, sourceConv.conversation.conversationId, sourceUnique.messageId, { path: uniquePath, generatedAt: 1 });
    await repository.replaceGeneratedMessageImage(current.value.scopeId, sourceConv.conversation.conversationId, sourceShared.messageId, { path: sharedPath, generatedAt: 2 });
    const image = await repository.saveImageLibraryAsset(current.value.scopeId, { library: 'avatar', blob: new Blob(['global avatar'], { type: 'image/png' }), mimeType: 'image/png' });
    const sticker = await runtime.saveSticker({ sticker: { description: 'Shared sticker', blob: new Blob(['global sticker'], { type: 'image/webp' }) } });
    const apiPreset = await runtime.saveApiPreset({ preset: { name: 'Shared API preset', endpoint: 'https://api.example.test/v1', model: 'model-a', apiKey: 'shared-secret' } });

    current.value = makeScope('bob.png', 'chat-b');
    await runtime.handleChatChanged();
    const targetConv = await runtime.createPrivateConversation({ scopeId: current.value.scopeId, name: 'Bob' });
    const [targetShared] = await repository.appendMessages(current.value.scopeId, targetConv.conversation.conversationId, [
        { senderId: '__self__', senderType: 'self', type: 'image', content: '仍然引用共享图片' },
    ]);
    await repository.replaceGeneratedMessageImage(current.value.scopeId, targetConv.conversation.conversationId, targetShared.messageId, { path: sharedPath, generatedAt: 3 });
    events.length = 0;

    return {
        runtime, repository, stateStore, events, chatFileQueries, chatFilesByHost, unresolvedHostIds,
        deletedGeneratedImagePaths, uniquePath, image, sticker, apiPreset,
        sourceScopeId: 'st:character:alice.png:chat-a', targetScopeId: 'st:character:bob.png:chat-b',
        setProjectionStatus(status) { projectionStatus = status; },
    };
}

async function testHostDeletionCleanupDisambiguationAndGuards() {
    // 1) Projection removed before scope, unique generated image released, global assets preserved
    {
        const f = await createHostDeleteFixture();
        try {
            assert.deepEqual(await f.runtime.handleChatDeleted('chat-a'), { status: 'deleted', scopeId: f.sourceScopeId });
            assert.deepEqual(f.events, [['projection.remove', f.sourceScopeId], ['scope.delete', f.sourceScopeId], ['generated-image.delete', f.uniquePath]]);
            assert.deepEqual(f.deletedGeneratedImagePaths, [f.uniquePath]);
            assert.equal(await f.repository.getScope(f.sourceScopeId), null);
            assert.equal((await f.repository.listImageLibraryAssets(f.targetScopeId, 'avatar'))[0].assetId, f.image.assetId);
            const resources = await f.runtime.listSharedResources();
            assert.equal(resources.apiPresets.some((i) => i.id === f.apiPreset.id), true);
            assert.equal(resources.stickers.some((i) => i.id === f.sticker.id), true);
            assert.equal((await f.stateStore.read()).sharedResources.imageLibraryAssets[f.image.assetId].assetId, f.image.assetId);
        } finally { f.runtime.destroy(); }
    }

    // 2) Projection pending keeps source scope
    {
        const f = await createHostDeleteFixture();
        try {
            f.setProjectionStatus('pending');
            assert.deepEqual(await f.runtime.handleChatDeleted('chat-a'), { status: 'pending', scopeId: f.sourceScopeId });
            assert.deepEqual(f.events, [['projection.remove', f.sourceScopeId]]);
            assert.ok(await f.repository.getScope(f.sourceScopeId));
        } finally { f.runtime.destroy(); }
    }

    // 3) Duplicate filenames disambiguated by remaining host chats
    {
        const f = await createHostDeleteFixture();
        try {
            const duplicate = makeScope('bob.png', 'chat-a');
            await f.repository.ensureScope(duplicate.scopeId, duplicate);
            f.chatFilesByHost.set('alice.png', []);
            f.chatFilesByHost.set('bob.png', ['chat-a', 'chat-b']);
            assert.deepEqual(await f.runtime.handleChatDeleted({ deletedChatId: 'chat-a', hostId: 'bob.png' }), { status: 'deleted', scopeId: f.sourceScopeId });
            assert.deepEqual([...f.chatFileQueries].sort(), ['alice.png', 'bob.png']);
            assert.equal(await f.repository.getScope(f.sourceScopeId), null);
            assert.ok(await f.repository.getScope(duplicate.scopeId));
        } finally { f.runtime.destroy(); }
    }

    // 4) Lookup failure keeps every candidate scope
    {
        const f = await createHostDeleteFixture();
        try {
            const duplicate = makeScope('bob.png', 'chat-a');
            await f.repository.ensureScope(duplicate.scopeId, duplicate);
            f.chatFilesByHost.set('bob.png', ['chat-a', 'chat-b']);
            f.unresolvedHostIds.add('alice.png');
            assert.equal((await f.runtime.handleChatDeleted({ deletedChatId: 'chat-a', hostId: 'bob.png' })).status, 'unresolved');
            assert.deepEqual(f.events, []);
            assert.ok(await f.repository.getScope(f.sourceScopeId));
            assert.ok(await f.repository.getScope(duplicate.scopeId));
        } finally { f.runtime.destroy(); }
    }

    // 5) Group deletion stays unconfirmed without side effects
    {
        const f = await createHostDeleteFixture();
        try {
            const groupScope = { scopeId: 'st:group:group-a', hostType: 'group', hostId: 'group-a', chatId: 'group-a', chatFile: 'group-a' };
            await f.repository.ensureScope(groupScope.scopeId, groupScope);
            f.events.length = 0;
            assert.deepEqual(await f.runtime.handleGroupChatDeleted('group-a'), { status: 'skipped', reason: 'group-delete-not-confirmed' });
            assert.deepEqual(f.events, []);
            assert.ok(await f.repository.getScope(groupScope.scopeId));
        } finally { f.runtime.destroy(); }
    }
}

runSuite('qq-v2-host-contract', [
    ['host adapter facts, rename integrity & runtime lifecycle', testHostAdapterAndRuntimeLifecycle],
    ['bootstrap events, default-runtime recovery & lifecycle facts', testBootstrapEventsDefaultRecoveryAndLifecycleFacts],
    ['host deletion cleanup, disambiguation & guards', testHostDeletionCleanupDisambiguationAndGuards],
]);
