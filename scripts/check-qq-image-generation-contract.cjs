const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred: deferred } = require('./helpers/deferred.cjs');

async function createRepository() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    return createQQV2Repository({ stateStore: createMemoryQQV2StateStore() });
}

async function createImageRuntimeFixture(options = {}) {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const scopeId = options.scopeId || 'st:character:alice:image-contract';
    const currentScope = {
        value: { scopeId, chatId: 'image-contract', chatFile: 'image-contract', hostType: 'character', hostId: 'alice' },
    };
    const stateStore = createMemoryQQV2StateStore();
    const repository = createQQV2Repository({ stateStore });
    const generationInputs = [];
    const deletedPaths = [];
    let runtime;
    const imageGenerationService = {
        async generateAndStore(input) {
            generationInputs.push(input);
            if (typeof options.generateAndStore === 'function') {
                return options.generateAndStore({ input, repository, runtime, currentScope });
            }
            return { ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/default-generated.png', generatedAt: 1_787_558_400_000 };
        },
        async deleteStoredImage({ path: generatedImagePath }) {
            deletedPaths.push(generatedImagePath);
            if (typeof options.deleteStoredImage === 'function') {
                return options.deleteStoredImage({ path: generatedImagePath, repository, runtime, currentScope });
            }
            return { ok: true, status: 'deleted' };
        },
    };
    runtime = createQQV2ProductionRuntime({
        host: {
            readScope: () => currentScope.value,
            readUserIdentity: () => ({ name: '界面昵称', avatar: '' }),
            readStoryTime: () => '2042-05-20 09:30',
            readStoryMessages: () => [],
            readRawContext: () => ({}),
        },
        stateStore, repository,
        getPersonaName: () => '主角 Persona',
        composeCharacterImagePrompt: options.composeCharacterImagePrompt || ((input) => ({
            prompt: `${input.explicitNames.join('，')}，${input.description}`,
        })),
        imageGenerationService,
        ...(typeof options.getImageGenerationConfig === 'function' ? { getImageGenerationConfig: options.getImageGenerationConfig } : {}),
        ...(options.promptTranslationService ? { promptTranslationService: options.promptTranslationService } : {}),
        ...(options.imageGenerationOrchestrator ? { imageGenerationOrchestrator: options.imageGenerationOrchestrator } : {}),
        projectionService: {
            async reconcileScope() { return []; },
            async retryPending() { return []; },
            async syncConversation() { return { status: 'synced' }; },
            async removeConversationProjection() { return { status: 'removed' }; },
            async removeScopeProjections() { return { status: 'removed' }; },
        },
        backend: { async generate() { throw new Error('本测试不会调用 QQ 文本生成'); }, async loadModels() { return []; } },
        worldbookGateway: { async getCurrentCharacterBookNames() { return { primary: '', additional: [] }; }, async loadBook() { return { entries: {} }; }, async saveBook() {} },
    });
    await runtime.initialize();
    return { scopeId, currentScope, stateStore, repository, runtime, generationInputs, deletedPaths };
}

async function testRepositoryReplacementAndRefCountedRelease() {
    // 1) Replaces generated image in place on original message
    {
        const repo = await createRepository();
        const { conversation } = await repo.createPrivateConversation('scope-image', { name: '星野铃' });
        const [message] = await repo.appendMessages('scope-image', conversation.conversationId, [{
            senderId: '__self__', senderType: 'self', type: 'image', content: '站在窗边自拍',
        }]);
        assert.equal(message.generatedImagePath, '');
        assert.equal(message.generatedAt, 0);
        const first = await repo.replaceGeneratedMessageImage('scope-image', conversation.conversationId, message.messageId, {
            path: 'user/images/yuzi-phone-generated/first.png', generatedAt: 1_787_558_400_000,
        });
        assert.equal(first.previousImagePath, '');
        assert.equal(first.message.content, '站在窗边自拍');
        assert.equal(first.message.generatedImagePath, 'user/images/yuzi-phone-generated/first.png');
        assert.equal(first.message.generatedAt, 1_787_558_400_000);
        const second = await repo.replaceGeneratedMessageImage('scope-image', conversation.conversationId, message.messageId, {
            path: 'user/images/yuzi-phone-generated/second.png', generatedAt: 1_787_558_400_001,
        });
        assert.equal(second.previousImagePath, 'user/images/yuzi-phone-generated/first.png');
        assert.equal(second.message.generatedImagePath, 'user/images/yuzi-phone-generated/second.png');
    }

    // 2) Only releases images when the last reference is deleted or replaced
    for (const mode of ['delete', 'replace']) {
        const repo = await createRepository();
        const a = await repo.createPrivateConversation(`scope-${mode}-a`, { name: '星野铃' });
        const b = await repo.createPrivateConversation(`scope-${mode}-b`, { name: '木下' });
        const [mA] = await repo.appendMessages(`scope-${mode}-a`, a.conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'image', content: '第一张图' }]);
        const [mB] = await repo.appendMessages(`scope-${mode}-b`, b.conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'image', content: '第二张图' }]);
        const sharedPath = `user/images/yuzi-phone-generated/shared-${mode}.png`;
        await repo.replaceGeneratedMessageImage(`scope-${mode}-a`, a.conversation.conversationId, mA.messageId, { path: sharedPath, generatedAt: 1 });
        await repo.replaceGeneratedMessageImage(`scope-${mode}-b`, b.conversation.conversationId, mB.messageId, { path: sharedPath, generatedAt: 2 });

        if (mode === 'delete') {
            assert.deepEqual((await repo.deleteMessages(`scope-${mode}-a`, a.conversation.conversationId, [mA.messageId])).releasedGeneratedImagePaths, []);
            assert.deepEqual((await repo.deleteConversation(`scope-${mode}-b`, b.conversation.conversationId)).releasedGeneratedImagePaths, [sharedPath]);
        } else {
            const repA = await repo.replaceGeneratedMessageImage(`scope-${mode}-a`, a.conversation.conversationId, mA.messageId, { path: 'user/images/yuzi-phone-generated/replacement-a.png', generatedAt: 3 });
            assert.equal(repA.previousImagePath, sharedPath);
            assert.deepEqual(repA.releasedGeneratedImagePaths, []);
            const repB = await repo.replaceGeneratedMessageImage(`scope-${mode}-b`, b.conversation.conversationId, mB.messageId, { path: 'user/images/yuzi-phone-generated/replacement-b.png', generatedAt: 4 });
            assert.equal(repB.previousImagePath, sharedPath);
            assert.deepEqual(repB.releasedGeneratedImagePaths, [sharedPath]);
        }
    }
}

