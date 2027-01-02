const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { assert, ROOT, importModule, readSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred: deferred } = require('./helpers/deferred.cjs');
const { installFakeDom, FakeElement } = require('./helpers/qq-ui-fixture.cjs');

function scopeSession(scopeId) {
    const controller = new AbortController();
    let current = true;
    const session = Object.freeze({
        scopeId, signal: controller.signal,
        isCurrent() { return current && !controller.signal.aborted; },
        assertCurrent() {
            if (session.isCurrent()) return session;
            throw Object.assign(new Error(`QQ scope ${scopeId} is no longer current`), { code: 'scope_inactive' });
        },
    });
    return { session, revoke() { current = false; controller.abort('scope-changed'); } };
}

function makeSettingsSnapshot(label) {
    return {
        activeApiPresetId: `api-${label}`, privateReplyPresetId: `reply-${label}`, privateProactivePresetId: `proactive-${label}`,
        groupReplyPresetId: `group-reply-${label}`, groupProactivePresetId: `group-proactive-${label}`,
        hostContextTurns: 4, conversationHistoryLimit: 12,
        proactive: { enabled: true, everyTurns: 3, privateWeight: 50 },
        worldbook: {
            enabled: true, bookName: `book-${label}`, timeWindow: { mode: 'relative', value: 2, unit: 'day' },
            injectionCount: 30, light: 'green', depth: 8, keywords: [`key-${label}`],
        },
    };
}

