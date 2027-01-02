const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');

const ROOT = process.cwd();

function importModule(relativePath) {
    const href = pathToFileURL(path.join(ROOT, relativePath)).href;
    return import(`${href}?contract=${Date.now()}-${Math.random()}`);
}

function blob(text, type = 'image/png') {
    return new Blob([text], { type });
}

function createFaultInjectableIndexedDB() {
    const base = createMemoryIndexedDB();
    let failNextReadWrite = false;
    return {
        failNextWrite() {
            failNextReadWrite = true;
        },
        indexedDB: {
            open(name, version) {
                const req = base.open(name, version);
                const origAddEventListener = req.addEventListener.bind(req);
                const wrapDb = (db) => {
                    if (!db || db.__wrappedForFaults) return db;
                    const origTransaction = db.transaction.bind(db);
                    db.transaction = (names, mode) => {
                        const tx = origTransaction(names, mode);
                        if (failNextReadWrite && mode === 'readwrite') {
                            failNextReadWrite = false;
                            let abortScheduled = false;
                            const origObjectStore = tx.objectStore.bind(tx);
                            tx.objectStore = (storeName) => {
                                const store = origObjectStore(storeName);
                                const origPut = store.put.bind(store);
                                store.put = (value) => {
                                    const putReq = origPut(value);
                                    if (!abortScheduled) {
                                        abortScheduled = true;
                                        setTimeout(() => tx.abort(), 0);
                                    }
                                    return putReq;
                                };
                                return store;
                            };
                        }
                        return tx;
                    };
                    db.__wrappedForFaults = true;
                    return db;
                };
                req.addEventListener = (type, listener, opts) => {
                    if (type === 'success') {
                        return origAddEventListener(type, (event) => {
                            wrapDb(req.result);
                            listener(event);
                        }, opts);
                    }
                    return origAddEventListener(type, listener, opts);
                };
                return req;
            },
        },
    };
}

function createMinimalMockStateStore(baseStore) {
    let readCount = 0;
    return {
        get readCount() {
            return readCount;
        },
        resetReadCount() {
            readCount = 0;
        },
        async read() {
            readCount += 1;
            return baseStore.read();
        },
        transact(mutator) {
            return baseStore.transact(mutator);
        },
        readMedia(key) {
            return baseStore.readMedia(key);
        },
    };
}

async function verifyReadSliceBehavior(createStore, label) {
    const store = createStore();
    try {
        await store.transact((draft) => {
            draft.scopes['scope-a'] = {
                scopeId: 'scope-a',
                nested: { value: 'original', list: [1, 2, 3] },
            };
            draft.scopes['scope-b'] = {
                scopeId: 'scope-b',
                largePayload: Array.from({ length: 200 }, (_, i) => ({ id: i, text: 'x'.repeat(64) })),
            };
            draft.sharedResources['pref-key'] = { enabled: true, tags: ['a'] };
        });

        // 1. Mutation isolation on returned slice
        const slice = await store.readSlice((state) => state.scopes['scope-a']);
        assert.deepEqual(slice, {
            scopeId: 'scope-a',
            nested: { value: 'original', list: [1, 2, 3] },
        }, `${label}: readSlice should return matching scope`);
        slice.nested.value = 'mutated';
        slice.nested.list.push(999);
        const freshSlice = await store.readSlice((state) => state.scopes['scope-a']);
        assert.deepEqual(freshSlice.nested, { value: 'original', list: [1, 2, 3] },
            `${label}: mutating returned slice must not mutate store state`);

        // 2. readSlice does NOT clone the full root (and skips structuredClone for primitives/null/undefined)
        const originalStructuredClone = globalThis.structuredClone;
        const clonedTargets = [];
        globalThis.structuredClone = (value, ...rest) => {
            clonedTargets.push(value);
            return originalStructuredClone(value, ...rest);
        };
        try {
            const primitive = await store.readSlice((state) => state.scopes['scope-a'].nested.value);
            assert.equal(primitive, 'original');
            assert.equal(await store.readSlice(() => null), null);
            assert.equal(await store.readSlice(() => undefined), undefined);
            assert.equal(await store.readSlice(() => 42), 42);
            assert.equal(await store.readSlice(() => true), true);
            assert.equal(clonedTargets.length, 0,
                `${label}: readSlice must skip structuredClone for primitives/null/undefined`);

            const picked = await store.readSlice((state) => state.sharedResources['pref-key']);
            assert.deepEqual(picked, { enabled: true, tags: ['a'] });
            assert.equal(clonedTargets.length, 1,
                `${label}: readSlice should only structuredClone the selected slice`);
            assert.equal(Object.hasOwn(clonedTargets[0], 'scopes'), false,
                `${label}: readSlice must never structuredClone the root document`);

            // read() still returns a full root clone
            const fullRoot = await store.read();
            assert.equal(Object.hasOwn(fullRoot.scopes, 'scope-a'), true);
            assert.equal(Object.hasOwn(fullRoot.scopes, 'scope-b'), true);
            assert.equal(Object.hasOwn(clonedTargets.at(-1), 'scopes'), true,
                `${label}: read() must still clone the full root`);
        } finally {
            globalThis.structuredClone = originalStructuredClone;
        }

        // 3. readSlice waits for pending transactions
        let releaseTx;
        const txEntered = new Promise((resolve) => {
            store.transact(async (draft) => {
                resolve();
                await new Promise((done) => { releaseTx = done; });
                draft.sharedResources['pref-key'].enabled = false;
            });
        });
        await txEntered;
        const waitingRead = store.readSlice((state) => state.sharedResources['pref-key'].enabled);
        releaseTx();
        assert.equal(await waitingRead, false, `${label}: readSlice must await pending transactions`);

        // 4. Rejects non-function selector
        await assert.rejects(() => store.readSlice(null), TypeError);
    } finally {
        await store.close();
    }
}