async function testRuntimeErrorCompensationScopeGuardAndDeletion() {
    // 1) Deletes newly generated file when target message disappears before commit
    {
        let conversationId = '', messageId = '';
        const generatedPath = 'user/images/yuzi-phone-generated/compensated.png';
        const f = await createImageRuntimeFixture({
            async generateAndStore({ repository, currentScope }) {
                await repository.deleteMessages(currentScope.value.scopeId, conversationId, [messageId]);
                return { ok: true, status: 'stored', path: generatedPath, generatedAt: 1_787_558_400_001 };
            },
        });
        try {
            const created = await f.repository.createPrivateConversation(f.scopeId, { name: '星野铃' });
            conversationId = created.conversation.conversationId;
            const [message] = await f.repository.appendMessages(f.scopeId, conversationId, [{ senderId: created.person.personId, senderType: 'person', type: 'image', content: '更新前被删除的图片消息' }]);
            messageId = message.messageId;
            await assert.rejects(f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId, messageId }), (e) => e?.code === 'message_not_found');
            assert.deepEqual(f.deletedPaths, [generatedPath]);
            assert.deepEqual(await f.repository.listMessages(f.scopeId, conversationId), []);
        } finally { f.runtime.destroy(); }
    }

    // 2) Rejects non-image messages before calling service
    {
        const f = await createImageRuntimeFixture();
        try {
            const created = await f.repository.createPrivateConversation(f.scopeId, { name: '星野铃' });
            const [message] = await f.repository.appendMessages(f.scopeId, created.conversation.conversationId, [{ senderId: created.person.personId, senderType: 'person', type: 'text', content: '这不是图片消息' }]);
            await assert.rejects(f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId: created.conversation.conversationId, messageId: message.messageId }), (e) => e?.code === 'message_type_invalid');
            assert.deepEqual(f.generationInputs, []);
            assert.deepEqual(f.deletedPaths, []);
        } finally { f.runtime.destroy(); }
    }

    // 3) Cleans up generated file when scope changes mid-request
    {
        const generatedPath = 'user/images/yuzi-phone-generated/stale-scope.png';
        const f = await createImageRuntimeFixture({
            async generateAndStore({ currentScope, runtime }) {
                currentScope.value = { scopeId: 'st:character:bob:other-chat', chatId: 'other-chat', chatFile: 'other-chat', hostType: 'character', hostId: 'bob' };
                await runtime.handleChatChanged();
                return { ok: true, status: 'stored', path: generatedPath, generatedAt: 1_787_558_400_002 };
            },
        });
        try {
            const created = await f.repository.createPrivateConversation(f.scopeId, { name: '星野铃' });
            const [message] = await f.repository.appendMessages(f.scopeId, created.conversation.conversationId, [{ senderId: created.person.personId, senderType: 'person', type: 'image', content: '切换聊天时仍在生成' }]);
            await assert.rejects(f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId: created.conversation.conversationId, messageId: message.messageId }), (e) => e?.code === 'scope_inactive');
            assert.deepEqual(f.deletedPaths, [generatedPath]);
            const [stored] = await f.repository.listMessages(f.scopeId, created.conversation.conversationId);
            assert.equal(stored.generatedImagePath, '');
            assert.equal(stored.generatedAt, 0);
        } finally { f.runtime.destroy(); }
    }

    // 4) Deletes released files on message & conversation deletion
    {
        const f = await createImageRuntimeFixture();
        try {
            const c1 = await f.repository.createPrivateConversation(f.scopeId, { name: '星野铃' });
            const c2 = await f.repository.createPrivateConversation(f.scopeId, { name: '木下' });
            const [m1] = await f.repository.appendMessages(f.scopeId, c1.conversation.conversationId, [{ senderId: c1.person.personId, senderType: 'person', type: 'image', content: '删除单条消息时释放' }]);
            const [m2] = await f.repository.appendMessages(f.scopeId, c2.conversation.conversationId, [{ senderId: c2.person.personId, senderType: 'person', type: 'image', content: '删除会话时释放' }]);
            const p1 = 'user/images/yuzi-phone-generated/delete-message.png';
            const p2 = 'user/images/yuzi-phone-generated/delete-conversation.png';
            await f.repository.replaceGeneratedMessageImage(f.scopeId, c1.conversation.conversationId, m1.messageId, { path: p1, generatedAt: 1 });
            await f.repository.replaceGeneratedMessageImage(f.scopeId, c2.conversation.conversationId, m2.messageId, { path: p2, generatedAt: 2 });
            await f.runtime.deleteMessages({ scopeId: f.scopeId, conversationId: c1.conversation.conversationId, messageIds: [m1.messageId] });
            assert.deepEqual(f.deletedPaths, [p1]);
            assert.equal((await f.runtime.deleteConversation({ scopeId: f.scopeId, conversationId: c2.conversation.conversationId })).deleted, true);
            assert.deepEqual(f.deletedPaths, [p1, p2]);
        } finally { f.runtime.destroy(); }
    }

    // 5) Keeps replaced old file while another scope still references it
    {
        const replacementPath = 'user/images/yuzi-phone-generated/runtime-replacement.png';
        const f = await createImageRuntimeFixture({
            async generateAndStore() { return { ok: true, status: 'stored', path: replacementPath, generatedAt: 1_787_558_400_003 }; },
        });
        try {
            const active = await f.repository.createPrivateConversation(f.scopeId, { name: '星野铃' });
            const [mActive] = await f.repository.appendMessages(f.scopeId, active.conversation.conversationId, [{ senderId: active.person.personId, senderType: 'person', type: 'image', content: '重新生成共享旧图' }]);
            const otherScopeId = 'st:character:bob:shared-image-contract';
            const other = await f.repository.createPrivateConversation(otherScopeId, { name: '木下' });
            const [mOther] = await f.repository.appendMessages(otherScopeId, other.conversation.conversationId, [{ senderId: other.person.personId, senderType: 'person', type: 'image', content: '仍然引用共享旧图' }]);
            const sharedPath = 'user/images/yuzi-phone-generated/runtime-shared-old.png';
            await f.repository.replaceGeneratedMessageImage(f.scopeId, active.conversation.conversationId, mActive.messageId, { path: sharedPath, generatedAt: 1 });
            await f.repository.replaceGeneratedMessageImage(otherScopeId, other.conversation.conversationId, mOther.messageId, { path: sharedPath, generatedAt: 2 });
            const generated = await f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId: active.conversation.conversationId, messageId: mActive.messageId });
            assert.equal(generated.previousImagePath, sharedPath);
            assert.equal(generated.message.generatedImagePath, replacementPath);
            assert.deepEqual(f.deletedPaths, []);
            assert.equal((await f.repository.listMessages(otherScopeId, other.conversation.conversationId))[0].generatedImagePath, sharedPath);
        } finally { f.runtime.destroy(); }
    }
}

