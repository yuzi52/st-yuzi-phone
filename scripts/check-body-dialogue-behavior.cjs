const {
    assert,
    importModule,
    readSource,
    createFakeEventSource,
    installGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function wrapRequestResult(req, mapResult) {
    let userOnSuccess = null;
    Object.defineProperty(req, 'onsuccess', {
        configurable: true,
        get() {
            return (...args) => {
                req.result = mapResult(req.result);
                return userOnSuccess?.(...args);
            };
        },
        set(fn) {
            userOnSuccess = fn;
        },
    });
    return req;
}

function createBodyDialogueIndexedDB() {
    const base = createMemoryIndexedDB();
    const outOfLineStores = new Set();
    const wrappedDbs = new WeakSet();
    const openedDbs = [];
    const stats = {
        openCalls: 0,
        metaGets: [],
        metaPuts: [],
        peopleQueries: 0,
    };

    const wrapStore = (name, store) => ({
        indexNames: store.indexNames,
        createIndex: (indexName, keyPath) => store.createIndex(indexName, keyPath),
        index(indexName) {
            const idx = store.index(indexName);
            return {
                getAll(value) {
                    if (name === 'people') stats.peopleQueries += 1;
                    return idx.getAll(value);
                },
            };
        },
        get(key) {
            if (name === 'meta') stats.metaGets.push(key);
            const req = store.get(key);
            return outOfLineStores.has(name) ? wrapRequestResult(req, (row) => row?.__value) : req;
        },
        getAll() {
            const req = store.getAll();
            return outOfLineStores.has(name) ? wrapRequestResult(req, (rows) => rows.map((row) => row?.__value)) : req;
        },
        count(key) {
            return wrapRequestResult(store.get(key), (row) => (row === undefined ? 0 : 1));
        },
        put(value, explicitKey) {
            if (name === 'meta') stats.metaPuts.push(explicitKey);
            if (outOfLineStores.has(name)) return store.put({ __key: explicitKey, __value: value });
            return store.put(value);
        },
        delete: (key) => store.delete(key),
        clear: () => store.clear(),
    });

    const wrapDb = (db) => {
        if (!db || wrappedDbs.has(db)) return db;
        wrappedDbs.add(db);
        const origCreateObjectStore = db.createObjectStore.bind(db);
        const origTransaction = db.transaction.bind(db);
        db.createObjectStore = (name, options) => {
            if (!options?.keyPath) {
                outOfLineStores.add(name);
                return wrapStore(name, origCreateObjectStore(name, { keyPath: '__key' }));
            }
            return wrapStore(name, origCreateObjectStore(name, options));
        };
        db.transaction = (names, mode) => {
            const tx = origTransaction(names, mode);
            const origObjectStore = tx.objectStore.bind(tx);
            tx.objectStore = (name) => wrapStore(name, origObjectStore(name));
            return tx;
        };
        openedDbs.push(db);
        return db;
    };

    return {
        stats,
        resetConnections() {
            for (const db of openedDbs.splice(0)) db.onversionchange?.();
        },
        open(name, version) {
            stats.openCalls += 1;
            const req = base.open(name, version);
            for (const hook of ['onupgradeneeded', 'onsuccess']) {
                let handler = null;
                Object.defineProperty(req, hook, {
                    configurable: true,
                    get() {
                        return (...args) => {
                            if (req.result) wrapDb(req.result);
                            return handler?.(...args);
                        };
                    },
                    set(fn) {
                        handler = fn;
                    },
                });
            }
            return req;
        },
    };
}

async function testLazyStartupAndStreamingRecovery() {
    const fakeIdb = createBodyDialogueIndexedDB();
    const dom = installFakeDom();
    const observerStats = { observeCalls: 0, disconnectCalls: 0 };

    class SpyMutationObserver extends dom.FakeMutationObserver {
        observe(target, options) {
            observerStats.observeCalls += 1;
            return super.observe(target, options);
        }
        disconnect() {
            observerStats.disconnectCalls += 1;
            return super.disconnect();
        }
    }

    const chatEl = dom.document.createElement('div');
    chatEl.id = 'chat';
    dom.document.body.appendChild(chatEl);

    const stopBtn = dom.document.createElement('div');
    stopBtn.id = 'mes_stop';
    const setStopBtnDisplay = (display) => {
        if (display === null) {
            stopBtn.remove();
            return;
        }
        if (!stopBtn.parentNode) dom.document.body.appendChild(stopBtn);
        stopBtn.style.display = display;
    };

    const eventSource = createFakeEventSource();
    const worldbooks = new Map([['AliceBook', { entries: {} }]]);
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

    Object.assign(dom.window, {
        eventSource,
        SillyTavern: { getContext: () => stContext },
        getCharWorldbookNames: () => ({ primary: 'AliceBook', additional: [] }),
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        setInterval: globalThis.setInterval,
        clearInterval: globalThis.clearInterval,
    });

    const restoreExtra = installGlobals({
        indexedDB: fakeIdb,
        MutationObserver: SpyMutationObserver,
    });

    let runtimeModule;
    let settingsModule;
    let unsubscribePublish = null;
    try {
        settingsModule = await importModule('modules/settings.js');
        const eventBridgeModule = await importModule('modules/integration/event-bridge.js');
        runtimeModule = await importModule('modules/body-dialogue/runtime.js');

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
            eventSource.listenerCount(eventBridgeModule.EventTypes.CHAT_CHANGED) > 0,
            '关闭态冷启动仍应注册宿主事件监听以便后续热启用',
        );

        // 2. Host events while disabled must not trigger IndexedDB reads, worldbook sync, or QQ subscribe
        let publishCount = 0;
        unsubscribePublish = runtimeModule.bodyDialogueService.subscribe(() => {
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

        // 3. Explicit syncProjection while disabled skips loadModules()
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

        // 7. Regression (#6): slash commands / offline regen / pre-flight aborts must not wedge streaming = true
        await runtimeModule.bodyDialogueService.saveConfig({
            ...runtimeModule.bodyDialogueService.readConfig(),
            enabled: true,
        });
        await delay(60);

        // 7a. Slash commands emit GENERATION_STARTED only
        const disconnectsBeforeSlash = observerStats.disconnectCalls;
        eventSource.emit(eventBridgeModule.EventTypes.GENERATION_STARTED, 'normal', {}, false);
        await delay(60);
        assert.equal(
            observerStats.disconnectCalls,
            disconnectsBeforeSlash,
            '斜杠命令仅触发 GENERATION_STARTED 时不得进入 streaming 状态或断开 #chat 观察',
        );

        // 7b. Offline generation must not enter streaming on GENERATION_AFTER_COMMANDS
        stContext.onlineStatus = 'no_connection';
        const disconnectsBeforeOffline = observerStats.disconnectCalls;
        eventSource.emit(eventBridgeModule.EventTypes.GENERATION_AFTER_COMMANDS, 'regenerate', {}, false);
        await delay(60);
        assert.equal(
            observerStats.disconnectCalls,
            disconnectsBeforeOffline,
            '离线状态触发 GENERATION_AFTER_COMMANDS 不得进入 streaming 锁死状态',
        );
        stContext.onlineStatus = 'connected';

        // 7c. Pre-flight abort with hidden #mes_stop recovers immediately on MESSAGE_SWIPED
        setStopBtnDisplay('none');
        const observesBeforeAbort = observerStats.observeCalls;
        const disconnectsBeforeAbort = observerStats.disconnectCalls;
        eventSource.emit(eventBridgeModule.EventTypes.GENERATION_AFTER_COMMANDS, 'regenerate', {}, false);
        assert.ok(observerStats.disconnectCalls > disconnectsBeforeAbort, '进入生成前应断开观察');
        assert.equal(observerStats.observeCalls, observesBeforeAbort, '进入 streaming 后不应立即重连观察');
        eventSource.emit(eventBridgeModule.EventTypes.MESSAGE_SWIPED);
        assert.ok(
            observerStats.observeCalls > observesBeforeAbort,
            '预检中止导致 #mes_stop 保持隐藏时，MESSAGE_SWIPED 必须退出 streaming 并恢复 #chat 观察',
        );

        // 7d. Pre-flight abort with hidden #mes_stop also self-recovers via verification timer without extra events
        const observesBeforeTimerAbort = observerStats.observeCalls;
        eventSource.emit(eventBridgeModule.EventTypes.GENERATION_AFTER_COMMANDS, 'regenerate', {}, false);
        await delay(1080);
        assert.ok(
            observerStats.observeCalls > observesBeforeTimerAbort,
            '预检中止后若 #mes_stop 未显示，应通过短校验定时自动退出 streaming',
        );

        // 7e. Active generation with visible #mes_stop stays streaming across MESSAGE_UPDATED until GENERATION_ENDED
        setStopBtnDisplay('flex');
        dom.document.body.dataset.generating = 'true';
        const observesBeforeRealGen = observerStats.observeCalls;
        eventSource.emit(eventBridgeModule.EventTypes.GENERATION_AFTER_COMMANDS, 'normal', {}, false);
        eventSource.emit(eventBridgeModule.EventTypes.MESSAGE_UPDATED);
        await delay(60);
        assert.equal(
            observerStats.observeCalls,
            observesBeforeRealGen,
            '真实生成期间 #mes_stop 可见时，MESSAGE_UPDATED 不得提前退出 streaming',
        );
        setStopBtnDisplay('none');
        delete dom.document.body.dataset.generating;
        eventSource.emit(eventBridgeModule.EventTypes.GENERATION_ENDED);
        assert.ok(
            observerStats.observeCalls > observesBeforeRealGen,
            'GENERATION_ENDED 必须退出 streaming 并恢复 #chat 观察',
        );
        setStopBtnDisplay(null);

        await runtimeModule.bodyDialogueService.saveConfig({
            ...runtimeModule.bodyDialogueService.readConfig(),
            enabled: false,
        });
        await delay(20);

        // 8. Service APIs remain functional while disabled
        const people = await runtimeModule.bodyDialogueService.listPeople();
        assert.deepEqual(people, []);
    } finally {
        unsubscribePublish?.();
        runtimeModule?.destroyBodyDialogue();
        settingsModule?.flushPhoneSettingsSave();
        await delay(20);
        fakeIdb.resetConnections();
        restoreExtra();
        dom.restore();
    }
}

async function testPeopleManagementPackRepositoryAndUiContracts() {
    const fakeIdb = createBodyDialogueIndexedDB();
    const restore = installGlobals({ indexedDB: fakeIdb });

    try {
        const { exportBodyDialoguePeoplePack, readBodyDialoguePeoplePack } = await importModule('modules/body-dialogue/people-pack.js');
        const { bodyDialogueRepository } = await importModule('modules/body-dialogue/repository.js');

        // 1. Export pack must be schemaVersion 2 with boolean favorite
        const exported = await exportBodyDialoguePeoplePack([
            { name: '456', favorite: true, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
            { name: '123', language: '日语', textColor: '#112233', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
        ]);
        assert.equal(exported.format, 'yuzi-phone-body-dialogue-people');
        assert.equal(exported.schemaVersion, 2, '导出格式版本应升级为 2');
        assert.deepEqual(exported.people.map((p) => [p.name, p.favorite]), [['456', true], ['123', false]]);

        // 2. Import valid v2 pack preserves favorite
        const parsed = await readBodyDialoguePeoplePack(JSON.stringify(exported));
        assert.deepEqual(parsed.map((p) => [p.name, p.favorite]), [['456', true], ['123', false]]);

        // 3. Reject legacy v1 pack and invalid/missing favorite
        const legacyV1 = { ...exported, schemaVersion: 1 };
        await assert.rejects(
            () => readBodyDialoguePeoplePack(JSON.stringify(legacyV1)),
            /不是支持的正文人物配置包/,
            '旧版 v1 配置包应被直接拒绝',
        );
        const missingFav = { ...exported, people: [{ ...exported.people[0] }] };
        delete missingFav.people[0].favorite;
        await assert.rejects(
            () => readBodyDialoguePeoplePack(JSON.stringify(missingFav)),
            /收藏标记缺失或无效/,
            '缺少 favorite 字段的配置包应被拒绝',
        );
        const invalidFav = { ...exported, people: [{ ...exported.people[0], favorite: 'yes' }] };
        await assert.rejects(
            () => readBodyDialoguePeoplePack(JSON.stringify(invalidFav)),
            /收藏标记缺失或无效/,
            '非布尔 favorite 字段应被拒绝',
        );

        // 4. Repository save/favorite/import/batch-delete behavior
        const cardA = 'card-a.png';
        const cardB = 'card-b.png';
        const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
        const { person: p1 } = await bodyDialogueRepository.savePerson(cardA, {
            name: '456',
            favorite: false,
            language: '',
            textColor: '',
            voice: null,
            avatar: { blob },
        });
        const { person: p2 } = await bodyDialogueRepository.savePerson(cardA, {
            name: '123',
            favorite: true,
            language: '',
            textColor: '',
            voice: null,
            avatar: { blob },
        });
        const { person: p3 } = await bodyDialogueRepository.savePerson(cardA, {
            name: '林清漪',
            favorite: false,
            language: '',
            textColor: '',
            voice: null,
        });
        const { person: otherCard } = await bodyDialogueRepository.savePerson(cardB, {
            name: '他卡角色',
            favorite: true,
            language: '',
            textColor: '',
            voice: null,
        });

        await bodyDialogueRepository.putAudio({ id: 'audio-p1', card: cardA, chat: 'c1', floor: 1, personId: p1.id }, blob);
        await bodyDialogueRepository.putAudio({ id: 'audio-p3', card: cardA, chat: 'c1', floor: 1, personId: p3.id }, blob);

        const { person: p1Fav } = await bodyDialogueRepository.setPersonFavorite(cardA, p1.id, true);
        assert.equal(p1Fav.favorite, true);
        assert.ok(await bodyDialogueRepository.getMedia(`${p1.id}:avatar`), '切换收藏不得删除人物图片');
        assert.equal(await bodyDialogueRepository.hasAudio('audio-p1'), true, '切换收藏不得删除人物语音缓存');

        const keepResult = await bodyDialogueRepository.importPeople(cardA, [
            { name: '456', favorite: false, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
            { name: '新角色', favorite: true, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
        ], false);
        assert.equal(keepResult.added, 1);
        assert.equal(keepResult.skipped, 1);
        let listA = await bodyDialogueRepository.listPeople(cardA);
        assert.equal(listA.find((p) => p.name === '456').favorite, true, '不覆盖同名时保留本地收藏状态');
        assert.equal(listA.find((p) => p.name === '新角色').favorite, true, '新增导入人物写入收藏状态');

        const overwriteResult = await bodyDialogueRepository.importPeople(cardA, [
            { name: '456', favorite: false, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
        ], true);
        assert.equal(overwriteResult.replaced, 1);
        listA = await bodyDialogueRepository.listPeople(cardA);
        assert.equal(listA.find((p) => p.name === '456').favorite, false, '覆盖同名时同步更新收藏状态');

        const removed = await bodyDialogueRepository.deletePeople(cardA, [p1.id, p2.id, otherCard.id]);
        assert.deepEqual(removed.map((p) => p.id).sort(), [p1.id, p2.id].sort(), '批量删除仅删除当前卡选中的人物');
        listA = await bodyDialogueRepository.listPeople(cardA);
        assert.deepEqual(listA.map((p) => p.name), ['林清漪', '新角色']);
        assert.equal(await bodyDialogueRepository.getMedia(`${p1.id}:avatar`), undefined, '批量删除清理人物图片');
        assert.equal(await bodyDialogueRepository.getMedia(`${p2.id}:avatar`), undefined);
        assert.equal(await bodyDialogueRepository.hasAudio('audio-p1'), false, '批量删除清理关联语音缓存');
        assert.equal(await bodyDialogueRepository.hasAudio('audio-p3'), true, '批量删除不误删未选中人物的语音缓存');
        const listB = await bodyDialogueRepository.listPeople(cardB);
        assert.equal(listB.length, 1, '批量删除不影响其他角色卡');

        // 5. Static UI contracts
        const pageSrc = readSource('modules/settings-app/pages/body-dialogue.js');
        const cssSrc = readSource('styles/19-body-dialogue.css');
        assert.ok(pageSrc.includes('data-body-people-search'), '设置页包含人物姓名搜索框');
        assert.ok(pageSrc.includes('data-body-people-filter="favorite"'), '设置页包含收藏筛选分段');
        assert.ok(pageSrc.includes('data-body-action="toggle-people-select-all"'), '设置页包含全选按钮');
        assert.ok(pageSrc.includes('data-body-action="delete-selected-people"'), '多选模式包含批量删除按钮');
        assert.ok(!pageSrc.includes('batch-export') && !pageSrc.includes('batch-fav'), '多选模式仅用于删除，不包含批量导出或批量收藏');
        assert.ok(pageSrc.includes('data-person-favorite'), '人物编辑弹层包含收藏开关');
        assert.ok(cssSrc.includes('.yuzi-body-people-list') && cssSrc.includes('.yuzi-body-person-fav'), '样式包含人物管理搜索、收藏与多选样式');
    } finally {
        fakeIdb.resetConnections();
        restore();
    }
}

runSuite('body-dialogue-behavior', [
    ['lazy startup, worldbook projection, and streaming abort recovery', testLazyStartupAndStreamingRecovery],
    ['people pack v2, repository favorite/import/batch-delete, and UI contracts', testPeopleManagementPackRepositoryAndUiContracts],
]);
