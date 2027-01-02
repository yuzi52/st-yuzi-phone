// QQ 语音合成契约：Fish 客户端 / 情感标签 / 设置归一 / 语音素材生命周期 / 音色库导入 / Facade / UI 播放与群成员音色绑定
const { webcrypto } = require('node:crypto');
const { assert, importModule, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');
const { FakeElement, installFakeDom, flushUi, privateConversation, createFakeFacade } = require('./helpers/qq-ui-fixture.cjs');

const audio = (label) => new Blob([label], { type: 'audio/mpeg' });
const flush = async () => { for (let i = 0; i < 12; i += 1) await flushUi(); };

async function createRepository() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const stateStore = createMemoryQQV2StateStore();
    return { stateStore, repository: createQQV2Repository({ stateStore }) };
}

async function createVoiceTestRuntime({ extensionSettings = null, synthesizeVoiceAudio = null, failureLog = null, activeChat = true } = {}) {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');

    const scopeId = 'st:character:alice:chat-a';
    const stateStore = createMemoryQQV2StateStore();
    const repository = createQQV2Repository({ stateStore });
    const rawContext = { getRequestHeaders: async () => ({ 'X-CSRF-Token': 'token' }), ...(extensionSettings ? { extensionSettings } : {}) };
    const runtime = createQQV2ProductionRuntime({
        host: {
            readScope: () => {
                if (!activeChat) throw Object.assign(new Error('No active chat'), { code: 'host_unavailable' });
                return { scopeId, chatId: 'chat-a', chatFile: 'chat-a', hostType: 'character', hostId: 'alice' };
            },
            readUserIdentity: () => ({ name: '旅行者', avatar: 'user.webp' }),
            readStoryTime: () => '2042-05-20 09:30',
            readStoryMessages: () => [],
            readRawContext: () => rawContext,
        },
        stateStore, repository, cryptoApi: webcrypto,
        ...(failureLog ? { failureLog } : {}),
        backend: { async generate() { throw new Error('this contract never generates'); }, async loadModels() { return []; } },
        worldbookGateway: { async getCurrentCharacterBookNames() { return { primary: '', additional: [] }; }, async loadBook() { return { entries: {} }; }, async saveBook() {} },
        ...(synthesizeVoiceAudio ? { synthesizeVoiceAudio, measureVoiceDuration: async () => 3000 } : {}),
    });
    await runtime.initialize().catch((error) => { if (error.code !== 'host_unavailable') throw error; });
    return { runtime, facade: runtime.getFacade(), stateStore, repository, scopeId };
}

class FakeAudio {
    constructor(onCreated) {
        this.paused = true;
        this.src = '';
        this.listeners = new Map();
        onCreated?.(this);
    }
    addEventListener(name, handler) { this.listeners.set(name, handler); }
    emit(name) { this.listeners.get(name)?.(); }
    async play() { this.paused = false; this.emit('play'); }
    pause() { this.paused = true; this.emit('pause'); }
    removeAttribute(name) { if (name === 'src') this.src = ''; }
}