async function testGlobalRuntimeStorageAndSessionGuards() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2GlobalRuntimeSettings } = await importModule('modules/qq-v2/application/global-runtime-settings.js');

    // 1) Initial migration from scope + cross-scope sharing + injectionCount validation
    {
        const stateStore = createMemoryQQV2StateStore();
        const repository = createQQV2Repository({ stateStore });
        await repository.ensureScope('scope-a');
        await repository.ensureScope('scope-b');
        await stateStore.transact((state) => {
            Object.assign(state.scopes['scope-a'].settings, {
                activeApiPresetId: 'legacy-api', privateReplyPresetId: 'legacy-reply', privateProactivePresetId: 'legacy-proactive',
                hostContextTurns: 0, conversationHistoryLimit: 0, proactive: { enabled: true, everyTurns: 4 },
                worldbook: { bookName: 'scope-a-book', timeWindow: { mode: 'relative', value: 2, unit: 'day' }, light: 'green', depth: 0, keywords: ['Legacy', 'legacy', ' dawn '] },
            });
            state.sharedResources.worldbookInjectionEnabled = true;
        });
        const runtimeSettings = createQQV2GlobalRuntimeSettings({ stateStore });
        assert.deepEqual(await runtimeSettings.get('scope-a'), {
            sendButtonEnabled: false, activeApiPresetId: 'legacy-api', privateReplyPresetId: 'legacy-reply',
            privateProactivePresetId: 'legacy-proactive', groupReplyPresetId: 'builtin-group-reply',
            groupProactivePresetId: 'builtin-group-proactive', assistantReplyPresetId: 'builtin-assistant-reply',
            hostContextTurns: 0, conversationHistoryLimit: 0, hostContextExtractTag: 'content', hostContextExcludeTags: [],
            worldbook: { enabled: true, timeWindow: { mode: 'relative', value: 2, unit: 'day' }, injectionCount: 30, light: 'green', depth: 0, keywords: ['Legacy', 'dawn'] },
            proactive: { enabled: true, everyTurns: 4, privateWeight: 50 },
            voice: { baseUrl: 'https://api.fish.audio/v1', model: 's2.1-pro-free', directFetch: false, apiKeySaved: false, timeoutMs: 120000 },
        });
        const migratedB = await runtimeSettings.get('scope-b');
        assert.equal(migratedB.activeApiPresetId, 'legacy-api');
        assert.equal(migratedB.worldbook.bookName, undefined);

        await runtimeSettings.update('scope-b', {
            activeApiPresetId: 'api-global', privateReplyPresetId: 'reply-global', privateProactivePresetId: 'proactive-global',
            groupReplyPresetId: 'group-reply-global', groupProactivePresetId: 'group-proactive-global',
            hostContextTurns: 7, conversationHistoryLimit: 21,
            worldbook: { enabled: false, bookName: 'must-stay-in-scope', timeWindow: { mode: 'all' }, injectionCount: 30, light: 'blue', depth: 13, keywords: ['north', 'North', 'dawn'] },
            proactive: { enabled: true, everyTurns: 2, privateWeight: 10 },
        });
        const scopeA = await runtimeSettings.get('scope-a');
        assert.equal(scopeA.activeApiPresetId, 'api-global');
        assert.equal(scopeA.hostContextTurns, 7);
        assert.equal(scopeA.conversationHistoryLimit, 21);
        assert.deepEqual(scopeA.worldbook, { enabled: false, timeWindow: { mode: 'all' }, injectionCount: 30, light: 'blue', depth: 13, keywords: ['north', 'dawn'] });
        assert.equal(scopeA.worldbook.bookName, undefined);
        assert.equal((await runtimeSettings.get('scope-b')).privateReplyPresetId, 'reply-global');
        assert.equal(scopeA.groupReplyPresetId, 'group-reply-global');
        assert.equal(scopeA.groupProactivePresetId, 'group-proactive-global');
        assert.deepEqual(scopeA.proactive, { enabled: true, everyTurns: 2, privateWeight: 10 });
        assert.deepEqual((await runtimeSettings.get('scope-b')).proactive, { enabled: true, everyTurns: 2, privateWeight: 10 });
        await runtimeSettings.update('scope-a', { worldbook: { injectionCount: 0 } });
        assert.equal((await runtimeSettings.get('scope-b')).worldbook.injectionCount, 0);
        await assert.rejects(() => runtimeSettings.update('scope-a', { worldbook: { injectionCount: -1 } }), /worldbook\.injectionCount must be a non-negative integer/);
        await runtimeSettings.update('scope-a', { worldbook: { injectionCount: 30 } });
        const migratedState = await stateStore.read();
        assert.equal(Object.hasOwn(migratedState.scopes['scope-a'].settings, 'proactive'), false);
        assert.equal(Object.hasOwn(migratedState.scopes['scope-b'].settings, 'proactive'), false);
        await runtimeSettings.update('scope-a', { proactive: { everyTurns: 3 } });
        assert.deepEqual((await runtimeSettings.get('scope-b')).proactive, { enabled: true, everyTurns: 3, privateWeight: 10 });
        assert.equal(await runtimeSettings.clearPresetReferences('scope-a', 'api-global', ['activeApiPresetId']), 1);
        assert.equal((await runtimeSettings.get('scope-b')).activeApiPresetId, '');
    }

    // 2) Existing shared record migration from current scope + legacy enabled flag
    {
        const stateStore = createMemoryQQV2StateStore();
        const repository = createQQV2Repository({ stateStore });
        await repository.ensureScope('scope-a');
        await repository.ensureScope('scope-b');
        await stateStore.transact((state) => {
            Object.assign(state.scopes['scope-b'].settings, {
                hostContextTurns: 0, conversationHistoryLimit: 0,
                worldbook: { bookName: 'scope-b-book', timeWindow: { mode: 'relative', value: 6, unit: 'hour' }, light: 'green', depth: 0, keywords: ['scope-b'] },
            });
            state.sharedResources['qq-v2.runtime-settings'] = {
                activeApiPresetId: 'existing-api', privateReplyPresetId: 'existing-reply',
                privateProactivePresetId: 'existing-proactive', proactive: { enabled: false, everyTurns: 8 },
            };
            state.sharedResources.worldbookInjectionEnabled = true;
        });
        const runtimeSettings = createQQV2GlobalRuntimeSettings({ stateStore });
        const migrated = await runtimeSettings.get('scope-b');
        assert.deepEqual(migrated, {
            sendButtonEnabled: false, activeApiPresetId: 'existing-api', privateReplyPresetId: 'existing-reply',
            privateProactivePresetId: 'existing-proactive', groupReplyPresetId: 'builtin-group-reply',
            groupProactivePresetId: 'builtin-group-proactive', assistantReplyPresetId: 'builtin-assistant-reply',
            hostContextTurns: 0, conversationHistoryLimit: 0, hostContextExtractTag: 'content', hostContextExcludeTags: [],
            worldbook: { enabled: true, timeWindow: { mode: 'relative', value: 6, unit: 'hour' }, injectionCount: 30, light: 'green', depth: 0, keywords: ['scope-b'] },
            proactive: { enabled: false, everyTurns: 8, privateWeight: 50 },
            voice: { baseUrl: 'https://api.fish.audio/v1', model: 's2.1-pro-free', directFetch: false, apiKeySaved: false, timeoutMs: 120000 },
        });
        assert.deepEqual(await runtimeSettings.get('scope-a'), migrated);
    }

    // 3) Queued update & stale initial migration reject revoked scope session
    {
        const stateStore = createMemoryQQV2StateStore();
        await createQQV2Repository({ stateStore }).ensureScope('scope-a');
        const runtimeSettings = createQQV2GlobalRuntimeSettings({ stateStore });
        await runtimeSettings.update('scope-a', { activeApiPresetId: 'baseline-api' });
        const started = deferred(), release = deferred();
        const blocker = stateStore.transact(async () => { started.resolve(); await release.promise; });
        await started.promise;
        const lease = scopeSession('scope-a');
        const update = runtimeSettings.update('scope-a', { activeApiPresetId: 'stale-api' }, { scopeSession: lease.session });
        const rejected = assert.rejects(update, (e) => e?.code === 'scope_inactive');
        lease.revoke(); release.resolve();
        await blocker; await rejected;
        assert.equal((await stateStore.read()).sharedResources['qq-v2.runtime-settings'].activeApiPresetId, 'baseline-api');
    }
    {
        const stateStore = createMemoryQQV2StateStore();
        await createQQV2Repository({ stateStore }).ensureScope('scope-a');
        const runtimeSettings = createQQV2GlobalRuntimeSettings({ stateStore });
        const lease = scopeSession('scope-a');
        lease.revoke();
        await assert.rejects(runtimeSettings.get('scope-a', { scopeSession: lease.session }), (e) => e?.code === 'scope_inactive');
        assert.equal(Object.hasOwn((await stateStore.read()).sharedResources, 'qq-v2.runtime-settings'), false);
    }
}

