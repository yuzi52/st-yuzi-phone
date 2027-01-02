const { webcrypto } = require('node:crypto');
const { assert, importModule, waitUntil, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred: deferred } = require('./helpers/deferred.cjs');

async function testFacadeQueryIntentAndIsolation() {
    const { createQQV2Facade } = await importModule('modules/qq-v2/application/facade.js');
    const calls = [];
    const listeners = new Set();
    const privateConversation = {
        conversationId: 'private-1', kind: 'private', status: 'active',
        person: { personId: 'person-1', formalName: 'Alice', avatarAssetId: 'avatar-1', signature: 'Hello there', gender: 'female', birthday: '2000-01-01' },
        remark: 'Ali', unreadCount: 2, request: { phase: 'idle', pendingUserMessageCount: 0, error: '' },
    };
    const groupConversation = {
        conversationId: 'group-1', kind: 'group', status: 'active',
        group: { groupId: 'group-1', name: 'Hidden group', mutes: { 'person-1': '永久', __self__: '2042-05-20 09:30' } },
        unreadCount: 9,
    };
    const runtime = {
        async getSnapshot() {
            return {
                phase: 'ready',
                context: { scopeId: 'scope-alpha', user: { name: 'Traveler', avatar: 'user.webp', privateHostState: 'must-not-leak' }, storyTime: '2042-05-20 09:30' },
                globalSettings: {
                    activeApiPresetId: 'api-main', privateReplyPresetId: 'private-reply', privateProactivePresetId: 'private-proactive',
                    groupReplyPresetId: 'group-reply', groupProactivePresetId: 'group-proactive',
                    proactive: { enabled: true, everyTurns: 3, privateWeight: 50 },
                },
            };
        },
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        async listConversations(input) {
            calls.push(['listConversations', input]);
            return [privateConversation, groupConversation, { ...privateConversation, conversationId: 'companion', assistantCharacterId: 'assistant-1' }];
        },
        async getConversation(input) { calls.push(['getConversation', input]); return input.conversationId === 'group-1' ? groupConversation : privateConversation; },
        async exportContactPack(input) { calls.push(['exportContactPack', input]); return { format: 'yuzi-phone-qq-contact-pack', schemaVersion: 1, contacts: [{ name: 'Alice' }] }; },
        async previewContactPack(input) { calls.push(['previewContactPack', input]); return { contacts: 2 }; },
        async importContactPack(input) { calls.push(['importContactPack', input]); return { contacts: 2 }; },
        async activatePrivateContact(input) { calls.push(['activatePrivateContact', input]); return { activated: true, person: privateConversation.person, conversation: privateConversation }; },
        async listMessages(input) {
            calls.push(['listMessages', input]);
            return {
                items: [{
                    messageId: input.conversationId === 'group-1' ? 'group-message-1' : 'private-message-1',
                    conversationId: input.conversationId, senderId: 'person-1', senderType: 'person', type: 'text',
                    content: input.conversationId === 'group-1' ? 'must-not-leak' : 'Hello',
                    ...(input.conversationId === 'group-1' ? { quote: { status: 'available', messageId: 'quoted-1', content: 'quoted content', senderName: 'Alice', storyTime: '2042-05-20 09:29' } } : {}),
                }],
                hasMore: false, nextBeforeSequence: null,
            };
        },
        async getRequestState(input) { calls.push(['getRequestState', input]); return { phase: 'idle' }; },
        async getUnreadState(input) { calls.push(['getUnreadState', input]); return { total: 18, byConversationId: { 'private-1': 2, 'group-1': 9, removed: 7 } }; },
        async getProactiveState(input) { calls.push(['getProactiveState', input]); return { enabled: true, everyTurns: 3 }; },
        async updateGlobalSettings(input) { calls.push(['updateGlobalSettings', input]); return { ...input.settings }; },
        async sendManual(input) { calls.push(['sendManual', input]); return { message: { messageId: 'private-message-2', ...input.message } }; },
        async openConversation(input) { calls.push(['openConversation', input]); return { unreadCount: 0 }; },
        async updatePrivateProfile(input) {
            calls.push(['updatePrivateProfile', input]);
            return { person: { ...privateConversation.person, ...input.profile }, conversation: { ...privateConversation, remark: input.profile?.remark ?? privateConversation.remark } };
        },
        async removePrivateFriend(input) { calls.push(['removePrivateFriend', input]); return {}; },
        async handleIncomingTransfer(input) { calls.push(['handleIncomingTransfer', input]); return { messageId: input.messageId, type: 'transfer' }; },
        async setMessageSelectedForInjection(input) { calls.push(['setMessageSelectedForInjection', input]); return { message: { messageId: input.messageId }, injection: {} }; },
        async setMessagesSelectedForInjection(input) { calls.push(['setMessagesSelectedForInjection', input]); return { messages: input.messageIds.map((messageId) => ({ messageId })), injection: {} }; },
        async setConversationInjection(input) { calls.push(['setConversationInjection', input]); return {}; },
        async deleteConversation(input) { calls.push(['deleteConversation', input]); return { deleted: true, mode: input.conversationId === 'group-1' ? 'group-history' : 'private' }; },
        async generateMessageImage(input) { calls.push(['generateMessageImage', input]); return { message: { messageId: input.messageId, type: 'image' } }; },
        async deleteMessages(input) { calls.push(['deleteMessages', input]); return { deletedMessageIds: input.messageIds }; },
        async retryManual(input) { calls.push(['retryManual', input]); return { queued: true, pendingUserMessageCount: 1 }; },
        async cancelManualRequest(input) { calls.push(['cancelManualRequest', input]); return { cancelled: true, phase: 'failed', pendingUserMessageCount: 2 }; },
        async createGroupConversation(input) {
            calls.push(['createGroupConversation', input]);
            return { group: { groupId: 'group-2', name: input.name, ownerId: '__self__', memberIds: ['person-1', 'person-2'] }, conversation: { conversationId: 'group-2', kind: 'group', groupId: 'group-2' } };
        },
        async manageGroup(input) { calls.push(['manageGroup', input]); return { groupId: input.groupId, name: input.value || 'Hidden group', ownerId: '__self__', memberIds: ['person-1', 'person-2'] }; },
        async updateGroupProfile(input) { calls.push(['updateGroupProfile', input]); return { group: groupConversation.group, conversation: { ...groupConversation, backgroundAssetId: input.profile.backgroundAssetId } }; },
    };
    const facade = createQQV2Facade({ runtime });

    const bootstrap = await facade.query.bootstrap();
    assert.equal(bootstrap.ok, true);
    assert.deepEqual(bootstrap.context, { scopeId: 'scope-alpha', user: { name: 'Traveler', avatar: 'user.webp' }, storyTime: '2042-05-20 09:30' });
    assert.equal(bootstrap.globalSettings.groupReplyPresetId, 'group-reply');
    assert.equal(bootstrap.globalSettings.groupProactivePresetId, 'group-proactive');
    assert.deepEqual(bootstrap.globalSettings.proactive, { enabled: true, everyTurns: 3, privateWeight: 50 });
    assert.equal(JSON.stringify(bootstrap).includes('must-not-leak'), false);

    calls.length = 0;
    assert.deepEqual(await facade.query.contactPack(), { ok: true, status: 'ready', pack: { format: 'yuzi-phone-qq-contact-pack', schemaVersion: 1, contacts: [{ name: 'Alice' }] } });
    assert.deepEqual(calls, [['exportContactPack', { scopeId: 'scope-alpha' }]]);

    const contactPackSource = '{"format":"yuzi-phone-qq-contact-pack"}';
    calls.length = 0;
    assert.deepEqual(await facade.query.contactPackPreview({ source: contactPackSource }), { ok: true, status: 'ready', contacts: 2 });
    assert.deepEqual(calls, [['previewContactPack', { source: contactPackSource }]]);

    calls.length = 0;
    assert.deepEqual(await facade.intent.importContactPack({ source: contactPackSource }), { ok: true, status: 'accepted', imported: { contacts: 2 } });
    assert.deepEqual(calls, [['importContactPack', { scopeId: 'scope-alpha', source: contactPackSource }]]);

    calls.length = 0;
    assert.equal((await facade.intent.activatePrivateContact({ conversationId: 'private-1' })).ok, true);
    assert.deepEqual(calls, [
        ['getConversation', { scopeId: 'scope-alpha', conversationId: 'private-1' }],
        ['activatePrivateContact', { scopeId: 'scope-alpha', conversationId: 'private-1', userName: 'Traveler', storyTime: '2042-05-20 09:30' }],
    ]);

    calls.length = 0;
    const conversations = await facade.query.conversations();
    assert.deepEqual(calls, [['listConversations', { scopeId: 'scope-alpha', assistant: false }]]);
    assert.deepEqual(conversations.conversations.map((c) => ({ conversationId: c.conversationId, kind: c.kind, title: c.title })), [
        { conversationId: 'private-1', kind: 'private', title: 'Ali' },
        { conversationId: 'group-1', kind: 'group', title: 'Hidden group' },
    ]);
    const companions = await facade.query.assistantConversations();
    assert.deepEqual(companions.conversations.map((c) => c.conversationId), ['companion']);
    assert.equal(companions.conversations[0].assistantCharacterId, 'assistant-1');
    const noScope = createQQV2Facade({ runtime: { ...runtime, getSnapshot: () => ({ context: {} }) } });
    assert.deepEqual(await noScope.query.assistantConversations(), { ok: false, status: 'unavailable', reason: 'capability-unavailable', capability: 'currentScope' });

    const privateProfile = await facade.query.conversation({ conversationId: 'private-1' });
    assert.equal(privateProfile.conversation.signature, 'Hello there');
    assert.equal(privateProfile.conversation.gender, 'female');
    assert.equal(privateProfile.conversation.birthday, '2000-01-01');
    calls.length = 0;
    const groupProfile = await facade.query.conversation({ conversationId: 'group-1' });
    assert.equal(groupProfile.conversation.kind, 'group');
    assert.deepEqual(groupProfile.conversation.group.mutes, { 'person-1': '永久' });
    assert.equal(groupProfile.conversation.muted, false);
    assert.equal(groupProfile.conversation.canSend, true);
    assert.deepEqual(calls, [['getConversation', { scopeId: 'scope-alpha', conversationId: 'group-1' }]]);

    calls.length = 0;
    const groupMessages = await facade.query.messages({ conversationId: 'group-1' });
    assert.equal(groupMessages.page.items[0].content, 'must-not-leak');
    assert.equal(groupMessages.page.items[0].quote.senderName, 'Alice');
    assert.equal(groupMessages.page.items[0].quote.storyTime, '2042-05-20 09:29');
    assert.deepEqual(calls, [
        ['getConversation', { scopeId: 'scope-alpha', conversationId: 'group-1' }],
        ['listMessages', { scopeId: 'scope-alpha', conversationId: 'group-1' }],
    ]);

    calls.length = 0;
    assert.deepEqual(await facade.query.unread(), { ok: true, status: 'ready', unread: { total: 11, display: '11', byConversationId: { 'private-1': 2, 'group-1': 9 } } });
    assert.deepEqual(calls.map(([method, input]) => [method, input.scopeId]), [['getUnreadState', 'scope-alpha'], ['listConversations', 'scope-alpha']]);
    const withPlatforms = (await facade.query.unread({ includePlatforms: true })).unread;
    assert.deepEqual(withPlatforms.platformById, { 'private-1': 'qq', 'group-1': 'qq' });
    assert.ok(Object.isFrozen(withPlatforms.platformById));

    calls.length = 0;
    assert.deepEqual(await facade.query.proactiveState(), { ok: true, status: 'ready', proactive: { enabled: true, everyTurns: 3, privateWeight: 50 } });
    assert.deepEqual(calls, [['getProactiveState', { scopeId: 'scope-alpha' }]]);

    calls.length = 0;
    assert.equal((await facade.intent.createGroupConversation({ name: 'New group', memberIds: ['person-1', 'person-2'] })).ok, true);
    assert.equal((await facade.intent.manageGroup({ groupId: 'group-1', action: 'rename', value: 'Renamed group' })).ok, true);
    assert.equal((await facade.intent.updateGroupProfile({ conversationId: 'group-1', profile: { backgroundAssetId: 'background-1' } })).ok, true);
    assert.deepEqual(calls.map(([name]) => name), ['createGroupConversation', 'manageGroup', 'getConversation', 'updateGroupProfile']);

    calls.length = 0;
    assert.deepEqual(await facade.intent.openConversation({ conversationId: 'group-1' }), { ok: true, status: 'accepted', unreadCount: 0 });
    assert.deepEqual(calls, [['getConversation', { scopeId: 'scope-alpha', conversationId: 'group-1' }], ['openConversation', { scopeId: 'scope-alpha', conversationId: 'group-1' }]]);

    calls.length = 0;
    const updatedPrivateProfile = await facade.intent.updatePrivateProfile({ conversationId: 'private-1', profile: { remark: 'Ally' } });
    assert.equal(updatedPrivateProfile.ok, true);
    assert.equal(updatedPrivateProfile.status, 'accepted');
    assert.equal(Object.isFrozen(updatedPrivateProfile.result), true);
    assert.deepEqual(Object.keys(updatedPrivateProfile.result).sort(), ['conversation', 'person']);
    for (const leakedKey of ['context', 'ctx', 'status', 'conversationId']) assert.equal(Object.hasOwn(updatedPrivateProfile.result, leakedKey), false);
    assert.equal(updatedPrivateProfile.result.person.personId, 'person-1');
    assert.equal(updatedPrivateProfile.result.conversation.conversationId, 'private-1');
    assert.equal(updatedPrivateProfile.result.conversation.remark, 'Ally');
    assert.deepEqual(calls, [['getConversation', { scopeId: 'scope-alpha', conversationId: 'private-1' }], ['updatePrivateProfile', { scopeId: 'scope-alpha', conversationId: 'private-1', profile: { remark: 'Ally' } }]]);

    for (const [name, run] of [
        ['update private profile', () => facade.intent.updatePrivateProfile({ conversationId: 'group-1', profile: {} })],
        ['remove private friend', () => facade.intent.removePrivateFriend({ conversationId: 'group-1' })],
    ]) {
        calls.length = 0;
        assert.deepEqual(await run(), { ok: false, status: 'not-found', reason: 'conversation-not-found' }, `${name} must remain private-only`);
        assert.deepEqual(calls, [['getConversation', { scopeId: 'scope-alpha', conversationId: 'group-1' }]]);
    }

    for (const [name, runtimeCall, run] of [
        ['request state', 'getRequestState', () => facade.query.requestState({ conversationId: 'group-1' })],
        ['handle incoming transfer', 'handleIncomingTransfer', () => facade.intent.handleIncomingTransfer({ conversationId: 'group-1', messageId: 'message-1', action: 'accept' })],
        ['set message injection', 'setMessageSelectedForInjection', () => facade.intent.setMessageInjection({ conversationId: 'group-1', messageId: 'message-1', selected: true })],
        ['set messages injection', 'setMessagesSelectedForInjection', () => facade.intent.setMessagesInjection({ conversationId: 'group-1', messageIds: ['message-1'], selected: true })],
        ['set conversation injection', 'setConversationInjection', () => facade.intent.setConversationInjection({ conversationId: 'group-1', injection: { enabled: true } })],
        ['delete conversation', 'deleteConversation', () => facade.intent.deleteConversation({ conversationId: 'group-1' })],
        ['generate message image', 'generateMessageImage', () => facade.intent.generateMessageImage({ conversationId: 'group-1', messageId: 'message-1' })],
        ['delete messages', 'deleteMessages', () => facade.intent.deleteMessages({ conversationId: 'group-1', messageIds: ['message-1'] })],
        ['retry request', 'retryManual', () => facade.intent.retryRequest({ conversationId: 'group-1' })],
        ['cancel manual request', 'cancelManualRequest', () => facade.intent.cancelManualRequest({ conversationId: 'group-1' })],
        ['send message', 'sendManual', () => facade.intent.sendMessage({ conversationId: 'group-1', message: { type: 'text', content: 'Hello group' } })],
    ]) {
        calls.length = 0;
        assert.equal((await run()).ok, true, `${name} must support group conversations`);
        assert.equal(calls[0][0], 'getConversation');
        assert.equal(calls[1][0], runtimeCall);
    }

    calls.length = 0;
    const updated = await facade.intent.updateGlobalSettings({
        settings: { privateReplyPresetId: 'private-next', groupReplyPresetId: 'group-reply-next', groupProactivePresetId: 'group-proactive-next', proactive: { privateWeight: 10 } },
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.settings.groupReplyPresetId, 'group-reply-next');
    assert.equal(updated.settings.groupProactivePresetId, 'group-proactive-next');
    assert.equal(updated.settings.proactive.privateWeight, 10);
    assert.deepEqual(calls, [['updateGlobalSettings', {
        scopeId: 'scope-alpha',
        settings: { privateReplyPresetId: 'private-next', groupReplyPresetId: 'group-reply-next', groupProactivePresetId: 'group-proactive-next', proactive: { privateWeight: 10 } },
        userName: 'Traveler', storyTime: '2042-05-20 09:30',
    }]]);

    calls.length = 0;
    const toolMessages = [
        { type: 'voice', content: '我到了。' },
        { type: 'image', content: '雨后的站台' },
        { type: 'video', content: '列车驶过月台' },
        { type: 'transfer', content: '车费', transfer: { amount: '8.8', currency: '', note: '车费', status: 'pending' } },
        { type: 'sticker', content: '晚安', stickerId: 'sticker-1' },
    ];
    for (const message of toolMessages) {
        const sent = await facade.intent.sendMessage({ conversationId: 'private-1', message });
        assert.equal(sent.ok, true);
        assert.equal(sent.result.message.type, message.type);
        assert.equal(sent.result.message.content, message.content);
    }
    assert.deepEqual(calls.filter(([name]) => name === 'sendManual'), toolMessages.map((message) => ['sendManual', {
        scopeId: 'scope-alpha', conversationId: 'private-1', message, userName: 'Traveler', storyTime: '2042-05-20 09:30',
    }]));
    assert.equal((await facade.intent.sendMessage({ conversationId: 'private-1', message: toolMessages[3] })).result.message.transfer.currency, '');

    calls.length = 0;
    assert.deepEqual(await facade.intent.cancelManualRequest({ conversationId: 'private-1' }), { ok: true, status: 'accepted', result: { cancelled: true, phase: 'failed', pendingUserMessageCount: 2 } });
    assert.deepEqual(calls, [['getConversation', { scopeId: 'scope-alpha', conversationId: 'private-1' }], ['cancelManualRequest', { scopeId: 'scope-alpha', conversationId: 'private-1' }]]);

    calls.length = 0;
    assert.equal((await facade.intent.handleIncomingTransfer({ conversationId: 'private-1', messageId: 'transfer-1', action: 'accept' })).ok, true);
    assert.deepEqual(calls, [
        ['getConversation', { scopeId: 'scope-alpha', conversationId: 'private-1' }],
        ['handleIncomingTransfer', { scopeId: 'scope-alpha', conversationId: 'private-1', messageId: 'transfer-1', action: 'accept', storyTime: '2042-05-20 09:30' }],
    ]);

    const beforeWindowCalls = calls.length;
    await facade.query.messages({ conversationId: 'private-1', fromSequence: 10 });
    assert.ok(calls.slice(beforeWindowCalls).some(([method, input]) => method === 'listMessages' && input.fromSequence === 10));
    for (const input of [{ fromSequence: -1 }, { fromSequence: null }, { fromSequence: '10' }, { fromSequence: 1.5 }, { fromSequence: 10, beforeSequence: 20 }]) {
        const beforeInvalid = calls.length;
        assert.equal((await facade.query.messages({ conversationId: 'private-1', ...input })).ok, false);
        assert.equal(calls.length, beforeInvalid);
    }
}

async function testFacadeAndProductionSubscriptions() {
    const { createQQV2Facade } = await importModule('modules/qq-v2/application/facade.js');
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');

    // 1) Facade subscription scope filtering & leak prevention
    {
        let scopeId = 'scope-a';
        const listeners = new Set();
        const facade = createQQV2Facade({
            runtime: {
                async getSnapshot() { return { phase: 'ready', context: { scopeId, user: { name: 'Traveler', avatar: '' }, storyTime: '2042-05-20 09:30', privateHostState: 'must-not-leak' } }; },
                subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
            },
        });
        const emit = async (event = {}) => { for (const fn of [...listeners]) await fn({ privateRuntimeState: 'must-not-leak', ...event }); };
        const receivedA = [];
        const unsubscribeA = await facade.subscribe((event) => receivedA.push(event));
        assert.equal(typeof unsubscribeA, 'function');
        await emit();
        assert.deepEqual(receivedA, [{ status: 'changed', scopeId: 'scope-a' }]);
        assert.equal(JSON.stringify(receivedA).includes('must-not-leak'), false);
        await emit({ scopeId: 'scope-a', reason: 'conversation-opened', conversationId: 'private-1', privateNavigationState: 'must-not-leak' });
        assert.deepEqual(receivedA.at(-1), { status: 'changed', scopeId: 'scope-a', reason: 'conversation-opened', conversationId: 'private-1' });
        assert.equal(JSON.stringify(receivedA).includes('privateNavigationState'), false);
        scopeId = 'scope-b';
        await emit();
        assert.equal(receivedA.length, 2);
        unsubscribeA();
        scopeId = 'scope-a';
        await emit();
        assert.equal(receivedA.length, 2);
        scopeId = 'scope-b';
        const receivedB = [];
        const unsubscribeB = await facade.subscribe((event) => receivedB.push(event));
        await emit();
        assert.deepEqual(receivedB, [{ status: 'changed', scopeId: 'scope-b' }]);
        unsubscribeB();
    }

    // 2) Production runtime subscription lifecycle & manual failure events
    {
        let scopeId = 'scope-a';
        const makeHost = () => ({
            readScope: () => ({ scopeId, chatId: scopeId, chatFile: scopeId, hostType: 'character', hostId: 'alice' }),
            readUserIdentity: () => ({ name: 'Traveler', avatar: '' }),
            readStoryTime: () => '2042-05-20 09:30',
            readStoryMessages: () => [],
            readRawContext: () => ({}),
        });
        const runtime = createQQV2ProductionRuntime({
            host: makeHost(), stateStore: createMemoryQQV2StateStore(), cryptoApi: webcrypto,
            backend: { async generate() {}, async loadModels() { return []; } },
        });
        try {
            await runtime.initialize();
            const runtimeEvents = [], oldFacadeEvents = [], currentFacadeEvents = [];
            const stopRuntime = runtime.subscribe((e) => runtimeEvents.push(e));
            const stopOldFacade = await runtime.getFacade().subscribe((e) => oldFacadeEvents.push(e));
            scopeId = 'scope-b';
            await runtime.handleChatChanged();
            assert.deepEqual(runtimeEvents, [{ status: 'changed', scopeId: 'scope-b' }]);
            assert.deepEqual(oldFacadeEvents, []);

            const stopCurrentFacade = await runtime.getFacade().subscribe((e) => currentFacadeEvents.push(e));
            const beryl = await runtime.createPrivateConversation({ scopeId: 'scope-b', name: 'Beryl' });
            assert.deepEqual(currentFacadeEvents, [{ status: 'changed', scopeId: 'scope-b' }]);
            await runtime.openConversation({ scopeId: 'scope-b', conversationId: beryl.conversation.conversationId });
            await runtime.updatePrivateProfile({ scopeId: 'scope-b', conversationId: beryl.conversation.conversationId, profile: { remark: 'Beryl B.' } });
            await runtime.updateGlobalSettings({ scopeId: 'scope-b', settings: { hostContextTurns: 3 } });
            const expected = [
                { status: 'changed', scopeId: 'scope-b' },
                { status: 'changed', scopeId: 'scope-b', reason: 'conversation-opened', conversationId: beryl.conversation.conversationId },
                { status: 'changed', scopeId: 'scope-b', reason: 'private-profile-changed', conversationId: beryl.conversation.conversationId },
                { status: 'changed', scopeId: 'scope-b' },
            ];
            assert.deepEqual(currentFacadeEvents, expected);
            stopCurrentFacade();
            await runtime.createPrivateConversation({ scopeId: 'scope-b', name: 'Cora' });
            assert.deepEqual(currentFacadeEvents, expected);
            stopOldFacade();
            stopRuntime();
        } finally { runtime.destroy(); }

        scopeId = 'scope-manual-failure';
        const failureRuntime = createQQV2ProductionRuntime({
            host: makeHost(), stateStore: createMemoryQQV2StateStore(), cryptoApi: webcrypto,
            backend: { async generate() { throw new Error('invalid QQ response'); }, async loadModels() { return []; } },
        });
        try {
            await failureRuntime.initialize();
            const apiPreset = await failureRuntime.saveApiPreset({ preset: { name: 'Failure API', endpoint: 'https://api.example.test/v1', apiKey: 'failure-secret', model: 'failure-model' } });
            await failureRuntime.updateGlobalSettings({ scopeId, settings: { activeApiPresetId: apiPreset.id, privateReplyPresetId: 'builtin-private-reply' } });
            const friend = await failureRuntime.createPrivateConversation({ scopeId, name: 'Failure friend' });
            const failureEvents = [];
            const stop = failureRuntime.subscribe((e) => failureEvents.push(e));
            await failureRuntime.sendManual({ scopeId, conversationId: friend.conversation.conversationId, message: { type: 'text', content: '触发失败' } });
            await waitUntil(() => failureEvents.some((e) => e.reason === 'request-failed'), { timeoutMs: 5000, stepMs: 5, message: '手动请求失败通知超时' });
            assert.deepEqual(failureEvents.find((e) => e.reason === 'request-failed'), {
                status: 'changed', scopeId, reason: 'request-failed', conversationId: friend.conversation.conversationId,
            });
            assert.equal((await failureRuntime.getRequestState({ scopeId, conversationId: friend.conversation.conversationId })).phase, 'failed');
            stop();
        } finally { failureRuntime.destroy(); }
    }
}

async function testScopeCoordinatorContract() {
    const { createQQV2ScopeCoordinator } = await importModule('modules/qq-v2/runtime/scope-coordinator.js');
    const mkScope = (scopeId, overrides = {}) => ({
        scopeId, chatId: overrides.chatId || scopeId, chatFile: overrides.chatFile || `${scopeId}.jsonl`,
        hostType: overrides.hostType || 'character', hostId: overrides.hostId || 'character-a',
    });

    // 1) First refresh publishes before transition and becomes ready afterward
    {
        const started = deferred(), release = deferred();
        let coord;
        coord = createQQV2ScopeCoordinator({
            readScope: () => mkScope('scope-a'),
            async onTransition({ previous, current }) {
                assert.equal(previous, null);
                assert.equal(coord.getCurrentSession(), current);
                assert.equal(current.isCurrent(), true);
                assert.equal(current.isReady(), false);
                started.resolve(current);
                await release.promise;
            },
        });
        const refreshing = coord.refresh();
        const published = await started.promise;
        assert.equal(Object.isFrozen(published) && Object.isFrozen(published.scope), true);
        assert.deepEqual(coord.getStatus(), { phase: 'transitioning', scopeId: 'scope-a', generation: 1, ready: false });
        release.resolve();
        assert.equal(await refreshing, published);
        assert.equal(published.isReady(), true);
        assert.deepEqual(coord.getStatus(), { phase: 'ready', scopeId: 'scope-a', generation: 1, ready: true });
        assert.equal(published.assertCurrent(), published);
    }

    // 2) Same-scope refresh publishes new session; A->B->A aborts previous & rejects ABA
    {
        let currentScope = mkScope('scope-a', { chatFile: 'old.jsonl' });
        const prevs = [];
        const coord = createQQV2ScopeCoordinator({ readScope: () => currentScope, onTransition: async ({ previous }) => { prevs.push(previous); } });
        const first = await coord.refresh();
        currentScope = mkScope('scope-a', { chatId: 'renamed-chat', chatFile: 'renamed.jsonl' });
        const second = await coord.refresh();
        assert.notEqual(second, first);
        assert.equal(first.signal.aborted, true);
        assert.equal(first.isCurrent(), false);
        assert.equal(first.isReady(), false);
        assert.equal(second.generation, 2);
        assert.equal(second.scope.chatId, 'renamed-chat');
        assert.equal(second.scope.chatFile, 'renamed.jsonl');
        assert.equal(Object.isFrozen(second.scope), true);
        assert.deepEqual(prevs, [null, first]);
        assert.equal(coord.capture('scope-a'), second);
        assert.equal(coord.capture('scope-b'), null);
    }
    {
        let currentScope = mkScope('scope-a', { chatId: 'a1' });
        let coord;
        const checks = [];
        coord = createQQV2ScopeCoordinator({
            readScope: () => currentScope,
            onTransition: async ({ previous, current }) => {
                if (previous) checks.push({ previousAborted: previous.signal.aborted, previousCurrent: previous.isCurrent(), published: coord.getCurrentSession() === current });
            },
        });
        const a1 = await coord.refresh();
        currentScope = mkScope('scope-b');
        const b = await coord.refresh();
        currentScope = mkScope('scope-a', { chatId: 'a2' });
        const a2 = await coord.refresh();
        assert.deepEqual(checks, [{ previousAborted: true, previousCurrent: false, published: true }, { previousAborted: true, previousCurrent: false, published: true }]);
        assert.equal(a1.signal.aborted && b.signal.aborted && !a1.isCurrent() && a2.isCurrent(), true);
        assert.equal(a1.scopeId === a2.scopeId && a1 !== a2 && a1.generation === 1 && a2.generation === 3, true);
        assert.throws(() => a1.assertCurrent(), (e) => e?.code === 'scope_inactive');
    }

    // 3) Host unavailable, ordinary read failure & stale host unavailable isolation
    {
        const hostError = Object.assign(new Error('host unavailable'), { code: 'host_unavailable' });
        let unavailable = false, readFails = false, coord;
        coord = createQQV2ScopeCoordinator({
            readScope() { if (readFails) throw hostError; return mkScope('scope-a'); },
            onUnavailable: async ({ error, previous }) => {
                unavailable = true;
                assert.equal(error, hostError);
                assert.equal(previous.signal.aborted && !previous.isCurrent() && coord.getCurrentSession() === null, true);
                assert.equal(coord.getStatus().phase, 'unavailable');
                throw new Error('observer failure');
            },
        });
        const active = await coord.refresh();
        readFails = true;
        await assert.rejects(coord.refresh(), (e) => e === hostError);
        assert.equal(unavailable && active.signal.aborted, true);
        assert.deepEqual(coord.getStatus(), { phase: 'unavailable', scopeId: '', generation: 1, ready: false });
    }
    {
        const readError = new Error('temporary scope read failure');
        let readFails = false;
        const coord = createQQV2ScopeCoordinator({ readScope() { if (readFails) throw readError; return mkScope('scope-a'); } });
        const first = await coord.refresh();
        readFails = true;
        await assert.rejects(coord.refresh(), (e) => e === readError);
        assert.equal(first.signal.aborted && !first.isCurrent() && !first.isReady() && coord.capture('scope-a') === null, true);
        assert.deepEqual(coord.getStatus(), { phase: 'error', scopeId: '', generation: 1, ready: false });
        readFails = false;
        const retried = await coord.refresh();
        assert.equal(retried !== first && retried.generation === 2 && retried.isReady(), true);
    }
    {
        const hostError = Object.assign(new Error('host unavailable'), { code: 'host_unavailable' });
        const started = deferred(), delayed = deferred();
        let currentScope = mkScope('scope-a'), readCount = 0, delayFailure = false, unavailableCount = 0;
        const coord = createQQV2ScopeCoordinator({
            readScope() {
                readCount += 1;
                if (delayFailure) { started.resolve(); return delayed.promise; }
                return currentScope;
            },
            onUnavailable() { unavailableCount += 1; },
        });
        const first = await coord.refresh();
        delayFailure = true;
        const staleRefresh = coord.refresh();
        await started.promise;
        currentScope = mkScope('scope-b'); delayFailure = false;
        const newerRefresh = coord.refresh();
        assert.equal(first.signal.aborted, true);
        delayed.reject(hostError);
        assert.equal(await staleRefresh, null);
        const second = await newerRefresh;
        assert.equal(readCount === 3 && unavailableCount === 0 && second.scopeId === 'scope-b' && second.isReady(), true);
        assert.deepEqual(coord.getStatus(), { phase: 'ready', scopeId: 'scope-b', generation: 2, ready: true });
    }

    // 4) Serialized rapid refresh, onReady serialization & queued ABA suppression
    {
        let currentScope = mkScope('scope-a'), readCount = 0;
        const started = deferred(), release = deferred();
        const coord = createQQV2ScopeCoordinator({
            readScope() { readCount += 1; return currentScope; },
            async onTransition({ current }) { if (current.scopeId === 'scope-a') { started.resolve(current); await release.promise; } },
        });
        const firstRefresh = coord.refresh();
        const first = await started.promise;
        currentScope = mkScope('scope-b');
        const secondRefresh = coord.refresh();
        await Promise.resolve();
        assert.equal(readCount, 1);
        assert.equal(first.signal.aborted && !first.isCurrent() && !first.isReady() && coord.capture('scope-a') === null, true);
        release.resolve();
        assert.equal(await firstRefresh, null);
        const second = await secondRefresh;
        assert.equal(readCount === 2 && second.scopeId === 'scope-b' && second.isReady(), true);
    }
    {
        let currentScope = mkScope('scope-a'), readCount = 0;
        const started = deferred(), release = deferred(), events = [];
        const coord = createQQV2ScopeCoordinator({
            readScope() { readCount += 1; return currentScope; },
            onTransition({ current }) { events.push(`transition:${current.scopeId}`); },
            async onReady(current) {
                events.push(`ready:${current.scopeId}`);
                assert.equal(current.isReady(), true);
                if (current.scopeId === 'scope-a') { started.resolve(current); await release.promise; }
            },
        });
        const firstRefresh = coord.refresh();
        const first = await started.promise;
        currentScope = mkScope('scope-b');
        const secondRefresh = coord.refresh();
        await Promise.resolve();
        assert.equal(readCount, 1);
        assert.deepEqual(events, ['transition:scope-a', 'ready:scope-a']);
        assert.equal(first.signal.aborted && !first.isCurrent() && !first.isReady() && coord.capture('scope-a') === null, true);
        release.resolve();
        assert.equal(await firstRefresh, null);
        const second = await secondRefresh;
        assert.equal(second.scopeId, 'scope-b');
        assert.deepEqual(events, ['transition:scope-a', 'ready:scope-a', 'transition:scope-b', 'ready:scope-b']);
    }
    {
        let currentScope = mkScope('scope-a', { chatId: 'a1' }), readCount = 0, secondPrev = null;
        const started = deferred(), release = deferred();
        const coord = createQQV2ScopeCoordinator({
            readScope() { readCount += 1; return currentScope; },
            onTransition({ previous, current }) { if (current.generation === 2) secondPrev = previous; },
            async onReady(current) { if (current.generation === 1) { started.resolve(current); await release.promise; } },
        });
        const firstRefresh = coord.refresh();
        const first = await started.promise;
        currentScope = mkScope('scope-b');
        const midRefresh = coord.refresh();
        assert.equal(first.signal.aborted && !first.isCurrent() && !first.isReady(), true);
        currentScope = mkScope('scope-a', { chatId: 'a2' });
        const finalRefresh = coord.refresh();
        await Promise.resolve();
        assert.equal(readCount, 1);
        release.resolve();
        assert.equal(await firstRefresh, null);
        assert.equal(await midRefresh, null);
        const second = await finalRefresh;
        assert.equal(readCount === 2 && second !== first && second.scopeId === 'scope-a' && second.scope.chatId === 'a2' && second.generation === 2 && second.isCurrent(), true);
        assert.equal(secondPrev === first && secondPrev.signal.aborted && !first.isCurrent(), true);
    }

    // 5) Transition failure retry + destroy synchronous revocation
    {
        let attempts = 0, failed = null;
        const coord = createQQV2ScopeCoordinator({
            readScope: () => mkScope('scope-a'),
            async onTransition({ current }) { attempts += 1; if (attempts === 1) { failed = current; throw new Error('temporary failure'); } },
        });
        await assert.rejects(coord.refresh(), /temporary failure/);
        assert.equal(failed.signal.aborted && !failed.isCurrent() && !failed.isReady() && coord.getCurrentSession() === null, true);
        assert.deepEqual(coord.getStatus(), { phase: 'error', scopeId: '', generation: 1, ready: false });
        const retried = await coord.refresh();
        assert.equal(retried !== failed && retried.generation === 2 && retried.isReady(), true);
        await assert.rejects(coord.runHostMutation(async () => { throw new Error('queue failure'); }), /queue failure/);
        assert.equal(await coord.runHostMutation(() => 7), 7);
    }
    {
        const started = deferred(), release = deferred();
        let destroyedCalls = 0, lateMutations = 0;
        const coord = createQQV2ScopeCoordinator({
            readScope: () => mkScope('scope-a'),
            async onTransition({ current }) { started.resolve(current); await release.promise; assert.equal(current.isCurrent(), false); },
            onDestroy({ previous }) { destroyedCalls += 1; assert.equal(previous.signal.aborted, true); },
        });
        const refreshing = coord.refresh();
        const session = await started.promise;
        const queuedMutation = coord.runHostMutation(() => { lateMutations += 1; });
        coord.destroy();
        coord.destroy();
        assert.equal(session.signal.aborted && !session.isCurrent() && !session.isReady() && coord.getCurrentSession() === null, true);
        assert.deepEqual(coord.getStatus(), { phase: 'destroyed', scopeId: '', generation: 1, ready: false });
        assert.equal(destroyedCalls, 1);
        release.resolve();
        assert.equal(await refreshing, null);
        assert.equal(await queuedMutation, null);
        assert.equal(lateMutations, 0);
        assert.equal(await coord.refresh(), null);
    }
}

runSuite('qq-v2-facade-contract', [
    ['facade query/intent delegation, isolation & validation', testFacadeQueryIntentAndIsolation],
    ['facade & production runtime subscription filtering + failure notification', testFacadeAndProductionSubscriptions],
    ['scope coordinator transitions, serialization, ABA & destroy safety', testScopeCoordinatorContract],
]);
