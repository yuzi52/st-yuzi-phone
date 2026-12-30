const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = process.cwd();
const toModuleUrl = (relativePath) => pathToFileURL(path.join(ROOT, relativePath)).href;

function createSpyIndexedDB() {
    const stores = new Map();
    const stats = {
        openCalls: 0,
        metaGets: [],
        metaPuts: [],
        peopleQueries: 0,
    };

    const makeReq = (run) => {
        const req = { onsuccess: null, onerror: null, result: undefined, error: null };
        queueMicrotask(() => {
            try {
                req.result = run();
                req.onsuccess?.();
            } catch (error) {
                req.error = error;
                req.onerror?.();
            }
        });
        return req;
    };

    const db = {
        onversionchange: null,
        close() {},
        createObjectStore(name, options = {}) {
            const map = new Map();
            const indexes = new Map();
            const store = {
                map,
                keyPath: options.keyPath || null,
                createIndex(indexName, keyPath) { indexes.set(indexName, keyPath); },
                index(indexName) {
                    const keyPath = indexes.get(indexName);
                    return {
                        getAll: (value) => makeReq(() => {
                            if (name === 'people') stats.peopleQueries += 1;
                            return [...map.values()]
                                .filter((item) => item?.[keyPath] === value)
                                .map((item) => structuredClone(item));
                        }),
                        getAllKeys: (value) => makeReq(() => (
                            [...map.entries()]
                                .filter(([, item]) => item?.[keyPath] === value)
                                .map(([k]) => k)
                        )),
                    };
                },
                get: (key) => makeReq(() => {
                    if (name === 'meta') stats.metaGets.push(key);
                    return map.has(key) ? structuredClone(map.get(key)) : undefined;
                }),
                getAll: () => makeReq(() => [...map.values()].map((item) => structuredClone(item))),
                count: (key) => makeReq(() => (map.has(key) ? 1 : 0)),
                put: (value, explicitKey) => makeReq(() => {
                    const key = store.keyPath ? value[store.keyPath] : explicitKey;
                    if (name === 'meta') stats.metaPuts.push(key);
                    map.set(key, structuredClone(value));
                    return key;
                }),
                delete: (key) => makeReq(() => { map.delete(key); }),
            };
            stores.set(name, store);
            return store;
        },
        transaction(storeNames) {
            const tx = {
                oncomplete: null,
                onabort: null,
                onerror: null,
                error: null,
                aborted: false,
                objectStore(name) {
                    if (!storeNames.includes(name)) throw new Error(`Store not in tx: ${name}`);
                    return stores.get(name);
                },
                abort() {
                    if (tx.aborted) return;
                    tx.aborted = true;
                    queueMicrotask(() => tx.onabort?.());
                },
            };
            setTimeout(() => { if (!tx.aborted) tx.oncomplete?.(); }, 0);
            return tx;
        },
    };

    return {
        stores,
        stats,
        open() {
            stats.openCalls += 1;
            const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                if (!stores.size) req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        },
    };
}

