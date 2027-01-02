const {
    assert,
    importModule,
    importFresh,
    installGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const immediateTurn = () => new Promise((resolve) => setImmediate(resolve));
const cloneMap = (source) => new Map([...source].map(([key, value]) => [key, structuredClone(value)]));
const stripFiles = (record) => {
    const copy = structuredClone(record);
    delete copy.files;
    return copy;
};

function createValidRecord(id, itemIds, name = id) {
    const manifestItems = itemIds.map((itemId) => ({
        id: itemId,
        name: itemId,
        target: { tableName: '测试表', fields: ['字段'] },
        entry: { mount: 'pages/main.mjs' },
        assets: [],
    }));
    const items = manifestItems.map((item) => ({
        ...item,
        target: { ...item.target, fields: [...item.target.fields] },
        entry: { ...item.entry },
        assets: [...item.assets],
        issues: [],
        activatable: true,
    }));
    return {
        id,
        name,
        version: '1.0.0',
        author: 'test',
        format: 'yuzi-beautify-preset',
        formatVersion: 2,
        apiVersion: 1,
        manifest: { id, name, version: '1.0.0', author: 'test', items: manifestItems },
        files: {
            'pages/main.mjs': {
                path: 'pages/main.mjs',
                mimeType: 'text/javascript',
                encoding: 'text',
                content: 'export function mount(context) {}',
            },
        },
        items,
        issues: [],
        importedAt: '2025-01-01T00:00:00.000Z',
    };
}

// Instrumented IDB harness for exact transaction counting, rollback verification, and fault injection.
function createInstrumentedIdb({ seed = {}, autoComplete = true, requestError = null, deleteErrorKey = null } = {}) {
    const committed = {
        presets: new Map((seed.presets || []).map((v) => [v.id, structuredClone(v)])),
        presetFiles: new Map((seed.presetFiles || []).map((v) => [v.id, structuredClone(v)])),
        activeByTable: new Map((seed.activeByTable || []).map((v) => [v.sheetKey, structuredClone(v)])),
        popupByTable: new Map((seed.popupByTable || []).map((v) => [v.sheetKey, structuredClone(v)])),
        appBindings: new Map((seed.appBindings || []).map((v) => [v.sheetKey, structuredClone(v)])),
        bottomByTable: new Map((seed.bottomByTable || []).map((v) => [v.sheetKey, structuredClone(v)])),
    };
    const transactions = [];

    class Transaction {
        constructor(storeNames, mode) {
            this.storeNames = [...storeNames];
            this.mode = mode;
            this.staged = {
                presets: cloneMap(committed.presets),
                presetFiles: cloneMap(committed.presetFiles),
                activeByTable: cloneMap(committed.activeByTable),
                popupByTable: cloneMap(committed.popupByTable),
                appBindings: cloneMap(committed.appBindings),
                bottomByTable: cloneMap(committed.bottomByTable),
            };
            this.aborted = false;
            this.completed = false;
            this.abortCalls = 0;
            this.oncomplete = null;
            this.onerror = null;
            this.onabort = null;
        }
        objectStore(name) {
            assert.ok(this.storeNames.includes(name));
            const map = this.staged[name];
            const tx = this;
            const makeReq = (executor) => {
                const request = { result: undefined, error: null, onsuccess: null, onerror: null };
                queueMicrotask(() => {
                    if (executor(request) === false) return;
                    request.onsuccess?.();
                    if (autoComplete) setImmediate(() => tx.complete());
                });
                return request;
            };
            return {
                put(record) {
                    map.set(name === 'presets' || name === 'presetFiles' ? record.id : record.sheetKey, structuredClone(record));
                },
                get: (key) => makeReq((req) => { req.result = structuredClone(map.get(key)); }),
                getAll: () => makeReq((req) => { req.result = [...map.values()].map((v) => structuredClone(v)); }),
                delete(key) {
                    if (['activeByTable', 'popupByTable', 'appBindings', 'bottomByTable'].includes(name) && key === deleteErrorKey) {
                        throw new Error('fixture binding delete failed');
                    }
                    map.delete(key);
                },
                clear() { map.clear(); },
                index(indexName) {
                    assert.ok(['activeByTable', 'popupByTable', 'appBindings', 'bottomByTable'].includes(name));
                    assert.equal(indexName, 'presetId');
                    return {
                        getAll: (presetId) => makeReq((req) => {
                            if (requestError) {
                                req.error = requestError;
                                req.onerror?.();
                                return false;
                            }
                            req.result = [...map.values()].filter((r) => r.presetId === String(presetId)).map((r) => structuredClone(r));
                            return true;
                        }),
                    };
                },
            };
        }
        abort() {
            if (this.aborted || this.completed) return;
            this.abortCalls += 1;
            this.aborted = true;
            queueMicrotask(() => this.onabort?.());
        }
        complete() {
            if (this.aborted || this.completed) return;
            for (const key of Object.keys(committed)) committed[key] = cloneMap(this.staged[key]);
            this.completed = true;
            this.oncomplete?.();
        }
    }

    const db = {
        objectStoreNames: { contains: (name) => Object.prototype.hasOwnProperty.call(committed, name) },
        close() {},
        onversionchange: null,
        transaction(storeNames, mode) {
            const tx = new Transaction(storeNames, mode);
            transactions.push(tx);
            if (autoComplete) setImmediate(() => tx.complete());
            return tx;
        },
    };
    const factory = {
        open() {
            const request = { result: db, error: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
            queueMicrotask(() => request.onsuccess?.());
            return request;
        },
    };
    return { factory, committed, transactions, get lastTransaction() { return transactions.at(-1); } };
}

const DEFAULT_SEED = {
    presets: [
        createValidRecord('preset-1', ['old-a', 'old-b'], 'Old'),
        createValidRecord('preset-2', ['other-key', 'other'], 'Other'),
    ],
    activeByTable: [
        { sheetKey: 'sheet-a', presetId: 'preset-1', itemId: 'old-a' },
        { sheetKey: 'sheet-b', presetId: 'preset-1', itemId: 'old-b' },
        { sheetKey: 'preset-1', presetId: 'preset-2', itemId: 'other-key' },
        { sheetKey: 'sheet-c', presetId: 'preset-2', itemId: 'other' },
    ],
    appBindings: [
        { sheetKey: 'qq:theme', presetId: 'preset-1' },
        { sheetKey: 'qq:popup', presetId: 'preset-2' },
    ],
};

const DEFAULT_SPLIT_SEED = {
    ...DEFAULT_SEED,
    presets: DEFAULT_SEED.presets.map(stripFiles),
    presetFiles: DEFAULT_SEED.presets.map((r) => ({ id: r.id, files: structuredClone(r.files) })),
};

function assertFullBindingTransaction(tx) {
    assert.deepEqual(tx.storeNames, ['presets', 'presetFiles', 'activeByTable', 'popupByTable', 'appBindings', 'bottomByTable']);
    assert.equal(tx.mode, 'readwrite');
}

async function testBottomBindingsPersistenceAndWorkshop() {
    const restore = installGlobals({ indexedDB: createMemoryIndexedDB() });
    try {
        const [repository, indexState, { createContentPresetWorkshopService }] = await Promise.all([
            importModule('modules/content-presets/repository.js'),
            importModule('modules/content-presets/index-state.js'),
            importModule('modules/content-presets/workshop-service.js'),
        ]);

        for (const preset of DEFAULT_SEED.presets) await repository.replacePresetRecord(preset);
        await repository.setPageActiveBinding('sheet-a', 'preset-1', 'old-a');
        await repository.setBottomActiveBinding('sheet-a', { presetId: 'preset-2', itemId: 'other' });
        await repository.setBottomActiveBinding('sheet-theater', { kind: 'builtin', sceneId: 'square' });

        const restored = await repository.loadBottomBindings();
        assert.equal(restored.get('sheet-a').presetId, 'preset-2', '底部选择必须可持久回读');
        assert.equal(restored.get('sheet-theater').kind, 'builtin', '内置美化无需导入包');
        assert.equal((await repository.loadPageBindings()).get('sheet-a').presetId, 'preset-1', '底部选择不覆盖手机页面');

        await repository.deletePresetRecord('preset-2');
        assert.equal((await repository.loadBottomBindings()).has('sheet-a'), false, '删除包清除对应底部绑定');
        assert.equal((await repository.loadBottomBindings()).get('sheet-theater').sceneId, 'square', '删包不影响内置美化');

        // Re-seed preset-2 and verify workshop integration
        await repository.replacePresetRecord(createValidRecord('preset-2', ['other-key', 'other'], 'Other'));
        indexState.commitContentPresetIndex({ status: 'ready', pageByTable: new Map(), popupByTable: new Map(), bottomByTable: new Map() });
        const service = createContentPresetWorkshopService({
            getTableData: () => ({
                sheet_a: { name: '测试表', content: [['row_id', '字段'], [1, '内容']] },
                sheet_live: { name: '直播表', content: [['row_id', '直播间名']] },
            }),
        });
        await service.setPageActive('sheet_a', 'preset-1', 'old-a');
        await service.setBottomActive('sheet_a', { presetId: 'preset-2', itemId: 'other' });
        await service.setBottomActive('sheet_live', { kind: 'builtin' });
        const view = await service.getViewModel();
        assert.equal(view.tables[0].pageActive.presetId, 'preset-1');
        assert.equal(view.tables[0].bottomActive.presetId, 'preset-2');
        assert.equal(view.tables[1].bottomActive.sceneId, 'live');
        await service.clearBottomActive('sheet_a');
        assert.equal((await service.getViewModel()).tables[0].bottomActive, null);
        assert.equal((await repository.loadPageBindings()).get('sheet_a').presetId, 'preset-1');
    } finally {
        restore();
    }
}

async function testRepositoryIdbTrustTransactionsAndRollbacks() {
    async function withRepo(options, fn) {
        const harness = createInstrumentedIdb({ seed: DEFAULT_SPLIT_SEED, ...options });
        const restore = installGlobals({ indexedDB: harness.factory });
        try {
            const repository = await importFresh('modules/content-presets/repository.js');
            return await fn({ harness, repository });
        } finally {
            restore();
        }
    }

    // 1. Trust filtering & single-transaction read discipline
    {
        const valid = createValidRecord('preset-valid', ['item-valid']);
        const untrusted = { id: 'preset-untrusted', items: [{ id: 'item-untrusted', activatable: true, entry: { mount: 'pages/main.mjs' } }] };
        const malformedPath = createValidRecord('preset-malformed-path', ['item-malformed-path']);
        malformedPath.items[0].entry.mount = '../pages/main.mjs';
        malformedPath.files['../pages/main.mjs'] = malformedPath.files['pages/main.mjs'];
        const malformedHtml = createValidRecord('preset-malformed-html', ['item-malformed-html']);
        malformedHtml.items[0].entry.html = 'pages/page.html';
        malformedHtml.files['pages/page.html'] = { path: 'pages/page.html', mimeType: 'application/octet-stream', encoding: 'base64', content: 'x' };
        const malformedCss = createValidRecord('preset-malformed-css', ['item-malformed-css']);
        malformedCss.items[0].entry.css = 'pages/page.css';
        malformedCss.files['pages/page.css'] = { path: 'pages/page.css', mimeType: 'image/png', encoding: 'base64', content: 'x' };
        const legacyItem = createValidRecord('preset-legacy-item', ['item-legacy-item']);
        legacyItem.items[0].scriptMode = 'module';
        const inactive = createValidRecord('preset-inactive', ['item-inactive']);
        inactive.items = inactive.items.map((item) => ({ ...item, activatable: false }));

        await withRepo({
            seed: {
                presets: [
                    valid, untrusted, malformedPath, malformedHtml, malformedCss, legacyItem, inactive,
                    { id: 'preset-legacy', items: [{ id: 'item-legacy', activatable: true, entry: { js: 'pages/old.js' } }] },
                ],
                activeByTable: [
                    { sheetKey: 'valid', presetId: 'preset-valid', itemId: 'item-valid' },
                    { sheetKey: 'untrusted', presetId: 'preset-untrusted', itemId: 'item-untrusted' },
                    { sheetKey: 'malformed-path', presetId: 'preset-malformed-path', itemId: 'item-malformed-path' },
                    { sheetKey: 'malformed-html', presetId: 'preset-malformed-html', itemId: 'item-malformed-html' },
                    { sheetKey: 'malformed-css', presetId: 'preset-malformed-css', itemId: 'item-malformed-css' },
                    { sheetKey: 'legacy-item', presetId: 'preset-legacy-item', itemId: 'item-legacy-item' },
                    { sheetKey: 'orphan-preset', presetId: 'missing', itemId: 'item-x' },
                    { sheetKey: 'orphan-item', presetId: 'preset-valid', itemId: 'missing' },
                    { sheetKey: 'inactive', presetId: 'preset-inactive', itemId: 'item-inactive' },
                    { sheetKey: 'legacy', presetId: 'preset-legacy', itemId: 'item-legacy' },
                    { sheetKey: '', presetId: 'preset-valid', itemId: 'item-valid' },
                ],
            },
        }, async ({ harness, repository }) => {
            assert.deepEqual((await repository.listPresetMetadata()).map((r) => r.id), ['preset-valid', 'preset-inactive']);
            assert.deepEqual((await repository.listPresetRecords()).map((r) => r.id), ['preset-valid', 'preset-inactive']);
            assert.equal(await repository.getPresetRecord('preset-untrusted'), null);
            assert.equal(await repository.getPresetRecord('preset-malformed-path'), null);
            assert.equal(await repository.getPresetRecord('preset-malformed-html'), null);
            assert.equal(await repository.getPresetRecord('preset-malformed-css'), null);
            assert.equal(await repository.getPresetExportRecord('preset-legacy-item'), null);
            assert.equal(await repository.getPresetExportRecord('preset-untrusted'), null);
            const bindings = await repository.loadActiveBindings();
            assert.deepEqual([...bindings], [['valid', { sheetKey: 'valid', presetId: 'preset-valid', itemId: 'item-valid' }]]);
            assert.deepEqual(harness.lastTransaction.storeNames, ['presets', 'activeByTable']);
            assert.equal(harness.lastTransaction.mode, 'readonly');
            assert.equal(harness.transactions.length, 9, '每个 repository 读取 API 必须各自使用单个事务，绑定过滤不得额外触发 N+1 查询事务');
        });
    }

    // 2. replacePresetRecord atomic overwrite + binding cleanup
    await withRepo({}, async ({ harness, repository }) => {
        const record = createValidRecord('preset-1', ['old-a', 'old-b'], 'New');
        const result = await repository.replacePresetRecord(record);
        assert.equal(harness.transactions.length, 1);
        assertFullBindingTransaction(harness.lastTransaction);
        assert.deepEqual(result, { record, affectedSheetKeys: ['sheet-a', 'sheet-b', 'qq:theme'] });
        assert.equal('files' in harness.committed.presets.get('preset-1'), false, 'presets store 不应保存 files 载荷');
        assert.deepEqual(harness.committed.presets.get('preset-1'), stripFiles(record));
        assert.deepEqual(harness.committed.presetFiles.get('preset-1'), { id: 'preset-1', files: record.files });
        assert.equal(harness.committed.activeByTable.has('sheet-a'), false);
        assert.equal(harness.committed.activeByTable.has('sheet-b'), false);
        assert.equal(harness.committed.activeByTable.has('preset-1'), true);
        assert.equal(harness.committed.activeByTable.has('sheet-c'), true);
        assert.equal(harness.committed.appBindings.has('qq:theme'), false);
        assert.equal(harness.committed.appBindings.has('qq:popup'), true);
    });

    // 3. updatePresetFiles preserves active bindings & splits storage
    await withRepo({}, async ({ harness, repository }) => {
        const oldPath = 'user-assets/avatar.png';
        harness.committed.presetFiles.get('preset-1').files[oldPath] = { path: oldPath, mimeType: 'image/png', encoding: 'base64', content: 'b2xk' };
        const nextPath = 'user-assets/avatar.webp';
        const file = { path: nextPath, mimeType: 'image/webp', encoding: 'base64', content: 'aW1hZ2U=' };
        const saved = await repository.updatePresetFiles('preset-1', { removePaths: [oldPath, nextPath], file });
        assert.deepEqual(harness.lastTransaction.storeNames, ['presets', 'presetFiles']);
        assert.equal(harness.lastTransaction.mode, 'readwrite');
        assert.deepEqual(saved.files[nextPath], file);
        assert.equal(oldPath in saved.files, false);
        assert.equal('files' in harness.committed.presets.get('preset-1'), false);
        assert.deepEqual(harness.committed.presetFiles.get('preset-1').files[nextPath], file);
        assert.equal(oldPath in harness.committed.presetFiles.get('preset-1').files, false);
        assert.equal(harness.committed.activeByTable.has('sheet-a'), true);
        assert.equal(harness.committed.activeByTable.has('sheet-b'), true);

        const removed = await repository.updatePresetFiles('preset-1', { removePaths: [oldPath, nextPath] });
        assert.equal(nextPath in removed.files, false);
        assert.equal(nextPath in harness.committed.presetFiles.get('preset-1').files, false);
        assert.equal(harness.committed.activeByTable.has('sheet-a'), true);
    });

    // 4. deletePresetRecord atomic cleanup across presets, presetFiles, and bindings
    await withRepo({}, async ({ harness, repository }) => {
        const result = await repository.deletePresetRecord(' preset-1 ');
        assertFullBindingTransaction(harness.lastTransaction);
        assert.deepEqual(result, { presetId: 'preset-1', affectedSheetKeys: ['sheet-a', 'sheet-b', 'qq:theme'] });
        assert.equal(harness.committed.presets.has('preset-1'), false);
        assert.equal(harness.committed.presetFiles.has('preset-1'), false);
        assert.equal(harness.committed.presetFiles.has('preset-2'), true);
        assert.equal(harness.committed.activeByTable.has('sheet-a'), false);
        assert.equal(harness.committed.activeByTable.has('sheet-b'), false);
        assert.equal(harness.committed.activeByTable.has('preset-1'), true);
        assert.equal(harness.committed.appBindings.has('qq:theme'), false);
        assert.equal(harness.committed.appBindings.has('qq:popup'), true);
    });

    // 5. Request error & partial delete rollback
    await withRepo({ requestError: new Error('fixture binding lookup failed') }, async ({ harness, repository }) => {
        await assert.rejects(() => repository.replacePresetRecord(createValidRecord('preset-1', ['old-a', 'old-b'], 'Broken')), /fixture binding lookup failed/);
        assert.equal(harness.lastTransaction.abortCalls, 1);
        assert.equal(harness.lastTransaction.completed, false);
        assert.equal(harness.committed.presets.get('preset-1').name, 'Old');
        assert.equal(harness.committed.presetFiles.has('preset-1'), true);
        assert.equal(harness.committed.activeByTable.has('sheet-a'), true);
    });
    await withRepo({ deleteErrorKey: 'sheet-b' }, async ({ harness, repository }) => {
        await assert.rejects(() => repository.deletePresetRecord('preset-1'), /fixture binding delete failed/);
        assert.equal(harness.lastTransaction.abortCalls, 1);
        assert.equal(harness.lastTransaction.completed, false);
        assert.equal(harness.committed.presets.has('preset-1'), true);
        assert.equal(harness.committed.presetFiles.has('preset-1'), true);
        assert.equal(harness.committed.activeByTable.has('sheet-a'), true);
        assert.equal(harness.committed.activeByTable.has('sheet-b'), true);
    });

    // 6. Does not settle before transaction complete
    for (const [label, invoke] of [
        ['replace', (repo) => repo.replacePresetRecord(createValidRecord('preset-1', ['old-a', 'old-b'], 'Manual'))],
        ['delete', (repo) => repo.deletePresetRecord('preset-1')],
    ]) {
        await withRepo({ autoComplete: false }, async ({ harness, repository }) => {
            let settled = false;
            const promise = invoke(repository).then((res) => { settled = true; return res; });
            await immediateTurn();
            assert.equal(settled, false, `${label} 不得在 transaction complete 前 resolve`);
            assert.equal(harness.committed.presets.get('preset-1').name, 'Old');
            harness.lastTransaction.complete();
            await promise;
            assert.equal(settled, true);
        });
    }

    // 7. Rejects malformed/untrusted records on setActiveBinding (aborting tx) & replacePresetRecord (before tx)
    const malformedPath = createValidRecord('preset-malformed-path', ['item-malformed-path']);
    malformedPath.items[0].entry.mount = '../pages/main.mjs';
    malformedPath.files['../pages/main.mjs'] = malformedPath.files['pages/main.mjs'];
    const malformedHtml = createValidRecord('preset-malformed-html', ['item-malformed-html']);
    malformedHtml.items[0].entry.html = 'pages/page.html';
    malformedHtml.files['pages/page.html'] = { path: 'pages/page.html', mimeType: 'application/octet-stream', encoding: 'base64', content: 'x' };
    const untrusted = { id: 'preset-untrusted', items: [{ id: 'item-untrusted', activatable: true, entry: { mount: 'pages/main.mjs' } }] };

    for (const [sheetKey, preset, itemId, checkReplace] of [
        ['sheet-malformed-path', malformedPath, 'item-malformed-path', true],
        ['sheet-malformed-html', malformedHtml, 'item-malformed-html', true],
        ['sheet-untrusted', untrusted, 'item-untrusted', false],
    ]) {
        await withRepo({ seed: { presets: [preset] } }, async ({ harness, repository }) => {
            await assert.rejects(
                () => repository.setActiveBinding(sheetKey, preset.id, itemId),
                /不符合玉子美化 Runtime API 合同/,
            );
            assert.equal(harness.lastTransaction.abortCalls, 1);
            assert.equal(harness.committed.activeByTable.has(sheetKey), false);
            if (checkReplace) {
                await assert.rejects(() => repository.replacePresetRecord(preset), /不符合玉子美化 Runtime API 合同/);
                assert.equal(harness.transactions.length, 1);
            }
        });
    }
}

async function testFormatValidationPerformanceAndScriptCache() {
    const { isTrustedContentPresetRecord } = await importFresh('modules/content-presets/format.js');
    const makeRecord = (source, itemCount = 1) => {
        const record = createValidRecord('preset-fmt', Array.from({ length: itemCount }, (_, i) => `item-${i + 1}`));
        record.files['pages/main.mjs'].content = source;
        return record;
    };

    for (const validSource of [
        'export function mount(context) {}',
        '  export async function mount( context ) {}',
        '/* banner */ export function mount(context) {}',
        'const x = 1; /* multi\nline */ export function mount(context) {}',
        'const a = "escaped \\" quote \\\\";\nexport /* c */ async /* c */ function\nmount(\n  context\n) {}',
        'const tpl = `line1\nexport function fake() {}\n`;\nexport function mount(context) {}',
    ]) {
        assert.equal(isTrustedContentPresetRecord(makeRecord(validSource)), true, `应通过合法导出：${validSource}`);
    }

    for (const invalidSource of [
        '// export function mount(context) {}',
        '/*\nexport function mount(context) {}\n*/',
        'const s = "export function mount(context) {}";',
        'const s = "line1\\n\\"\nexport function mount(context) {}";',
        'const s = `template\nexport function mount(context) {}`;',
        'const x = 1; /* inline */ export function mount(context) {}',
        'foo(); export function mount(context) {}',
        'export function mount() {}',
        'export function mount(context, extra) {}',
        'export const mount = context => {};',
        'exporting();\n',
    ]) {
        assert.equal(isTrustedContentPresetRecord(makeRecord(invalidSource)), false, `应拒绝非法导出：${invalidSource}`);
    }

    const bigPayload = 'A'.repeat(1_500_000);
    const largeSource = `const CSS = "${bigPayload}";\nconst IMG = "${bigPayload}";\nexport function mount(context) { return () => {}; }\n`;
    const largeRecord = makeRecord(largeSource, 20);
    let contentReads = 0;
    const rawFile = largeRecord.files['pages/main.mjs'];
    largeRecord.files['pages/main.mjs'] = {
        path: rawFile.path,
        mimeType: rawFile.mimeType,
        encoding: rawFile.encoding,
        get content() {
            contentReads += 1;
            return largeSource;
        },
    };
    const t0 = performance.now();
    assert.equal(isTrustedContentPresetRecord(largeRecord), true);
    const elapsedMs = performance.now() - t0;
    assert.equal(contentReads, 2, '20 个条目共享同一 mount.js 时，mount 源码只能扫描一次');
    assert.ok(elapsedMs < 500, `20 条目共享 3MB mount.js 单次校验应远小于 500ms（实际 ${elapsedMs.toFixed(1)}ms）`);

    // Script runtime module cache, coalescing, abort isolation, retry, invalidation, LRU cap
    const runtime = await importFresh('modules/content-presets/script-runtime.js');
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createdUrls = [];
    const revokedUrls = [];
    URL.createObjectURL = () => {
        const url = `blob:cache-test-${createdUrls.length + 1}`;
        createdUrls.push(url);
        return url;
    };
    URL.revokeObjectURL = (url) => revokedUrls.push(url);

    try {
        let importCalls = 0;
        const mountFn = () => {};
        const loader = async () => { importCalls += 1; return { mount: mountFn }; };

        for (let i = 0; i < 20; i += 1) {
            const loaded = await runtime.importContentPresetModule({
                cacheKey: 'preset-a\0pages/archive/mount.js',
                source: 'export function mount(context) {}',
                importModule: loader,
            });
            assert.strictEqual(loaded.mount, mountFn);
            loaded.disposeModuleUrl();
        }
        assert.equal(importCalls, 1);
        assert.equal(createdUrls.length, 1);
        assert.deepEqual(revokedUrls, createdUrls);

        const slowGate = createDeferred();
        let slowCalls = 0;
        const slowLoader = () => { slowCalls += 1; return slowGate.promise; };
        const controller = new AbortController();
        const p1 = runtime.importContentPresetModule({
            cacheKey: 'preset-b\0pages/slow.js',
            source: 'export function mount(context) {}',
            signal: controller.signal,
            importModule: slowLoader,
        });
        const p2 = runtime.importContentPresetModule({
            cacheKey: 'preset-b\0pages/slow.js',
            source: 'export function mount(context) {}',
            importModule: slowLoader,
        });
        controller.abort();
        await assert.rejects(() => p1, (error) => error?.name === 'AbortError');
        const slowMount = () => {};
        slowGate.resolve({ mount: slowMount });
        assert.strictEqual((await p2).mount, slowMount);
        assert.equal(slowCalls, 1);

        let failOnce = true;
        const flakyLoader = async () => {
            if (failOnce) { failOnce = false; throw new Error('transient'); }
            return { mount: mountFn };
        };
        await assert.rejects(() => runtime.importContentPresetModule({
            cacheKey: 'preset-c\0pages/flaky.js',
            source: 'export function mount(context) {}',
            importModule: flakyLoader,
        }), /transient/);
        const recovered = await runtime.importContentPresetModule({
            cacheKey: 'preset-c\0pages/flaky.js',
            source: 'export function mount(context) {}',
            importModule: flakyLoader,
        });
        assert.strictEqual(recovered.mount, mountFn);

        await runtime.importContentPresetModule({
            cacheKey: 'preset-a\0pages/archive/mount.js',
            source: 'export function mount(context) { /* v2 */ }',
            importModule: loader,
        });
        assert.equal(importCalls, 2);

        runtime.invalidateContentPresetModuleCache('preset-a');
        await runtime.importContentPresetModule({
            cacheKey: 'preset-a\0pages/archive/mount.js',
            source: 'export function mount(context) { /* v2 */ }',
            importModule: loader,
        });
        assert.equal(importCalls, 3);

        runtime.clearContentPresetModuleCache();
        let lruImports = 0;
        const lruLoader = async () => { lruImports += 1; return { mount: () => {} }; };
        for (let i = 0; i < 9; i += 1) {
            await runtime.importContentPresetModule({
                cacheKey: `lru-${i}\0m.js`,
                source: `export function mount(context) { return ${i}; }`,
                importModule: lruLoader,
            });
        }
        assert.equal(lruImports, 9);
        await runtime.importContentPresetModule({
            cacheKey: 'lru-0\0m.js',
            source: 'export function mount(context) { return 0; }',
            importModule: lruLoader,
        });
        assert.equal(lruImports, 10);
        runtime.clearContentPresetModuleCache();
    } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
    }
}

async function testRepositoryCacheInvalidationAndBackgroundStop() {
    const seedPresets = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => createValidRecord(id, [`${id}-item`], id));
    const harness = createInstrumentedIdb({
        seed: {
            presets: seedPresets.map(stripFiles),
            presetFiles: seedPresets.map((r) => ({ id: r.id, files: structuredClone(r.files) })),
        },
    });
    const restore = installGlobals({ indexedDB: harness.factory });
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:repo-cache-test';
    URL.revokeObjectURL = () => {};
    try {
        const repository = await importFresh('modules/content-presets/repository.js');
        const scriptRuntime = await importModule('modules/content-presets/script-runtime.js');

        await repository.loadContentPresetIndex();
        const txAfterStartup = harness.transactions.length;
        const catalog = await repository.listPresetCatalogRecords();
        assert.equal(harness.transactions.length, txAfterStartup);
        assert.equal(catalog.length, 5);
        assert.equal('files' in catalog[0], false);

        await repository.getPresetRecord('p1');
        const txAfterP1 = harness.transactions.length;
        assert.equal(txAfterP1, txAfterStartup + 1);
        for (let i = 0; i < 10; i += 1) await repository.getPresetRecord('p1');
        assert.equal(harness.transactions.length, txAfterP1);

        await repository.getPresetRecord('p2');
        await repository.getPresetRecord('p3');
        await repository.getPresetRecord('p4');
        await repository.getPresetRecord('p1');
        await repository.getPresetRecord('p5');
        const txAfterLruFill = harness.transactions.length;
        await repository.getPresetRecord('p1');
        assert.equal(harness.transactions.length, txAfterLruFill);
        await repository.getPresetRecord('p2');
        assert.equal(harness.transactions.length, txAfterLruFill + 1);

        const txBeforeExport = harness.transactions.length;
        await repository.getPresetExportRecord('p1');
        assert.equal(harness.transactions.length, txBeforeExport + 1);

        scriptRuntime.clearContentPresetModuleCache();
        let imports = 0;
        const loader = async () => { imports += 1; return { mount: () => {} }; };
        const p1 = await repository.getPresetRecord('p1');
        await scriptRuntime.importContentPresetModule({
            cacheKey: 'p1\0pages/main.mjs',
            source: p1.files['pages/main.mjs'].content,
            importModule: loader,
        });
        assert.equal(imports, 1);

        await repository.updatePresetFiles('p1', {
            file: { path: 'user-assets/bg.png', mimeType: 'image/png', encoding: 'base64', content: 'aW1n' },
        });
        const p1AfterAsset = await repository.getPresetRecord('p1');
        assert.equal('user-assets/bg.png' in p1AfterAsset.files, true);
        await scriptRuntime.importContentPresetModule({
            cacheKey: 'p1\0pages/main.mjs',
            source: p1AfterAsset.files['pages/main.mjs'].content,
            importModule: loader,
        });
        assert.equal(imports, 1);

        const updatedP1 = createValidRecord('p1', ['p1-item'], 'p1-v2');
        await repository.replacePresetRecord(updatedP1);
        assert.equal((await repository.getPresetRecord('p1')).name, 'p1-v2');
        assert.equal((await repository.listPresetCatalogRecords()).find((r) => r.id === 'p1').name, 'p1-v2');
        await scriptRuntime.importContentPresetModule({
            cacheKey: 'p1\0pages/main.mjs',
            source: updatedP1.files['pages/main.mjs'].content,
            importModule: loader,
        });
        assert.equal(imports, 2);

        await repository.deletePresetRecord('p1');
        assert.equal((await repository.listPresetCatalogRecords()).some((r) => r.id === 'p1'), false);

        const txBeforeClear = harness.transactions.length;
        repository.clearContentPresetRepositoryCache();
        await repository.getPresetRecord('p5');
        await repository.listPresetCatalogRecords();
        assert.equal(harness.transactions.length, txBeforeClear + 2);

        const bg = await importFresh('modules/phone-core/background-services.js');
        const cleared = [];
        bg.__test__setPhoneBackgroundServiceDeps({
            clearQQSkinCache: () => cleared.push('qq'),
            clearContentPresetRepositoryCache: () => cleared.push('repo'),
            clearContentPresetModuleCache: () => cleared.push('module'),
            startChronicle: () => true,
            stopChronicle: () => true,
            startSmallCalendar: () => true,
            stopSmallCalendar: () => true,
            startTableContentReplacement: () => true,
            stopTableContentReplacement: () => true,
            subscribeTableUpdate: () => () => {},
        });
        bg.startPhoneBackgroundServices('test');
        bg.stopPhoneBackgroundServices('disabled');
        assert.deepEqual(cleared, ['qq', 'repo', 'module']);
        bg.__test__resetPhoneBackgroundServices();
    } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
        restore();
    }
}

