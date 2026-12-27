const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const ROOT = process.cwd();
const read = relativePath => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

function createFakeIndexedDB() {
    const stores = new Map();
    const makeReq = run => {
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
                        getAll: value => makeReq(() => [...map.values()].filter(item => item?.[keyPath] === value).map(item => structuredClone(item))),
                        getAllKeys: value => makeReq(() => [...map.entries()].filter(([, item]) => item?.[keyPath] === value).map(([k]) => k)),
                    };
                },
                get: key => makeReq(() => (map.has(key) ? structuredClone(map.get(key)) : undefined)),
                getAll: () => makeReq(() => [...map.values()].map(item => structuredClone(item))),
                count: key => makeReq(() => (map.has(key) ? 1 : 0)),
                put: (value, explicitKey) => makeReq(() => {
                    const key = store.keyPath ? value[store.keyPath] : explicitKey;
                    map.set(key, structuredClone(value));
                    return key;
                }),
                delete: key => makeReq(() => { map.delete(key); }),
            };
            stores.set(name, store);
            return store;
        },
        transaction(storeNames) {
            const snapshot = new Map([...stores.entries()].map(([name, store]) => [name, new Map([...store.map.entries()].map(([k, v]) => [k, structuredClone(v)]))]));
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
                    for (const [name, copy] of snapshot) stores.get(name).map = copy;
                    queueMicrotask(() => tx.onabort?.());
                },
            };
            setTimeout(() => { if (!tx.aborted) tx.oncomplete?.(); }, 0);
            return tx;
        },
    };
    return {
        stores,
        open() {
            const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                if (!stores.size) req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        },
    };
}