async function testReadSliceOnBothStores() {
    const {
        createMemoryQQV2StateStore,
        createIndexedDbQQV2StateStore,
    } = await importModule('modules/qq-v2/storage/state-store.js');

    await verifyReadSliceBehavior(() => createMemoryQQV2StateStore(), 'memory-store');
    await verifyReadSliceBehavior(
        () => createIndexedDbQQV2StateStore({ indexedDB: createMemoryIndexedDB() }),
        'indexeddb-store',
    );
}

async function testSharedResourceStorageUsesReadSliceAndFallsBack() {
    const {
        createMemoryQQV2StateStore,
        createQQV2SharedResourceStorage,
    } = await importModule('modules/qq-v2/storage/state-store.js');

    // Store WITH readSlice
    const base = createMemoryQQV2StateStore();
    let fullReads = 0;
    let sliceReads = 0;
    const instrumented = {
        ...base,
        async read() {
            fullReads += 1;
            return base.read();
        },
        async readSlice(selector) {
            sliceReads += 1;
            return base.readSlice(selector);
        },
    };
    const storage = createQQV2SharedResourceStorage({ stateStore: instrumented });
    await storage.set('qq-v2.resources.test', { items: ['alpha'] });
    fullReads = 0;
    sliceReads = 0;
    const loaded = await storage.get('qq-v2.resources.test');
    assert.deepEqual(loaded, { items: ['alpha'] });
    assert.equal(sliceReads, 1, 'shared resource storage get() must use readSlice when available');
    assert.equal(fullReads, 0, 'shared resource storage get() must not call read() when readSlice exists');
    loaded.items.push('mutated');
    assert.deepEqual(await storage.get('qq-v2.resources.test'), { items: ['alpha'] });

    // Minimal mock store WITHOUT readSlice
    const mockStore = createMinimalMockStateStore(createMemoryQQV2StateStore());
    const fallbackStorage = createQQV2SharedResourceStorage({ stateStore: mockStore });
    await fallbackStorage.set('qq-v2.resources.fallback', { ok: true });
    mockStore.resetReadCount();
    assert.deepEqual(await fallbackStorage.get('qq-v2.resources.fallback'), { ok: true });
    assert.equal(mockStore.readCount, 1, 'shared resource storage get() must fall back to read() on minimal mock store');
}

async function testCachedMediaKeysDeletionAndWriteFailureRecovery() {
    const {
        createMemoryQQV2StateStore,
        createIndexedDbQQV2StateStore,
    } = await importModule('modules/qq-v2/storage/state-store.js');

    // Memory store: orphan media deletion + mutator failure safety
    const memStore = createMemoryQQV2StateStore({
        version: 2,
        scopes: {
            'scope-a': {
                assets: {
                    a1: { assetId: 'a1', blob: blob('initial-blob') },
                },
                voiceAssets: {},
            },
        },
        sharedResources: {},
    });
    const initialKey = await memStore.readSlice((s) => s.scopes['scope-a'].assets.a1.mediaKey);
    assert.equal(await (await memStore.readMedia(initialKey)).text(), 'initial-blob');

    await memStore.transact((draft) => {
        draft.scopes['scope-a'].assets.a2 = { assetId: 'a2', blob: blob('second-blob') };
        delete draft.scopes['scope-a'].assets.a1;
    });
    const secondKey = await memStore.readSlice((s) => s.scopes['scope-a'].assets.a2.mediaKey);
    assert.equal(await memStore.readMedia(initialKey), null, 'memory store must delete orphaned initial media via cachedMediaKeys');
    assert.equal(await (await memStore.readMedia(secondKey)).text(), 'second-blob');

    await assert.rejects(() => memStore.transact((draft) => {
        delete draft.scopes['scope-a'].assets.a2;
        throw new Error('mutator-failed');
    }), /mutator-failed/);
    assert.equal(await (await memStore.readMedia(secondKey)).text(), 'second-blob',
        'memory store failed mutator must preserve media and cached keys');

    // IndexedDB store: orphan media deletion + write failure cache invalidation & recovery
    const faultIdb = createFaultInjectableIndexedDB();
    const idbStore = createIndexedDbQQV2StateStore({ indexedDB: faultIdb.indexedDB });
    try {
        await idbStore.transact((draft) => {
            draft.scopes['scope-a'] = {
                scopeId: 'scope-a',
                assets: {
                    img1: { assetId: 'img1', blob: blob('idb-img-1') },
                },
                voiceAssets: {
                    v1: { assetId: 'v1', blob: blob('idb-voice-1', 'audio/mpeg') },
                },
            };
            draft.sharedResources.imageLibraryAssets = {
                lib1: { assetId: 'lib1', blob: blob('idb-lib-1') },
            };
        });
        const keys = await idbStore.readSlice((s) => ({
            img1: s.scopes['scope-a'].assets.img1.mediaKey,
            v1: s.scopes['scope-a'].voiceAssets.v1.mediaKey,
            lib1: s.sharedResources.imageLibraryAssets.lib1.mediaKey,
        }));
        assert.equal(await (await idbStore.readMedia(keys.img1)).text(), 'idb-img-1');
        assert.equal(await (await idbStore.readMedia(keys.v1)).text(), 'idb-voice-1');
        assert.equal(await (await idbStore.readMedia(keys.lib1)).text(), 'idb-lib-1');

        // Normal cached-key orphan cleanup
        await idbStore.transact((draft) => {
            delete draft.scopes['scope-a'].voiceAssets.v1;
        });
        assert.equal(await idbStore.readMedia(keys.v1), null,
            'indexeddb store must delete orphaned voice blob using cachedMediaKeys');
        assert.equal(await (await idbStore.readMedia(keys.img1)).text(), 'idb-img-1');

        // Inject write failure while attempting to delete img1 and add img2
        faultIdb.failNextWrite();
        await assert.rejects(() => idbStore.transact((draft) => {
            delete draft.scopes['scope-a'].assets.img1;
            draft.scopes['scope-a'].assets.img2 = { assetId: 'img2', blob: blob('never-committed') };
        }));

        // Cache must have been invalidated; readSlice must reload persisted truth from IndexedDB
        const afterFailAssets = await idbStore.readSlice((s) => Object.keys(s.scopes['scope-a'].assets));
        assert.deepEqual(afterFailAssets, ['img1'],
            'indexeddb store must invalidate cache after failed write and reload committed state');
        assert.equal(await (await idbStore.readMedia(keys.img1)).text(), 'idb-img-1',
            'failed write must not delete committed media blob');

        // Subsequent successful transaction must still properly delete img1 & lib1 blobs (rebuilt cachedMediaKeys)
        await idbStore.transact((draft) => {
            delete draft.scopes['scope-a'].assets.img1;
            delete draft.sharedResources.imageLibraryAssets.lib1;
        });
        assert.equal(await idbStore.readMedia(keys.img1), null,
            'recovered store must delete img1 media blob on next transaction');
        assert.equal(await idbStore.readMedia(keys.lib1), null,
            'recovered store must delete lib1 media blob on next transaction');
    } finally {
        await idbStore.close();
    }
}