async function testFishClientEmotionTagsAndSettings() {
    const { buildQQVoiceSynthesisRequest, detectQQVoiceAudioMimeType, normalizeQQVoiceBaseUrl, synthesizeQQVoice, QQV2VoiceError } = await importModule('modules/qq-v2/voice/fish-client.js');
    const service = await importModule('modules/qq-v2/voice/service.js');
    const { parseQQVoiceText, tokenizeQQVoiceText, QQ_VOICE_TAG_LIMIT } = await importModule('modules/qq-v2/voice/emotion-tags.js');
    const { applyQQVoiceSettingsPatch, normalizeQQVoiceSettings } = await importModule('modules/qq-v2/voice/settings.js');

    // Fish URL normalization & request builder
    assert.equal(normalizeQQVoiceBaseUrl('https://api.fish.audio'), 'https://api.fish.audio/v1');
    assert.equal(normalizeQQVoiceBaseUrl('https://api.fish.audio/v1/'), 'https://api.fish.audio/v1');
    assert.equal(normalizeQQVoiceBaseUrl('https://api.fish.audio/v1/tts/'), 'https://api.fish.audio/v1');
    assert.equal(normalizeQQVoiceBaseUrl('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080/v1');
    assert.throws(() => normalizeQQVoiceBaseUrl('http://172.198.0.1:8000'), (e) => e.code === 'voice_endpoint_invalid');
    assert.throws(() => normalizeQQVoiceBaseUrl('ftp://api.fish.audio'), (e) => e.code === 'voice_endpoint_invalid');

    const direct = buildQQVoiceSynthesisRequest({ apiKey: 'k-1', voiceId: 'v-1', text: '你好', baseUrl: 'https://api.fish.audio', model: 's2.1-pro-free', directFetch: true });
    assert.equal(direct.url, 'https://api.fish.audio/v1/tts');
    assert.equal(direct.options.headers.Authorization, 'Bearer k-1');
    assert.equal(direct.options.headers.model, 's2.1-pro-free');
    assert.equal(JSON.parse(direct.options.body).reference_id, 'v-1');
    assert.equal(buildQQVoiceSynthesisRequest({ apiKey: 'k', voiceId: 'v', text: '你好' }).url, '/proxy/https://api.fish.audio/v1/tts');
    assert.throws(() => buildQQVoiceSynthesisRequest({ apiKey: 'k', voiceId: '', text: '你好' }), (e) => e.code === 'voice_id_missing');
    assert.equal(buildQQVoiceSynthesisRequest({ apiKey: 'k', voiceId: 'v', text: '[happy]', model: 'custom-tts-model' }).options.headers.model, 'custom-tts-model');
    assert.throws(() => buildQQVoiceSynthesisRequest({ apiKey: 'k', voiceId: 'v', text: 'x'.repeat(2001) }), (e) => e.code === 'voice_text_too_long');

    assert.equal(detectQQVoiceAudioMimeType(new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0])), 'audio/mpeg');
    assert.equal(detectQQVoiceAudioMimeType(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69])), 'audio/wav');
    assert.equal(detectQQVoiceAudioMimeType(new Uint8Array([60, 104, 116, 109, 108, 62])), '');

    const bytes = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 1, 2, 3]);
    const synthesized = await synthesizeQQVoice({
        apiKey: 'k', voiceId: 'v', text: '你好',
        fetchImpl: async (url, init) => {
            assert.equal(url, '/proxy/https://api.fish.audio/v1/tts');
            assert.equal(Boolean(init.signal), true);
            return new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
        },
    });
    assert.deepEqual([synthesized.mimeType, synthesized.byteLength], ['audio/mpeg', bytes.length]);

    await assert.rejects(
        synthesizeQQVoice({ apiKey: 'k', voiceId: 'v', text: '你好', fetchImpl: async () => new Response('invalid API key', { status: 401 }) }),
        (e) => e instanceof QQV2VoiceError && e.code === 'voice_http_error' && e.status === 401 && e.responseText === 'invalid API key',
    );
    await assert.rejects(
        synthesizeQQVoice({ apiKey: 'k', voiceId: 'v', text: '你好', fetchImpl: async () => new Response('CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.', { status: 404 }) }),
        (e) => e.code === 'voice_proxy_disabled' && e.status === 404 && e.message.includes('重启'),
    );
    let networkRequests = 0;
    await assert.rejects(
        synthesizeQQVoice({ apiKey: 'k', voiceId: 'v', text: '你好', directFetch: true, fetchImpl: async () => { networkRequests += 1; throw new TypeError('Failed to fetch'); } }),
        (e) => e.code === 'voice_network_failed' && e.message.includes('跨域') && e.message.includes('关闭直连'),
    );
    assert.equal(networkRequests, 1);
    await assert.rejects(
        synthesizeQQVoice({ apiKey: 'k', voiceId: 'v', text: '你好', fetchImpl: async () => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }) }),
        (e) => e.code === 'voice_audio_unrecognized',
    );
    assert.equal(service.prepareQQVoiceText('[happy]你好').text, '[happy]你好');
    assert.throws(() => service.prepareQQVoiceText('[happy][sad]'), (e) => e.code === 'voice_text_empty');
    assert.equal(await service.measureQQVoiceDurationMs('not-a-blob'), 0);

    // Emotion tags
    assert.equal(parseQQVoiceText('[happy]你好[备注]').displayText, '你好[备注]');
    const line = '[A restrained and hurt tone]我没有怪你……[slight pause]我只是想知道，[crying]你为什么连告别都不肯说？';
    const parsed = parseQQVoiceText(line);
    assert.equal(parsed.tagCount, 3);
    assert.deepEqual([...parsed.unknownTags], ['A restrained and hurt tone']);
    assert.equal(parsed.ttsText, line);
    assert.equal(parsed.displayText, '[A restrained and hurt tone]我没有怪你……我只是想知道，你为什么连告别都不肯说？');
    assert.equal(parsed.speakable && !parsed.overTagLimit, true);
    assert.deepEqual(tokenizeQQVoiceText('[happy]你好[long pause]再见').map((t) => t.type), ['tag', 'text', 'tag', 'text']);
    assert.equal(parseQQVoiceText('[happy][sad]').speakable, false);
    assert.equal(parseQQVoiceText(`${'[happy]'.repeat(QQ_VOICE_TAG_LIMIT + 1)}在`).overTagLimit, true);

    // Settings normalization & validation
    const defaults = normalizeQQVoiceSettings({});
    assert.deepEqual([defaults.baseUrl, defaults.directFetch, defaults.apiKeySaved], ['https://api.fish.audio/v1', false, false]);
    assert.equal(normalizeQQVoiceSettings({ directFetch: true }).directFetch, true);
    assert.equal(normalizeQQVoiceSettings({ baseUrl: 'not a url' }).baseUrl, 'https://api.fish.audio/v1');
    assert.equal(applyQQVoiceSettingsPatch(defaults, { enabled: true, defaultVoiceId: 'voice-9', timeoutMs: 60000, speakSelf: true }).timeoutMs, 60000);
    assert.throws(() => applyQQVoiceSettingsPatch(defaults, { timeoutMs: 10 }), RangeError);
    assert.throws(() => applyQQVoiceSettingsPatch(defaults, { baseUrl: 'javascript:alert(1)' }), RangeError);
}