async function testDefaultSettingsMigrationContract() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');

    const scopeId = 'scope-legacy';
    const conversation = {
        conversationId: 'private-legacy', scopeId, kind: 'private', personId: 'person-legacy', groupId: '',
        status: 'active', remark: '', backgroundAssetId: '', unreadCount: 0, nextSequence: 1, lastSequence: 0, lastMessageId: '',
        injection: { enabled: false },
    };
    const stateStore = createMemoryQQV2StateStore({
        version: 2, sharedResources: {},
        scopes: {
            [scopeId]: {
                scopeId, selfProfile: {},
                people: { 'person-legacy': { personId: 'person-legacy', scopeId, formalName: 'Legacy', normalizedName: 'Legacy' } },
                conversations: { [conversation.conversationId]: conversation }, groups: {}, messages: {}, assets: {},
                settings: { privateReplyPresetId: '', privateProactivePresetId: '', hostContextTurns: 0, conversationHistoryLimit: 0, proactive: {}, worldbook: { enabled: true } },
            },
        },
    });
    const repository = createQQV2Repository({ stateStore });
    const migrated = await repository.ensureScope(scopeId);
    assert.equal(migrated.settingsVersion, 1);
    assert.equal(migrated.settings.hostContextTurns, 3);
    assert.equal(migrated.settings.conversationHistoryLimit, 100);
    assert.equal(migrated.settings.privateReplyPresetId, 'builtin-private-reply');
    assert.equal(migrated.settings.privateProactivePresetId, 'builtin-private-proactive');
    assert.equal(migrated.conversations[conversation.conversationId].injection.enabled, true);

    await stateStore.transact((state) => {
        state.scopes['scope-legacy-explicit-zero'] = {
            scopeId: 'scope-legacy-explicit-zero', people: {}, conversations: {}, groups: {}, messages: {}, assets: {},
            settings: { hostContextTurns: 0, conversationHistoryLimit: 20, proactive: {}, worldbook: {} },
        };
    });
    const preserved = await repository.ensureScope('scope-legacy-explicit-zero');
    assert.equal(preserved.settings.hostContextTurns, 0);
    assert.equal(preserved.settings.conversationHistoryLimit, 20);

    await repository.updateConversationInjection(scopeId, conversation.conversationId, { enabled: false });
    await repository.updateWorldbookSettings(scopeId, { enabled: false });
    await repository.updateWorldbookSettings(scopeId, { enabled: true });
    assert.equal((await repository.getConversation(scopeId, conversation.conversationId)).injection.enabled, false);

    await stateStore.transact((state) => {
        state.scopes[scopeId].settings.hostContextTurns = 0;
        state.scopes[scopeId].settings.conversationHistoryLimit = 0;
        state.scopes[scopeId].settings.privateReplyPresetId = '';
        state.scopes[scopeId].settings.privateProactivePresetId = '';
    });
    const explicitZeroes = await repository.getScope(scopeId);
    assert.equal(explicitZeroes.settings.hostContextTurns, 0);
    assert.equal(explicitZeroes.settings.conversationHistoryLimit, 0);
    assert.equal(explicitZeroes.settings.privateReplyPresetId, 'builtin-private-reply');
    assert.equal(explicitZeroes.settings.privateProactivePresetId, 'builtin-private-proactive');
    assert.equal((await repository.createPrivateConversation('scope-new', { name: 'New contact' })).conversation.injection.enabled, true);

    const runtime = createQQV2ProductionRuntime({
        host: {
            readScope: () => ({ scopeId: 'scope-runtime', chatId: 'chat', chatFile: 'chat', hostType: 'character', hostId: 'host' }),
            readUserIdentity: () => ({ name: 'User', avatar: '' }),
            readStoryTime: () => '', readStoryMessages: () => [], readRawContext: () => ({}),
        },
        stateStore: createMemoryQQV2StateStore(), cryptoApi: webcrypto,
        backend: { async generate() { return { content: '' }; }, async loadModels() { return []; } },
        worldbookGateway: { async loadBook() { return { entries: {} }; }, async saveBook() {} },
    });
    try {
        await runtime.initialize();
        const saved = await runtime.updateGlobalSettings({ scopeId: 'scope-runtime', settings: { privateReplyPresetId: '', privateProactivePresetId: '' } });
        assert.equal(saved.privateReplyPresetId, 'builtin-private-reply');
        assert.equal(saved.privateProactivePresetId, 'builtin-private-proactive');
    } finally {
        runtime.destroy();
    }
}