async function testRepositoryAndGlobalSettingsOnRealAndMockStores() {
    const {
        createMemoryQQV2StateStore,
        createIndexedDbQQV2StateStore,
    } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2GlobalRuntimeSettings } = await importModule('modules/qq-v2/application/global-runtime-settings.js');

    const runScenario = async (stateStore, label, expectReadSliceOnly = false) => {
        let fullReads = 0;
        let sliceReads = 0;
        const wrappedStore = expectReadSliceOnly
            ? {
                ...stateStore,
                async read() {
                    fullReads += 1;
                    return stateStore.read();
                },
                async readSlice(selector) {
                    sliceReads += 1;
                    return stateStore.readSlice(selector);
                },
            }
            : stateStore;

        const repository = createQQV2Repository({ stateStore: wrappedStore });
        const runtimeSettings = createQQV2GlobalRuntimeSettings({ stateStore: wrappedStore });

        await repository.ensureScope('scope-a', {
            scopeId: 'scope-a',
            hostType: 'character',
            hostId: 'alice',
            chatId: 'chat-a',
            chatFile: 'chat-a',
        });
        await repository.ensureScope('scope-b', {
            scopeId: 'scope-b',
            hostType: 'character',
            hostId: 'bob',
            chatId: 'chat-b',
            chatFile: 'chat-b',
        });
        await repository.markScopeHostDeletionPending('scope-b', true);
        const alice = await repository.createPrivateConversation('scope-a', { name: 'Alice' });
        const bob = await repository.createPrivateConversation('scope-a', { name: 'Bob' });
        const group = await repository.createGroupConversation('scope-a', {
            name: 'Slice Group',
            memberIds: [alice.person.personId, bob.person.personId],
        });
        const [msg1] = await repository.appendMessages('scope-a', alice.conversation.conversationId, [{
            senderId: alice.person.personId,
            senderType: 'person',
            type: 'voice',
            content: 'hello',
            storyTime: '2026-01-01 10:00',
        }]);
        const voiceSaved = await repository.saveMessageVoice('scope-a', alice.conversation.conversationId, msg1.messageId, {
            blob: blob('voice-data', 'audio/mpeg'),
            mimeType: 'audio/mpeg',
            durationMs: 1200,
            voiceId: 'v-alice',
            generatedAt: 1700000000000,
        });
        const scopeAsset = await repository.saveScopeAsset('scope-a', {
            conversationId: alice.conversation.conversationId,
            kind: 'background',
            blob: blob('bg-data'),
            mimeType: 'image/png',
        });
        const libAsset = await repository.saveImageLibraryAsset('scope-a', {
            library: 'avatar',
            blob: blob('lib-avatar'),
            mimeType: 'image/png',
        });
        const assistant = await repository.openAssistant('scope-a', { name: 'Helper' });
        await runtimeSettings.get('scope-a'); // complete initial migration

        fullReads = 0;
        sliceReads = 0;

        // Exercise all repository & global settings read paths
        assert.equal((await repository.getScope('scope-a')).scopeId, 'scope-a');
        assert.equal(await repository.getScope('missing-scope'), null);
        assert.deepEqual(await repository.getProactiveProgress('scope-a'), { counter: 0, lastStoryMessageKey: '' });
        assert.equal((await repository.listHostMetadata()).length, 2);
        assert.deepEqual(await repository.listPendingHostDeletionScopeIds(), ['scope-b']);
        assert.equal((await repository.getWorldbookSettings('scope-a')).channelName, 'QQ');
        assert.equal((await repository.listConversations('scope-a')).length, 4);
        assert.equal((await repository.listConversationSummaries('scope-a')).length, 4);
        assert.equal((await repository.getConversationSummary('scope-a', group.conversation.conversationId)).group.members.length, 2);
        assert.equal((await repository.getChatContextData('scope-a', alice.conversation.conversationId)).people.length, 3);
        assert.equal((await repository.getConversation('scope-a', alice.conversation.conversationId)).conversationId, alice.conversation.conversationId);
        assert.equal((await repository.getWorldbookProjectionData('scope-a', alice.conversation.conversationId)).messages.length, 1);
        assert.equal((await repository.getPerson('scope-a', alice.person.personId)).formalName, 'Alice');
        assert.equal((await repository.getCurrentProfile('scope-a')).messageTextColor, 'white');
        assert.equal((await repository.getGroup('scope-a', group.group.groupId)).name, 'Slice Group');
        assert.equal((await repository.listMessages('scope-a', alice.conversation.conversationId)).length, 1);
        assert.equal((await repository.findMessage('scope-a', alice.conversation.conversationId, msg1.messageId)).messageId, msg1.messageId);
        assert.equal((await repository.findMessageFacts('scope-a', [msg1.messageId])).length, 1);
        assert.equal((await repository.listMessagePage('scope-a', alice.conversation.conversationId)).items.length, 1);
        assert.equal(await (await repository.getVoiceAsset('scope-a', voiceSaved.voiceAssetId)).blob.text(), 'voice-data');
        assert.equal((await repository.listScopeAssets('scope-a', alice.conversation.conversationId)).length, 1);
        assert.equal((await repository.listExistingMediaAssets('scope-a', [
            { kind: 'media', assetId: scopeAsset.assetId },
            { kind: 'media', assetId: libAsset.assetId },
            { kind: 'voice', assetId: voiceSaved.voiceAssetId },
        ])).length, 3);
        assert.equal(await (await repository.getMediaAsset('scope-a', scopeAsset.assetId)).blob.text(), 'bg-data');
        assert.equal((await repository.listImageLibraryAssets('scope-a', 'avatar')).length, 1);
        assert.equal((await repository.listAssistantCharacters()).length >= 2, true);
        assert.deepEqual(
            await repository.listAssistantConversationTargets(assistant.conversation.assistantCharacterId),
            [{ scopeId: 'scope-a', conversationId: assistant.conversation.conversationId }],
        );
        assert.equal((await runtimeSettings.get('scope-a')).hostContextTurns, 3);

        if (expectReadSliceOnly) {
            assert.equal(fullReads, 0, `${label}: repository and global settings queries must use readSlice, not read()`);
            assert.ok(sliceReads >= 25, `${label}: expected readSlice to serve all read queries`);
        }
    };

    // 1. Real Memory store (instrumented to confirm readSlice path)
    await runScenario(createMemoryQQV2StateStore(), 'memory-store', true);

    // 2. Real IndexedDB store (instrumented to confirm readSlice path)
    const idbStore = createIndexedDbQQV2StateStore({ indexedDB: createMemoryIndexedDB() });
    try {
        await runScenario(idbStore, 'indexeddb-store', true);
    } finally {
        await idbStore.close();
    }

    // 3. Minimal mock store WITHOUT readSlice (only read, transact, readMedia)
    const mockStore = createMinimalMockStateStore(createMemoryQQV2StateStore());
    await runScenario(mockStore, 'minimal-mock-store', false);
    assert.ok(mockStore.readCount >= 25, 'minimal mock store without readSlice must fall back to read()');

    // 4. Verify read-only selectors NEVER mutate rawState on legacy un-normalized scopes
    const legacyStore = createMemoryQQV2StateStore({
        version: 2,
        sharedResources: {},
        scopes: {
            'scope-legacy': {
                scopeId: 'scope-legacy',
                people: {
                    p1: { personId: 'p1', scopeId: 'scope-legacy', formalName: 'Legacy' },
                },
                conversations: {
                    c1: {
                        conversationId: 'c1',
                        scopeId: 'scope-legacy',
                        kind: 'private',
                        personId: 'p1',
                        lastSequence: 1,
                        lastMessageId: 'm1',
                        injection: { enabled: false },
                    },
                },
                groups: {},
                messages: {
                    m1: {
                        messageId: 'm1',
                        conversationId: 'c1',
                        sequence: 1,
                        senderId: 'p1',
                        senderType: 'person',
                        type: 'text',
                        content: 'hi',
                    },
                },
                assets: {},
                settings: {
                    privateReplyPresetId: '',
                    hostContextTurns: 0,
                    conversationHistoryLimit: 0,
                },
            },
        },
    });
    const legacyRepo = createQQV2Repository({ stateStore: legacyStore });
    const rawBefore = JSON.stringify(await legacyStore.read());
    assert.equal((await legacyRepo.listAssistantCharacters()).length, 1);
    assert.equal((await legacyRepo.getConversation('scope-legacy', 'c1')).injection.enabled, true);
    assert.equal((await legacyRepo.getScope('scope-legacy')).settings.privateReplyPresetId, 'builtin-private-reply');
    const settingsOnly = await legacyRepo.getScope('scope-legacy', { settingsOnly: true });
    assert.deepEqual(settingsOnly.settings, (await legacyRepo.getScope('scope-legacy')).settings,
        '旧存档的精简设置保留预设、世界书与历史范围默认值');
    for (const key of ['people', 'groups', 'conversations', 'messages', 'assets']) {
        assert.equal(Object.hasOwn(settingsOnly, key), false);
    }
    assert.equal((await legacyRepo.listConversations('scope-legacy'))[0].injection.enabled, true);
    assert.equal((await legacyRepo.listConversationSummaries('scope-legacy'))[0].person.signature, '');
    assert.equal((await legacyRepo.listMessages('scope-legacy', 'c1'))[0].generatedImagePath, '');
    assert.equal((await legacyRepo.getProactiveProgress('scope-legacy')).counter, 0);
    const rawAfter = JSON.stringify(await legacyStore.read());
    assert.equal(rawAfter, rawBefore, 'read-only repository queries must never mutate raw store state');
}