async function testVoiceLifecycleBindingsAndFacadeBoundary() {
    // 1) Asset lifecycle (save, replace, edit invalidation, delete message & conversation)
    {
        const { stateStore, repository } = await createRepository();
        const { conversation, person } = await repository.createPrivateConversation('scope-a', { name: '林知夏' });
        const appendVoice = async (content = '[happy]今晚见') => (await repository.appendMessages('scope-a', conversation.conversationId, [{ senderId: person.personId, senderType: 'person', type: 'voice', content, storyTime: '' }]))[0];
        const message = await appendVoice();
        assert.equal(message.voice, undefined);

        const saved = await repository.saveMessageVoice('scope-a', conversation.conversationId, message.messageId, { blob: audio('voice-a'), mimeType: 'audio/mpeg', durationMs: 4200, voiceId: 'voice-lin', model: 's2.1-pro-free', generatedAt: 1700000000000 });
        assert.deepEqual([saved.message.type, saved.message.voice.assetId, saved.message.voice.durationMs, saved.message.voice.voiceId], ['voice', saved.voiceAssetId, 4200, 'voice-lin']);
        const asset = (await stateStore.read()).scopes['scope-a'].voiceAssets[saved.voiceAssetId];
        assert.equal(Boolean(asset.mediaKey) && asset.blob === undefined, true);
        assert.equal(await (await stateStore.readMedia(asset.mediaKey)).text(), 'voice-a');
        const read = await repository.getVoiceAsset('scope-a', saved.voiceAssetId);
        assert.equal(read.asset.durationMs === 4200 && await read.blob.text() === 'voice-a', true);
        assert.equal(await repository.getVoiceAsset('scope-a', 'missing'), null);

        const [textMessage] = await repository.appendMessages('scope-a', conversation.conversationId, [{ senderId: person.personId, senderType: 'person', type: 'text', content: '文字', storyTime: '' }]);
        await assert.rejects(repository.saveMessageVoice('scope-a', conversation.conversationId, textMessage.messageId, { blob: audio('nope'), mimeType: 'audio/mpeg', generatedAt: 1700000000000 }), (e) => e.code === 'message_type_invalid');
        await assert.rejects(repository.saveMessageVoice('scope-a', conversation.conversationId, message.messageId, { blob: null, mimeType: 'audio/mpeg', generatedAt: 1700000000000 }), (e) => e.code === 'voice_blob_required');

        const replaced = await repository.saveMessageVoice('scope-a', conversation.conversationId, message.messageId, { blob: audio('voice-b'), mimeType: 'audio/mpeg', durationMs: 1000, voiceId: 'voice-lin', generatedAt: 1700000001000 });
        const afterReplace = await stateStore.read();
        assert.equal(afterReplace.scopes['scope-a'].voiceAssets[saved.voiceAssetId], undefined);
        assert.equal(await stateStore.readMedia(asset.mediaKey), null);
        assert.equal(await (await stateStore.readMedia(afterReplace.scopes['scope-a'].voiceAssets[replaced.voiceAssetId].mediaKey)).text(), 'voice-b');

        assert.equal((await repository.editMessage('scope-a', conversation.conversationId, message.messageId, '[sad]改口了')).message.voice, undefined);
        assert.deepEqual(Object.keys((await stateStore.read()).scopes['scope-a'].voiceAssets), []);

        const again = await repository.saveMessageVoice('scope-a', conversation.conversationId, message.messageId, { blob: audio('voice-c'), mimeType: 'audio/mpeg', durationMs: 2000, voiceId: 'voice-lin', generatedAt: 1700000002000 });
        const mediaKey = (await stateStore.read()).scopes['scope-a'].voiceAssets[again.voiceAssetId].mediaKey;
        await repository.deleteMessages('scope-a', conversation.conversationId, [message.messageId]);
        assert.deepEqual(Object.keys((await stateStore.read()).scopes['scope-a'].voiceAssets), []);
        assert.equal(await stateStore.readMedia(mediaKey), null);

        const second = await appendVoice('第二段');
        const third = await repository.saveMessageVoice('scope-a', conversation.conversationId, second.messageId, { blob: audio('voice-d'), mimeType: 'audio/mpeg', durationMs: 3000, generatedAt: 1700000003000 });
        const thirdKey = (await stateStore.read()).scopes['scope-a'].voiceAssets[third.voiceAssetId].mediaKey;
        await repository.deleteConversation('scope-a', conversation.conversationId);
        assert.deepEqual(Object.keys((await stateStore.read()).scopes['scope-a'].voiceAssets), []);
        assert.equal(await stateStore.readMedia(thirdKey), null);
    }

    // 2) Voice bindings + global runtime voice settings
    {
        const { stateStore, repository } = await createRepository();
        const { conversation, person } = await repository.createPrivateConversation('scope-a', { name: '林知夏' });
        await repository.updatePrivateProfile('scope-a', conversation.conversationId, { voiceId: 'voice-lin' });
        assert.equal((await repository.getPerson('scope-a', person.personId)).voiceId, 'voice-lin');
        await repository.updateCurrentProfile('scope-a', { voiceId: 'voice-me' });
        assert.equal((await repository.getCurrentProfile('scope-a')).voiceId, 'voice-me');
        await repository.updatePersonVoice('scope-a', person.personId, 'voice-lin-2');
        assert.equal((await repository.getPerson('scope-a', person.personId)).voiceId, 'voice-lin-2');
        assert.equal((await repository.getPerson('scope-a', person.personId)).signature, '');
        const { createQQV2GlobalRuntimeSettings } = await importModule('modules/qq-v2/application/global-runtime-settings.js');
        const runtimeSettings = createQQV2GlobalRuntimeSettings({ stateStore });
        assert.equal((await runtimeSettings.get('scope-a')).voice.baseUrl, 'https://api.fish.audio/v1');
        await runtimeSettings.update('scope-a', { voice: { enabled: true, defaultVoiceId: 'voice-default', emotionTags: false } });
        await assert.rejects(runtimeSettings.update('scope-a', { voice: { timeoutMs: 1 } }), (e) => e instanceof RangeError);
    }

    // 3) Facade boundary
    {
        const { createQQV2Facade } = await importModule('modules/qq-v2/application/facade.js');
        const calls = [];
        const stubMessage = { messageId: 'message-1', conversationId: 'private-1', type: 'voice', content: '[happy]今晚见', senderType: 'person', voice: { assetId: 'voice-asset-1', mimeType: 'audio/mpeg', size: 12, durationMs: 4200, voiceId: 'v', generatedAt: 1 } };
        const facade = createQQV2Facade({
            runtime: {
                getSnapshot: async () => ({ phase: 'ready', context: { scopeId: 'scope-a', user: { name: '我' }, storyTime: '' }, globalSettings: { voice: { enabled: true, defaultVoiceId: 'v' } } }),
                getConversation: async ({ conversationId }) => (conversationId === 'private-1' ? { conversationId, kind: 'private' } : null),
                synthesizeVoice: async (input) => { calls.push(['synthesizeVoice', input]); return { message: stubMessage, durationMs: 4200, voiceId: 'v' }; },
                updatePersonVoice: async (input) => { calls.push(['updatePersonVoice', input]); return { person: { personId: input.personId, formalName: '林知夏', voiceId: input.voiceId } }; },
                setVoiceApiKey: async ({ apiKey }) => { calls.push(['setVoiceApiKey', apiKey]); return { hasApiKey: Boolean(apiKey) }; },
                acquireVoiceRender: async () => ({ assetId: 'voice-asset-1', leaseId: 'lease-1', url: 'blob:voice', durationMs: 4200 }),
                releaseVoiceRender: async () => true,
            },
        });
        assert.equal((await facade.query.bootstrap()).ok, true);
        assert.equal((await facade.intent.synthesizeVoice({ conversationId: '', messageId: 'm' })).reason, 'conversation-required');
        assert.equal((await facade.intent.synthesizeVoice({ conversationId: 'private-1' })).reason, 'message-required');
        assert.equal((await facade.intent.synthesizeVoice({ conversationId: 'private-9', messageId: 'm' })).status, 'not-found');

        const synthesized = await facade.intent.synthesizeVoice({ conversationId: 'private-1', messageId: 'message-1' });
        assert.equal(synthesized.ok && synthesized.result.durationMs === 4200 && Object.isFrozen(synthesized.result.message.voice), true);
        assert.deepEqual(calls.at(-1), ['synthesizeVoice', { scopeId: 'scope-a', conversationId: 'private-1', messageId: 'message-1' }]);

        const render = await facade.query.voiceRender({ assetId: 'voice-asset-1' });
        assert.equal(render.ok && render.render.url === 'blob:voice' && render.voice.durationMs === 4200, true);
        assert.equal((await facade.query.voiceRender({})).reason, 'asset-required');
        assert.equal((await facade.intent.releaseVoiceRender({ leaseId: 'lease-1' })).released, true);
        assert.equal((await facade.intent.releaseVoiceRender({})).reason, 'voice-render-required');
        assert.equal((await facade.intent.updatePersonVoice({ personId: 'person-1', voiceId: 'voice-lin' })).person.voiceId, 'voice-lin');
        assert.equal((await facade.intent.updatePersonVoice({})).reason, 'person-required');
        assert.equal((await facade.intent.setVoiceApiKey({ apiKey: 'k' })).hasApiKey, true);
        assert.equal((await facade.intent.setVoiceApiKey({ apiKey: '' })).hasApiKey, false);
    }
}

