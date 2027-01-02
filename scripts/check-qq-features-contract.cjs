const { assert, importModule, readSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');

const image = (label) => new Blob([label], { type: 'image/png' });

async function createRepositoryHarness(options = {}) {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const stateStore = createMemoryQQV2StateStore();
    return { stateStore, repository: createQQV2Repository({ stateStore, ...options }) };
}

async function testAssistantContract() {
    const readXml = '<qq><read conversation="P1" /></qq>';
    const imageXml = '<qq><message conversation="P1" sender="N1" type="image">和林月合影</message></qq>';
    const replyXml = '<qq><message conversation="P1" sender="N1" type="text">一起聊聊呀。</message></qq>';
    const xmlNode = (tagName, attributes = {}, textContent = '', children = []) => ({
        nodeType: 1, tagName, textContent, children,
        childNodes: children.length ? children : textContent ? [{ nodeType: 3, textContent }] : [],
        attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
        getAttribute: (name) => attributes[name] ?? null,
        hasAttribute: (name) => Object.hasOwn(attributes, name),
    });

    await withGlobals({
        DOMParser: class {
            parseFromString(xml) {
                assert.ok([replyXml, imageXml, readXml].includes(xml));
                const root = xmlNode('qq', {}, '', [
                    xml === readXml
                        ? xmlNode('read', { conversation: 'P1' })
                        : xmlNode('message', { conversation: 'P1', sender: 'N1', type: xml === imageXml ? 'image' : 'text' }, xml === imageXml ? '和林月合影' : '一起聊聊呀。'),
                ]);
                return { documentElement: root, childNodes: [root], getElementsByTagName: () => [] };
            }
        },
    }, async () => {
        const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
        const { createWorldbookContextResolver } = await importModule('modules/worldbook-reading/context-resolver.js');
        const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
        const { composeCharacterImagePrompt } = await importModule('modules/image-generation/character-mapping.js');

        let scopeId = 'assistant-test-a';
        let backendReply = '';
        let sentPrompt = null;
        const generatedPrompts = [];
        const removedImages = [];
        let finishImage = null;
        let imageStarted = null;
        let delayImage = false;
        const rawData = { sheet_people: { name: '人物表', content: [['姓名', '外貌'], ['林月', '红发']] } };
        const mappings = [{ mappingId: 'people', sheetKey: 'sheet_people', nameColumn: { columnIndex: 0, headerSnapshot: '姓名' }, promptColumns: [{ columnIndex: 1, headerSnapshot: '外貌' }] }];

        const runtime = createQQV2ProductionRuntime({
            stateStore: createMemoryQQV2StateStore(),
            worldbookContextResolver: createWorldbookContextResolver({
                loadWorldbooks: async () => [{
                    name: '测试设定',
                    entries: [
                        { uid: 1, key: ['北白川玉子'], content: '世界书命中人物', preventRecursion: true },
                        { uid: 2, key: ['山谷'], content: '世界书命中新正文', preventRecursion: true },
                        { uid: 3, key: ['剧情'], content: '世界书命中陪聊', preventRecursion: true },
                        { uid: 4, key: ['旧钥匙'], content: '旧楼层不应命中', preventRecursion: true },
                    ],
                }],
                readSelection: async () => ({}),
            }),
            composeCharacterImagePrompt: (input) => composeCharacterImagePrompt({ ...input, rawData, mappings }),
            getImageGenerationConfig: () => ({ enabled: true, promptTranslationEnabled: false }),
            imageGenerationService: {
                generateAndStore: async (input) => {
                    generatedPrompts.push(input.prompt);
                    if (delayImage) { imageStarted(); await new Promise((resolve) => { finishImage = resolve; }); }
                    return { ok: true, path: `user/images/yuzi-phone-generated/assistant-${generatedPrompts.length}.png` };
                },
                deleteStoredImage: async ({ path }) => { removedImages.push(path); },
            },
            host: {
                readScope: () => ({ scopeId, hostType: 'character', hostId: 'test', chatId: scopeId, chatFile: scopeId }),
                readUserIdentity: () => ({ name: '读者' }),
                readStoryTime: () => '',
                readStoryMessages: () => [{ role: 'user', content: '旧钥匙' }, { role: 'user', content: '山谷' }, { role: 'assistant', content: '<content>落雨</content>' }],
            },
            backend: { generate: async ({ messages }) => { sentPrompt = messages; return { content: backendReply || replyXml }; }, loadModels: async () => [] },
            worldbookGateway: {
                getCurrentCharacterBookNames: async () => ({ primary: '', additional: [] }),
                loadBook: async () => ({ entries: {} }),
                saveBook: async () => { throw new Error('assistant must not write worldbooks'); },
            },
        });
        try {
            await runtime.initialize();
            const facade = runtime.getFacade();
            const presets = (await facade.query.sharedResources()).promptPresets;
            const companion = presets.find((item) => item.name === '陪聊');
            assert.ok(companion, '内置陪聊预设可通过既有管理入口读取');
            assert.equal(companion.messages[0].role, 'system');
            assert.equal(companion.messages.at(-2).role, 'system');
            assert.equal(companion.messages.at(-1).name, '玉子执行确认');
            assert.equal(companion.messages.at(-1).role, 'user');
            assert.ok(companion.messages.some((item) => item.content.includes('{{人物人设}}')));
            assert.equal((await facade.query.globalSettings()).settings.assistantReplyPresetId, companion.presetId);

            const chosen = await facade.intent.savePromptPreset({ preset: { name: '我的陪聊', messages: companion.messages } });
            assert.equal(chosen.ok, true);
            await facade.intent.updateGlobalSettings({ settings: { assistantReplyPresetId: chosen.promptPreset.presetId } });
            assert.equal((await facade.query.globalSettings()).settings.assistantReplyPresetId, chosen.promptPreset.presetId, '陪聊预设选择可以独立保存');

            const library = await facade.query.assistantCharacters();
            assert.equal(library.ok, true);
            assert.equal(library.characters[0].formalName, '北白川玉子');
            const opened = await facade.intent.openAssistant({ characterId: library.characters[0].characterId });
            assert.equal(opened.ok, true);
            const bg = await facade.intent.saveMedia({ media: { conversationId: opened.result.conversation.conversationId, kind: 'background', blob: image('background'), mimeType: 'image/png' } });
            assert.equal(bg.ok, true);
            assert.equal((await facade.intent.updatePrivateProfile({ conversationId: opened.result.conversation.conversationId, profile: { backgroundAssetId: bg.media.assetId } })).ok, true, '助手聊天背景继续复用私聊资料更新入口');
            assert.equal((await facade.intent.openAssistant({ characterId: library.characters[0].characterId })).result.conversation.conversationId, opened.result.conversation.conversationId);
            assert.equal((await facade.query.conversations()).conversations.length, 0, '助手不出现在普通消息页');
            assert.equal((await facade.query.assistantConversations()).conversations.length, 1);

            const characterId = library.characters[0].characterId;
            assert.equal((await facade.intent.saveAssistantCharacter({ characterId, patch: { persona: '我是会陪你吐槽的玉子。' } })).ok, true);
            const api = await facade.intent.saveApiPreset({ preset: { name: 'test', endpoint: 'https://example.test/v1', apiKey: 'test', model: 'test' } });
            await facade.intent.updateGlobalSettings({ settings: { activeApiPresetId: api.apiPreset.presetId } });

            const conversationId = opened.result.conversation.conversationId;
            assert.equal((await facade.intent.sendMessage({ conversationId, message: { type: 'text', content: '这段剧情怎么看？' } })).ok, true);
            for (let i = 0; i < 200; i += 1) {
                if ((await facade.query.messages({ conversationId })).page.items.some((item) => item.content === '一起聊聊呀。')) break;
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            const promptText = sentPrompt.map((item) => item.content).join('\n');
            for (const expected of ['世界书命中人物', '世界书命中新正文', '世界书命中陪聊']) assert.ok(promptText.includes(expected));
            assert.equal(promptText.includes('旧楼层不应命中'), false, '世界书激活沿用最近两条合格正文，而非整段正文上下文');
            assert.ok(sentPrompt?.some((item) => item.content.includes('我是会陪你吐槽的玉子。')), '请求使用保存的人设');
            assert.ok((await facade.query.messages({ conversationId })).page.items.some((item) => item.content === '一起聊聊呀。'), '实际请求通过私聊协议落库');
            assert.equal((await facade.intent.setConversationInjection({ conversationId, injection: { enabled: true } })).ok, false, '助手拒绝世界书写入入口');
            assert.equal((await facade.intent.openAssistant({ characterId: '__proto__' })).ok, false, '未知人物 ID 不能使用原型属性');

            backendReply = imageXml;
            await facade.intent.sendMessage({ conversationId, message: { type: 'text', content: '来张合影' } });
            let imageMessage;
            for (let i = 0; i < 200; i += 1) {
                imageMessage = (await facade.query.messages({ conversationId })).page.items.find((item) => item.type === 'image');
                if (imageMessage) break;
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            assert.ok(imageMessage, '陪聊可以发图片消息');
            const imageInput = { conversationId, messageId: imageMessage.messageId };
            assert.equal((await facade.intent.generateMessageImage(imageInput)).ok, true);
            assert.equal(generatedPrompts[0], '北白川玉子，林月，红发，和林月合影', '复用合影人物识别与表格映射');

            delayImage = true;
            const started = new Promise((resolve) => { imageStarted = resolve; });
            const pendingImage = facade.intent.generateMessageImage(imageInput);
            await started;
            assert.equal((await facade.intent.deleteConversation({ conversationId })).ok, true);
            finishImage();
            assert.equal((await pendingImage).ok, false, '删除之后的迟到生图不得重新挂回会话');
            assert.ok(removedImages.includes('user/images/yuzi-phone-generated/assistant-1.png'));
            assert.ok(removedImages.includes('user/images/yuzi-phone-generated/assistant-2.png'));
            assert.equal((await facade.query.assistantConversations()).conversations.length, 0);

            backendReply = readXml;
            const refusingId = (await facade.intent.openAssistant({ characterId })).result.conversation.conversationId;
            await facade.intent.sendMessage({ conversationId: refusingId, message: { type: 'text', content: '不要已读不回' } });
            let refused;
            for (let i = 0; i < 200; i += 1) {
                refused = (await facade.query.conversation({ conversationId: refusingId })).conversation.request;
                if (refused.phase === 'failed') break;
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            assert.equal(refused.phase, 'failed', '陪聊不允许沿用私聊已读不回动作');
            assert.equal((await facade.query.messages({ conversationId: refusingId })).page.items.length, 1);
            await facade.intent.deleteConversation({ conversationId: refusingId });

            backendReply = '';
            scopeId = 'assistant-test-b'; await runtime.handleChatChanged();
            assert.equal((await facade.query.assistantConversations()).conversations.length, 0);
            const second = await facade.intent.openAssistant({ characterId });
            assert.notEqual(second.result.conversation.conversationId, opened.result.conversation.conversationId);
            const shared = (await facade.query.assistantCharacters()).characters[0];
            assert.equal(shared.persona, '我是会陪你吐槽的玉子。');
            assert.ok(shared.defaultPersona.includes('年龄：16岁'));
            assert.equal((await facade.intent.deleteConversation({ conversationId: second.result.conversation.conversationId })).ok, true);
            assert.equal((await facade.query.assistantConversations()).conversations.length, 0);
            assert.equal((await facade.query.assistantCharacters()).characters[0].persona, '我是会陪你吐槽的玉子。');

            const custom = await facade.intent.openAssistant({ name: '自建陪聊' });
            const customId = custom.result.conversation.assistantCharacterId;
            scopeId = 'assistant-test-a'; await runtime.handleChatChanged();
            await facade.intent.openAssistant({ characterId: customId });
            assert.equal((await facade.intent.deleteAssistantCharacter({ characterId: customId })).ok, true);
            assert.equal((await facade.query.assistantCharacters()).characters.some((item) => item.characterId === customId), false);
            scopeId = 'assistant-test-b'; await runtime.handleChatChanged();
            assert.equal((await facade.query.assistantConversations()).conversations.length, 0);
            assert.equal((await facade.intent.deleteAssistantCharacter({ characterId })).ok, false);
        } finally {
            await runtime.destroy();
        }
    });
}

async function testContactPackContract() {
    const { createQQContactPackService, QQ_CONTACT_PACK_FORMAT } = await importModule('modules/qq-v2/resources/contact-pack.js');
    const { repository } = await createRepositoryHarness();
    const packs = createQQContactPackService({ repository });
    const sourceScopeId = 'scope-contact-pack-source';
    const targetScopeId = 'scope-contact-pack-target';

    const saveContactAsset = (conversationId, kind, text) => repository.saveScopeAsset(sourceScopeId, {
        conversationId, kind, mimeType: 'image/png', blob: image(text),
    });

    const created = await repository.createPrivateConversation(sourceScopeId, { name: '  林知夏  ' });
    const conversationId = created.conversation.conversationId;
    const [avatar, profileBackground, chatBackground] = await Promise.all([
        saveContactAsset(conversationId, 'avatar', 'avatar-image'),
        saveContactAsset(conversationId, 'profile-background', 'profile-background-image'),
        saveContactAsset(conversationId, 'background', 'chat-background-image'),
    ]);
    await repository.updatePrivateProfile(sourceScopeId, conversationId, {
        signature: '海风会记得', gender: '女', birthday: '2000-01-01',
        avatarAssetId: avatar.assetId, profileBackgroundAssetId: profileBackground.assetId, backgroundAssetId: chatBackground.assetId,
    });

    const pack = await packs.exportPack({ scopeId: sourceScopeId });
    assert.equal(pack.format, QQ_CONTACT_PACK_FORMAT);
    assert.equal(pack.contacts.length, 1);
    assert.deepEqual(
        { name: pack.contacts[0].name, signature: pack.contacts[0].signature, gender: pack.contacts[0].gender, birthday: pack.contacts[0].birthday },
        { name: '  林知夏  ', signature: '海风会记得', gender: '女', birthday: '2000-01-01' },
        'contact packs must only preserve the requested text profile fields',
    );
    for (const field of ['avatar', 'profileBackground', 'chatBackground']) {
        assert.equal(pack.contacts[0][field].mimeType, 'image/png');
        assert.match(pack.contacts[0][field].dataUrl, /^data:image\/png;base64,/u);
    }
    assert.deepEqual(packs.previewPack(JSON.stringify(pack)), { contacts: 1 });

    await repository.ensureScope(targetScopeId);
    assert.deepEqual(await packs.importPack({ scopeId: targetScopeId, source: JSON.stringify(pack) }), { contacts: 1 });
    let importedConversations = (await repository.listConversations(targetScopeId)).filter((c) => c.kind === 'private');
    assert.equal(importedConversations.length, 1);
    assert.equal(importedConversations[0].status, 'contact', 'imported contacts stay out of the Messages page');
    const importedPerson = await repository.getPerson(targetScopeId, importedConversations[0].personId);
    assert.deepEqual(
        { formalName: importedPerson.formalName, signature: importedPerson.signature, gender: importedPerson.gender, birthday: importedPerson.birthday },
        { formalName: '  林知夏  ', signature: '海风会记得', gender: '女', birthday: '2000-01-01' },
    );
    for (const [assetId, text] of [
        [importedPerson.avatarAssetId, 'avatar-image'],
        [importedPerson.profileBackgroundAssetId, 'profile-background-image'],
        [importedConversations[0].backgroundAssetId, 'chat-background-image'],
    ]) {
        assert.equal(await (await repository.getMediaAsset(targetScopeId, assetId)).blob.text(), text);
    }

    await packs.importPack({ scopeId: targetScopeId, source: JSON.stringify(pack) });
    importedConversations = (await repository.listConversations(targetScopeId)).filter((c) => c.kind === 'private');
    assert.equal(importedConversations.length, 2, 'repeated imports must create duplicate contacts');
    assert.notEqual(importedConversations[0].personId, importedConversations[1].personId);
    assert.notEqual(importedConversations[0].conversationId, importedConversations[1].conversationId);

    const removedContact = importedConversations[0];
    const removedPerson = await repository.getPerson(targetScopeId, removedContact.personId);
    const removedAssetIds = [removedPerson.avatarAssetId, removedPerson.profileBackgroundAssetId, removedContact.backgroundAssetId];
    const removal = await repository.removePrivateFriend(targetScopeId, removedContact.conversationId, { userName: '玩家', storyTime: '2042-05-01 10:00' });
    assert.equal(removal.removed, true, 'an unactivated imported contact must still be removable');
    assert.equal(await repository.getConversation(targetScopeId, removedContact.conversationId), null, 'removing an unactivated contact must remove its empty conversation instead of creating a readonly one');
    assert.equal(await repository.getPerson(targetScopeId, removedContact.personId), null);
    for (const assetId of removedAssetIds) {
        assert.equal(await repository.getMediaAsset(targetScopeId, assetId), null, 'removing an unactivated contact must release its imported images');
    }

    const targetConversation = importedConversations[1];
    await repository.activatePrivateContact(targetScopeId, targetConversation.conversationId, { userName: '玩家', storyTime: '2042-05-01 10:00' });
    const afterActivation = new Map((await repository.listConversations(targetScopeId)).map((c) => [c.conversationId, c]));
    assert.equal(afterActivation.get(targetConversation.conversationId).status, 'active');
    assert.equal(afterActivation.has(removedContact.conversationId), false, 'activating one duplicate contact must not restore a separately removed duplicate');

    const countBeforeInvalidImport = (await repository.listConversations(targetScopeId)).length;
    const invalidPack = structuredClone(pack);
    invalidPack.contacts[0].avatar.dataUrl = 'data:image/png;base64,***';
    await assert.rejects(() => packs.importPack({ scopeId: targetScopeId, source: JSON.stringify(invalidPack) }), /Base64/u);
    assert.equal((await repository.listConversations(targetScopeId)).length, countBeforeInvalidImport, 'an invalid contact pack must not persist a partial import');

    const uiSource = readSource('modules/qq-v2/ui/app.js');
    assert.match(uiSource, /data-qq-contact-pack-menu/u, 'contacts root must expose the import/export menu');
    assert.match(uiSource, /const preview = await facade\.query\.contactPackPreview\(\{ source \}\);/u, 'contact imports must validate the full pack before confirmation');
    assert.match(uiSource, /facade\.intent\.importContactPack\(\{ source \}\)/u, 'confirmed contact imports must use the facade intent');
    assert.match(uiSource, /shell\.showToast\?\.\(t\("文件错误"\), true\);/u, 'all contact-pack file errors must use the fixed toast copy');
    assert.match(uiSource, /if \(target\?\.status === 'contact'\) \{[\s\S]*?facade\.intent\.activatePrivateContact/u, 'opening a resolved contact snapshot must activate that exact conversation');
    const cssSource = readSource('styles/phone-base/12-qq-app.css');
    assert.match(cssSource, /\.yuzi-qq-image-library-pack-menu,\s*\.yuzi-qq-contact-pack-menu\s*\{/u, 'contact pack menu must reuse the positioned image-library menu surface');
    assert.match(cssSource, /\.yuzi-qq-image-library-pack-menu-item,\s*\.yuzi-qq-contact-pack-menu-item\s*\{/u, 'contact pack menu rows must reuse the image-library menu rows');
}

async function testFailureLogContract() {
    const { createQQFailureLog, QQ_FAILURE_LOG_LIMITS } = await importModule('modules/qq-v2/request/failure-log.js');
    const { createQQV2RequestService } = await importModule('modules/qq-v2/request/service.js');
    const { createQQV2ActionService } = await importModule('modules/qq-v2/protocol/action-service.js');
    const { createQQV2ProactiveService } = await importModule('modules/qq-v2/proactive/service.js');
    const { createSillyTavernQQV2Backend } = await importModule('modules/qq-v2/request/backend-proxy.js');
    const { buildFailureLogCard, formatFailureLog } = await importModule('modules/settings-app/pages/logs.js');

    const error = (code, message = code, name = 'Error') => Object.assign(new Error(message), { code, name });
    const log = createQQFailureLog();
    log.setScope('A');
    let notified = 0;
    const unsubscribe = log.subscribe(() => { notified += 1; });
    log.subscribe(() => { throw new Error('broken observer'); });
    const add = (details = {}, failure = error('protocol_invalid')) => {
        const attempt = log.begin({ scopeId: 'A', ...details });
        log.record(attempt, failure);
        return attempt;
    };
    const attempt = add({ response: '<script>alert(1)</script> api_key="hidden-secret"', apiKey: 'hidden-secret' });
    log.record(attempt, error('protocol_invalid'));
    assert.equal(log.getSnapshot().entries.length, 1, 'one entry per attempt');
    const entry = log.getSnapshot().entries[0];
    assert.ok(!entry.response.includes('hidden-secret'));
    assert.ok(buildFailureLogCard(entry).includes('&lt;script&gt;'));
    assert.ok(!buildFailureLogCard(entry).includes('<script>'));
    assert.ok(formatFailureLog(entry).includes('技术详情'));
    for (const response of ['', '短回复', '长'.repeat(1000)]) {
        const card = buildFailureLogCard({ ...entry, response });
        assert.equal((card.match(/<details\b/g) || []).length, 4, 'all four sections are collapsible');
        assert.ok(!/<details\b[^>]*\bopen\b/.test(card), 'all sections start collapsed');
        for (const title of ['本次 AI 原始返回', '这次是什么问题', '你可以怎么做', '技术详情']) {
            assert.ok(card.includes(`<span class="phone-ios-row-label">${title}</span>`));
        }
    }
    assert.ok(!JSON.stringify(entry).includes('哈吉米'));
    const pending = log.begin({ scopeId: 'A' });
    log.clear();
    log.record(pending, error('protocol_invalid'));
    assert.equal(log.getSnapshot().entries.length, 0, 'clear invalidates pending diagnostics');
    const old = log.begin({ scopeId: 'A' });
    log.setScope('B'); log.setScope('A');
    log.record(old, error('protocol_invalid'));
    assert.equal(log.getSnapshot().entries.length, 0, 'A -> B -> A cannot resurrect old requests');
    add({}, error('request_cancelled')); add({}, error('scope_inactive')); add({}, error('', '', 'AbortError'));
    assert.equal(log.getSnapshot().entries.length, 0, 'normal cancellations are not failures');
    log.clear();
    const completed = log.begin({ scopeId: 'A' }); completed.stage = 'completed';
    log.record(completed, error('projection_failed'));
    assert.equal(log.getSnapshot().entries.length, 0);
    for (let i = 0; i < 55; i += 1) add({ response: `response ${i}` });
    assert.equal(log.getSnapshot().entries.length, 50);
    assert.equal(log.getSnapshot().entries[0].response, 'response 54');
    assert.equal(log.getSnapshot().entries.at(-1).response, 'response 5');
    const revision = log.getSnapshot().revision;
    log.setScope('A'); assert.equal(log.getSnapshot().revision, revision, 'same scope retains logs');
    log.clear();
    for (let i = 0; i < 50; i += 1) add({ response: 'x'.repeat(50000) });
    assert.ok(log.getSnapshot().trimmed);
    assert.ok(log.getSnapshot().entries.length < 50);
    assert.ok(log.getSnapshot().entries[0].response.endsWith('[已截断]'));
    assert.ok(JSON.stringify(log.getSnapshot().entries).length < QQ_FAILURE_LOG_LIMITS.total + 100);
    unsubscribe();
    const n = notified; log.clear(); assert.equal(notified, n);
    assert.equal(createQQFailureLog().getSnapshot().entries.length, 0, 'new page runtime has no persisted log');

    const preset = { endpoint: 'https://example.com/v1', apiKey: 'private-api-key', model: 'test-model' };
    async function backendFailure(response) {
        const backend = createSillyTavernQQV2Backend({ fetchImpl: async () => response });
        try { await backend.generate({ preset, messages: [{ role: 'user', content: 'hello' }] }); }
        catch (failure) { return failure; }
        assert.fail('expected backend failure');
    }
    const empty = await backendFailure({ ok: true, json: async () => ({ choices: [{ message: { content: '' } }] }) });
    assert.equal(empty.failureKind, 'empty');
    const invalid = await backendFailure({ ok: false, status: 502, json() {}, text: async () => '<html>private-api-key gateway</html>' });
    assert.equal(invalid.status, 502);
    assert.ok(!invalid.responseText.includes(preset.apiKey));
    const malformed = await backendFailure({ ok: true, json: async () => ({ unexpected: 'payload' }) });
    assert.equal(malformed.failureKind, undefined, 'malformed API envelope is not an empty AI reply');
    const http = await backendFailure({ ok: false, status: 429, json: async () => ({ error: 'slow down' }) });
    assert.equal(http.status, 429); assert.equal(http.message, 'slow down');

    async function runScenario({ kind = 'private', proactive = false, failure = 'protocol', mutate = null } = {}) {
        const logs = createQQFailureLog(); logs.setScope('scope');
        const controller = new AbortController();
        const session = { scopeId: 'scope', signal: controller.signal, isCurrent: () => !controller.signal.aborted, isReady: () => !controller.signal.aborted };
        const conversation = { conversationId: 'c', personId: 'p', groupId: 'g', kind, status: 'active', lastHandledUserSequence: 0 };
        const settings = { activeApiPresetId: failure === 'config' ? '' : 'api', privateReplyPresetId: 'prompt', groupReplyPresetId: 'prompt', privateProactivePresetId: 'prompt', groupProactivePresetId: 'prompt', proactive: { enabled: true } };
        const repository = {
            getScope: async () => ({ settings }), ensureScope: async () => ({ settings }),
            getConversation: async () => conversation, listConversations: async () => [conversation],
            getPerson: async () => ({ personId: 'p', formalName: '测试人物' }),
            getGroup: async () => ({ name: '测试群', status: 'active', memberIds: ['p'] }),
            listMessages: async () => [{ messageId: 'm', sequence: 1, senderType: 'self', senderId: '__self__', type: 'text', content: 'hello' }],
            appendMessages: async () => [],
            applyAIActions: async () => {
                if (failure === 'save') throw error('quota_exceeded', 'storage full');
                if (failure === 'domain') throw error('person_not_found', '人物不存在', 'QQV2DomainError');
                return { applied: [{ type: 'read' }] };
            },
        };
        const parseResponse = () => {
            if (failure === 'protocol') throw error('protocol_invalid', 'QQ XML 格式无效');
            return [{ type: 'read', conversation: 'P1' }];
        };
        const actionService = createQQV2ActionService({
            repository, parseResponse,
            validateActions: () => { if (failure === 'validation') throw error('protocol_invalid', '会话引用不存在'); },
        });
        const backend = {
            generate: async () => {
                mutate?.({ logs, controller });
                if (failure === 'empty') throw empty;
                if (failure === 'http') throw http;
                if (failure === 'database') throw error('database_api_failed');
                return { content: '<bad>private-api-key</bad>', model: 'actual-model' };
            },
        };
        const deps = { repository, backend, apiPresetResolver: async () => preset, promptPresetResolver: async () => ({}), captureScopeSession: () => session };
        const requests = createQQV2RequestService({
            ...deps, failureLog: logs, parseResponse, validateActions: () => {},
            buildManualRequest: async () => [{ role: 'user', content: 'prompt not to log' }],
            commitManualActions: (input) => actionService.execute(input),
        });
        if (proactive) {
            const service = createQQV2ProactiveService({
                ...deps, requestService: requests, actionService,
                buildProactiveRequest: async () => [{ role: 'user', content: 'private context' }],
            });
            await service.enqueueProactiveCycle({ scopeId: 'scope', kind });
        } else {
            await requests.retry({ scopeId: 'scope', conversationId: 'c' });
        }
        await requests.waitForIdle();
        return logs.getSnapshot().entries;
    }

    for (const proactive of [false, true]) {
        for (const kind of ['private', 'group']) {
            for (const [failure, title] of Object.entries({ protocol: '格式错误', save: '回复保存失败', domain: '动作不合法', validation: '动作不合法', empty: '空回', config: '配置问题', http: 'API / 网络失败', database: '原因不明' })) {
                const entries = await runScenario({ proactive, kind, failure });
                assert.equal(entries.length, 1, `${kind} ${proactive} ${failure}`);
                assert.equal(entries[0].title, title, `${kind} ${proactive} ${failure}`);
                assert.ok(!JSON.stringify(entries).includes(preset.apiKey));
                assert.ok(!JSON.stringify(entries).includes('prompt not to log'));
                if (failure === 'protocol') {
                    assert.equal(entries[0].model, 'actual-model');
                    assert.ok(entries[0].response.includes('<bad>'));
                    assert.ok(entries[0].conversation.includes(kind === 'private' ? '测试人物' : '测试群'));
                }
            }
            assert.equal((await runScenario({ proactive, kind, failure: 'success' })).length, 0, 'read is success');
            assert.equal((await runScenario({ proactive, kind, mutate: ({ logs }) => logs.clear() })).length, 0);
            assert.equal((await runScenario({ proactive, kind, mutate: ({ logs }) => logs.setScope('other') })).length, 0);
            assert.equal((await runScenario({ proactive, kind, mutate: ({ controller }) => controller.abort() })).length, 0);
        }
    }
}

async function testFigmaRefinementDomainContract() {
    // 1) Defaults, exact contact routing & worldbook keyword preservation
    {
        const { repository } = await createRepositoryHarness();
        const scope = await repository.ensureScope('scope-a');
        assert.equal(scope.settings.hostContextTurns, 3, 'new QQ scopes default to three host-context turns');
        assert.equal(scope.settings.conversationHistoryLimit, 100, 'new QQ scopes default to one hundred private-history turns');

        const first = await repository.createPrivateConversation('scope-a', { name: 'Alice' });
        const duplicate = await repository.createPrivateConversation('scope-a', { name: 'Alice' });
        const caseVariant = await repository.createPrivateConversation('scope-a', { name: 'alice' });
        const whitespaceVariant = await repository.createPrivateConversation('scope-a', { name: 'Alice ' });
        assert.equal(duplicate.created, false, 'only an exact existing name routes to that person');
        assert.equal(caseVariant.created, true, 'case variants are not normalized into an existing contact');
        assert.equal(whitespaceVariant.created, true, 'whitespace variants are not normalized into an existing contact');
        assert.notEqual(first.person.personId, caseVariant.person.personId);

        await repository.updateWorldbookSettings('scope-a', { enabled: false, keywords: ['keep'] });
        assert.deepEqual((await repository.getWorldbookSettings('scope-a')).keywords, ['keep'], 'blue/off worldbook settings preserve hidden keywords for a later green light');
    }

    // 2) Shared libraries across scopes, profile updates & fallback on deletion
    {
        const { repository } = await createRepositoryHarness({ random: () => 0 });
        await repository.ensureScope('scope-a');
        await repository.ensureScope('scope-b');
        const avatar = await repository.saveImageLibraryAsset('scope-a', { library: 'avatar', blob: image('avatar') });
        const chatBackground = await repository.saveImageLibraryAsset('scope-a', { library: 'chat-background', blob: image('chat') });
        const profileBackground = await repository.saveImageLibraryAsset('scope-a', { library: 'profile-background', blob: image('profile') });
        const created = await repository.createPrivateConversation('scope-a', { name: '???' });
        const createdInOtherScope = await repository.createPrivateConversation('scope-b', { name: 'Alice' });

        assert.equal(created.person.avatarAssetId, avatar.assetId, 'new contacts independently receive an avatar from the avatar library');
        assert.equal(created.person.profileBackgroundAssetId, profileBackground.assetId, 'new contacts independently receive a profile background');
        assert.equal(created.conversation.backgroundAssetId, chatBackground.assetId, 'new contacts independently receive a chat background');
        assert.equal(createdInOtherScope.person.avatarAssetId, avatar.assetId, 'image-library avatars are shared across host chats');
        assert.equal(createdInOtherScope.person.profileBackgroundAssetId, profileBackground.assetId, 'profile-background resources are shared across host chats');
        assert.equal(createdInOtherScope.conversation.backgroundAssetId, chatBackground.assetId, 'chat-background resources are shared across host chats');
        assert.deepEqual((await repository.listImageLibraryAssets('scope-b', 'avatar')).map((a) => a.assetId), [avatar.assetId], 'switching host chats keeps the same image library visible');
        assert.equal((await repository.getMediaAsset('scope-b', avatar.assetId))?.assetId, avatar.assetId, 'shared library media renders from another host chat');
        const localOnly = await repository.saveScopeAsset('scope-a', { kind: 'avatar', blob: image('local-only') });
        assert.equal(await repository.getMediaAsset('scope-b', localOnly.assetId), null, 'ordinary profile uploads remain isolated to their host chat');

        const self = await repository.updateCurrentProfile('scope-a', {
            avatarAssetId: avatar.assetId, signature: '???', gender: '??', birthday: '8?8?', profileBackgroundAssetId: profileBackground.assetId,
        });
        assert.equal(self.signature, '???');
        assert.equal((await repository.getCurrentProfile('scope-a')).profileBackgroundAssetId, profileBackground.assetId);

        await repository.updatePrivateProfile('scope-a', created.conversation.conversationId, {
            signature: 'NPC ??', gender: '?', birthday: '2?29?', profileBackgroundAssetId: profileBackground.assetId, backgroundAssetId: '',
        });
        assert.equal((await repository.getPerson('scope-a', created.person.personId)).signature, 'NPC ??');
        assert.equal((await repository.getConversation('scope-a', created.conversation.conversationId)).backgroundAssetId, '', 'object-level removal only unlinks the current chat background');
        assert.equal((await repository.listImageLibraryAssets('scope-a', 'chat-background')).length, 1, 'object-level removal never deletes the shared library image');

        const removed = await repository.deleteImageLibraryAssets('scope-b', [avatar.assetId, profileBackground.assetId]);
        assert.deepEqual(removed.deletedAssetIds.sort(), [avatar.assetId, profileBackground.assetId].sort());
        assert.equal((await repository.getCurrentProfile('scope-a')).avatarAssetId, '', 'library deletion immediately restores current-user avatar fallback');
        assert.equal((await repository.getCurrentProfile('scope-a')).profileBackgroundAssetId, '', 'library deletion immediately restores current-user profile-background fallback');
        const person = await repository.getPerson('scope-a', created.person.personId);
        assert.equal(person.avatarAssetId, '', 'library deletion immediately restores NPC avatar fallback');
        assert.equal(person.profileBackgroundAssetId, '', 'library deletion immediately restores NPC profile-background fallback');
        const otherPerson = await repository.getPerson('scope-b', createdInOtherScope.person.personId);
        assert.equal(otherPerson.avatarAssetId, '', 'global library deletion clears cross-chat avatar references');
        assert.equal(otherPerson.profileBackgroundAssetId, '', 'global library deletion clears cross-chat profile-background references');
    }

    // 3) Groups receive shared chat backgrounds (user + NPC created)
    {
        const { repository } = await createRepositoryHarness({ random: () => 0 });
        await repository.ensureScope('scope-a');
        const chatBackground = await repository.saveImageLibraryAsset('scope-a', { library: 'chat-background', blob: image('group-chat') });
        const alice = await repository.createPrivateConversation('scope-a', { name: 'Alice' });
        const bob = await repository.createPrivateConversation('scope-a', { name: 'Bob' });
        const userCreated = await repository.createGroupConversation('scope-a', { name: '用户群', memberIds: [alice.person.personId, bob.person.personId] });
        assert.equal(userCreated.conversation.backgroundAssetId, chatBackground.assetId, 'user-created groups reuse the shared chat-background library');

        const npcCreated = await repository.applyAIActions('scope-a', [
            { type: 'create-group', id: 'G1', name: 'NPC群', owner: alice.person.personId, members: [alice.person.personId, bob.person.personId] },
            { type: 'message', conversation: 'G1', sender: alice.person.personId, messageType: 'text', content: '欢迎。', mentions: [], mentionAll: false },
        ], { references: {}, storyTime: '2042-05-01 10:00' });
        const npcGroup = await repository.getConversation('scope-a', npcCreated.createdConversationIds[0]);
        assert.equal(npcGroup.backgroundAssetId, chatBackground.assetId, 'NPC-created groups reuse the shared chat-background library');
    }

    // 4) Batch image library order, same-ms ordering & rollback on invalid input
    {
        const { repository, stateStore } = await createRepositoryHarness();
        await repository.ensureScope('scope-a');
        const originalNow = Date.now;
        let saved;
        Date.now = () => 1_000;
        try {
            saved = await repository.saveImageLibraryAssets('scope-a', [
                { library: 'avatar', blob: image('first') },
                { library: 'avatar', blob: image('second') },
                { library: 'avatar', blob: image('third') },
            ]);
        } finally {
            Date.now = originalNow;
        }
        assert.deepEqual(await Promise.all(saved.map((a) => a.blob.text())), ['first', 'second', 'third'], 'batch results preserve the system file-selection order');
        const firstList = await repository.listImageLibraryAssets('scope-a', 'avatar');
        assert.equal(firstList.every((a) => !Object.hasOwn(a, 'blob') && a.mediaKey), true, '图片资料列表只返回轻量元数据');
        assert.deepEqual(await Promise.all(firstList.map(async (a) => (await repository.getMediaAsset('scope-a', a.assetId)).blob.text())), ['first', 'second', 'third'], 'newest-first library rendering must not reverse one selected batch');
        assert.equal(await stateStore.readMedia(firstList[0].mediaKey) instanceof Blob, true, '图片 Blob 必须保存在独立媒体存储中');

        Date.now = () => 1_000;
        try {
            await repository.saveImageLibraryAsset('scope-a', { library: 'avatar', blob: image('newest') });
        } finally {
            Date.now = originalNow;
        }
        const orderedList = await repository.listImageLibraryAssets('scope-a', 'avatar');
        assert.deepEqual(await Promise.all(orderedList.map(async (a) => (await repository.getMediaAsset('scope-a', a.assetId)).blob.text())), ['newest', 'first', 'second', 'third'], 'a later upload must stay ahead of an earlier batch even within the same millisecond');

        await assert.rejects(
            repository.saveImageLibraryAssets('scope-a', [{ library: 'avatar', blob: image('never-written') }, { library: 'avatar', blob: null }]),
            (err) => err?.code === 'asset_blob_required',
        );
        const afterInvalidBatch = await repository.listImageLibraryAssets('scope-a', 'avatar');
        assert.deepEqual(await Promise.all(afterInvalidBatch.map(async (a) => (await repository.getMediaAsset('scope-a', a.assetId)).blob.text())), ['newest', 'first', 'second', 'third'], 'one invalid item must roll back the complete image batch');
    }

    // 5) Current profile avatar drives new self messages + independent conversation injection overrides + facade seams
    {
        const { repository } = await createRepositoryHarness();
        await repository.ensureScope('scope-a');
        const avatar = await repository.saveImageLibraryAsset('scope-a', { library: 'avatar', blob: image('self-avatar') });
        await repository.updateCurrentProfile('scope-a', { avatarAssetId: avatar.assetId });
        const chat = await repository.createPrivateConversation('scope-a', { name: 'Alice' });
        const [message] = await repository.appendMessages('scope-a', chat.conversation.conversationId, [{
            senderId: '__self__', senderType: 'self', type: 'text', content: 'hello', senderAvatarAssetId: 'host-avatar', storyTime: '2042-05-01 10:00',
        }]);
        assert.equal(message.senderAvatarAssetId, avatar.assetId, 'new self messages prefer the persisted QQ-local profile avatar over the host fallback');

        const books = { book: { entries: {} } };
        const { createQQV2WorldbookProjectionService } = await importModule('modules/qq-v2/worldbook/projection-service.js');
        const projection = createQQV2WorldbookProjectionService({
            repository,
            worldbookGateway: {
                async loadBook(name) { return structuredClone(books[name] || null); },
                async saveBook(name, book) { books[name] = structuredClone(book); },
            },
        });
        await projection.setGlobalSettings({
            scopeId: 'scope-a',
            settings: { enabled: true, bookName: 'book', timeWindow: { mode: 'all' }, light: 'green', depth: 9, keywords: ['global-key'] },
            userName: '???', storyTime: '2042-05-01 10:00',
        });
        await projection.setConversationInjection({
            scopeId: 'scope-a', conversationId: chat.conversation.conversationId,
            injection: { enabled: true, useConversationLight: true, light: 'blue', useConversationDepth: false },
            userName: '???', storyTime: '2042-05-01 10:00',
        });
        let entry = Object.values(books.book.entries)[0];
        assert.equal(entry.constant, true, 'conversation light override is independent from global light');
        assert.equal(entry.depth, 9, 'depth continues to inherit while only the light is overridden');
        assert.deepEqual(entry.key, [], 'blue lights omit keywords while retaining them in settings');

        await projection.setConversationInjection({
            scopeId: 'scope-a', conversationId: chat.conversation.conversationId,
            injection: { useConversationDepth: true, depth: 3, useConversationLight: false },
            userName: '???', storyTime: '2042-05-01 10:00',
        });
        entry = Object.values(books.book.entries)[0];
        assert.equal(entry.constant, false, 'removing the local light override immediately restores global green');
        assert.equal(entry.depth, 3, 'conversation depth override does not depend on its light setting');
        assert.deepEqual(entry.key, ['Alice', 'global-key']);

        const { createQQV2Facade } = await importModule('modules/qq-v2/application/facade.js');
        const calls = [];
        const facade = createQQV2Facade({
            runtime: {
                async getSnapshot() { return { phase: 'ready', context: { scopeId: 'scope-a', user: { name: '???', avatar: '' }, storyTime: '' }, globalSettings: {} }; },
                async getCurrentProfile() { return { avatarAssetId: '', signature: '???', gender: '', birthday: '', profileBackgroundAssetId: '' }; },
                async updateCurrentProfile(input) { calls.push(['updateCurrentProfile', input]); return input.profile; },
                async listImageLibraryAssets(input) { calls.push(['listImageLibraryAssets', input]); return []; },
                async saveImageLibraryAsset(input) { calls.push(['saveImageLibraryAsset', input]); return { assetId: 'asset-1', library: input.library, kind: 'avatar' }; },
                async saveImageLibraryAssets(input) {
                    calls.push(['saveImageLibraryAssets', input]);
                    return input.assets.map((asset, index) => ({ assetId: `asset-batch-${index}`, kind: 'avatar', ...asset }));
                },
                async deleteImageLibraryAssets(input) { calls.push(['deleteImageLibraryAssets', input]); return { deletedAssetIds: input.assetIds }; },
                async createPrivateConversation(input) {
                    calls.push(['createPrivateConversation', input]);
                    return { created: true, restored: false, person: { personId: 'person-1', formalName: input.name }, conversation: { conversationId: 'chat-1', kind: 'private' } };
                },
            },
        });
        assert.equal((await facade.query.currentProfile()).profile.signature, '???');
        await facade.intent.updateCurrentProfile({ profile: { signature: '???' } });
        await facade.query.imageLibrary({ library: 'avatar' });
        await facade.intent.saveImageLibraryAsset({ library: 'avatar', blob: image('avatar') });
        const batchBlobs = [image('first'), image('second')];
        await facade.intent.saveImageLibraryAssets({ assets: batchBlobs.map((blob) => ({ library: 'avatar', blob, mimeType: blob.type })) });
        assert.deepEqual(calls.at(-1), ['saveImageLibraryAssets', {
            scopeId: 'scope-a',
            assets: [{ library: 'avatar', blob: batchBlobs[0], mimeType: 'image/png' }, { library: 'avatar', blob: batchBlobs[1], mimeType: 'image/png' }],
        }], 'Facade forwards one ordered image batch through the current QQ scope');
        await facade.intent.deleteImageLibraryAssets({ assetIds: ['asset-1'] });
        await facade.intent.createPrivateConversation({ name: 'Alice ' });
        assert.deepEqual(calls.at(-1), ['createPrivateConversation', { scopeId: 'scope-a', name: 'Alice ', userName: '???', storyTime: '' }], 'Facade preserves the literal contact name for exact-match routing');
    }
}

runSuite('qq-features-contract', [
    ['assistant characters, scope isolation, presets & image lifecycle', testAssistantContract],
    ['contact pack export/import/preview & UI wiring', testContactPackContract],
    ['failure log limits, privacy, lifecycle & manual/group/proactive diagnostics', testFailureLogContract],
    ['refinement domain: profiles, shared libraries, injection & facade seams', testFigmaRefinementDomainContract],
]);