function createSpyIndexedDB(beforePut) {
    const base = createMemoryIndexedDB();
    const ops = [];
    return {
        ops,
        clearOps() {
            ops.length = 0;
        },
        indexedDB: {
            open(name, version) {
                const req = base.open(name, version);
                const origAddEventListener = req.addEventListener.bind(req);
                const wrapDb = (db) => {
                    if (!db || db.__wrappedForSpy) return db;
                    const origTransaction = db.transaction.bind(db);
                    db.transaction = (names, mode) => {
                        const tx = origTransaction(names, mode);
                        const origObjectStore = tx.objectStore.bind(tx);
                        tx.objectStore = (storeName) => {
                            const store = origObjectStore(storeName);
                            const origPut = store.put.bind(store);
                            const origDelete = store.delete.bind(store);
                            store.put = (value) => {
                                ops.push({ op: 'put', storeName, key: value?.scopeId ?? value?.id });
                                beforePut?.(storeName);
                                return origPut(value);
                            };
                            store.delete = (key) => {
                                ops.push({ op: 'delete', storeName, key });
                                return origDelete(key);
                            };
                            return store;
                        };
                        return tx;
                    };
                    db.__wrappedForSpy = true;
                    return db;
                };
                req.addEventListener = (type, listener, opts) => {
                    if (type === 'success') {
                        return origAddEventListener(type, (event) => {
                            wrapDb(req.result);
                            listener(event);
                        }, opts);
                    }
                    return origAddEventListener(type, listener, opts);
                };
                return req;
            },
        },
    };
}