async function testVoiceLibraryRuntimeImportPreviewAndProtocols() {
    const { mergeQQVoiceLibrary, normalizeQQVoiceEntry, parseQQVoiceImportSource } = await importModule('modules/qq-v2/voice/library.js');
    const { createQQFailureLog } = await importModule('modules/qq-v2/request/failure-log.js');
    const { createQQV2GlobalRuntimeSettings } = await importModule('modules/qq-v2/application/global-runtime-settings.js');

    // 1) Pure library parsing & merging
    assert.equal(normalizeQQVoiceEntry({ voiceId: '' }), null);
    const norm = normalizeQQVoiceEntry({ voiceId: 'v1' });
    assert.deepEqual([norm.voiceId, norm.name, norm.category, norm.note], ['v1', 'v1', '', '']);
    assert.match(norm.entryId, /^voice-entry-/);
    assert.equal(normalizeQQVoiceEntry({ voiceId: 'v1', name: '小林', category: 'ja', note: '少女' }).category, 'ja');
    assert.equal(normalizeQQVoiceEntry({ voiceId: 'v1', category: 'xx' }).category, '');
    const merged = mergeQQVoiceLibrary({ entries: [{ voiceId: 'v1', name: '旧名', category: 'zh' }] }, [{ voiceId: 'v1', name: '新名', category: 'ja' }, { voiceId: 'v2', name: '第二个' }]);
    assert.deepEqual([merged.entries.length, merged.added, merged.updated, merged.entries.find((e) => e.voiceId === 'v1').name], [2, 1, 1, '新名']);

    const qqPack = parseQQVoiceImportSource({ type: 'yuzi_qq_voice_pack', version: 1, settings: { enabled: true, baseUrl: 'http://127.0.0.1:9000/v1', model: 's2.1-pro', defaultVoiceId: 'v9' }, library: [{ name: '小林', voiceId: 'v1', category: 'zh' }], bindings: [{ name: '林知夏', voiceId: 'v1' }] });
    assert.equal(qqPack.format === 'qq-pack' && qqPack.entries.length === 1 && qqPack.bindings.length === 1 && !Object.hasOwn(qqPack.settings, 'defaultVoiceId') && qqPack.settings.baseUrl === 'http://127.0.0.1:9000/v1', true);
    const fishLib = parseQQVoiceImportSource({ type: 'fish_dialogue_voice_library', version: 1, voices: [{ id: 'fa-1', name: '玉子', category: 'ja', sub: '元气' }] });
    assert.equal(fishLib.format, 'fish-library');
    assert.deepEqual(fishLib.entries.map((e) => [e.voiceId, e.name, e.category, e.note]), [['fa-1', '玉子', 'ja', '元气']]);
    const fishPreset = parseQQVoiceImportSource({ type: 'fish_dialogue_voice_preset', name: '默认预设', defaultVoice: 'fa-default', voices: { 林知夏: 'fa-lin', 陈锋: { default: 'fa-chen', forms: { 暴走: 'fa-chen-rage' } } } });
    assert.equal(fishPreset.format, 'fish-preset');
    assert.deepEqual(fishPreset.settings, {});
    assert.deepEqual(fishPreset.bindings.map((b) => [b.name, b.voiceId]).sort(), [['林知夏', 'fa-lin'], ['陈锋', 'fa-chen'], ['陈锋(暴走)', 'fa-chen-rage']].sort());
    const fishSettings = parseQQVoiceImportSource({ baseUrl: 'https://api.fish.audio', model: 's2.1-pro-free', defaultVoice: 'fa-default', voiceLibrary: [{ id: 'fa-2', name: '旁白', category: 'zh' }], voices: { 玉子: 'fa-tamako' } });
    assert.equal(fishSettings.format === 'fish-settings' && fishSettings.entries.length === 1 && fishSettings.bindings.length === 1 && fishSettings.settings.baseUrl === 'https://api.fish.audio', true);
    assert.deepEqual([parseQQVoiceImportSource([{ id: 'x', name: 'X' }]).format, parseQQVoiceImportSource({ nothing: true }).format, parseQQVoiceImportSource(null).entries.length], ['entries', '', 0]);

    // 2) Runtime library CRUD, FISH import, pack import & shared voice settings
    {
        const { runtime, facade, stateStore, repository, scopeId } = await createVoiceTestRuntime({
            extensionSettings: {
                fish_dialogue_v1: {
                    baseUrl: 'https://api.fish.audio', model: 's2.1-pro', defaultVoice: 'fa-default',
                    savedApiKey: 'fish-key-1', voiceLibrary: [{ id: 'fa-1', name: '玉子', category: 'ja' }],
                    voices: { 林知夏: 'fa-lin', 不存在的角色: 'fa-nobody' },
                },
            },
        });
        try {
            assert.equal((await facade.query.voiceSettings()).settings.directFetch, false);
            assert.equal((await facade.intent.updateVoiceSettings({ settings: { directFetch: true } })).settings.directFetch, true);
            assert.equal((await facade.intent.updateVoiceSettings({ settings: { directFetch: false } })).settings.directFetch, false);
            assert.equal((await facade.intent.updateVoiceSettings({ settings: { baseUrl: 'http://127.0.0.1:9000/v1', model: 's2.1-pro' } })).settings.baseUrl, 'http://127.0.0.1:9000/v1');
            await facade.intent.setVoiceApiKey({ apiKey: 'secret-not-in-settings' });
            const loadedSettings = await facade.query.voiceSettings();
            assert.equal(loadedSettings.settings.apiKeySaved, true);
            assert.equal(JSON.stringify(loadedSettings).includes('secret-not-in-settings'), false);
            assert.equal((await createQQV2GlobalRuntimeSettings({ stateStore }).get('other-chat')).voice.model, 's2.1-pro');

            assert.deepEqual((await facade.query.voiceLibrary()).entries, []);
            const saved = await facade.intent.saveVoiceEntry({ entry: { name: '小林', voiceId: 'v1', category: 'zh', note: '少女' } });
            assert.equal(saved.ok && saved.entry.name === '小林', true);
            assert.equal((await facade.intent.saveVoiceEntry({ entry: { entryId: saved.entry.entryId, name: '小林（改）', voiceId: 'v1' } })).entry.name, '小林（改）');
            assert.equal((await facade.query.voiceLibrary()).entries.length, 1);
            assert.equal((await facade.intent.deleteVoiceEntry({ entryId: saved.entry.entryId })).deleted, true);

            const preview = await facade.query.fishVoicePack();
            assert.deepEqual([preview.available, preview.libraryCount, preview.bindingCount, preview.hasApiKey], [true, 1, 2, true]);
            assert.equal(JSON.stringify(preview).includes('fish-key-1'), false);

            const created = await repository.createPrivateConversation(scopeId, { name: '林知夏' });
            const imported = await facade.intent.importFishVoiceSettings({ includeApiKey: true });
            assert.deepEqual([imported.ok, imported.result.libraryAdded, imported.result.settingsApplied, imported.result.bindingsApplied, imported.result.apiKeyImported], [true, 3, true, 0, true]);
            assert.deepEqual([...imported.result.bindingsSkipped], []);
            assert.equal((await repository.getPerson(scopeId, created.person.personId)).voiceId, '');
            const packImport = await facade.intent.importVoicePack({
                source: { type: 'yuzi_qq_voice_pack', version: 1, settings: { enabled: true, baseUrl: 'http://127.0.0.1:9000/v1', model: 's2.1-pro-free' }, library: [{ name: '小林', voiceId: 'v1', category: 'zh' }], bindings: [{ name: '林知夏', voiceId: 'v1' }] },
            });
            assert.equal(packImport.result.libraryAdded === 1 && packImport.result.bindingsApplied === 0, true);
        } finally { runtime.destroy(); }
    }

    // 3) Library binding lifecycle across scopes + default 25-tag protocols + restore protection
    {
        const { runtime, facade, repository, scopeId } = await createVoiceTestRuntime();
        try {
            const { entry } = await facade.intent.saveVoiceEntry({ entry: { name: '温柔女声', voiceId: 'voice-old' } });
            const contact = await repository.createPrivateConversation(scopeId, { name: '小林' });
            const other = await repository.createPrivateConversation('other-chat', { name: '小林' });
            assert.equal((await repository.getPerson('other-chat', other.person.personId)).voiceId, '');
            await facade.intent.updatePersonVoice({ personId: contact.person.personId, voiceId: 'voice-old' });
            assert.equal((await facade.query.conversation({ conversationId: contact.conversation.conversationId })).conversation.voiceId, 'voice-old');
            await repository.updatePersonVoice('other-chat', other.person.personId, 'voice-old');
            await facade.intent.updateCurrentProfile({ profile: { voiceId: 'voice-old' } });
            const characterId = (await facade.intent.openAssistant({ name: '玉子' })).result.conversation.assistantCharacterId;
            await facade.intent.saveAssistantCharacter({ characterId, patch: { voiceId: 'voice-old' } });
            const [msg] = await repository.appendMessages(scopeId, contact.conversation.conversationId, [{ senderId: contact.person.personId, senderType: 'person', type: 'voice', content: '[happy]你好' }]);
            await repository.saveMessageVoice(scopeId, contact.conversation.conversationId, msg.messageId, { blob: audio('history'), mimeType: 'audio/mpeg', voiceId: 'voice-old', durationMs: 1000, generatedAt: 1700000000000 });
            await facade.intent.saveVoiceEntry({ entry: { ...entry, voiceId: 'voice-new' } });
            assert.equal((await repository.getPerson('other-chat', other.person.personId)).voiceId, 'voice-new');
            assert.equal((await facade.query.voiceBindings()).bindings.filter((i) => i.effectiveVoiceId === 'voice-new').length, 3);
            await facade.intent.deleteVoiceEntry({ entryId: entry.entryId });
            assert.equal((await facade.query.voiceBindings()).bindings.some((i) => i.effectiveVoiceId), false);
            assert.equal((await repository.getPerson('other-chat', other.person.personId)).voiceId, '');
            assert.equal((await facade.query.assistantCharacters()).characters.find((i) => i.characterId === characterId).voiceId, '');
            assert.equal((await repository.listMessages(scopeId, contact.conversation.conversationId))[0].voice.voiceId, 'voice-old');

            const { promptPresets } = await facade.query.sharedResources();
            const tags = 'happy,sad,angry,scared,excited,whispering,shouting,mumbling,monotone,slight pause,long pause,speaking fast,speaking slowly,breathing,panting,sigh,sniffing,clears throat,laughter,chuckling,cough,crying,pitch up,pitch down,singing'.split(',');
            assert.equal(promptPresets.length, 5);
            for (const preset of promptPresets) {
                const text = preset.messages.map((m) => m.content).join('\n');
                assert.ok(tags.every((tag) => text.includes(`[${tag}]`)) && text.includes('不能只写标记'));
            }
            const first = promptPresets[0];
            assert.equal((await facade.intent.savePromptPreset({ preset: { id: first.presetId, name: first.name, messages: [{ role: 'system', content: '用户已经保存的旧预设正文' }] } })).ok, true);
            await runtime.initialize();
            assert.equal((await facade.query.sharedResources()).promptPresets.find((p) => p.presetId === first.presetId).messages[0].content, '用户已经保存的旧预设正文');
            const restored = await facade.intent.restoreBuiltInPromptPreset({ presetId: first.presetId });
            assert.equal(restored.ok && restored.promptPreset.messages.some((m) => m.content.includes('共 25 种')), true);
        } finally { runtime.destroy(); }
    }

    // 4) Assistant synthesis, no-fallback rule, preview without active chat & failure retry logging
    {
        const synthesizedVoiceIds = [];
        const { runtime, facade, repository, scopeId } = await createVoiceTestRuntime({
            synthesizeVoiceAudio: async ({ text, voiceId }) => {
                synthesizedVoiceIds.push({ text, voiceId });
                return { blob: audio('assistant-voice'), mimeType: 'audio/mpeg', byteLength: 14, voiceId };
            },
        });
        try {
            await facade.intent.saveVoiceEntry({ entry: { name: '玉子', voiceId: 'fa-tamako' } });
            const opened = await facade.intent.openAssistant({ name: '玉子' });
            const characterId = opened.result.conversation.assistantCharacterId;
            await facade.intent.saveAssistantCharacter({ characterId, patch: { voiceId: 'fa-tamako' } });
            assert.equal((await repository.getPerson(scopeId, characterId)).voiceId, 'fa-tamako');
            await facade.intent.setVoiceApiKey({ apiKey: 'k-1' });
            await facade.intent.updateGlobalSettings({ scopeId, settings: { voice: { enabled: true } } });
            const conversationId = opened.result.conversation.conversationId;
            const [message] = await repository.appendMessages(scopeId, conversationId, [{ senderId: characterId, senderType: 'person', type: 'voice', content: '[happy]今晚见', storyTime: '' }]);
            const result = await facade.intent.synthesizeVoice({ conversationId, messageId: message.messageId });
            assert.equal(result.ok && result.result.message.voice.durationMs === 3000 && result.result.message.voice.voiceId === 'fa-tamako', true);
            assert.deepEqual(synthesizedVoiceIds, [{ text: '[happy]今晚见', voiceId: 'fa-tamako' }]);

            const other = await facade.intent.openAssistant({ name: '第二个人' });
            await facade.intent.updateGlobalSettings({ scopeId, settings: { voice: { defaultVoiceId: 'fa-default' } } });
            const [second] = await repository.appendMessages(scopeId, other.result.conversation.conversationId, [{ senderId: other.result.conversation.assistantCharacterId, senderType: 'person', type: 'voice', content: '你好', storyTime: '' }]);
            assert.equal((await facade.intent.synthesizeVoice({ conversationId: other.result.conversation.conversationId, messageId: second.messageId })).ok, false);
            await facade.intent.updateGlobalSettings({ scopeId, settings: { voice: { enabled: false } } });
            assert.equal((await facade.intent.synthesizeVoice({ conversationId, messageId: message.messageId })).ok, true);
            assert.equal(synthesizedVoiceIds.length, 1);
        } finally { runtime.destroy(); }
    }
    {
        const log = createQQFailureLog();
        let fail = false;
        const { runtime, facade } = await createVoiceTestRuntime({
            activeChat: false, failureLog: log,
            synthesizeVoiceAudio: async ({ text, voiceId }) => {
                if (fail) throw new Error('preview failed');
                assert.deepEqual([text, voiceId], ['[happy]你好', 'preview-voice']);
                return { blob: audio('preview'), mimeType: 'audio/mpeg', byteLength: 7 };
            },
        });
        try {
            assert.equal((await facade.intent.updateVoiceSettings({ settings: { model: 's2.1-pro' } })).settings.model, 's2.1-pro');
            assert.equal((await facade.intent.importVoicePack({ source: { type: 'yuzi_qq_voice_pack', version: 1, library: [{ name: '试听音色', voiceId: 'preview-voice' }] } })).ok, true);
            await facade.intent.setVoiceApiKey({ apiKey: 'preview-key' });
            const input = { text: '[happy]你好', voiceId: 'preview-voice' };
            const res = await facade.intent.previewVoice(input);
            assert.equal(res.ok, true);
            assert.equal((await facade.intent.releaseVoicePreview({ leaseId: res.render.leaseId })).released, true);
            fail = true;
            assert.equal((await facade.intent.previewVoice(input)).ok, false);
            assert.equal(log.getSnapshot().entries[0]?.source, 'TTS · 试听');
        } finally { runtime.destroy(); }
    }
    {
        const log = createQQFailureLog();
        let requests = 0;
        const { runtime, facade, repository, scopeId } = await createVoiceTestRuntime({
            failureLog: log,
            synthesizeVoiceAudio: async () => {
                requests += 1;
                if (requests === 1) throw Object.assign(new Error('Fish rejected key private-fish-key'), { code: 'voice_http_error', status: 401 });
                return { blob: audio('retry'), mimeType: 'audio/mpeg', byteLength: 5 };
            },
        });
        try {
            await facade.intent.setVoiceApiKey({ apiKey: 'private-fish-key' });
            await facade.intent.saveVoiceEntry({ entry: { name: '重试音色', voiceId: 'retry-voice' } });
            const opened = await facade.intent.openAssistant({ name: '重试人物' });
            const charId = opened.result.conversation.assistantCharacterId;
            await facade.intent.saveAssistantCharacter({ characterId: charId, patch: { voiceId: 'retry-voice' } });
            const cid = opened.result.conversation.conversationId;
            const [msg] = await repository.appendMessages(scopeId, cid, [{ senderId: charId, senderType: 'person', type: 'voice', content: '[sad]再试一次' }]);
            assert.equal((await facade.intent.synthesizeVoice({ conversationId: cid, messageId: msg.messageId })).ok, false);
            const entries = log.getSnapshot().entries;
            assert.equal(entries.length === 1 && entries[0].source === 'TTS · 语音消息' && entries[0].detail.includes('401'), true);
            assert.equal(JSON.stringify(entries).includes('private-fish-key'), false);
            assert.equal((await facade.intent.synthesizeVoice({ conversationId: cid, messageId: msg.messageId })).ok, true);
            assert.equal(requests === 2 && log.getSnapshot().entries.length === 1, true);
        } finally { runtime.destroy(); }
    }
}