async function testSettingsUiSeamsClampAndCommPages() {
    const { __test__ } = await importModule('modules/qq-v2/ui/app.js');
    const { loadQQSettingsModel, saveQQSettings, createSettingsSaveQueue } = __test__;
    assert.equal(typeof loadQQSettingsModel, 'function');
    assert.equal(typeof saveQQSettings, 'function');
    assert.equal(typeof createSettingsSaveQueue, 'function');

    let scopeId = 'scope-a', failNextSave = false;
    const settingsByScope = new Map([
        ['scope-a', makeSettingsSnapshot('a')],
        ['scope-b', { ...makeSettingsSnapshot('b'), activeApiPresetId: 'api-a', privateReplyPresetId: 'reply-a', privateProactivePresetId: 'proactive-a', proactive: { enabled: true, everyTurns: 3, privateWeight: 50 } }],
    ]);
    const calls = [];
    const facade = {
        query: {
            async bootstrap() { calls.push(['bootstrap', scopeId]); return { ok: true, context: { scopeId }, globalSettings: settingsByScope.get(scopeId) }; },
            async currentContext() { calls.push(['currentContext', scopeId]); return { ok: true, context: { scopeId } }; },
        },
        intent: {
            async updateGlobalSettings(input) {
                calls.push(['updateGlobalSettings', input]);
                if (failNextSave) { failNextSave = false; return { ok: false, status: 'failed', error: { message: 'simulated save failure' } }; }
                assert.equal(input.scopeId, scopeId);
                settingsByScope.set(scopeId, { ...settingsByScope.get(scopeId), ...input.settings });
                return { ok: true, status: 'accepted', settings: settingsByScope.get(scopeId) };
            },
        },
    };

    const initial = await loadQQSettingsModel(facade);
    assert.equal(initial.ok && initial.scopeId === 'scope-a', true);
    assert.deepEqual(initial.groups, [
        { kind: 'reply', title: 'AI \u56de\u590d\u4e0e\u4e3b\u52a8\u6d88\u606f' },
        { kind: 'context', title: '\u4e0a\u4e0b\u6587' },
        { kind: 'worldbook', title: '\u4e16\u754c\u4e66\u6ce8\u5165' },
        { kind: 'image-library', title: '\u56fe\u7247\u8d44\u6599' },
    ]);
    assert.doesNotMatch(JSON.stringify(initial.groups), /theme/i);
    assert.equal(initial.settings.groupReplyPresetId, 'group-reply-a');
    assert.equal(initial.settings.groupProactivePresetId, 'group-proactive-a');
    assert.equal(initial.settings.proactive.privateWeight, 50);

    const uiSource = readSource('modules/qq-v2/ui/settings-pages.js');
    const controls = readSource('modules/qq-v2/ui/settings-controls.js');
    assert.match(controls, /const settingTimeWindow =/);
    assert.match(uiSource, /settingTimeWindow\(timeWindow\)/);
    assert.match(uiSource, /'injectionCount'/);

    assert.equal((await saveQQSettings(facade, {
        scopeId: initial.scopeId, kind: 'worldbook',
        values: { enabled: true, bookName: 'book-next', channelName: ' LINE ', timeWindowMode: 'relative', timeWindowValue: '6', timeWindowUnit: 'hour', injectionCount: '18', light: 'blue', depth: '11', keywords: 'north\u3001north\u3001 dawn ' },
    })).ok, true);
    assert.deepEqual(calls.at(-1), ['updateGlobalSettings', {
        scopeId: 'scope-a',
        settings: { worldbook: { enabled: true, bookName: 'book-next', channelName: 'LINE', timeWindow: { mode: 'relative', value: 6, unit: 'hour' }, injectionCount: 18, light: 'blue', depth: 11, keywords: ['north', 'dawn'] } },
    }]);

    for (const [patch, expected] of [
        [{ kind: 'reply', field: 'activeApiPresetId', values: { activeApiPresetId: 'api-next', privateReplyPresetId: 'must-not-overwrite', enabled: false } }, { activeApiPresetId: 'api-next' }],
        [{ kind: 'reply', field: 'privateWeight', values: { privateWeight: '10' } }, { proactive: { privateWeight: 10 } }],
        [{ kind: 'context', field: 'hostContextTurns', values: { hostContextTurns: '9', conversationHistoryLimit: 'must-not-overwrite' } }, { hostContextTurns: 9 }],
        [{ kind: 'worldbook', field: 'bookName', values: { bookName: 'scope-a-manual-book', enabled: false, timeWindowMode: 'all', light: 'blue', depth: '999', keywords: 'must-not-overwrite' } }, { worldbook: { bookName: 'scope-a-manual-book' } }],
        [{ kind: 'worldbook', field: 'light', values: { bookName: 'must-not-overwrite', light: 'green', depth: '777' } }, { worldbook: { light: 'green' } }],
        [{ kind: 'worldbook', field: 'timeWindowValue', values: { timeWindowMode: 'relative', timeWindowValue: '5', timeWindowUnit: 'day' } }, { worldbook: { timeWindow: { mode: 'relative', value: 5, unit: 'day' } } }],
        [{ kind: 'worldbook', field: 'injectionCount', values: { injectionCount: '24', timeWindowMode: 'all' } }, { worldbook: { injectionCount: 24 } }],
    ]) {
        assert.equal((await saveQQSettings(facade, { scopeId: initial.scopeId, ...patch })).ok, true);
        assert.deepEqual(calls.at(-1), ['updateGlobalSettings', { scopeId: 'scope-a', settings: expected }]);
    }

    const gate = deferred(), order = [];
    const enqueue = createSettingsSaveQueue();
    const s1 = enqueue(async () => { order.push('first:start'); await gate.promise; order.push('first:end'); });
    const s2 = enqueue(async () => { order.push('second:start'); order.push('second:end'); });
    await Promise.resolve();
    assert.deepEqual(order, ['first:start']);
    gate.resolve();
    await Promise.all([s1, s2]);
    assert.deepEqual(order, ['first:start', 'first:end', 'second:start', 'second:end']);

    failNextSave = true;
    const failed = await saveQQSettings(facade, { scopeId: initial.scopeId, kind: 'reply', values: { enabled: true, everyTurns: '2', privateProactivePresetId: 'proactive-next' } });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.message, 'simulated save failure');

    const writesBefore = calls.filter(([n]) => n === 'updateGlobalSettings').length;
    scopeId = 'scope-b';
    assert.deepEqual(await saveQQSettings(facade, { scopeId: initial.scopeId, kind: 'context', values: { hostContextTurns: '9', conversationHistoryLimit: '18' } }), { ok: false, status: 'stale', reason: 'scope-changed' });
    assert.equal(calls.filter(([n]) => n === 'updateGlobalSettings').length, writesBefore);
    const switched = await loadQQSettingsModel(facade);
    assert.equal(switched.scopeId === 'scope-b' && switched.settings.activeApiPresetId === 'api-a', true);

    await withGlobals({ document: undefined, window: undefined, requestAnimationFrame: undefined, cancelAnimationFrame: undefined, getComputedStyle: undefined }, async () => {
        installFakeDom();
        const { createSettingsPages } = await importModule('modules/qq-v2/ui/settings-pages.js');
        const { createCommAiContextPage, createCommProactivePage } = await importModule('modules/settings-app/pages/comm-settings.js');
        const { clampInputInt, clampInt } = await importModule('modules/settings-app/ui/page-helpers.js');

        assert.equal(clampInt('', 3, 0, 200), 3);
        assert.equal(clampInt('   ', 100, 0, 1000), 100);
        assert.equal(clampInt(null, 3, 0, 200), 3);
        assert.equal(clampInt(undefined, 3, 0, 200), 3);
        assert.equal(clampInt(Number.NaN, 3, 0, 200), 3);
        assert.equal(clampInt('0', 3, 0, 200), 0);
        assert.equal(clampInt(' 12.9 ', 3, 0, 200), 12);
        const clearedInput = { value: '' };
        assert.equal(clampInputInt(clearedInput, 3, 0, 200), 3);
        assert.equal(clearedInput.value, '3');

        const contextInputs = new Map([['#yuzi-ctx-turns', new FakeElement('input')], ['#yuzi-ctx-extract', new FakeElement('input')], ['#yuzi-ctx-exclude', new FakeElement('input')], ['#yuzi-ctx-limit', new FakeElement('input')]]);
        const contextContainer = new FakeElement();
        contextContainer.querySelector = (s) => contextInputs.get(s) || null;
        contextContainer.querySelectorAll = () => [];
        const contextSaves = [];
        const contextPage = createCommAiContextPage({
            container: contextContainer, state: {}, render() {},
            facade: { query: { bootstrap: facade.query.bootstrap }, intent: { async updateGlobalSettings(input) { contextSaves.push(input); return { ok: true, status: 'accepted', settings: input.settings }; } } },
        });
        contextPage.mount(); await new Promise(setImmediate);
        contextInputs.get('#yuzi-ctx-turns').value = '';
        contextInputs.get('#yuzi-ctx-limit').value = '   ';
        contextInputs.get('#yuzi-ctx-extract').value = 'content';
        contextInputs.get('#yuzi-ctx-exclude').value = '';
        await contextInputs.get('#yuzi-ctx-turns').dispatch('change'); await new Promise(setImmediate);
        assert.equal(contextInputs.get('#yuzi-ctx-turns').value, '3');
        assert.equal(contextInputs.get('#yuzi-ctx-limit').value, '100');
        assert.equal(contextSaves.at(-1)?.settings?.hostContextTurns, 3);
        assert.equal(contextSaves.at(-1)?.settings?.conversationHistoryLimit, 100);
        contextInputs.get('#yuzi-ctx-turns').value = '0';
        await contextInputs.get('#yuzi-ctx-turns').dispatch('change'); await new Promise(setImmediate);
        assert.equal(contextSaves.at(-1)?.settings?.hostContextTurns, 0);
        contextPage.dispose();

        const requests = [];
        const options = { include: ['apiPresets', 'promptPresets'], presetNamesOnly: true };
        const container = new FakeElement();
        const comm = createCommProactivePage({
            container, state: {}, render() {},
            facade: { query: { bootstrap: facade.query.bootstrap, async sharedResources(input) { requests.push(input); return { ok: true, apiPresets: [{ presetId: 'api-a', name: '当前连接' }], promptPresets: [{ presetId: 'reply-a', name: '私聊指令' }] }; } } },
        });
        comm.mount(); await new Promise(setImmediate);
        assert.match(container.innerHTML, /当前连接/);
        assert.match(container.innerHTML, /私聊指令/);
        comm.dispose();
        assert.deepEqual(requests, [options]);

        const pages = createSettingsPages({
            facade: { query: { bootstrap: facade.query.bootstrap, sharedResources: async (input) => { requests.push(input); return { ok: false, error: { message: '预设不可用' } }; }, worldbooks: async () => { throw new Error('世界书不可用'); } } },
            isActive: () => true,
            makeSecondaryPage() { const main = new FakeElement('main'); return { main, content: main }; },
        });
        for (const [kind, message] of [['reply', '预设不可用'], ['worldbook', '世界书不可用']]) {
            const main = await pages.renderDetail(1, kind);
            assert.equal(main.querySelector('form'), null);
            assert.equal(main.querySelector('.yuzi-qq-settings-status').textContent, message);
        }
        assert.deepEqual(requests, [options, options]);
    });
}