function idbRequest(req) {
    return new Promise((resolve, reject) => {
        req.addEventListener('success', () => resolve(req.result));
        req.addEventListener('error', () => reject(req.error || new Error('idb request failed')));
    });
}

function idbTxDone(tx) {
    return new Promise((resolve, reject) => {
        tx.addEventListener('complete', resolve);
        tx.addEventListener('abort', () => reject(new Error('idb tx aborted')));
        tx.addEventListener('error', () => reject(new Error('idb tx error')));
    });
}

async function openRawDb(indexedDB, name, version, onUpgrade) {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(name, version);
        req.addEventListener('upgradeneeded', (event) => onUpgrade?.(req.result, req.transaction, event));
        req.addEventListener('success', () => resolve(req.result));
        req.addEventListener('error', () => reject(new Error('open failed')));
    });
}

async function testLazyCopyOnAccessTransactIsolation() {
    const {
        createMemoryQQV2StateStore,
        createIndexedDbQQV2StateStore,
    } = await importModule('modules/qq-v2/storage/state-store.js');

    const runCheck = async (createStore, label) => {
        const store = createStore();
        try {
            await store.transact((draft) => {
                draft.scopes['scope-a'] = {
                    scopeId: 'scope-a',
                    nested: { value: 'a-initial' },
                    assets: { a1: { assetId: 'a1', blob: blob('blob-a1') } },
                };
                draft.scopes['scope-b'] = {
                    scopeId: 'scope-b',
                    marker: 'scope-b-untouched',
                    assets: { b1: { assetId: 'b1', blob: blob('blob-b1') } },
                };
                draft.sharedResources.heavyShared = {
                    marker: 'shared-untouched',
                    items: [1, 2, 3],
                };
            });

            const originalStructuredClone = globalThis.structuredClone;
            const clonedTargets = [];
            globalThis.structuredClone = (value, ...rest) => {
                clonedTargets.push(value);
                return originalStructuredClone(value, ...rest);
            };
            try {
                // 1. Mutating scope-a must NOT structuredClone scope-b or sharedResources or root
                await store.transact((draft) => {
                    assert.deepEqual(Object.keys(draft.scopes).sort(), ['scope-a', 'scope-b']);
                    assert.equal(Object.hasOwn(draft.scopes, 'scope-b'), true);
                    assert.equal('scope-b' in draft.scopes, true);
                    draft.scopes['scope-a'].nested.value = 'a-updated';
                });
                assert.equal(
                    clonedTargets.some((target) => target?.marker === 'scope-b-untouched'),
                    false,
                    `${label}: mutating scope-a in transact() must NOT structuredClone untouched scope-b`,
                );
                assert.equal(
                    clonedTargets.some((target) => target?.marker === 'shared-untouched' || Object.hasOwn(target || {}, 'heavyShared')),
                    false,
                    `${label}: pure scope transact() must NOT structuredClone untouched sharedResources`,
                );
                assert.equal(
                    clonedTargets.some((target) => target && Object.hasOwn(target, 'scopes') && Object.hasOwn(target, 'sharedResources')),
                    false,
                    `${label}: transact() must NOT structuredClone the full root document`,
                );
                assert.equal(await store.readSlice((s) => s.scopes['scope-a'].nested.value), 'a-updated');

                // 2. Mutating only sharedResources must NOT structuredClone any scope
                clonedTargets.length = 0;
                await store.transact((draft) => {
                    draft.sharedResources['pref-only'] = { enabled: true };
                });
                assert.equal(
                    clonedTargets.some((target) => target?.scopeId === 'scope-a' || target?.scopeId === 'scope-b'),
                    false,
                    `${label}: sharedResources-only transact() must NOT structuredClone any scope`,
                );
                assert.equal(
                    clonedTargets.some((target) => target?.marker === 'shared-untouched'),
                    false,
                    `${label}: setting one sharedResources key must NOT structuredClone untouched shared keys`,
                );
            } finally {
                globalThis.structuredClone = originalStructuredClone;
            }

            // 3. Self-reassignment & returning draft / draft.scopes / draft.sharedResources
            const returnedState = await store.transact((draft) => {
                draft.scopes = draft.scopes;
                draft.sharedResources = draft.sharedResources;
                return draft;
            });
            assert.equal(returnedState.scopes['scope-a'].nested.value, 'a-updated');
            assert.equal(returnedState.sharedResources['pref-only'].enabled, true);

            // 4. Deleting scope-a releases scope-a media without affecting scope-b media,
            //    and replacing draft.scopes deletes omitted scopes cleanly
            const keyA = await store.readSlice((s) => s.scopes['scope-a'].assets.a1.mediaKey);
            const keyB = await store.readSlice((s) => s.scopes['scope-b'].assets.b1.mediaKey);
            await store.transact((draft) => {
                delete draft.scopes['scope-a'];
            });
            assert.equal(await store.readSlice((s) => Object.hasOwn(s.scopes, 'scope-a')), false);
            assert.equal(await store.readMedia(keyA), null, `${label}: deleting scope must release its media`);
            assert.equal(await (await store.readMedia(keyB)).text(), 'blob-b1');

            await store.transact((draft) => {
                draft.scopes = { 'scope-c': { scopeId: 'scope-c', value: 123 } };
            });
            assert.deepEqual(await store.readSlice((s) => Object.keys(s.scopes)), ['scope-c']);
            assert.equal(await store.readMedia(keyB), null, `${label}: replacing draft.scopes must release dropped scope media`);
        } finally {
            await store.close();
        }
    };

    await runCheck(() => createMemoryQQV2StateStore(), 'memory-store');
    await runCheck(
        () => createIndexedDbQQV2StateStore({ indexedDB: createMemoryIndexedDB() }),
        'indexeddb-store',
    );
}