async function testSplitStorageIsolationAndV4ToV5Upgrade() {
    const [{ importContentPreset }, { isTrustedContentPresetMetadataRecord }, { CONTENT_PRESET_DB_NAME }] = await Promise.all([
        importFresh('modules/content-presets/import-export.js'),
        importFresh('modules/content-presets/format.js'),
        importFresh('modules/content-presets/constants.js'),
    ]);

    const v3Record = importContentPreset({
        format: 'yuzi-beautify-preset',
        formatVersion: 3,
        apiVersion: 2,
        manifest: {
            id: 'preset-v3',
            name: 'V3 Split',
            version: '1.0.0',
            author: 'tester',
            items: [{
                id: 'item-v3',
                name: '页面',
                target: { tableName: '测试表', fields: ['字段'] },
                entry: { mount: 'pages/main.mjs' },
                assets: [],
            }],
            displays: [{
                id: 'popup-v3',
                name: '弹窗',
                kind: 'popup',
                targets: [{ tableName: '测试表', fields: ['字段'] }],
                entry: { mount: 'pages/main.mjs' },
                assets: [],
            }],
            qq: {
                theme: { css: 'qq/theme.css' },
                resources: [{ id: 'frame-1', library: 'avatar-frame', file: 'qq/frame.png' }],
            },
        },
        files: {
            'pages/main.mjs': { mimeType: 'text/javascript', encoding: 'text', content: 'export function mount(context) {}' },
            'qq/theme.css': { mimeType: 'text/css', encoding: 'text', content: ':scope { color: pink; }' },
            'qq/frame.png': { mimeType: 'image/png', encoding: 'base64', content: 'AQID' },
        },
    });

    // 1. Metadata validator accepts valid split metadata and rejects malformed metadata/qq/inline records
    const v3Meta = stripFiles(v3Record);
    assert.equal(isTrustedContentPresetMetadataRecord(v3Meta), true);
    assert.equal(isTrustedContentPresetMetadataRecord(v3Record), true);
    for (const mutate of [
        (m) => { m.extra = 1; },
        (m) => { m.files = undefined; },
        (m) => { m.items[0].entry.mount = '../escape.mjs'; },
        (m) => { m.qq = { theme: { css: 'qq/other.css' } }; },
        (m) => { delete m.manifest.qq; },
        (m) => { m.displays[0].entry.css = '/bad.css'; },
    ]) {
        const candidate = structuredClone(v3Meta);
        mutate(candidate);
        assert.equal(isTrustedContentPresetMetadataRecord(candidate), false);
    }

    // 2. Metadata/index/binding APIs never open presetFiles; full-read APIs assemble files & reject orphans
    {
        const orphanRecord = createValidRecord('preset-orphan', ['item-orphan'], 'Orphan');
        const harness = createInstrumentedIdb({
            seed: {
                presets: [v3Meta, stripFiles(orphanRecord)],
                presetFiles: [{ id: v3Record.id, files: structuredClone(v3Record.files) }],
                activeByTable: [{ sheetKey: 'sheet-a', presetId: v3Record.id, itemId: 'item-v3' }],
                popupByTable: [{ sheetKey: 'sheet-a', presetId: v3Record.id }],
                bottomByTable: [{ sheetKey: 'sheet-a', presetId: v3Record.id, itemId: 'item-v3' }],
            },
        });
        const restore = installGlobals({ indexedDB: harness.factory });
        try {
            const repository = await importFresh('modules/content-presets/repository.js');

            const index = await repository.loadContentPresetIndex();
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'loadContentPresetIndex 不得打开 presetFiles');
            assert.deepEqual(index.metadata.map((r) => r.id), ['preset-v3', 'preset-orphan']);

            const metaList = await repository.listPresetMetadata();
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'listPresetMetadata 不得打开 presetFiles');
            assert.deepEqual(metaList.map((r) => r.id), ['preset-v3', 'preset-orphan']);

            repository.clearContentPresetRepositoryCache();
            const catalog = await repository.listPresetCatalogRecords();
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'listPresetCatalogRecords 不得打开 presetFiles');
            assert.equal(catalog.length, 2);

            const active = await repository.loadActiveBindings();
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'loadActiveBindings 不得打开 presetFiles');
            assert.equal(active.get('sheet-a').presetId, v3Record.id);

            await repository.loadBottomBindings();
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'loadBottomBindings 不得打开 presetFiles');
            await repository.loadPopupBindings();
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'loadPopupBindings 不得打开 presetFiles');

            await repository.setPageActiveBinding('sheet-b', v3Record.id, 'item-v3');
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'setPageActiveBinding 不得打开 presetFiles');
            await repository.setQQBinding('theme', v3Record.id);
            assert.equal(harness.lastTransaction.storeNames.includes('presetFiles'), false, 'setQQBinding 不得打开 presetFiles');

            const loaded = await repository.getPresetRecord(v3Record.id);
            assert.deepEqual(harness.lastTransaction.storeNames, ['presets', 'presetFiles']);
            assert.deepEqual(loaded.files, v3Record.files);

            const exported = await repository.getPresetExportRecord(v3Record.id);
            assert.deepEqual(harness.lastTransaction.storeNames, ['presets', 'presetFiles']);
            assert.deepEqual(exported.files, v3Record.files);

            assert.equal(await repository.getPresetRecord('preset-orphan'), null, '缺少 presetFiles 的孤立元数据必须被拒绝');
            assert.equal(await repository.getPresetExportRecord('preset-orphan'), null, '导出必须拒绝缺少 presetFiles 的孤立元数据');

            const fullList = await repository.listPresetRecords();
            assert.deepEqual(harness.lastTransaction.storeNames, ['presets', 'presetFiles']);
            assert.deepEqual(fullList.map((r) => r.id), [v3Record.id]);
            assert.deepEqual(fullList[0].files, v3Record.files);
        } finally {
            restore();
        }
    }

    // 3. Lossless v4 -> v5 upgrade migration with createMemoryIndexedDB()
    {
        const idb = createMemoryIndexedDB();
        const v2Record = createValidRecord('v4-p1', ['item-1'], 'Legacy V4');
        const reqResult = (request) => new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('idb request failed'));
        });

        // Seed v4 database with combined preset records (inline files) + bindings
        const v4Db = await new Promise((resolve, reject) => {
            const req = idb.open(CONTENT_PRESET_DB_NAME, 4);
            req.onerror = () => reject(req.error || new Error('open v4 failed'));
            req.onupgradeneeded = () => {
                const db = req.result;
                db.createObjectStore('presets', { keyPath: 'id' });
                for (const name of ['activeByTable', 'popupByTable', 'appBindings', 'bottomByTable']) {
                    const store = db.createObjectStore(name, { keyPath: 'sheetKey' });
                    store.createIndex('presetId', 'presetId', { unique: false });
                }
            };
            req.onsuccess = () => resolve(req.result);
        });
        await new Promise((resolve, reject) => {
            const tx = v4Db.transaction(['presets', 'activeByTable', 'popupByTable', 'appBindings', 'bottomByTable'], 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error || new Error('seed v4 aborted'));
            tx.objectStore('presets').put(v2Record);
            tx.objectStore('presets').put(v3Record);
            tx.objectStore('activeByTable').put({ sheetKey: 'sheet-page', presetId: 'v4-p1', itemId: 'item-1' });
            tx.objectStore('popupByTable').put({ sheetKey: 'sheet-popup', presetId: v3Record.id });
            tx.objectStore('bottomByTable').put({ sheetKey: 'sheet-bottom', presetId: 'v4-p1', itemId: 'item-1' });
            tx.objectStore('appBindings').put({ sheetKey: 'qq:theme', presetId: v3Record.id });
        });
        v4Db.close();

        const restore = installGlobals({ indexedDB: idb });
        try {
            const repository = await importFresh('modules/content-presets/repository.js');
            const index = await repository.loadContentPresetIndex();
            assert.deepEqual(index.metadata.map((r) => r.id).sort(), [v3Record.id, 'v4-p1']);
            assert.equal(index.pageByTable.get('sheet-page').presetId, 'v4-p1');
            assert.equal(index.popupByTable.get('sheet-popup').presetId, v3Record.id);
            assert.equal(index.bottomByTable.get('sheet-bottom').presetId, 'v4-p1');
            assert.deepEqual(await repository.loadQQBindings(), { theme: v3Record.id, popup: '' });

            const fullV2 = await repository.getPresetRecord('v4-p1');
            const fullV3 = await repository.getPresetRecord(v3Record.id);
            assert.deepEqual(fullV2.files, v2Record.files);
            assert.deepEqual(fullV3.files, v3Record.files);
            assert.deepEqual((await repository.getActiveQQPreset('theme')).files, v3Record.files);

            // Inspect raw v5 IDB stores to confirm migration split presets & presetFiles cleanly
            const v5Db = await new Promise((resolve, reject) => {
                const req = idb.open(CONTENT_PRESET_DB_NAME, 5);
                req.onerror = () => reject(req.error || new Error('open v5 failed'));
                req.onsuccess = () => resolve(req.result);
            });
            const [rawMetas, rawFiles] = await new Promise((resolve, reject) => {
                const tx = v5Db.transaction(['presets', 'presetFiles'], 'readonly');
                tx.onabort = () => reject(tx.error || new Error('read v5 aborted'));
                Promise.all([
                    reqResult(tx.objectStore('presets').getAll()),
                    reqResult(tx.objectStore('presetFiles').getAll()),
                ]).then(resolve, reject);
            });
            v5Db.close();

            assert.equal(rawMetas.length, 2);
            assert.equal(rawMetas.every((row) => !('files' in row)), true, 'v4 -> v5 迁移后 presets store 不应保留 files');
            const filesById = new Map(rawFiles.map((row) => [row.id, row.files]));
            assert.deepEqual(filesById.get('v4-p1'), v2Record.files);
            assert.deepEqual(filesById.get(v3Record.id), v3Record.files);
        } finally {
            restore();
        }
    }
}

runSuite('content-presets-repository-and-perf', [
    ['bottom bindings persistence and workshop', testBottomBindingsPersistenceAndWorkshop],
    ['repository IDB trust, transactions, and rollbacks', testRepositoryIdbTrustTransactionsAndRollbacks],
    ['format validation performance and script runtime cache', testFormatValidationPerformanceAndScriptCache],
    ['repository cache invalidation and background stop', testRepositoryCacheInvalidationAndBackgroundStop],
    ['split storage isolation and v4->v5 upgrade migration', testSplitStorageIsolationAndV4ToV5Upgrade],
]);