async function testRuntimeGenerationTranslationOrchestratorAndFacade() {
    // 1) AI + self generation, replacement cleanup & notifications
    {
        const promptInputs = [];
        const generatedPaths = ['user/images/yuzi-phone-generated/ai-first.png', 'user/images/yuzi-phone-generated/self.png', 'user/images/yuzi-phone-generated/ai-second.png'];
        let idx = 0;
        const f = await createImageRuntimeFixture({
            scopeId: 'st:character:alice:image-runtime',
            composeCharacterImagePrompt(input) {
                promptInputs.push(input);
                return { prompt: `${input.explicitNames.join('，')}，已整理，${input.description}` };
            },
            async generateAndStore() {
                const path = generatedPaths[idx++];
                return { ok: true, status: 'stored', path, generatedAt: 1_787_558_400_000 + idx };
            },
        });
        try {
            const { conversation, person } = await f.repository.createPrivateConversation(f.scopeId, { name: '星野铃' });
            const [aiMsg, selfMsg] = await f.repository.appendMessages(f.scopeId, conversation.conversationId, [
                { senderId: person.personId, senderType: 'person', type: 'image', content: '我和木下坐在咖啡店' },
                { senderId: '__self__', senderType: 'self', type: 'image', content: '站在海边' },
            ]);
            const notifications = [];
            const unsubscribe = f.runtime.subscribe((event) => notifications.push(event));
            const first = await f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId: conversation.conversationId, messageId: aiMsg.messageId });
            const self = await f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId: conversation.conversationId, messageId: selfMsg.messageId });
            const second = await f.runtime.generateMessageImage({ scopeId: f.scopeId, conversationId: conversation.conversationId, messageId: aiMsg.messageId });
            unsubscribe();

            assert.deepEqual(promptInputs.map((i) => i.explicitNames), [['星野铃'], ['主角 Persona'], ['星野铃']]);
            assert.deepEqual(promptInputs.map((i) => ({ description: i.description, scanDescription: i.scanDescription })), [
                { description: '我和木下坐在咖啡店', scanDescription: true },
                { description: '站在海边', scanDescription: true },
                { description: '我和木下坐在咖啡店', scanDescription: true },
            ]);
            assert.deepEqual(f.generationInputs.map((i) => ({ prompt: i.prompt, width: i.width, height: i.height })), [
                { prompt: '星野铃，已整理，我和木下坐在咖啡店', width: null, height: null },
                { prompt: '主角 Persona，已整理，站在海边', width: null, height: null },
                { prompt: '星野铃，已整理，我和木下坐在咖啡店', width: null, height: null },
            ]);
            assert.equal(first.message.generatedImagePath, generatedPaths[0]);
            assert.equal(self.message.generatedImagePath, generatedPaths[1]);
            assert.equal(second.previousImagePath, generatedPaths[0]);
            assert.equal(second.message.generatedImagePath, generatedPaths[2]);
            assert.deepEqual(f.deletedPaths, [generatedPaths[0]]);
            assert.deepEqual(notifications, [first, self, second].map(() => ({
                status: 'changed', scopeId: f.scopeId, reason: 'message-image-generated', conversationId: conversation.conversationId,
            })));
            const stored = await f.repository.listMessages(f.scopeId, conversation.conversationId);
            assert.equal(stored.find((m) => m.messageId === aiMsg.messageId).generatedImagePath, generatedPaths[2]);
            assert.equal(stored.find((m) => m.messageId === selfMsg.messageId).generatedImagePath, generatedPaths[1]);
        } finally { f.runtime.destroy(); }
    }

    // 2) Prompt translation enabled / disabled & shared orchestrator delegation
    {
        const translationCalls = [];
        const f1 = await createImageRuntimeFixture({
            getImageGenerationConfig: () => ({
                enabled: true, timeoutMs: 90_000, roleMappings: [],
                promptTranslationEnabled: true, promptTranslationApiPresetId: 'translator-api',
                promptTranslationPresetId: 'image-preset', promptTranslationExtractTag: 'content', promptTranslationExcludeTags: ['analysis'],
            }),
            promptTranslationService: {
                async translate(input) {
                    translationCalls.push(input);
                    return { ok: true, status: 'translated', content: '<content>1girl, silver hair\n<analysis>internal</analysis></content>' };
                },
            },
        });
        try {
            const c = await f1.repository.createPrivateConversation(f1.scopeId, { name: '星野铃' });
            const [m] = await f1.repository.appendMessages(f1.scopeId, c.conversation.conversationId, [{ senderId: c.person.personId, senderType: 'person', type: 'image', content: '站在窗边' }]);
            await f1.runtime.generateMessageImage({ scopeId: f1.scopeId, conversationId: c.conversation.conversationId, messageId: m.messageId });
            assert.equal(translationCalls.length, 1);
            assert.equal(translationCalls[0].prompt, '星野铃，站在窗边');
            assert.equal(translationCalls[0].apiPresetId, 'translator-api');
            assert.deepEqual(translationCalls[0].messages, []);
            assert.equal(Object.prototype.hasOwnProperty.call(translationCalls[0], 'imageGenerationPresetId'), false);
            assert.equal(f1.generationInputs.length, 1);
            assert.equal(f1.generationInputs[0].prompt, '1girl, silver hair');
        } finally { f1.runtime.destroy(); }

        let skippedCalls = 0;
        const f2 = await createImageRuntimeFixture({
            getImageGenerationConfig: () => ({ enabled: true, timeoutMs: 90_000, roleMappings: [], promptTranslationEnabled: false, promptTranslationApiPresetId: 'translator-api', promptTranslationPresetId: 'image-preset' }),
            promptTranslationService: { async translate() { skippedCalls += 1; return { ok: true, status: 'translated', content: '不应被使用' }; } },
        });
        try {
            const c = await f2.repository.createPrivateConversation(f2.scopeId, { name: '星野铃' });
            const [m] = await f2.repository.appendMessages(f2.scopeId, c.conversation.conversationId, [{ senderId: c.person.personId, senderType: 'person', type: 'image', content: '站在窗边' }]);
            await f2.runtime.generateMessageImage({ scopeId: f2.scopeId, conversationId: c.conversation.conversationId, messageId: m.messageId });
            assert.equal(skippedCalls, 0);
            assert.equal(f2.generationInputs[0].prompt, '星野铃，站在窗边');
        } finally { f2.runtime.destroy(); }

        const orchCalls = [];
        const f3 = await createImageRuntimeFixture({
            getImageGenerationConfig: () => ({
                enabled: true, timeoutMs: 90_000, roleMappings: [],
                promptTranslationEnabled: true, promptTranslationApiPresetId: 'translator-api',
                promptTranslationPresetId: 'image-preset', promptTranslationExtractTag: 'content', promptTranslationExcludeTags: ['analysis'],
            }),
            imageGenerationOrchestrator: {
                async generate(input) {
                    orchCalls.push(input);
                    return { ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/orchestrated.png', generatedAt: 1_787_558_400_123 };
                },
            },
        });
        try {
            const c = await f3.repository.createPrivateConversation(f3.scopeId, { name: '星野铃' });
            const [m] = await f3.repository.appendMessages(f3.scopeId, c.conversation.conversationId, [{ senderId: c.person.personId, senderType: 'person', type: 'image', content: '站在窗边' }]);
            const result = await f3.runtime.generateMessageImage({ scopeId: f3.scopeId, conversationId: c.conversation.conversationId, messageId: m.messageId });
            assert.equal(orchCalls.length, 1, 'QQ 必须委托共享生图编排，而不是复制翻译和生成流程');
            assert.equal(orchCalls[0].naturalPrompt, '星野铃，站在窗边');
            assert.equal(orchCalls[0].timeoutMs, 90_000);
            assert.deepEqual(orchCalls[0].translation, { apiPresetId: 'translator-api', imageGenerationPresetId: 'image-preset' });
            assert.equal(orchCalls[0].folder, 'yuzi-phone-generated');
            assert.match(orchCalls[0].filename, /^qq-/);
            assert.equal(f3.generationInputs.length, 0, '注入编排器时 QQ 不得绕过它直接请求生图服务');
            assert.equal(result.message.generatedImagePath, 'user/images/yuzi-phone-generated/orchestrated.png');
        } finally { f3.runtime.destroy(); }
    }

    // 3) Facade exposes generated image intent cleanly
    {
        const { createQQV2Facade } = await importModule('modules/qq-v2/application/facade.js');
        const calls = [];
        const facade = createQQV2Facade({
            runtime: {
                async getSnapshot() { return { phase: 'ready', context: { scopeId: 'scope-facade-image', user: { name: '主角 Persona', avatar: '' }, storyTime: '2042-05-20 09:30' } }; },
                async getConversation({ scopeId, conversationId }) {
                    calls.push(['getConversation', { scopeId, conversationId }]);
                    return { conversationId, kind: 'private', status: 'active', person: { personId: 'person-1', formalName: '星野铃' } };
                },
                async generateMessageImage(input) {
                    calls.push(['generateMessageImage', input]);
                    return {
                        message: { messageId: input.messageId, conversationId: input.conversationId, senderId: 'person-1', senderType: 'person', type: 'image', content: '站在窗边自拍', generatedImagePath: 'user/images/yuzi-phone-generated/facade.png', generatedAt: 1_787_558_400_000 },
                        previousImagePath: 'user/images/yuzi-phone-generated/old.png',
                    };
                },
            },
        });
        const result = await facade.intent.generateMessageImage({ conversationId: 'conversation-1', messageId: 'message-1' });
        assert.deepEqual(calls, [
            ['getConversation', { scopeId: 'scope-facade-image', conversationId: 'conversation-1' }],
            ['generateMessageImage', { scopeId: 'scope-facade-image', conversationId: 'conversation-1', messageId: 'message-1' }],
        ]);
        assert.equal(result.ok, true);
        assert.equal(result.status, 'accepted');
        assert.equal(result.result.previousImagePath, 'user/images/yuzi-phone-generated/old.png');
        assert.equal(result.result.message.content, '站在窗边自拍');
        assert.equal(result.result.message.generatedImagePath, 'user/images/yuzi-phone-generated/facade.png');
        assert.equal(result.result.message.generatedAt, 1_787_558_400_000);
        assert.equal(Object.isFrozen(result.result.message), true);
    }
}