async function testIndexedDbPerScopeShardedWrites() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const spy = createSpyIndexedDB();
    const store = createIndexedDbQQV2StateStore({ indexedDB: spy.indexedDB });
    try {
        await store.transact((draft) => {
            draft.scopes['scope-a'] = {
                scopeId: 'scope-a',
                counter: 1,
                assets: { a1: { assetId: 'a1', blob: blob('a1-data') } },
            };
            draft.scopes['scope-b'] = {
                scopeId: 'scope-b',
                counter: 10,
                assets: { b1: { assetId: 'b1', blob: blob('b1-data') } },
            };
            draft.sharedResources['pref-key'] = { mode: 'init' };
        });

        spy.clearOps();
        await store.transact(draft => {
            assert.equal(draft.scopes['scope-b'].counter, 10);
            assert.equal(draft.sharedResources['pref-key'].mode, 'init');
        });
        assert.deepEqual(spy.ops, [], '仅读取草稿不应写回分片或共享资源');

        // 1. Mutating scope-a must ONLY put scope-a (not scope-b, not state/sharedResources)
        spy.clearOps();
        await store.transact((draft) => {
            assert.equal(draft.scopes['scope-b'].counter, 10);
            draft.scopes['scope-a'].counter = 2;
        });
        assert.deepEqual(
            spy.ops,
            [{ op: 'put', storeName: 'scopes', key: 'scope-a' }],
            'mutating scope-a in IndexedDB must ONLY call put on scope-a',
        );

        // 2. Mutating sharedResources must ONLY put state/sharedResources (no scopes writes)
        spy.clearOps();
        await store.transact((draft) => {
            draft.sharedResources['pref-key'].mode = 'updated';
        });
        assert.deepEqual(
            spy.ops,
            [{ op: 'put', storeName: 'state', key: 'sharedResources' }],
            'mutating sharedResources must ONLY put state/sharedResources',
        );

        // 3. Deleting scope-a must ONLY delete scope-a and its orphaned media
        const keyA = await store.readSlice((s) => s.scopes['scope-a'].assets.a1.mediaKey);
        const keyB = await store.readSlice((s) => s.scopes['scope-b'].assets.b1.mediaKey);
        spy.clearOps();
        await store.transact((draft) => {
            delete draft.scopes['scope-a'];
        });
        assert.deepEqual(
            spy.ops,
            [
                { op: 'delete', storeName: 'scopes', key: 'scope-a' },
                { op: 'delete', storeName: 'media', key: keyA },
            ],
            'deleting scope-a must ONLY delete scope-a and its media without touching scope-b',
        );
        await store.close();

        // Reopen on same IndexedDB to confirm sharded persistence round-trip
        const reopened = createIndexedDbQQV2StateStore({ indexedDB: spy.indexedDB });
        try {
            const full = await reopened.read();
            assert.deepEqual(Object.keys(full.scopes), ['scope-b']);
            assert.equal(full.scopes['scope-b'].counter, 10);
            assert.equal(full.sharedResources['pref-key'].mode, 'updated');
            assert.equal(await reopened.readMedia(keyA), null);
            assert.equal(await (await reopened.readMedia(keyB)).text(), 'b1-data');
        } finally {
            await reopened.close();
        }
    } finally {
        await store.close();
    }
}

async function testIndexedDbUpgradeV3AndV1ToV4() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');

    // 1. v3 -> v4 upgrade: legacy state/root migrates cleanly to scopes + state/sharedResources
    const v3Idb = createMemoryIndexedDB();
    const dbV3 = await openRawDb(v3Idb, 'yuzi-phone-qq-v2', 3, (db) => {
        if (!db.objectStoreNames.contains('state')) db.createObjectStore('state', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('ux_scopes')) db.createObjectStore('ux_scopes', { keyPath: 'scopeId' });
    });
    const seedV3Tx = dbV3.transaction(['state', 'media', 'ux_scopes'], 'readwrite');
    const seedV3Done = idbTxDone(seedV3Tx);
    seedV3Tx.objectStore('state').put({
        id: 'root',
        value: {
            version: 2,
            scopes: {
                'scope-a': {
                    scopeId: 'scope-a',
                    label: 'Alpha',
                    assets: {
                        imgA: { assetId: 'imgA', mediaKey: 'scope:scope-a:asset:imgA', size: 6 },
                    },
                },
                'scope-b': {
                    scopeId: 'scope-b',
                    label: 'Beta',
                    assets: {},
                },
            },
            sharedResources: {
                imageLibraryAssets: {
                    lib1: { assetId: 'lib1', mediaKey: 'shared:image:lib1', size: 7 },
                },
                'qq-v2.resources.pref': { theme: 'dark' },
            },
        },
    });
    seedV3Tx.objectStore('media').put({ id: 'scope:scope-a:asset:imgA', blob: blob('img-a!') });
    seedV3Tx.objectStore('media').put({ id: 'shared:image:lib1', blob: blob('lib-1!!') });
    seedV3Tx.objectStore('ux_scopes').put({ scopeId: 'scope-a', value: { draftText: 'hi' } });
    await seedV3Done;
    dbV3.close();

    const upgradedFromV3 = createIndexedDbQQV2StateStore({ indexedDB: v3Idb });
    try {
        const state = await upgradedFromV3.read();
        assert.deepEqual(Object.keys(state.scopes).sort(), ['scope-a', 'scope-b']);
        assert.equal(state.scopes['scope-a'].label, 'Alpha');
        assert.equal(state.scopes['scope-b'].label, 'Beta');
        assert.deepEqual(state.sharedResources['qq-v2.resources.pref'], { theme: 'dark' });
        assert.equal(await (await upgradedFromV3.readMedia('scope:scope-a:asset:imgA')).text(), 'img-a!');
        assert.equal(await (await upgradedFromV3.readMedia('shared:image:lib1')).text(), 'lib-1!!');
        assert.deepEqual(await upgradedFromV3.readUxScope('scope-a'), { draftText: 'hi' });

        // Inspect underlying v4 stores: scopes split out, sharedResources stored, legacy root removed
        const rawV4 = await openRawDb(v3Idb, 'yuzi-phone-qq-v2', 4);
        const inspectTx = rawV4.transaction(['state', 'scopes'], 'readonly');
        const inspectDone = idbTxDone(inspectTx);
        const [legacyRoot, sharedRow, scopeRows] = await Promise.all([
            idbRequest(inspectTx.objectStore('state').get('root')),
            idbRequest(inspectTx.objectStore('state').get('sharedResources')),
            idbRequest(inspectTx.objectStore('scopes').getAll()),
            inspectDone,
        ]);
        rawV4.close();
        assert.equal(legacyRoot, undefined, 'v3 -> v4 upgrade should delete legacy state/root record');
        assert.deepEqual(sharedRow.value['qq-v2.resources.pref'], { theme: 'dark' });
        assert.deepEqual(scopeRows.map((row) => row.scopeId).sort(), ['scope-a', 'scope-b']);

        // Orphan GC works on migrated v3 media keys
        await upgradedFromV3.transact((draft) => {
            delete draft.scopes['scope-a'].assets.imgA;
        });
        assert.equal(await upgradedFromV3.readMedia('scope:scope-a:asset:imgA'), null);
        assert.equal(await (await upgradedFromV3.readMedia('shared:image:lib1')).text(), 'lib-1!!');
    } finally {
        await upgradedFromV3.close();
    }

    // 2. v1 -> v4 direct upgrade: extracts inline blobs into media AND splits scopes
    const v1Idb = createMemoryIndexedDB();
    const dbV1 = await openRawDb(v1Idb, 'yuzi-phone-qq-v2', 1, (db) => {
        if (!db.objectStoreNames.contains('state')) db.createObjectStore('state', { keyPath: 'id' });
    });
    const seedV1Tx = dbV1.transaction(['state'], 'readwrite');
    const seedV1Done = idbTxDone(seedV1Tx);
    seedV1Tx.objectStore('state').put({
        id: 'root',
        value: {
            version: 1,
            scopes: {
                'scope-v1': {
                    scopeId: 'scope-v1',
                    assets: {
                        a1: { assetId: 'a1', blob: blob('v1-inline-scope') },
                    },
                },
            },
            sharedResources: {
                imageLibraryAssets: {
                    l1: { assetId: 'l1', blob: blob('v1-inline-lib') },
                },
            },
        },
    });
    await seedV1Done;
    dbV1.close();

    const upgradedFromV1 = createIndexedDbQQV2StateStore({ indexedDB: v1Idb });
    try {
        const state = await upgradedFromV1.read();
        const scopeAsset = state.scopes['scope-v1'].assets.a1;
        const libAsset = state.sharedResources.imageLibraryAssets.l1;
        assert.equal(Object.hasOwn(scopeAsset, 'blob'), false, 'v1 -> v4 upgrade must strip inline scope blob');
        assert.equal(Object.hasOwn(libAsset, 'blob'), false, 'v1 -> v4 upgrade must strip inline shared blob');
        assert.equal(await (await upgradedFromV1.readMedia(scopeAsset.mediaKey)).text(), 'v1-inline-scope');
        assert.equal(await (await upgradedFromV1.readMedia(libAsset.mediaKey)).text(), 'v1-inline-lib');
    } finally {
        await upgradedFromV1.close();
    }
}