async function testVoiceUiPlaybackAndGroupMemberBinding() {
    const { createQQApp } = await importModule('modules/qq-v2/ui/app.js');
    const { createVoicePlaybackController } = await importModule('modules/qq-v2/voice/playback.js');
    const { registerPhoneTemporaryLayerHost } = await importModule('modules/phone-core/shell-temporary-layer-host.js');

    // 1) Playback controller singleton Audio & lease release
    {
        const instances = [], released = [];
        class TrackedAudio extends FakeAudio { constructor() { super((inst) => instances.push(inst)); } }
        const controller = createVoicePlaybackController({ AudioCtor: TrackedAudio, report: () => {} });
        const releaseA = () => released.push('a');
        await controller.play({ key: 'voice:a', url: 'blob:a', release: releaseA });
        assert.equal(controller.isPlaying('voice:a') && instances.length === 1, true);
        await controller.play({ key: 'voice:a', url: 'blob:a', release: releaseA });
        assert.equal(!controller.isPlaying('voice:a') && instances.length === 1, true);
        await controller.play({ key: 'voice:a', url: 'blob:a', release: releaseA });
        await controller.play({ key: 'voice:b', url: 'blob:b', release: () => released.push('b') });
        assert.deepEqual(released, ['a']);
        assert.equal(controller.isPlaying('voice:b'), true);
        controller.pause();
        await controller.play({ key: 'voice:b', url: 'blob:unused', release: () => released.push('unused') });
        assert.deepEqual(released, ['a', 'unused']);
        instances[0].emit('ended');
        assert.deepEqual(released, ['a', 'unused', 'b']);
        assert.equal(controller.isPlaying('voice:b'), false);
    }

    // 2) Voice message bubble interaction + group member voice binding sheet
    class SheetFakeElement extends FakeElement {
        get firstChild() { return this.children[0] || null; }
        removeAttribute(name) { this._attributes.delete(String(name)); }
        dispatchEvent(event) { return this.dispatch(event?.type || String(event || ''), event && typeof event === 'object' ? event : {}); }
        set innerHTML(html) {
            this.replaceChildren();
            const text = String(html || '');
            if (text.includes('phone-ios-sheet-done')) { const d = new SheetFakeElement('button'); d.className = 'phone-ios-sheet-done'; this.append(d); }
            for (const m of text.matchAll(/data-option-index="(\d+)"[^>]*>([\s\S]*?)<\/button>/g)) {
                const opt = new SheetFakeElement('button');
                opt.setAttribute('data-option-index', m[1]);
                opt.textContent = m[2].replace(/<[^>]+>/g, '').trim();
                this.append(opt);
            }
        }
    }

    await withGlobals({
        HTMLElement: FakeElement, Element: FakeElement, HTMLFormElement: class extends FakeElement {},
        Audio: FakeAudio, CSS: { escape: (v) => String(v ?? '') },
        document: undefined, window: undefined, requestAnimationFrame: undefined, cancelAnimationFrame: undefined, getComputedStyle: undefined,
    }, async () => {
        const doc = installFakeDom();
        doc.createElement = (tagName) => new SheetFakeElement(tagName);
        doc.createTextNode = (text) => Object.assign(new SheetFakeElement('span'), { textContent: String(text ?? '') });
        doc.addEventListener = () => {};
        doc.removeEventListener = () => {};

        // 2a) Voice message click/retry/transcript/unconfigured flow
        {
            const conv = { ...privateConversation('测试', 'voice-chat'), canSend: true, request: { phase: 'idle' }, injection: {}, lastMessage: { type: 'text', content: '[sad]再见[备注]' } };
            const { facade } = createFakeFacade({ initialConversations: [conv] });
            let configured = false, requests = 0;
            const gate = createDeferred();
            const message = { messageId: 'voice-1', conversationId: 'voice-chat', sequence: 1, senderType: 'person', senderId: conv.personId, type: 'voice', content: '[happy]你好[备注]', storyTime: '' };
            facade.query.messages = async () => ({ ok: true, page: { items: [message], hasMore: false } });
            facade.query.voiceBindings = async () => ({ ok: true, bindings: [{ personId: conv.personId, effectiveVoiceId: configured ? 'voice-id' : '' }] });
            facade.query.voiceRender = async () => ({ ok: true, render: { leaseId: 'ui-lease', url: 'blob:voice' } });
            facade.intent.releaseVoiceRender = async () => ({ ok: true });
            facade.intent.synthesizeVoice = async () => {
                requests += 1;
                if (requests === 1) { await gate.promise; return { ok: false, error: { code: 'voice_http_error', message: '不能显示的技术原因' } }; }
                message.voice = { assetId: 'saved-audio', durationMs: 3000 };
                return { ok: true, result: { message } };
            };
            const notices = [], errors = [];
            const app = createQQApp({ facade, scopeId: 'scope-add-contact-ui', getSettings: () => ({}), shell: { showToast: (text) => notices.push(text) }, onError: (e) => errors.push(e) });
            const root = Object.assign(new SheetFakeElement('div'), { _rootConnected: true });
            try {
                app.mount(root); await flush();
                assert.equal(root.querySelector('.yuzi-qq-row-preview').textContent, '再见[备注]');
                await root.dispatch('click', { target: root.querySelector('[data-qq-chat="voice-chat"]') }); await flush();
                assert.ok(root.querySelector('[data-qq-voice="voice-1"]'));
                assert.ok(root.querySelectorAll('*').some((n) => n.textContent === '你好[备注]'));
                await root.dispatch('click', { target: root.querySelector('[data-qq-voice-transcript="voice-1"]') });
                assert.ok(root.querySelector('.yuzi-qq-voice-message').classList.contains('is-expanded'));
                await root.dispatch('click', { target: root.querySelector('[data-qq-voice="voice-1"]') }); await flush();
                assert.equal(requests, 0);
                assert.deepEqual(notices.splice(0), ['请先为发送者配置音色']);
                configured = true; await app.refresh(); await flush();
                assert.equal(requests, 0);
                await root.dispatch('click', { target: root.querySelector('[data-qq-voice="voice-1"]') }); await flush();
                assert.ok(root.querySelector('.yuzi-qq-voice-spinner') && root.querySelector('[data-qq-voice="voice-1"]').disabled === true);
                await root.dispatch('click', { target: root.querySelector('[data-qq-voice="voice-1"]') }); await flush();
                assert.equal(requests, 1);
                gate.resolve(); await flush();
                assert.deepEqual(notices, ['语音合成失败']);
                assert.equal(root.querySelector('.yuzi-qq-voice-spinner'), null);
                await root.dispatch('click', { target: root.querySelector('[data-qq-voice="voice-1"]') }); await flush();
                assert.equal(requests, 2);
                configured = false; await app.refresh(); await flush();
                assert.ok(root.querySelector('[data-qq-voice="voice-1"]'));
                assert.deepEqual(errors, []);
            } finally { app.destroy(); }
        }

        // 2b) Group member editor voice binding (regression when no group admin actions exist)
        {
            const layerHost = Object.assign(new SheetFakeElement('div'), { _rootConnected: true });
            const unregisterHost = registerPhoneTemporaryLayerHost(layerHost);
            const memberId = 'person-regular-member';
            const groupConv = {
                conversationId: 'group-voice-chat', kind: 'group', platform: 'qq', status: 'active',
                title: '普通成员群', groupId: 'group-voice-chat', canSend: true, request: { phase: 'idle' }, injection: {},
                group: {
                    groupId: 'group-voice-chat', name: '普通成员群', status: 'active', ownerId: 'person-owner',
                    adminIds: [], memberIds: ['person-owner', memberId],
                    members: [{ personId: 'person-owner', formalName: '群主', voiceId: '' }, { personId: memberId, formalName: '普通群友', voiceId: '' }],
                    selfRole: 'member', selfExited: false, mutes: {},
                },
            };
            const { facade } = createFakeFacade({ initialConversations: [groupConv] });
            const voiceUpdates = [], errors = [];
            facade.query.voiceLibrary = async () => ({ ok: true, entries: [{ entryId: 'entry-1', name: '清冷男声', voiceId: 'voice-member-1' }] });
            facade.query.voiceBindings = async () => ({ ok: true, bindings: [{ personId: memberId, voiceId: '', effectiveVoiceId: '' }] });
            facade.intent.updatePersonVoice = async (input) => {
                voiceUpdates.push({ ...input });
                const target = groupConv.group.members.find((m) => m.personId === input.personId);
                if (target) target.voiceId = input.voiceId;
                return { ok: true, person: { personId: input.personId, formalName: '普通群友', voiceId: input.voiceId } };
            };
            const app = createQQApp({ facade, scopeId: 'scope-group-member-voice', getSettings: () => ({}), shell: { showToast: () => {} }, onError: (e) => errors.push(e) });
            const root = Object.assign(new SheetFakeElement('div'), { _rootConnected: true });
            try {
                app.mount(root); await flush();
                await root.dispatch('click', { target: root.querySelector('[data-qq-chat="group-voice-chat"]') }); await flush();
                await root.dispatch('click', { target: root.querySelector('[data-qq-conversation-detail="group-voice-chat"]') }); await flush();
                await root.dispatch('click', { target: root.querySelector(`[data-qq-group-member-profile="${memberId}"]`) }); await flush();
                const editBtn = root.querySelector(`[data-qq-group-member-edit="${memberId}"]`);
                assert.ok(editBtn, '普通群成员资料页必须保留编辑资料按钮');
                await root.dispatch('click', { target: editBtn }); await flush();
                assert.equal(root.querySelectorAll('[data-qq-group-member-action]').length, 0);
                const voiceRow = root.querySelector(`[data-qq-group-member-voice="${memberId}"]`);
                assert.ok(voiceRow, '无群管理动作时，群成员编辑资料页也必须渲染角色音色绑定行');
                assert.equal(voiceRow.querySelector('.phone-ios-row-value')?.textContent, '未配置');
                await voiceRow.click(); await flush();
                const option = layerHost.querySelectorAll('[data-option-index]').find((b) => b.textContent.includes('清冷男声'));
                assert.ok(option, '点击群成员音色行应弹出音色仓库选择器');
                await option.click(); await flush();
                assert.deepEqual(voiceUpdates, [{ personId: memberId, voiceId: 'voice-member-1' }]);
                assert.equal(voiceRow.querySelector('.phone-ios-row-value')?.textContent, '清冷男声');
                assert.deepEqual(errors, []);
            } finally {
                app.destroy();
                unregisterHost();
            }
        }
    });
}

runSuite('qq-voice-synthesis-contract', [
    ['Fish client, emotion tags & voice settings normalization', testFishClientEmotionTagsAndSettings],
    ['voice asset lifecycle, person bindings & Facade boundary', testVoiceLifecycleBindingsAndFacadeBoundary],
    ['voice library import, preview without chat, failure retry & 25-tag protocols', testVoiceLibraryRuntimeImportPreviewAndProtocols],
    ['voice playback controller, bubble UX & group member voice binding', testVoiceUiPlaybackAndGroupMemberBinding],
]);