async function testSettingsPresetFacadeAndApiPresetsReadonly() {
    // 1) Settings preset facade delegation & legacy database chain removal
    const { createQQV2PresetSettingsService } = await importModule('modules/settings-app/services/qq-v2-preset-facade.js');
    const calls = [];
    const resources = {
        ok: true, status: 'ready', apiPresets: [{ presetId: 'api-1', name: '主接口' }],
        promptPresets: [{ presetId: 'prompt-1', name: '私聊回复', isBuiltIn: true, messages: [] }],
        imageGenerationPresets: [{ presetId: 'image-preset-1', name: '生图转换', entries: [{ role: 'system', content: '只转换', enabled: true }] }],
        stickers: [],
    };
    const facade = { query: { async sharedResources() { calls.push(['sharedResources']); return resources; } }, intent: {} };
    const operations = [
        ['saveApiPreset', { preset: { name: '备用接口' } }],
        ['deleteApiPreset', { apiPresetId: 'api-1' }],
        ['loadModels', { apiPresetId: 'api-1' }],
        ['savePromptPreset', { preset: { name: '群聊回复', messages: [] } }],
        ['deletePromptPreset', { promptPresetId: 'prompt-1' }],
        ['restoreBuiltInPromptPreset', { promptPresetId: 'prompt-1' }],
        ['restoreAllBuiltInPromptPresets', undefined],
        ['importPromptPresets', { source: { presets: [] } }],
        ['exportPromptPreset', { promptPresetId: 'prompt-1' }],
        ['exportAllPromptPresets', undefined],
        ['importImageGenerationPresets', { source: { '生图转换': { entries: [{ role: 'system', content: '只转换' }] } } }],
        ['exportImageGenerationPreset', { imageGenerationPresetId: 'image-preset-1' }],
        ['deleteImageGenerationPreset', { imageGenerationPresetId: 'image-preset-1' }],
    ];
    for (const [method] of operations) {
        facade.intent[method] = async (input) => { calls.push([method, input]); return { ok: true, status: 'accepted', method }; };
    }
    const service = createQQV2PresetSettingsService({ getFacade: () => facade });
    assert.deepEqual(await service.readSharedResources(), resources);
    assert.deepEqual(calls, [['sharedResources']]);
    for (const [method, input] of operations) assert.deepEqual(await service[method](input), { ok: true, status: 'accepted', method });
    assert.deepEqual(calls.slice(1), operations);

    const home = readSource('modules/settings-app/layout/page-builders/overview-builders.js');
    const apiPage = readSource('modules/settings-app/pages/api-presets.js');
    const promptPage = readSource('modules/settings-app/pages/ai-instruction-presets.js');
    const settingsRender = readSource('modules/settings-app/render.js');
    const pageContexts = readSource('modules/settings-app/page-renderers/page-context-builders.js');
    const presetRenderers = readSource('modules/settings-app/page-renderers/preset-renderers.js');
    assert.match(home, /['"]api_presets['"]/);
    assert.match(home, /['"]ai_instruction_presets['"]/);
    for (const needle of ["entry: 'database'", 'phone-db-preset-quick-select', 'phone-top-trigger-update', '手动更新']) assert.equal(home.includes(needle), false);
    assert.match(apiPage, /phone-api-preset-select/);
    assert.match(apiPage, /phone-api-preset-new-btn/);
    assert.equal(apiPage.includes('phone-db-'), false);
    assert.match(promptPage, /phone-ai-instruction-preset-select/);
    assert.match(promptPage, /phone-ai-instruction-new-btn/);
    assert.match(promptPage, /phone-ai-message-name/);
    for (const needle of ['phone-ai-instruction-new-kind', 'private-reply', 'private-proactive', 'group-reply', 'group-proactive', '../../qq/data/', '__new__']) assert.equal(promptPage.includes(needle), false);
    assert.match(settingsRender, /qqV2PresetSettingsService/);
    assert.match(settingsRender, /pageRenderers\.pages\[nextMode\]/);
    assert.equal(settingsRender.includes("mode === 'database'"), false);
    assert.equal(settingsRender.includes('dataConfig:'), false);
    assert.match(pageContexts, /qqV2Presets/);
    assert.match(presetRenderers, /api_presets/);
    for (const legacyPath of [
        'modules/settings-app/pages/database.js', 'modules/settings-app/services/database-page-controller.js',
        'modules/settings-app/services/db-config-runtime.js', 'modules/settings-app/services/db-presets.js',
        'modules/settings-app/layout/page-builders/data-builders.js', 'modules/settings-app/page-renderers/data-config-renderers.js',
        'modules/settings-app/services/manual-update.js', 'modules/phone-core/data-api/config-repository.js',
        'modules/phone-core/data-api/preset-repository.js',
    ]) {
        assert.equal(fs.existsSync(path.join(ROOT, legacyPath)), false, `旧数据库设置链必须删除：${legacyPath}`);
    }

    // 2) API presets readonly option & deduplicated save (absorbed from check-api-presets-readonly-contract)
    const { createApiPresetsPage } = await importModule('modules/settings-app/pages/api-presets.js');
    const fields = new Map();
    const container = {
        innerHTML: '', querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
        querySelector(selector) { if (!fields.has(selector)) fields.set(selector, { value: '' }); return fields.get(selector); },
    };
    let page;
    const requests = [], notifications = [], saved = [];
    page = createApiPresetsPage({
        container, render() { page.update(); },
        pageRuntime: { addEventListener(target, type, handler) { target[type] = handler; } },
        showToast(_c, msg) { notifications.push(msg); },
        qqV2PresetService: {
            async readSharedResources(input) {
                requests.push(input);
                return { ok: true, apiPresets: [{ presetId: 'qq-v2.database-current-api', name: '数据库当前 API', readOnly: true }, ...saved], promptPresets: [], stickers: [] };
            },
            async saveApiPreset({ preset }) {
                const apiPreset = { presetId: 'new', name: preset.name, hasApiKey: true };
                saved.push(apiPreset);
                return { ok: true, apiPreset };
            },
        },
    });
    page.mount();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    assert.match(container.innerHTML, /数据库当前 API（只读）/);
    assert.match(container.innerHTML, /<option value="qq-v2\.database-current-api"[^>]*disabled[^>]*>/);
    container.querySelector('#phone-api-preset-name').value = '新接口';
    container.querySelector('#phone-api-preset-key').value = 'sample-input';
    container.querySelector('#phone-api-preset-save-btn').click();
    container.querySelector('#phone-api-preset-save-btn').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(requests, [{ include: ['apiPresets'] }, { include: ['apiPresets'] }]);
    assert.deepEqual(notifications, ['API 预设已保存']);
    assert.equal(saved.length, 1);
    assert.match(container.innerHTML, /<option value="new" selected/);
    assert.doesNotMatch(container.innerHTML, /sample-input/);
    page.dispose();
}

runSuite('qq-global-settings-contract', [
    ['global runtime storage, migration & scope session guards', testGlobalRuntimeStorageAndSessionGuards],
    ['default settings migration contract', testDefaultSettingsMigrationContract],
    ['settings UI seams, int clamping & comm settings pages', testSettingsUiSeamsClampAndCommPages],
    ['preset facade delegation & readonly API presets contract', testSettingsPresetFacadeAndApiPresetsReadonly],
]);