async function testOpenCanRetry() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const indexedDB = createMemoryIndexedDB();
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => {
        indexedDB.open = open;
        const request = new EventTarget();
        queueMicrotask(() => request.dispatchEvent(new Event('error')));
        return request;
    };
    const store = createIndexedDbQQV2StateStore({ indexedDB });
    await assert.rejects(store.read());
    await store.transact(state => { state.scopes.retried = { count: 1 }; });
    await store.close();
    assert.equal((await store.read()).scopes.retried.count, 1);
    await store.close();
}

async function testSynchronousWriteFailureRollsBack() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    let fail = false;
    const spy = createSpyIndexedDB(name => {
        if (fail && name === 'scopes') throw new DOMException('bad scope', 'DataCloneError');
    });
    const store = createIndexedDbQQV2StateStore(spy);
    const write = count => store.transact(state => {
        state.sharedResources.pref = { count };
        state.scopes.chat = { count };
    });
    await write(1);
    fail = true;
    await assert.rejects(write(2), { name: 'DataCloneError' });
    await store.close();
    const restored = await store.read();
    assert.equal(restored.scopes.chat.count, 1);
    assert.equal(restored.sharedResources.pref.count, 1, '后续分片写入抛错时，已排队的共享资源写入也要撤销');
    await store.close();
}

async function testInterruptedV2UpgradeCanRetry() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const name = 'yuzi-phone-qq-v2';
    const indexedDB = createMemoryIndexedDB();
    const db = await openRawDb(indexedDB, name, 2, db => {
        db.createObjectStore('state', { keyPath: 'id' });
        db.createObjectStore('media', { keyPath: 'id' });
    });
    const tx = db.transaction(['state', 'media'], 'readwrite');
    const value = { version: 2, scopes: { A: { assets: { img: { mediaKey: 'key', size: 3 } } } }, sharedResources: {} };
    tx.objectStore('state').put({ id: 'root', value });
    tx.objectStore('media').put({ id: 'key', blob: blob('old') });
    await idbTxDone(tx);
    db.close();

    // 在旧记录已删除、升级事务尚未提交时中断，随后用同一个实例重试。
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (...args) => {
        indexedDB.open = open;
        const request = open(...args);
        request.addEventListener('upgradeneeded', () => {
            const upgrade = request.transaction;
            const getStore = upgrade.objectStore.bind(upgrade);
            upgrade.objectStore = key => {
                const store = getStore(key);
                const remove = store.delete;
                store.delete = id => {
                    const deletion = remove.call(store, id);
                    deletion.addEventListener('success', () => upgrade.abort());
                    return deletion;
                };
                return store;
            };
        });
        return request;
    };
    const store = createIndexedDbQQV2StateStore({ indexedDB });
    await assert.rejects(store.read());
    assert.deepEqual(await store.read(), value);
    assert.equal(await (await store.readMedia('key')).text(), 'old');
    await store.close();
}