async function main() {
    const fakeIdb = createFakeIndexedDB();
    global.indexedDB = fakeIdb;

    const { exportBodyDialoguePeoplePack, readBodyDialoguePeoplePack } = await import('../modules/body-dialogue/people-pack.js');
    const { bodyDialogueRepository } = await import('../modules/body-dialogue/repository.js');

    // 1. Export pack must be schemaVersion 2 with boolean favorite (defaulting legacy missing field to false)
    const exported = await exportBodyDialoguePeoplePack([
        { name: '456', favorite: true, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
        { name: '123', language: '日语', textColor: '#112233', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
    ]);
    assert.equal(exported.format, 'yuzi-phone-body-dialogue-people');
    assert.equal(exported.schemaVersion, 2, '导出格式版本应升级为 2');
    assert.deepEqual(exported.people.map(p => [p.name, p.favorite]), [['456', true], ['123', false]]);

    // 2. Import valid v2 pack preserves favorite
    const parsed = await readBodyDialoguePeoplePack(JSON.stringify(exported));
    assert.deepEqual(parsed.map(p => [p.name, p.favorite]), [['456', true], ['123', false]]);

    // 3. Reject legacy v1 pack and invalid/missing favorite
    const legacyV1 = { ...exported, schemaVersion: 1 };
    await assert.rejects(
        () => readBodyDialoguePeoplePack(JSON.stringify(legacyV1)),
        /不是支持的正文人物配置包/,
        '旧版 v1 配置包应被直接拒绝',
    );
    const missingFav = {
        ...exported,
        people: [{ ...exported.people[0] }],
    };
    delete missingFav.people[0].favorite;
    await assert.rejects(
        () => readBodyDialoguePeoplePack(JSON.stringify(missingFav)),
        /收藏标记缺失或无效/,
        '缺少 favorite 字段的配置包应被拒绝',
    );
    const invalidFav = {
        ...exported,
        people: [{ ...exported.people[0], favorite: 'yes' }],
    };
    await assert.rejects(
        () => readBodyDialoguePeoplePack(JSON.stringify(invalidFav)),
        /收藏标记缺失或无效/,
        '非布尔 favorite 字段应被拒绝',
    );

    // 4. Repository save/favorite/import/batch-delete behavior
    const cardA = 'card-a.png';
    const cardB = 'card-b.png';
    const { person: p1 } = await bodyDialogueRepository.savePerson(cardA, { name: '456', favorite: false, language: '', textColor: '', voice: null });
    const { person: p2 } = await bodyDialogueRepository.savePerson(cardA, { name: '123', favorite: true, language: '', textColor: '', voice: null });
    const { person: p3 } = await bodyDialogueRepository.savePerson(cardA, { name: '林清漪', favorite: false, language: '', textColor: '', voice: null });
    const { person: otherCard } = await bodyDialogueRepository.savePerson(cardB, { name: '他卡角色', favorite: true, language: '', textColor: '', voice: null });

    // Seed media and audio for p1/p2 to verify favorite preserves them and batch delete cleans them
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    fakeIdb.stores.get('media').map.set(`${p1.id}:avatar`, { id: `${p1.id}:avatar`, card: cardA, blob });
    fakeIdb.stores.get('media').map.set(`${p2.id}:avatar`, { id: `${p2.id}:avatar`, card: cardA, blob });
    await bodyDialogueRepository.putAudio({ id: 'audio-p1', card: cardA, chat: 'c1', floor: 1, personId: p1.id }, blob);
    await bodyDialogueRepository.putAudio({ id: 'audio-p3', card: cardA, chat: 'c1', floor: 1, personId: p3.id }, blob);

    const { person: p1Fav } = await bodyDialogueRepository.setPersonFavorite(cardA, p1.id, true);
    assert.equal(p1Fav.favorite, true);
    assert.ok(fakeIdb.stores.get('media').map.has(`${p1.id}:avatar`), '切换收藏不得删除人物图片');
    assert.ok(fakeIdb.stores.get('audio').map.has('audio-p1'), '切换收藏不得删除人物语音缓存');

    // Import with overwrite=false preserves local favorite; overwrite=true replaces favorite
    const keepResult = await bodyDialogueRepository.importPeople(cardA, [
        { name: '456', favorite: false, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
        { name: '新角色', favorite: true, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
    ], false);
    assert.equal(keepResult.added, 1);
    assert.equal(keepResult.skipped, 1);
    let listA = await bodyDialogueRepository.listPeople(cardA);
    assert.equal(listA.find(p => p.name === '456').favorite, true, '不覆盖同名时保留本地收藏状态');
    assert.equal(listA.find(p => p.name === '新角色').favorite, true, '新增导入人物写入收藏状态');

    const overwriteResult = await bodyDialogueRepository.importPeople(cardA, [
        { name: '456', favorite: false, language: '', textColor: '', voice: null, avatar: null, frame: null, bubble: null, emotionAvatars: {} },
    ], true);
    assert.equal(overwriteResult.replaced, 1);
    listA = await bodyDialogueRepository.listPeople(cardA);
    assert.equal(listA.find(p => p.name === '456').favorite, false, '覆盖同名时同步更新收藏状态');

    // Batch delete removes selected people, their media and audio, without touching others or other cards
    const removed = await bodyDialogueRepository.deletePeople(cardA, [p1.id, p2.id, otherCard.id]);
    assert.deepEqual(removed.map(p => p.id).sort(), [p1.id, p2.id].sort(), '批量删除仅删除当前卡选中的人物');
    listA = await bodyDialogueRepository.listPeople(cardA);
    assert.deepEqual(listA.map(p => p.name), ['林清漪', '新角色']);
    assert.equal(fakeIdb.stores.get('media').map.has(`${p1.id}:avatar`), false, '批量删除清理人物图片');
    assert.equal(fakeIdb.stores.get('media').map.has(`${p2.id}:avatar`), false);
    assert.equal(fakeIdb.stores.get('audio').map.has('audio-p1'), false, '批量删除清理关联语音缓存');
    assert.equal(fakeIdb.stores.get('audio').map.has('audio-p3'), true, '批量删除不误删未选中人物的语音缓存');
    const listB = await bodyDialogueRepository.listPeople(cardB);
    assert.equal(listB.length, 1, '批量删除不影响其他角色卡');

    // 5. Static UI contracts
    const pageSrc = read('modules/settings-app/pages/body-dialogue.js');
    const cssSrc = read('styles/19-body-dialogue.css');
    assert.ok(pageSrc.includes('data-body-people-search'), '设置页包含人物姓名搜索框');
    assert.ok(pageSrc.includes('data-body-people-filter="favorite"'), '设置页包含收藏筛选分段');
    assert.ok(pageSrc.includes('data-body-action="toggle-people-select-all"'), '设置页包含全选按钮');
    assert.ok(pageSrc.includes('data-body-action="delete-selected-people"'), '多选模式包含批量删除按钮');
    assert.ok(!pageSrc.includes('batch-export') && !pageSrc.includes('batch-fav'), '多选模式仅用于删除，不包含批量导出或批量收藏');
    assert.ok(pageSrc.includes('data-person-favorite'), '人物编辑弹层包含收藏开关');
    assert.ok(cssSrc.includes('.yuzi-body-people-list') && cssSrc.includes('.yuzi-body-person-fav'), '样式包含人物管理搜索、收藏与多选样式');

    console.log('[body-dialogue-people-management] 检查通过');
}

main().catch(error => {
    console.error('[body-dialogue-people-management] 检查失败:', error);
    process.exitCode = 1;
});