async function testUiControllerPathSafetyAndLayoutContract() {
    const { __test__ } = await importModule('modules/qq-v2/ui/app.js');
    const makeMessage = (messageId, generatedImagePath = '') => Object.freeze({
        messageId, conversationId: 'conversation-1', sequence: Number(messageId.replace(/\D+/gu, '')) || 0,
        senderId: 'person-1', senderType: 'contact', type: 'image', content: `图片 ${messageId}`, generatedImagePath,
    });
    const makeHistoryPage = () => Object.freeze({
        items: Object.freeze(Array.from({ length: 75 }, (_, i) => makeMessage(`message-${i + 1}`))),
        hasMore: true, nextBeforeSequence: 1,
    });
    const flushAsyncWork = async () => { await Promise.resolve(); await Promise.resolve(); };

    // 1) Concurrent reverse completion preserves prepended history page
    {
        const pages = new Map([['conversation-1', makeHistoryPage()]]);
        const requests = new Map();
        const renderCalls = [], failures = [];
        let reloadCount = 0;
        const controller = __test__.createImageGenerationTaskController({
            request: ({ messageId }) => { const gate = deferred(); requests.set(messageId, gate); return gate.promise; },
            readPage: (id) => pages.get(id),
            writePage: (id, page) => pages.set(id, page),
            render: async (options = {}) => {
                renderCalls.push(options);
                if (options.refreshMessages !== false) {
                    reloadCount += 1;
                    pages.set('conversation-1', Object.freeze({ items: Object.freeze(pages.get('conversation-1').items.slice(-50)), hasMore: true, nextBeforeSequence: 26 }));
                }
            },
            notifyFailure: () => failures.push('failed'),
            isConversationVisible: () => true,
        });
        const first = controller.generate({ conversationId: 'conversation-1', messageId: 'message-5' });
        const second = controller.generate({ conversationId: 'conversation-1', messageId: 'message-70' });
        await flushAsyncWork();
        assert.equal(controller.isLoading('message-5'), true);
        assert.equal(controller.isLoading('message-70'), true);
        requests.get('message-70').resolve({ ok: true, result: { message: makeMessage('message-70', 'user/images/yuzi-phone-generated/message-70.png') } });
        await second;
        assert.equal(controller.isLoading('message-5'), true);
        assert.equal(controller.isLoading('message-70'), false);
        assert.equal(pages.get('conversation-1').items.find((m) => m.messageId === 'message-70').generatedImagePath, 'user/images/yuzi-phone-generated/message-70.png');
        requests.get('message-5').resolve({ ok: true, result: { message: makeMessage('message-5', 'user/images/yuzi-phone-generated/message-5.png') } });
        await first;
        const finalPage = pages.get('conversation-1');
        assert.equal(controller.isLoading('message-5'), false);
        assert.equal(finalPage.items.length, 75);
        assert.equal(finalPage.hasMore, true);
        assert.equal(finalPage.nextBeforeSequence, 1);
        assert.equal(finalPage.items.find((m) => m.messageId === 'message-5').generatedImagePath, 'user/images/yuzi-phone-generated/message-5.png');
        assert.equal(reloadCount, 0);
        assert.ok(renderCalls.length >= 4 && renderCalls.every((o) => o.refreshMessages === false));
        assert.deepEqual(failures, []);
    }

    // 2) Failure recovery
    {
        const page = makeHistoryPage();
        const gate = deferred();
        const failures = [], renderCalls = [];
        const controller = __test__.createImageGenerationTaskController({
            request: () => gate.promise,
            readPage: () => page,
            writePage: () => { throw new Error('a failed generation must not replace the message'); },
            render: async (options) => renderCalls.push(options),
            notifyFailure: () => failures.push('图片生成失败'),
            isConversationVisible: () => true,
        });
        const pending = controller.generate({ conversationId: 'conversation-1', messageId: 'message-8' });
        await flushAsyncWork();
        assert.equal(controller.isLoading('message-8'), true);
        gate.resolve({ ok: false, status: 'timeout' });
        assert.equal((await pending).ok, false);
        assert.equal(controller.isLoading('message-8'), false);
        assert.deepEqual(failures, ['图片生成失败']);
        assert.equal(renderCalls.length, 2);
        assert.ok(renderCalls.every((o) => o.refreshMessages === false));
    }

    // 3) Path safety normalization
    const normalize = __test__.normalizeGeneratedImagePath;
    assert.equal(normalize('user/images/yuzi-phone-generated/qq-message-1.png'), 'user/images/yuzi-phone-generated/qq-message-1.png');
    assert.equal(normalize(' user/images/角色/图片.webp '), 'user/images/角色/图片.webp');
    for (const unsafePath of [
        'https://attacker.example/tracker.png', 'http://attacker.example/tracker.png', '//attacker.example/tracker.png',
        '/user/images/yuzi-phone-generated/image.png', 'data:image/png;base64,AAAA', 'javascript:alert(1)',
        'user/images/../secrets.png', 'user\\images\\yuzi-phone-generated\\image.png',
        'user/images/yuzi-phone-generated/image.png?token=secret', 'user/images/yuzi-phone-generated/image.svg',
        'user/images/yuzi-phone-generated/%2e%2e%2fsecret.png',
    ]) {
        assert.equal(normalize(unsafePath), '', `unsafe generated image path must be rejected: ${unsafePath}`);
    }

    // 4) UI source & CSS contract
    const sourceSlice = (source, startMarker, endMarker) => {
        const start = source.indexOf(startMarker);
        assert.notEqual(start, -1, `missing source marker: ${startMarker}`);
        const end = source.indexOf(endMarker, start + startMarker.length);
        return source.slice(start, end < 0 ? source.length : end);
    };
    const cssRuleHas = (source, selector, declaration) => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*${declaration}`, 's').test(source);

    const app = readSource('modules/qq-v2/ui/app.js');
    const appEvents = readSource('modules/qq-v2/ui/app-events.js');
    const css = readSource('styles/phone-base/12-qq-app.css');
    const stream = readSource('modules/qq-v2/ui/message-stream.js');
    const sharedViewer = readSource('modules/ui-runtime/media-viewer-content.js');
    const mediaViewer = sourceSlice(stream, 'const openMessageMediaViewer =', 'const messageNode =');
    const messageNode = sourceSlice(stream, 'const messageNode =', 'const renderMessageStream =');
    const clickHandler = sourceSlice(appEvents, 'const handleClick = async', 'const handleSubmit =');

    assert.match(messageNode, /message\.type === 'image'/);
    assert.match(messageNode, /message\.type === 'video'[\s\S]*yuzi-qq-narrative-card is-video/);
    assert.match(messageNode, /message\.type === 'video'[\s\S]*data-qq-view-media/);
    assert.match(messageNode, /normalizeGeneratedImagePath\(message\.generatedImagePath\)/);
    assert.match(messageNode, /yuzi-qq-generated-image-description[\s\S]*descriptionText/);
    assert.match(messageNode, /isImageGenerationEnabled\(\)[\s\S]*!isMessageSelectionMode\(conversationId\)/);
    assert.match(messageNode, /data-qq-generate-image/);
    assert.match(messageNode, /yuzi-qq-image-regenerate-button/);
    assert.match(messageNode, /yuzi-qq-generated-image-viewer-button/);
    assert.match(messageNode, /data-qq-view-media/);
    assert.match(messageNode, /const descriptionText =/);
    assert.match(messageNode, /body\.append\(media\);/);
    assert.doesNotMatch(messageNode, /body\.append\(media,\s*description\)/u);
    assert.match(messageNode, /yuzi-qq-generated-image-placeholder[\s\S]*yuzi-qq-generated-image-description[\s\S]*descriptionText/u);

    assert.match(mediaViewer, /const openMessageMediaViewer =[\s\S]*showDialog\(/u);
    assert.match(mediaViewer, /createMediaViewerContent\(/u);
    assert.match(sharedViewer, /is-description-only/u);
    assert.match(sharedViewer, /if\(imagePath\)[\s\S]*viewer\.append\(visual\)/u);
    assert.match(sharedViewer, /copy\.textContent/u);
    assert.match(clickHandler, /target\.dataset\.qqViewMedia/u);
    assert.match(clickHandler, /openMessageMediaViewer\(/u);
    assert.match(clickHandler, /imageGenerationController\.generate\(\{/);
    assert.match(clickHandler, /event\.preventDefault\(\)\s*;\s*event\.stopPropagation\(\)/);

    for (const [selector, declaration] of [
        ['.yuzi-qq-generated-image-card', 'position:\\s*relative'],
        ['.yuzi-qq-generated-image', 'object-fit:\\s*contain'],
        ['.yuzi-qq-generated-image-card.has-image', 'padding:\\s*0'],
        ['.yuzi-qq-generated-image-card.has-image', 'background:\\s*transparent'],
        ['.yuzi-qq-generated-image-viewer-button.has-image', 'cursor:\\s*zoom-in'],
        ['.yuzi-qq-image-viewer-image', 'object-fit:\\s*contain'],
        ['.yuzi-qq-image-viewer-description', 'white-space:\\s*pre-wrap'],
        ['.yuzi-qq-image-view-dialog', 'inline-size:\\s*100%'],
        ['.yuzi-qq-image-view-dialog', 'block-size:\\s*100%'],
        ['.yuzi-qq-image-view-dialog', 'pointer-events:\\s*none'],
        ['.yuzi-qq-image-viewer', 'pointer-events:\\s*auto'],
        ['.yuzi-qq-image-viewer', 'block-size:\\s*min\\(var\\(--yuzi-qq-image-viewer-max-height\\),\\s*100%\\)'],
        ['.yuzi-qq-image-viewer-visual', 'block-size:\\s*100%'],
        ['.yuzi-qq-image-viewer.is-description-only', 'block-size:\\s*auto'],
        ['.yuzi-qq-image-viewer.is-description-only .yuzi-qq-image-viewer-description', 'overflow:\\s*visible'],
        ['.yuzi-qq-generated-image-placeholder .yuzi-qq-generated-image-description', 'text-align:\\s*center'],
        ['.yuzi-qq-image-generate-button', 'inline-size:\\s*var\\(--yuzi-qq-image-action-size\\)'],
        ['.yuzi-qq-image-generate-button', 'background:\\s*color-mix\\(in srgb, var\\(--yuzi-qq-elevated\\) 18%, transparent\\)'],
        ['.yuzi-qq-image-generate-button', 'backdrop-filter:\\s*blur'],
        ['.yuzi-qq-image-generate-button', 'border-radius:\\s*var\\(--yuzi-qq-radius-full\\)'],
    ]) {
        assert.ok(cssRuleHas(css, selector, declaration), `expected CSS rule ${selector} to match ${declaration}`);
    }
    assert.doesNotMatch(app + stream, /yuzi-qq-image-viewer-close/u);
    assert.doesNotMatch(css, /\.yuzi-qq-image-viewer-close\s*\{/u);
    assert.match(css, /\.yuzi-qq-image-generate-button\.is-loading::after[\s\S]*animation:/);
    assert.match(css, /\.yuzi-qq-image-regenerate-button/);
}

runSuite('qq-image-generation-contract', [
    ['repository replacement & ref-counted image release', testRepositoryReplacementAndRefCountedRelease],
    ['runtime compensation, scope guard & deletion cleanup', testRuntimeErrorCompensationScopeGuardAndDeletion],
    ['runtime generation, translation, orchestrator & facade', testRuntimeGenerationTranslationOrchestratorAndFacade],
    ['UI task controller, path safety & viewer layout contract', testUiControllerPathSafetyAndLayoutContract],
]);