async function testMalformedLegacyRootIsPreserved() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const name = 'yuzi-phone-qq-v2';
    for (const value of [
        { scopes: [{ messages: ['keep'] }] },
        { scopes: { chat: null } },
        { scopes: {}, sharedResources: ['keep'] },
    ]) {
        const indexedDB = createMemoryIndexedDB();
        const db = await openRawDb(indexedDB, name, 3, db => db.createObjectStore('state', { keyPath: 'id' }));
        const tx = db.transaction(['state'], 'readwrite');
        tx.objectStore('state').put({ id: 'root', value });
        await idbTxDone(tx);
        db.close();
        const store = createIndexedDbQQV2StateStore({ indexedDB });
        await assert.rejects(store.read());
        await store.close();
        const original = await openRawDb(indexedDB, name, 3);
        assert.equal(original.objectStoreNames.contains('scopes'), false);
        const state = original.transaction(['state'], 'readonly').objectStore('state');
        assert.deepEqual((await idbRequest(state.get('root'))).value, value);
        original.close();
    }
}

async function testRepeatedScopeSetupSkipsWrites() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const spy = createSpyIndexedDB();
    const stateStore = createIndexedDbQQV2StateStore(spy);
    const repository = createQQV2Repository({ stateStore });
    await stateStore.transact(state => {
        state.sharedResources.imageLibraryAssets = {};
        state.sharedResources.imageLibraryOutfits = {};
    });
    const { conversation, person } = await repository.createPrivateConversation('chat', { name: 'Alice' });
    const before = await repository.ensureScope('chat');
    spy.clearOps();
    assert.deepEqual(await repository.ensureScope('chat'), before);
    assert.equal(await repository.ensureScope('chat', null, { returnScope: false }), 'chat');
    assert.deepEqual(spy.ops, [], '重复准备同一聊天不应写回聊天和图片库');
    await repository.appendMessages('chat', conversation.conversationId, [{
        senderType: 'person', senderId: person.personId, type: 'text', content: 'hello',
    }]);
    assert.deepEqual(spy.ops, [{ op: 'put', storeName: 'scopes', key: 'chat' }]);
    await stateStore.close();
    assert.equal((await repository.listMessages('chat', conversation.conversationId))[0].content, 'hello');
    await stateStore.close();
}

async function testDialogueImageLibrary() {
    const { createIndexedDbQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { readDialogueLibrary, copyDialogueAsset, closeDialogueResources } = await importModule('modules/body-dialogue/resources.js');
    const previous = global.indexedDB;
    global.indexedDB = createMemoryIndexedDB();
    const writer = createIndexedDbQQV2StateStore();
    try {
        await writer.transact(state => {
            state.scopes.chat = { scopeId: 'chat' };
            state.sharedResources.imageLibraryAssets = {
                a: { assetId: 'a', library: 'avatar' },
                b: { assetId: 'b', library: 'bubble', blob: blob('original') },
            };
            state.sharedResources.imageLibraryOutfits = { pair: { avatarFrame: 'f', bubble: 'b' } };
        });
        const all = await readDialogueLibrary({ voices: false });
        assert.deepEqual(all.assets.map(item => item.assetId), ['a', 'b']);
        assert.equal(all.outfits[0].bubble, 'b', '随机搭配仍可取得套装');
        await writer.transact(state => {
            state.sharedResources.imageLibraryAssets.c = { assetId: 'c', library: 'bubble' };
        });
        const bubbles = await readDialogueLibrary({ library: 'bubble', voices: false });
        assert.deepEqual(bubbles.assets.map(item => item.assetId), ['b', 'c'], '再次选图能看到 QQ 新增的素材，且只返回所选分区');
        assert.deepEqual(bubbles.outfits, []);
        assert.equal(await (await copyDialogueAsset(bubbles.assets[0])).blob.text(), 'original');
    } finally {
        await closeDialogueResources();
        await writer.close();
        global.indexedDB = previous;
    }
}

async function testSharedResourcesPersistOutsideChatScopes() {
    const {
        createMemoryQQV2StateStore,
        createQQV2SharedResourceStorage,
    } = await importModule('modules/qq-v2/storage/state-store.js');
    const stateStore = createMemoryQQV2StateStore();
    const writer = createQQV2SharedResourceStorage({ stateStore });
    const reader = createQQV2SharedResourceStorage({ stateStore });
    const key = 'qq-v2.resources.api-presets';
    const record = {
        presets: [{ id: 'api-1', endpoint: 'https://example.test/v1' }],
    };

    await writer.set(key, record);
    record.presets[0].endpoint = 'changed-after-save';

    assert.deepEqual(await reader.get(key), {
        presets: [{ id: 'api-1', endpoint: 'https://example.test/v1' }],
    });
    await stateStore.transact((state) => {
        state.scopes['st:character:a:chat'] = { value: 'scope only' };
    });
    assert.deepEqual(await reader.get(key), {
        presets: [{ id: 'api-1', endpoint: 'https://example.test/v1' }],
    });
    assert.equal(await reader.delete(key), true);
    assert.equal(await writer.get(key), undefined);
    assert.equal(await writer.delete(key), false);
}

async function main() {
    await testSharedResourcesPersistOutsideChatScopes();
    await testDialogueImageLibrary();
    await testInterruptedV2UpgradeCanRetry();
    await testRepeatedScopeSetupSkipsWrites();
    await testMalformedLegacyRootIsPreserved();
    await testSynchronousWriteFailureRollsBack();
    await testOpenCanRetry();
    await testReadSliceOnBothStores();
    await testSharedResourceStorageUsesReadSliceAndFallsBack();
    await testCachedMediaKeysDeletionAndWriteFailureRecovery();
    await testRepositoryAndGlobalSettingsOnRealAndMockStores();
    await testLazyCopyOnAccessTransactIsolation();
    await testIndexedDbPerScopeShardedWrites();
    await testIndexedDbUpgradeV3AndV1ToV4();
    console.log('[qq-v2-state-store-slice-perf] passed');
}

main().catch((error) => {
    console.error('[qq-v2-state-store-slice-perf] failed');
    console.error(error);
    process.exitCode = 1;
});