function createFakeEventSource() {
    const listeners = new Map();
    return {
        listeners,
        on(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        once(type, fn) {
            const wrapped = (...args) => {
                this.off(type, wrapped);
                fn(...args);
            };
            this.on(type, wrapped);
        },
        off(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        removeListener(type, fn) {
            this.off(type, fn);
        },
        emit(type, ...args) {
            for (const fn of [...(listeners.get(type) || [])]) {
                fn(...args);
            }
        },
    };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
    const fakeIdb = createSpyIndexedDB();
    global.indexedDB = fakeIdb;

    const observerStats = {
        observeCalls: 0,
        disconnectCalls: 0,
    };
    global.MutationObserver = class FakeMutationObserver {
        constructor(callback) {
            this.callback = callback;
        }
        observe() {
            observerStats.observeCalls += 1;
        }
        disconnect() {
            observerStats.disconnectCalls += 1;
        }
        takeRecords() {
            return [];
        }
    };

    const fakeChatEl = { id: 'chat' };
    global.document = {
        getElementById(id) {
            return id === 'chat' ? fakeChatEl : null;
        },
        querySelector() {
            return null;
        },
    };

    const windowListeners = new Map();
    const eventSource = createFakeEventSource();
    const worldbooks = new Map([
        ['AliceBook', { entries: {} }],
    ]);
    const worldbookLoads = [];
    const worldbookSaves = [];

    const stContext = {
        extensionSettings: {},
        saveSettingsDebounced() {},
        eventSource,
        characters: [{ avatar: 'alice.png', name: 'Alice' }],
        characterId: 0,
        chatId: 'chat-1.jsonl',
        getCurrentChatId() {
            return this.chatId;
        },
        chat: [],
        name1: 'User',
        async loadWorldInfo(name) {
            worldbookLoads.push(name);
            return worldbooks.has(name) ? structuredClone(worldbooks.get(name)) : null;
        },
        async saveWorldInfo(name, data) {
            worldbookSaves.push({ name, entries: Object.keys(data?.entries || {}).length });
            worldbooks.set(name, structuredClone(data));
        },
    };

    global.window = {
        eventSource,
        SillyTavern: {
            getContext: () => stContext,
        },
        getCharWorldbookNames: () => ({ primary: 'AliceBook', additional: [] }),
        addEventListener(type, handler) {
            if (!windowListeners.has(type)) windowListeners.set(type, new Set());
            windowListeners.get(type).add(handler);
        },
        removeEventListener(type, handler) {
            windowListeners.get(type)?.delete(handler);
        },
        dispatchEvent(event) {
            for (const handler of [...(windowListeners.get(event?.type) || [])]) {
                handler(event);
            }
            return true;
        },
        setTimeout: global.setTimeout,
        clearTimeout: global.clearTimeout,
        setInterval: global.setInterval,
        clearInterval: global.clearInterval,
    };

    const settingsModule = await import(toModuleUrl('modules/settings.js'));
    const eventBridgeModule = await import(toModuleUrl('modules/integration/event-bridge.js'));
    const runtimeModule = await import(toModuleUrl('modules/body-dialogue/runtime.js'));

    // Ensure default disabled state
    stContext.extensionSettings[settingsModule.extensionName] = {
        ...settingsModule.defaultSettings,
        enabled: true,
        bodyDialogue: {
            ...settingsModule.defaultSettings.bodyDialogue,
            enabled: false,
        },
    };

    let qqSubscribeCalls = 0;
    let qqUnsubscribeCalls = 0;
    runtimeModule.__test__setDeps({
        getQQV2Facade: () => ({
            async subscribe() {
                qqSubscribeCalls += 1;
                return () => {
                    qqUnsubscribeCalls += 1;
                };
            },
        }),
    });

    // 1. Cold startup with bodyDialogue.enabled === false must not open IndexedDB or touch worldbooks/QQ
    await runtimeModule.initializeBodyDialogue();
    await delay(20);

    assert.equal(fakeIdb.stats.openCalls, 0, '关闭态冷启动不得打开 IndexedDB');
    assert.deepEqual(fakeIdb.stats.metaGets, [], '关闭态冷启动不得读取 meta（含 beautifyModules / worldbooks）');
    assert.equal(fakeIdb.stats.peopleQueries, 0, '关闭态冷启动不得查询人物表');
    assert.equal(worldbookLoads.length, 0, '关闭态冷启动不得读写世界书');
    assert.equal(worldbookSaves.length, 0);
    assert.equal(qqSubscribeCalls, 0, '关闭态冷启动不得订阅 QQ 语音更新');
    assert.equal(observerStats.observeCalls, 0, '关闭态冷启动不得观察 #chat');
    assert.ok(
        eventSource.listeners.get(eventBridgeModule.EventTypes.CHAT_CHANGED)?.size > 0,
        '关闭态冷启动仍应注册宿主事件监听以便后续热启用',
    );

    // 2. Host events while disabled must not trigger IndexedDB reads, worldbook sync, or QQ subscribe
    let publishCount = 0;
    const unsubscribePublish = runtimeModule.bodyDialogueService.subscribe(() => {
        publishCount += 1;
    });
    stContext.chatId = 'chat-2.jsonl';
    eventSource.emit(eventBridgeModule.EventTypes.CHAT_CHANGED);
    eventSource.emit(eventBridgeModule.EventTypes.WORLDINFO_UPDATED);
    eventSource.emit(eventBridgeModule.EventTypes.CHARACTER_PAGE_LOADED);
    await delay(20);

    assert.ok(publishCount >= 1, 'CHAT_CHANGED 仍应通知订阅者刷新作用域视图');
    assert.equal(fakeIdb.stats.openCalls, 0, '关闭态下的 CHAT_CHANGED / WORLDINFO_UPDATED / CHARACTER_PAGE_LOADED 不得打开 IndexedDB');
    assert.equal(worldbookLoads.length, 0);
    assert.equal(worldbookSaves.length, 0);
    assert.equal(qqSubscribeCalls, 0);
    assert.equal(observerStats.observeCalls, 0);

    // 3. Explicit syncProjection while disabled skips loadModules() (does not read beautifyModules)
    const disabledSyncStatus = await runtimeModule.bodyDialogueService.sync();
    assert.equal(disabledSyncStatus.state, 'inactive');
    assert.equal(
        fakeIdb.stats.metaGets.includes('beautifyModules'),
        false,
        '关闭态执行 projection 清理时不得调用 loadModules()',
    );
    assert.equal(worldbookSaves.length, 0);

    // 4. Toggling enabled -> true activates module loading, QQ binding, chat observer, and worldbook projection
    const enabledStatus = await runtimeModule.bodyDialogueService.saveConfig({
        ...runtimeModule.bodyDialogueService.readConfig(),
        enabled: true,
    });
    await delay(60);

    assert.equal(enabledStatus.state, 'synced', '开启后应立即同步到主世界书');
    assert.equal(enabledStatus.book, 'AliceBook');
    assert.ok(fakeIdb.stats.metaGets.includes('beautifyModules'), '开启后应延迟加载正文美化模块');
    assert.equal(qqSubscribeCalls, 1, '开启后应绑定 QQ 语音更新订阅');
    assert.equal(qqUnsubscribeCalls, 0);
    assert.ok(observerStats.observeCalls >= 1, '开启后应启动 #chat MutationObserver');
    assert.equal(worldbookSaves.length, 1);
    assert.equal(Object.keys(worldbooks.get('AliceBook').entries).length, 1, '开启后应写入受管世界书条目');

    // 5. Toggling enabled -> false cleans up rendering, QQ subscription, and managed worldbook entry
    const observeBeforeDisable = observerStats.observeCalls;
    const disabledStatus = await runtimeModule.bodyDialogueService.saveConfig({
        ...runtimeModule.bodyDialogueService.readConfig(),
        enabled: false,
    });
    await delay(20);

    assert.equal(disabledStatus.state, 'inactive');
    assert.equal(qqUnsubscribeCalls, 1, '关闭后应断开 QQ 语音更新订阅');
    assert.ok(observerStats.disconnectCalls >= 1, '关闭后应断开 #chat MutationObserver');
    assert.equal(worldbookSaves.length, 2, '关闭后应清理已写入的世界书条目');
    assert.equal(Object.keys(worldbooks.get('AliceBook').entries).length, 0, '受管世界书条目应被完全清理');

    // 6. Subsequent CHAT_CHANGED while disabled stays quiet
    stContext.chatId = 'chat-3.jsonl';
    eventSource.emit(eventBridgeModule.EventTypes.CHAT_CHANGED);
    await delay(20);
    assert.equal(qqSubscribeCalls, 1, '重新关闭后的 CHAT_CHANGED 不得重新订阅 QQ');
    assert.equal(worldbookSaves.length, 2, '重新关闭后的 CHAT_CHANGED 不得触发世界书写入');
    assert.equal(observerStats.observeCalls, observeBeforeDisable);

    // 7. Service APIs (e.g. listPeople) remain functional while disabled
    const people = await runtimeModule.bodyDialogueService.listPeople();
    assert.deepEqual(people, []);

    unsubscribePublish();
    runtimeModule.destroyBodyDialogue();
    settingsModule.flushPhoneSettingsSave();
    await delay(20);

    console.log('[body-dialogue-lazy-startup] 检查通过');
    console.log('- OK | bodyDialogue.enabled=false 冷启动零 IndexedDB / 世界书 / QQ 订阅开销');
    console.log('- OK | 关闭态下 CHAT_CHANGED / WORLDINFO_UPDATED / CHARACTER_PAGE_LOADED 不触发冗余同步');
    console.log('- OK | 关闭态 syncProjection 跳过 loadModules()');
    console.log('- OK | 运行时开启 -> 正常加载模块、订阅 QQ、观察 #chat 并同步世界书');
    console.log('- OK | 运行时关闭 -> 正常清理渲染、取消 QQ 订阅并清理世界书受管条目');
}

main().catch((error) => {
    console.error('[body-dialogue-lazy-startup] 检查失败：');
    console.error(error);
    process.exitCode = 1;
});
