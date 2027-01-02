const {
    assert,
    importModule,
    importFresh,
    flushMicrotasks,
    installGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeEvent, installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const failIfCalled = (label) => () => {
    throw new Error(`${label} 不应被调用`);
};
const immediateTurn = () => new Promise((resolve) => setImmediate(resolve));

function createV2Bundle() {
    return {
        format: 'yuzi-beautify-preset',
        formatVersion: 2,
        apiVersion: 1,
        manifest: {
            id: 'preset-v2',
            name: 'V2',
            items: [{
                id: 'item-v2',
                name: '角色表',
                target: { tableName: '角色表', fields: ['姓名'] },
                entry: { html: 'pages/page.html', css: 'pages/page.css', mount: 'pages/main.mjs' },
            }],
        },
        files: {
            'pages/page.html': { mimeType: 'text/html', encoding: 'text', content: '<main></main>' },
            'pages/page.css': { mimeType: 'text/css', encoding: 'text', content: '' },
            'pages/main.mjs': { mimeType: 'text/javascript', encoding: 'text', content: 'export function mount(context) {}' },
        },
    };
}

function createRouteRawData() {
    return {
        sheet_generic: { name: '普通表', orderNo: 1, content: [['字段'], ['普通数据']] },
        sheet_contacts: { name: '联系人表', orderNo: 2, content: [['姓名'], ['Alice']] },
        sheet_square: { name: '广场表', orderNo: 3, content: [['帖子ID'], ['post-1']] },
    };
}

async function testCorePathsMatcherAssetsAndContext() {
    const [paths, matcher, assets, contexts] = await Promise.all([
        importFresh('modules/content-presets/paths.js'),
        importFresh('modules/content-presets/matcher.js'),
        importFresh('modules/content-presets/asset-runtime.js'),
        importFresh('modules/content-presets/runtime-context.js'),
    ]);

    assert.equal(matcher.normalizeMatchText('  ＡＢＣ  '), 'ABC');
    assert.equal(
        matcher.matchesPresetItem(
            { target: { tableName: '角色表', fields: ['姓名', '状态'] } },
            { tableName: ' 角色表 ', headers: ['状态', '姓名', '备注'] },
        ),
        true,
    );
    assert.equal(
        matcher.matchesPresetItem(
            { target: { tableName: '角色表', fields: ['缺失'] } },
            { tableName: '角色表', headers: ['姓名'] },
        ),
        false,
    );
    assert.throws(() => paths.normalizePackagePath('../x.js'));
    assert.throws(() => paths.resolvePackageReference('pages/a.html', '../../x.png'));
    assert.equal(paths.resolvePackageReference('pages/a.html', '../img/a.png?v=2#x'), 'img/a.png');
    for (const invalidPath of [' a.js', 'a.js ', 'a\tb.js', 'a\0b.js', 'a\x7fb.js']) {
        assert.throws(() => paths.normalizePackagePath(invalidPath));
    }

    const created = [];
    const revoked = [];
    class FakeBlob {
        constructor(parts, options) {
            this.parts = parts;
            this.type = options.type;
        }
    }
    const runtime = assets.createAssetRuntime({
        files: {
            'img/a.svg': { encoding: 'text', content: '<svg id="a"/>', mimeType: 'image/svg+xml' },
            'img/a)b.svg': { encoding: 'text', content: '<svg id="paren"/>', mimeType: 'image/svg+xml' },
            'img/b.svg': { encoding: 'text', content: '<svg id="b"/>', mimeType: 'image/svg+xml' },
            'img/c.svg': { encoding: 'text', content: '<svg id="c"/>', mimeType: 'image/svg+xml' },
        },
    }, {
        BlobCtor: FakeBlob,
        createObjectURL: () => {
            const value = `blob:test-${created.length + 1}`;
            created.push(value);
            return value;
        },
        revokeObjectURL: (value) => revoked.push(value),
    });

    for (const badCss of [
        'a{x:url(foo(url(../img/a.svg))}',
        'a{x:url("bad"x url(../img/a.svg))}',
        'a{x:url(../img/a.svg "bad" url(../img/a.svg))}',
    ]) {
        assert.equal(runtime.rewriteCss(badCss, 'pages/a.css'), badCss, `bad-url 必须整体保持：${badCss}`);
    }
    assert.equal(created.length, 0, 'bad-url 内部外观文本不得创建 Object URL');

    assert.equal(runtime.rewriteHtml('<img src = "../img/a.svg?v=2#icon">', 'pages/a.html'), '<img src="blob:test-1?v=2#icon">');
    assert.equal(runtime.rewriteCss('a{background:url(../img/a.svg#icon)}', 'pages/a.css'), 'a{background:url("blob:test-1#icon")}');
    assert.equal(runtime.rewriteCss(String.raw`a{background:u\72l(../img/a.svg?q=1#icon)}`, 'pages/a.css'), 'a{background:url("blob:test-1?q=1#icon")}');
    assert.equal(runtime.rewriteCss(String.raw`a{background:url(../img/a\29 b.svg?q=1#icon)}`, 'pages/a.css'), 'a{background:url("blob:test-2?q=1#icon")}');
    assert.equal(runtime.rewriteCss(String.raw`a{mask:url("../img/a\29 b.svg?q=2#mask")}`, 'pages/a.css'), 'a{mask:url("blob:test-2?q=2#mask")}');
    assert.equal(created.length, 2, '转义右括号路径必须安全解析、quoted 输出并按 package path 缓存');

    for (const unchanged of [
        'a{x:myurl(../img/a.svg)}',
        'a{x:curl(../img/a.svg)}',
        'a{x:url/**/(../img/a.svg)}',
        'a{x:url(data:image/svg+xml,abc)}',
        'a{x:url(blob:test)}',
        'a{x:url(#icon)}',
        'a{x:url(/img/a.svg)}',
        'a{x:"url(../img/a.svg)"}',
        '/* url(../img/a.svg) */',
    ]) {
        assert.equal(runtime.rewriteCss(unchanged, 'pages/a.css'), unchanged, `不得改写：${unchanged}`);
    }

    for (const lineBreak of ['\n', '\r', '\r\n', '\f']) {
        const css = `a{x:"bad${lineBreak}}b{y:url(../img/b.svg)}`;
        assert.equal(runtime.rewriteCss(css, 'pages/a.css'), `a{x:"bad${lineBreak}}b{y:url("blob:test-3")}`);
    }
    for (const continuation of ['\\\n', '\\\r', '\\\r\n', '\\\f']) {
        const css = `a{x:"kept${continuation}url(../img/c.svg)"}`;
        assert.equal(runtime.rewriteCss(css, 'pages/a.css'), css, 'escaped newline continuation 不得恢复顶层扫描');
    }
    assert.equal(created.length, 3, '合法资源按 package path 缓存，字符串与 bad-url 不得产生副作用');
    runtime.dispose();
    runtime.dispose();
    assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2', 'blob:test-3'], '重复 dispose 不得重复 revoke');
    assert.equal(runtime.rewriteCss('a{x:url(../img/a.svg)}', 'pages/a.css'), 'a{x:url("blob:test-4")}');
    runtime.dispose();
    assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2', 'blob:test-3', 'blob:test-4'], 'dispose 后缓存必须清空并可重新创建 URL');

    const restore = installGlobals({ window: {} });
    try {
        const controller = contexts.createContentPresetRuntimeContextController({
            root: {},
            initialState: Object.freeze({ version: 1, sheetKey: 'a', headers: [], rows: [] }),
            actions: {},
        });
        let delivered = 0;
        const unsubscribe = controller.context.subscribe(() => {
            delivered += 1;
        });
        assert.equal(controller.publish(Object.freeze({ version: 1 })), false, '相同 version 不得重复投递');
        assert.equal(controller.publish(Object.freeze({ version: 2 }), 'table-data'), true);
        assert.equal(delivered, 1);
        unsubscribe();
        unsubscribe();
        controller.dispose();
        assert.equal(controller.publish(Object.freeze({ version: 3 })), false, 'dispose 后不得继续投递');
        assert.equal('__YUZI_BEAUTIFY_CURRENT_CONTEXT__' in window, false);
    } finally {
        restore();
    }
}

async function testV2BundleAndTrustContract() {
    const [{ importContentPreset, exportContentPreset, readbackContentPreset }, { isTrustedContentPresetRecord, parseContentPresetBundle }] = await Promise.all([
        importFresh('modules/content-presets/import-export.js'),
        importFresh('modules/content-presets/format.js'),
    ]);

    const record = importContentPreset(createV2Bundle());
    assert.equal(record.formatVersion, 2);
    assert.equal(record.apiVersion, 1);
    assert.deepEqual(record.items[0].entry, { html: 'pages/page.html', css: 'pages/page.css', mount: 'pages/main.mjs' });
    assert.equal(record.items[0].activatable, true);
    assert.deepEqual(exportContentPreset(record).apiVersion, 1);
    assert.equal(readbackContentPreset(record).record.items[0].entry.mount, 'pages/main.mjs');

    for (const mutate of [
        (b) => { b.extra = true; },
        (b) => { b.id = 'trusted-record-only'; },
        (b) => { b.manifest.extra = true; },
        (b) => { b.manifest.items[0].extra = true; },
        (b) => { b.manifest.items[0].target.extra = true; },
        (b) => { b.manifest.items[0].entry.extra = true; },
        (b) => { b.files['pages/main.mjs'].extra = true; },
        (b) => { b.formatVersion = 1; },
        (b) => { delete b.apiVersion; },
        (b) => { b.apiVersion = 2; },
        (b) => { b.formatVersion = '2'; },
        (b) => { b.apiVersion = '1'; },
        (b) => { b.formatVersion = true; },
        (b) => { b.apiVersion = null; },
        (b) => { b.formatVersion = []; },
        (b) => { b.apiVersion = {}; },
        (b) => { b.manifest.items[0].entry.scriptMode = 'module'; },
        (b) => { b.manifest.items[0].entry.js = 'pages/legacy.js'; },
        (b) => { delete b.manifest.items[0].entry.mount; },
        (b) => { b.manifest.items[0].entry.mount = '../main.mjs'; },
        (b) => { b.manifest.items[0].entry.mount = 'pages/missing.mjs'; },
        (b) => { b.files['pages/main.mjs'].encoding = 'base64'; },
        (b) => { b.files['pages/main.mjs'].mimeType = 'text/plain'; },
        (b) => { b.files['pages/main.mjs'].content = 'export function start() {}'; },
        (b) => { b.files['pages/main.mjs'].content = '// export function mount(context) {}'; },
        (b) => { b.files['pages/main.mjs'].content = "const source = 'export function mount(context) {}';"; },
        (b) => { b.files['pages/main.mjs'].content = 'export function mount() {}'; },
        (b) => { b.files['pages/main.mjs'].content = 'export const mount = context => {}'; },
        (b) => { b.manifest.items[0].scriptMode = 'module'; },
        (b) => { b.files['pages/page.html'].encoding = 'base64'; },
        (b) => { b.files['pages/page.html'].mimeType = 'application/octet-stream'; },
        (b) => { b.files['pages/page.css'].encoding = 'base64'; },
        (b) => { b.files['pages/page.css'].mimeType = 'image/png'; },
        (b) => { b.files['../escape.txt'] = { mimeType: 'text/plain', encoding: 'text', content: 'x' }; },
    ]) {
        const bundle = createV2Bundle();
        mutate(bundle);
        assert.throws(() => importContentPreset(bundle));
    }

    assert.throws(() => parseContentPresetBundle(record), 'trusted record 不得被 raw Bundle parser 接受');
    assert.equal(isTrustedContentPresetRecord(record), true);

    for (const mutateRecord of [
        (v) => { v.extra = true; },
        (v) => { v.manifest.extra = true; },
        (v) => { v.items[0].extra = true; },
        (v) => { v.items[0].target.extra = true; },
        (v) => { v.items[0].entry.extra = true; },
        (v) => { v.files['pages/main.mjs'].extra = true; },
        (v) => { v.items[0].entry.mount = '../pages/main.mjs'; v.files['../pages/main.mjs'] = v.files['pages/main.mjs']; },
        (v) => { v.items[0].entry.mount = 'pages\\main.mjs'; v.files['pages\\main.mjs'] = v.files['pages/main.mjs']; },
        (v) => { v.items[0].entry.mount = ' pages/main.mjs'; v.files[' pages/main.mjs'] = v.files['pages/main.mjs']; },
        (v) => { v.items[0].entry.html = '/pages/page.html'; v.files['/pages/page.html'] = v.files['pages/page.html']; },
        (v) => { v.files['../escape.txt'] = { mimeType: 'text/plain', encoding: 'text', content: 'x' }; },
        (v) => { v.items[0].entry.html = 'pages/page.html'; v.files['pages/page.html'] = { mimeType: 'application/octet-stream', encoding: 'base64', content: 'x' }; },
        (v) => { v.items[0].scriptMode = 'module'; },
    ]) {
        const candidate = structuredClone(record);
        mutateRecord(candidate);
        assert.equal(isTrustedContentPresetRecord(candidate), false, 'repository trust predicate 必须拒绝非规范化 entry path');
    }
}

async function testPresetAssetsRuntime() {
    const [{ createPresetAssetsRuntime }, { createContentPresetRuntimeContextController }] = await Promise.all([
        importFresh('modules/content-presets/preset-assets.js'),
        importFresh('modules/content-presets/runtime-context.js'),
    ]);

    const record = { files: {} };
    const created = [];
    const revoked = [];
    const writes = [];
    const decodeStarts = [];
    const firstGate = createDeferred();
    let commitCalls = 0;

    const runtime = createPresetAssetsRuntime('preset-a', {
        BlobCtor: Blob,
        createObjectURL(blob) {
            const url = `blob:test-${created.length + 1}`;
            created.push({ url, blob });
            return url;
        },
        revokeObjectURL: (url) => revoked.push(url),
        async decodeImage(blob) {
            const value = await blob.text();
            decodeStarts.push(value);
            if (value === 'first') await firstGate.promise;
            if (value === 'broken') throw new Error('fixture decode failed');
        },
        getPresetRecord: async () => record,
        updatePresetFiles: async (_presetId, patch) => {
            writes.push(structuredClone(patch));
            for (const filePath of patch.removePaths) delete record.files[filePath];
            if (patch.file) record.files[patch.file.path] = structuredClone(patch.file);
            return record;
        },
        enqueueContentPresetMutation: async (operation, commit) => {
            const result = await operation();
            await commit(result, {});
            commitCalls += 1;
            return result;
        },
    });

    const slot = ' 角色/头像 ';
    const basePath = `user-assets/${encodeURIComponent(slot)}`;
    const firstPath = `${basePath}.png`;
    const secondPath = `${basePath}.jpg`;
    assert.equal(await runtime.getUrl(slot), null);
    await assert.rejects(() => runtime.getUrl('   '), /资源槽不能为空/);
    await assert.rejects(() => runtime.save('broken', new Blob(['broken'], { type: 'text/plain' })), /fixture decode failed/);
    assert.equal(writes.length, 0, '解码失败不得写入预设');

    const first = runtime.save(slot, new Blob(['first'], { type: 'image/png' }));
    const second = runtime.save(slot, new Blob(['second'], { type: 'image/jpeg' }));
    await immediateTurn();
    assert.deepEqual(decodeStarts, ['broken', 'first'], '同槽后调用必须等待前调用完成');
    firstGate.resolve();
    const [firstUrl, secondUrl] = await Promise.all([first, second]);
    assert.equal(firstUrl, 'blob:test-1');
    assert.equal(secondUrl, 'blob:test-2');
    assert.equal(writes[0].file.path, firstPath);
    assert.equal(writes[1].file.path, secondPath);
    assert.equal(record.files[firstPath], undefined, '跨格式替换必须清理旧扩展文件');
    assert.equal(Buffer.from(record.files[secondPath].content, 'base64').toString(), 'second', '同槽后保存必须最终生效');
    assert.deepEqual(revoked, ['blob:test-1'], '替换图片必须撤销旧 URL');
    assert.equal(await runtime.getUrl(slot), secondUrl, '已缓存图片不得重复创建 URL');

    await runtime.delete(slot);
    assert.equal(record.files[secondPath], undefined);
    assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2'], '删除图片必须撤销当前 URL');
    await runtime.delete(slot);
    assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2'], '幂等删除不得重复撤销 URL');

    record.files[`${basePath}.image`] = {
        path: `${basePath}.image`,
        mimeType: 'image/x-test',
        encoding: 'base64',
        content: Buffer.from('persisted').toString('base64'),
    };
    assert.equal(await runtime.getUrl(slot), 'blob:test-3');
    assert.equal(await created.at(-1).blob.text(), 'persisted');

    const contextController = createContentPresetRuntimeContextController({ initialState: { version: 1 }, presetAssets: runtime });
    assert.strictEqual(contextController.context.presetAssets, runtime, 'Runtime context 必须公开同一个 presetAssets API');

    runtime.dispose();
    runtime.dispose();
    assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2', 'blob:test-3'], 'dispose 必须且只能撤销一次剩余 URL');
    await assert.rejects(() => runtime.getUrl(slot), /运行时已失效/);
    assert.equal(commitCalls, 4, '两次保存和两次删除必须走 mutation coordinator');
}

async function testChatIdentityAndImageScope() {
    const [{ resolveStableChatId }, { createContentPresetImageActions }] = await Promise.all([
        importModule('modules/integration/chat-identity.js'),
        importModule('modules/content-presets/image-actions.js'),
    ]);

    let context = { getCurrentChatId: () => 'chat-one' };
    const options = { getContext: () => context, getTavernHelper: () => ({ chatId: 'legacy-chat' }) };
    assert.equal(resolveStableChatId(options), 'chat-one', '优先当前宿主，不能被旧 helper 身份遮盖');
    context = { getCurrentChatId: () => 'chat-two' };
    assert.equal(resolveStableChatId(options), 'chat-two', '切换聊天后必须重新读取');
    for (const field of ['chatId', 'chat_id', 'chat_file']) {
        context = { [field]: 'field-chat', getCurrentChatId() { throw new Error('not ready'); } };
        assert.equal(resolveStableChatId(options), 'field-chat');
    }
    context = null;
    assert.equal(resolveStableChatId(options), 'legacy-chat', '保留旧 helper 兼容');
    assert.equal(resolveStableChatId({ getContext: () => null, getTavernHelper: () => ({}) }), '', '不得捏造聊天身份');
    assert.equal(resolveStableChatId({ getContext() { throw new Error(); }, getTavernHelper() { throw new Error(); } }), '');

    const row = { 姓名: '测试主角', 外貌: '短发' };
    const requests = [];
    const actions = createContentPresetImageActions({
        declaration: { imageGeneration: { canvases: [{ tableName: '主角表', canvas: 'avatar', stableIdentityFields: ['姓名'], promptFields: ['外貌'] }] } },
        getRawData: () => ({ sheet_hero: { name: '主角表', content: [['姓名', '外貌'], Object.values(row)] } }),
        getChatScope: () => resolveStableChatId({ getContext: () => context, getTavernHelper: () => ({}) }),
        isSourceActive: async () => true,
        isCurrent: () => true,
        isImageGenerationEnabled: async () => true,
        isTableEnabled: async () => true,
        imageGenerationService: {
            async generate(input) {
                requests.push(input);
                return { ok: true, status: 'generated' };
            },
            async read() {
                return null;
            },
        },
    });
    assert.equal((await actions.generateImage('avatar', row)).reason, 'chat-unavailable');
    assert.equal(requests.length, 0);
    context = { getCurrentChatId: () => 'chat-a' };
    assert.equal((await actions.getImageGenerationState('avatar', row)).available, true);
    assert.equal((await actions.generateImage('avatar', row)).ok, true);
    assert.equal(requests[0].chatScope, 'chat-a');
    assert.deepEqual(requests[0].canvas.stableIdentityFields, ['姓名']);
    context = { getCurrentChatId: () => 'chat-b' };
    assert.equal(await requests[0].requestContext.isStillCurrent({ chatScope: 'chat-a', physicalTable: 'sheet_hero' }), false, '切换聊天后拒绝旧图回写');
    await actions.generateImage('avatar', row);
    assert.equal(requests[1].chatScope, 'chat-b');
}

async function testActivationGateStartupAndSettings() {
    const [gate, startup, workshop, renderer, overviewBuilders, settings] = await Promise.all([
        importFresh('modules/content-presets/activation-gate.js'),
        importFresh('modules/content-presets/startup.js'),
        importFresh('modules/content-presets/workshop-service.js'),
        importFresh('modules/content-presets/renderer.js'),
        importFresh('modules/settings-app/layout/page-builders/overview-builders.js'),
        importFresh('modules/settings-app/render.js'),
    ]);

    assert.equal(gate.isContentPresetFullPageRuntimeEnabled(), true, 'v2 Runtime gate 必须在 P1-P4 门禁完成后固定启用');

    const { __test__createContentPresetIndexInitializer } = startup;
    const disabled = __test__createContentPresetIndexInitializer({
        isContentPresetFullPageRuntimeEnabled: () => false,
        getPhoneCoreState: failIfCalled('关闭态 phone state'),
        loadContentPresetIndex: failIfCalled('关闭态 index repository'),
        commitContentPresetIndex: failIfCalled('关闭态 index commit'),
        markContentPresetIndexUnavailable: failIfCalled('关闭态 unavailable commit'),
        convergeCurrentContentPresetRoute: failIfCalled('关闭态 route convergence'),
    });
    assert.equal(await disabled(), null, '注入关闭态时 startup 必须在所有状态与 I/O 之前结束');

    const calls = { index: 0, commit: 0, converge: 0 };
    const state = { currentRoute: 'table:sheet-a', routeRenderToken: 7 };
    const metadata = [{ id: 'preset-a', name: 'Preset A' }];
    const activeByTable = new Map([['sheet-a', { presetId: 'preset-a', itemId: 'item-a' }]]);
    const popupByTable = new Map([['sheet-popup', { presetId: 'preset-a', displays: [{ id: 'display-a' }] }]]);
    const bottomByTable = new Map([['sheet-bottom', { kind: 'builtin', sceneId: 'square' }]]);
    const index = { metadata, pageByTable: activeByTable, popupByTable, bottomByTable };
    let committedPatch = null;
    const enabled = __test__createContentPresetIndexInitializer({
        isContentPresetFullPageRuntimeEnabled: gate.isContentPresetFullPageRuntimeEnabled,
        getPhoneCoreState: () => state,
        loadContentPresetIndex: async () => { calls.index += 1; return index; },
        commitContentPresetIndex: (patch) => {
            calls.commit += 1;
            committedPatch = patch;
            return Object.freeze({ ...patch, revision: 1 });
        },
        markContentPresetIndexUnavailable: failIfCalled('开启态 unavailable commit'),
        convergeCurrentContentPresetRoute: async (sheetKeys) => {
            calls.converge += 1;
            assert.deepEqual(sheetKeys, ['sheet-a']);
        },
    });
    const first = enabled();
    const second = enabled();
    assert.strictEqual(first, second, 'startup 同一实例的并发初始化必须合流到同一 Promise');
    assert.equal((await first).status, 'ready');
    assert.deepEqual(calls, { index: 1, commit: 1, converge: 1 });
    assert.equal(committedPatch.metadata.get('preset-a'), metadata[0]);
    assert.strictEqual(committedPatch.pageByTable, activeByTable);
    assert.strictEqual(committedPatch.popupByTable, popupByTable);
    assert.strictEqual(committedPatch.bottomByTable, bottomByTable);
    assert.strictEqual(committedPatch.activeByTable, activeByTable);

    const driftedGate = createDeferred();
    const driftingState = { currentRoute: 'table:sheet-a', routeRenderToken: 7 };
    const drifted = __test__createContentPresetIndexInitializer({
        isContentPresetFullPageRuntimeEnabled: () => true,
        getPhoneCoreState: () => driftingState,
        loadContentPresetIndex: () => driftedGate.promise,
        commitContentPresetIndex: (patch) => Object.freeze({ ...patch, revision: 2 }),
        markContentPresetIndexUnavailable: failIfCalled('route 漂移时 unavailable commit'),
        convergeCurrentContentPresetRoute: failIfCalled('route 漂移后的 convergence'),
    });
    const driftedPromise = drifted();
    driftingState.routeRenderToken = 8;
    driftedGate.resolve(index);
    assert.equal((await driftedPromise).status, 'ready', 'route 漂移不应阻止索引提交');

    let convergenceUnavailableCalls = 0;
    const readySnapshot = Object.freeze({ status: 'ready', revision: 3 });
    const convergenceFailed = __test__createContentPresetIndexInitializer({
        isContentPresetFullPageRuntimeEnabled: () => true,
        getPhoneCoreState: () => ({ currentRoute: 'table:sheet-a', routeRenderToken: 7 }),
        loadContentPresetIndex: async () => index,
        commitContentPresetIndex: () => readySnapshot,
        markContentPresetIndexUnavailable: () => { convergenceUnavailableCalls += 1; },
        convergeCurrentContentPresetRoute: async () => { throw new Error('route convergence failed'); },
    });
    const convergenceFirst = convergenceFailed();
    const convergenceSecond = convergenceFailed();
    assert.strictEqual(convergenceFirst, convergenceSecond, 'convergence 失败路径的并发初始化仍必须合流到同一 Promise');
    assert.strictEqual(await convergenceFirst, readySnapshot, 'convergence 失败不得覆盖已提交的 ready snapshot');
    assert.equal(convergenceUnavailableCalls, 0, 'convergence 失败不得标记内容预设索引 unavailable');

    const repositoryError = new Error('repository unavailable');
    let unavailableError = null;
    const failed = __test__createContentPresetIndexInitializer({
        isContentPresetFullPageRuntimeEnabled: () => true,
        getPhoneCoreState: () => ({ currentRoute: 'home', routeRenderToken: 1 }),
        loadContentPresetIndex: async () => { throw repositoryError; },
        commitContentPresetIndex: failIfCalled('repository 失败后的 index commit'),
        markContentPresetIndexUnavailable: (error) => { unavailableError = error; },
        convergeCurrentContentPresetRoute: failIfCalled('repository 失败后的 convergence'),
    });
    assert.equal(await failed(), null, 'repository 失败时 startup 必须收敛为 null');
    assert.strictEqual(unavailableError, repositoryError, 'repository 原始错误必须交给 unavailable 状态');

    const disabledWorkshop = workshop.__test__createContentPresetWorkshopService({
        isContentPresetFullPageRuntimeEnabled: () => false,
        listPresetRecords: failIfCalled('关闭态 preset repository'),
        getContentPresetIndexSnapshot: failIfCalled('关闭态 workshop index'),
    }, { getTableData: failIfCalled('关闭态 table data') });
    const viewModel = await disabledWorkshop.getViewModel();
    assert.equal(viewModel.status, 'unavailable', '注入关闭态时模板工坊必须保持不可用');
    assert.deepEqual(viewModel.presets, []);
    assert.deepEqual(viewModel.tables, []);
    await assert.rejects(() => disabledWorkshop.prepareImport('{}'), /完整页面运行时启用后可用/);

    const renderDisabled = renderer.__test__createTryRenderContentPreset({
        isContentPresetFullPageRuntimeEnabled: () => false,
        getContentPresetIndexSnapshot: failIfCalled('关闭态 renderer index'),
        getPresetRecord: failIfCalled('关闭态 preset record'),
    });
    assert.equal(await renderDisabled(null, null), false, '注入关闭态时 renderer 必须在校验页面、目标和索引前拒绝接管');

    const baseArgs = { apiAvailability: { ok: true, message: '' }, quickPresetOptions: '', apiPresetQuickOptions: '' };
    const enabledHtml = overviewBuilders.buildSettingsHomePageHtml(baseArgs);
    assert.equal(enabledHtml.includes('data-entry="beautify"'), true, '生产开启态设置首页必须输出 beautify 入口');
    assert.equal(enabledHtml.includes('模板工坊'), true, '生产开启态设置首页必须暴露模板工坊文案');
    const disabledHtml = overviewBuilders.buildSettingsHomePageHtml({ ...baseArgs, contentPresetFullPageRuntimeEnabled: false });
    assert.equal(disabledHtml.includes('data-entry="beautify"'), false, '注入关闭态设置首页不得输出 beautify 入口');
    assert.equal(disabledHtml.includes('模板工坊'), false, '注入关闭态设置首页不得暴露模板工坊文案');

    let availableCalls = 0;
    let unavailableCalls = 0;
    const available = { status: 'ready' };
    const unavailable = { status: 'unavailable' };
    const { normalizeSettingsMode, selectContentPresetWorkshop } = settings.__test__settingsGate;
    assert.strictEqual(
        selectContentPresetWorkshop(
            gate.isContentPresetFullPageRuntimeEnabled(),
            () => { availableCalls += 1; return available; },
            () => { unavailableCalls += 1; return unavailable; },
        ),
        available,
    );
    assert.deepEqual({ availableCalls, unavailableCalls }, { availableCalls: 1, unavailableCalls: 0 });
    assert.strictEqual(
        selectContentPresetWorkshop(
            false,
            () => { availableCalls += 1; return available; },
            () => { unavailableCalls += 1; return unavailable; },
        ),
        unavailable,
    );
    assert.deepEqual({ availableCalls, unavailableCalls }, { availableCalls: 1, unavailableCalls: 1 });
    assert.equal(normalizeSettingsMode('beautify', true), 'beautify');
    assert.equal(normalizeSettingsMode('beautify', false), 'home');
    assert.equal(normalizeSettingsMode('database', false), 'database');
}

async function testP2ActionsScriptsInstancesAndScroll() {
    const [
        { createContentPresetActions },
        { importContentPresetModule, invokeContentPresetMount },
        { createContentPresetInstance },
        { createContentPresetScrollRegistry },
    ] = await Promise.all([
        importFresh('modules/content-presets/runtime-actions.js'),
        importFresh('modules/content-presets/script-runtime.js'),
        importFresh('modules/content-presets/instance-coordinator.js'),
        importFresh('modules/content-presets/scroll-registry.js'),
    ]);

    let current = true;
    const actionCalls = [];
    const actions = createContentPresetActions({
        sheetKey: 'sheet-a',
        getRoute: () => 'table:sheet-a',
        isCurrent: () => current,
        navigateBack: () => { actionCalls.push(['back']); return 'home'; },
        navigateTo: (route) => actionCalls.push(['edit', route]),
        requestTableNavigationSwitch: (_key, direction) => {
            actionCalls.push(['switch', direction]);
            return { navigated: true, target: { route: `table:${direction}` } };
        },
    });
    assert.equal((await actions.back()).targetRoute, 'home');
    assert.equal((await actions.previousTable()).targetRoute, 'table:previous');
    assert.equal((await actions.nextTable()).targetRoute, 'table:next');
    assert.equal((await actions.editCurrentTable()).targetRoute, 'table-generic:sheet-a');

    let acceptedCurrent = true;
    const accepted = createContentPresetActions({
        sheetKey: 'sheet-a',
        getRoute: () => 'table:sheet-a',
        isCurrent: () => acceptedCurrent,
        requestTableNavigationSwitch: () => {
            acceptedCurrent = false;
            return { navigated: true, target: { route: 'table:sheet-b' } };
        },
    });
    assert.deepEqual(await accepted.nextTable(), {
        ok: true, action: 'nextTable', status: 'navigated', fromRoute: 'table:sheet-a', targetRoute: 'table:sheet-b',
    });

    current = false;
    for (const action of ['back', 'previousTable', 'nextTable', 'editCurrentTable']) {
        assert.equal((await actions[action]()).status, 'stale');
    }
    const unavailable = createContentPresetActions({
        sheetKey: 'sheet-a',
        getRoute: () => 'table:sheet-a',
        isCurrent: () => true,
        requestTableNavigationSwitch: () => ({ navigated: false, reason: 'missing' }),
    });
    assert.equal((await unavailable.previousTable()).status, 'unavailable');
    assert.equal((await unavailable.nextTable()).status, 'unavailable');

    let backCalls = 0;
    const reentry = createContentPresetActions({
        sheetKey: 'sheet-a',
        getRoute: () => 'table:sheet-a',
        isCurrent: () => true,
        navigateBack: () => { backCalls += 1; return 'home'; },
    });
    const firstBack = reentry.back();
    const secondBack = reentry.back();
    assert.strictEqual(firstBack, secondBack, '同 action 重入必须合流到同一 Promise');
    await firstBack;
    assert.equal(backCalls, 1);

    const bottom = createContentPresetActions({ disabled: true, isCurrent: () => true });
    for (const action of ['back', 'previousTable', 'nextTable', 'editCurrentTable']) {
        assert.equal((await bottom[action]()).status, 'unavailable', '底部保留动作接口但不执行手机导航');
    }

    const createdUrls = [];
    const revokedUrls = [];
    for (let index = 0; index < 50; index += 1) {
        const runtime = await importContentPresetModule({
            source: 'export function mount() {}',
            BlobCtor: class {},
            createObjectURL: () => { const url = `blob:${index}`; createdUrls.push(url); return url; },
            revokeObjectURL: (url) => revokedUrls.push(url),
            importModule: async () => ({ mount() {} }),
        });
        runtime.disposeModuleUrl();
        runtime.disposeModuleUrl();
    }
    assert.equal(createdUrls.length, 50);
    assert.equal(revokedUrls.length, 50);
    await assert.rejects(() => importContentPresetModule({
        source: '',
        BlobCtor: class {},
        createObjectURL: () => 'blob:missing',
        revokeObjectURL: (url) => revokedUrls.push(url),
        importModule: async () => ({}),
    }), /缺少 mount/);

    const lateMount = createDeferred();
    let lateDisposerCalls = 0;
    await assert.rejects(() => invokeContentPresetMount({
        mount: () => lateMount.promise,
        timeoutMs: 1,
        onLateDisposer: (disposer) => disposer(),
    }), /超时/);
    lateMount.resolve(() => { lateDisposerCalls += 1; });
    await flushMicrotasks(2);
    assert.equal(lateDisposerCalls, 1, '超时后迟到 disposer 必须执行一次');

    const controller = new AbortController();
    const abortedMount = createDeferred();
    let abortLateCalls = 0;
    const pendingMount = invokeContentPresetMount({
        mount: () => abortedMount.promise,
        signal: controller.signal,
        onLateDisposer: (disposer) => disposer(),
    });
    controller.abort();
    await assert.rejects(() => pendingMount, (error) => error?.name === 'AbortError');
    abortedMount.resolve(() => { abortLateCalls += 1; });
    await flushMicrotasks(2);
    assert.equal(abortLateCalls, 1, 'abort 后迟到 disposer 必须执行一次');

    const instanceCalls = [];
    const instance = createContentPresetInstance({
        sheetKey: 'sheet-a',
        routeToken: 7,
        getGeneration: () => 1,
        isGenerationCurrent: () => true,
        onStopUpdates: () => instanceCalls.push('stop'),
        onCaptureScroll: () => instanceCalls.push('capture'),
        onHostCleanup: () => instanceCalls.push('cleanup'),
    });
    let disposerCalls = 0;
    instance.setAuthorDisposer(() => { disposerCalls += 1; });
    assert.equal(instance.isCurrent(7), true);
    instance.dispose();
    instance.dispose();
    assert.equal(disposerCalls, 1);
    assert.deepEqual(instanceCalls, ['stop', 'capture', 'cleanup']);
    assert.equal(instance.state, 'disposed');
    assert.equal(instance.signal.aborted, true);

    const lateInstance = createContentPresetInstance({
        sheetKey: 'sheet-late',
        routeToken: 8,
        getGeneration: () => 1,
        isGenerationCurrent: () => true,
    });
    let lateInstanceCalls = 0;
    lateInstance.dispose();
    lateInstance.setAuthorDisposer(() => { lateInstanceCalls += 1; });
    lateInstance.setAuthorDisposer(() => { lateInstanceCalls += 1; });
    assert.equal(lateInstanceCalls, 1, 'disposed 实例接收迟到 disposer 时最多执行一次');
    assert.equal(lateInstance.transition('active'), false, 'disposed 实例不得复活');

    const frames = new Map();
    const cancelled = [];
    let nextFrameId = 0;
    const registry = createContentPresetScrollRegistry({
        maxEntries: 2,
        requestFrame(callback) { const id = ++nextFrameId; frames.set(id, callback); return id; },
        cancelFrame(id) { cancelled.push(id); frames.delete(id); },
    });
    const key = (chatId, itemId = 'item-a') => ({ chatId, sheetKey: 'sheet-a', presetId: 'preset-a', itemId });
    assert.equal(registry.write(key(''), 10), false);
    assert.equal(registry.write(key('chat-a'), 120), true);
    assert.equal(registry.write(key('chat-b'), 340), true);
    assert.equal(registry.read(key('chat-a')).scrollTop, 120);
    assert.equal(registry.read(key('chat-b')).scrollTop, 340);
    assert.equal(registry.read(key('chat-c')), null, '滚动缓存不得跨 chat 命中');

    const root = { scrollTop: 0, scrollHeight: 300, clientHeight: 100 };
    registry.write(key('chat-a'), 500);
    registry.restore(root, key('chat-a'), () => true, 0);
    const apply = frames.values().next().value;
    frames.clear();
    apply();
    assert.equal(root.scrollTop, 200, '恢复值必须按页面最大滚动位置 clamp');

    const cancelledRoot = { scrollTop: 7, scrollHeight: 300, clientHeight: 100 };
    registry.write(key('chat-a'), 80);
    const cancel = registry.restore(cancelledRoot, key('chat-a'), () => true, 0);
    const cancelledApply = frames.values().next().value;
    cancel();
    cancelledApply();
    assert.equal(cancelledRoot.scrollTop, 7, '取消恢复后不得写入 root');
    assert.equal(cancelled.length > 0, true);

    registry.write(key('chat-a', 'a'), 1);
    registry.write(key('chat-a', 'b'), 2);
    registry.read(key('chat-a', 'a'));
    registry.write(key('chat-a', 'c'), 3);
    assert.equal(registry.read(key('chat-a', 'b')), null, 'LRU 必须淘汰最久未访问项');
    assert.equal(registry.read(key('chat-a', 'a')).scrollTop, 1);
    registry.write({ ...key('chat-a', 'a'), surface: 'bottom' }, 42);
    registry.clearByBinding(key('chat-a', 'a'));
    assert.equal(registry.read({ ...key('chat-a', 'a'), surface: 'bottom' })?.scrollTop, 42, '清理手机滚动位置不得清理底部记录');
    registry.dispose();
    assert.equal(registry.size(), 0);
}

async function testEntryRoutesAndConvergence() {
    const dom = installFakeDom();
    try {
        const rawData = createRouteRawData();
        const [
            { buildHomeScreenViewModel },
            { bindHomeGridInteractions },
            { __test__createOpenTableInPhone },
            { resolveContentPresetRouteTarget },
            { convergeCurrentContentPresetRoute },
        ] = await Promise.all([
            importModule('modules/phone-home/view-model.js'),
            importModule('modules/phone-home/interactions.js'),
            importModule('modules/bootstrap/command-registry.js'),
            importModule('modules/content-presets/route-target.js'),
            importModule('modules/content-presets/route-convergence.js'),
        ]);

        const viewModel = buildHomeScreenViewModel(rawData, {});
        const genericApp = viewModel.apps.find((app) => app.key === 'sheet_generic');
        const contactsApp = viewModel.apps.find((app) => app.key === 'sheet_contacts');
        const theaterApp = viewModel.apps.find((app) => app.isTheaterApp && app.theaterSceneId === 'square');
        assert.equal(genericApp?.route, 'table:sheet_generic');
        assert.equal(contactsApp?.route, 'table:sheet_contacts');
        assert.equal(theaterApp?.route, 'table:sheet_square');
        assert.equal(theaterApp?.route.startsWith('table:'), true);
        assert.equal(viewModel.apps.some((app) => app.key === 'sheet_square'), false, 'Theater 主物理表不得重复显示为普通 App');

        const createGridRuntime = () => {
            const queue = [];
            return {
                addEventListener(target, type, handler) {
                    target.addEventListener(type, handler);
                    return () => target.removeEventListener(type, handler);
                },
                registerCleanup: () => {},
                isDisposed: () => false,
                setTimeout(callback) { queue.push(callback); return queue.length; },
                flush() { while (queue.length > 0) queue.shift()(); },
            };
        };

        const navigated = [];
        const gridRuntime = createGridRuntime();
        const grid = dom.document.createElement('div');
        const app = dom.document.createElement('div');
        app.classList.add('phone-app-item');
        app.dataset.sheetKey = 'sheet_contacts';
        app.dataset.route = 'table:sheet_contacts';
        const icon = dom.document.createElement('div');
        icon.classList.add('phone-app-icon');
        const target = dom.document.createElement('span');
        app.append(icon, target);
        grid.appendChild(app);

        bindHomeGridInteractions(grid, { runtime: gridRuntime, navigateTo: (route) => navigated.push(route) });
        grid.dispatchEvent(new FakeEvent('click', { target, bubbles: false }));
        gridRuntime.flush();
        assert.deepEqual(navigated, ['table:sheet_contacts']);

        const missingRouteGrid = dom.document.createElement('div');
        const missingRouteApp = dom.document.createElement('div');
        missingRouteApp.classList.add('phone-app-item');
        missingRouteApp.dataset.sheetKey = 'sheet_generic';
        const missingRouteTarget = dom.document.createElement('span');
        missingRouteApp.appendChild(missingRouteTarget);
        missingRouteGrid.appendChild(missingRouteApp);
        bindHomeGridInteractions(missingRouteGrid, { runtime: createGridRuntime(), navigateTo: (route) => navigated.push(route) });
        missingRouteGrid.dispatchEvent(new FakeEvent('click', { target: missingRouteTarget, bubbles: false }));
        assert.deepEqual(navigated, ['table:sheet_contacts'], '缺少 route 的首页 App 不得 fallback 到 app:');

        const slashNavigated = [];
        const openTableInPhone = __test__createOpenTableInPhone({
            getTableData: () => rawData,
            navigateTo: (route) => slashNavigated.push(route),
        });
        assert.equal(openTableInPhone('联系人表', () => true).ok, true);
        assert.deepEqual(slashNavigated, ['table:sheet_contacts']);
        const unavailable = openTableInPhone('联系人表', () => false);
        assert.equal(unavailable.ok, false);
        assert.equal(unavailable.code, 'phone_unavailable');
        assert.deepEqual(slashNavigated, ['table:sheet_contacts']);

        assert.equal(resolveContentPresetRouteTarget('table:sheet_generic', rawData).bypass, false);
        for (const route of ['app:sheet_generic', 'theater:square', 'table-generic:sheet_generic']) {
            assert.equal(resolveContentPresetRouteTarget(route, rawData).bypass, true, `${route} 必须永久旁路 preset`);
        }

        const convergeCalls = [];
        const converge = (route, affectedSheetKeys) => convergeCurrentContentPresetRoute(affectedSheetKeys, {
            getCurrentRoute: () => route,
            getTableData: () => rawData,
            requestCurrentPhoneRouteRender: (options) => {
                convergeCalls.push(options);
                return true;
            },
        });
        assert.equal(await converge('table:sheet_generic', ['sheet_generic']), true);
        assert.deepEqual(convergeCalls, [{ requestMode: 'content-preset-convergence' }]);
        for (const [route, affectedSheetKeys] of [
            ['app:sheet_generic', ['sheet_generic']],
            ['theater:square', ['sheet_square']],
            ['table-generic:sheet_generic', ['sheet_generic']],
        ]) {
            convergeCalls.length = 0;
            assert.equal(await converge(route, affectedSheetKeys), false, `${route} 不得触发 convergence`);
            assert.deepEqual(convergeCalls, []);
        }
    } finally {
        dom.restore();
    }
}

async function testWorkshopMutationsAndUiRefresh() {
    const [{ __test__createContentPresetWorkshopService }, indexState, coordinator, { createBeautifyTemplatePage }] = await Promise.all([
        importModule('modules/content-presets/workshop-service.js'),
        importModule('modules/content-presets/index-state.js'),
        importModule('modules/content-presets/mutation-coordinator.js'),
        importModule('modules/settings-app/pages/beautify.js'),
    ]);

    const preset = { id: 'preset-new', name: 'New', version: '1', author: 'test', items: [{ id: 'item-new' }] };
    const old = { sheetKey: 'sheet-a', presetId: 'preset-old', itemId: 'item-old' };

    function harness({
        active = [old], existing = null, failOperation = false, failCommit = false,
        failCleanup = false, failInvalidation = false, failConvergence = false,
    } = {}) {
        let index = { status: 'ready', error: null, revision: 1, metadata: new Map(), activeByTable: new Map(active.map((v) => [v.sheetKey, v])) };
        const events = [];
        const operation = (result) => async () => {
            events.push('repository');
            if (failOperation) throw new Error('repository failed');
            return result;
        };
        const deps = {
            isContentPresetFullPageRuntimeEnabled: () => true,
            getContentPresetIndexSnapshot: () => index,
            subscribeContentPresetIndex: () => () => {},
            listPresetRecords: async () => [preset],
            buildContentPresetCatalog: () => [{ sheetKey: 'sheet-a', candidates: [{ presetId: 'preset-new', itemId: 'item-new' }] }],
            getPresetRecord: async () => existing,
            replacePresetRecord: operation({ record: preset, affectedSheetKeys: ['sheet-a'] }),
            deletePresetRecord: operation({ presetId: 'preset-old', affectedSheetKeys: ['sheet-a'] }),
            setActiveBinding: operation({ sheetKey: 'sheet-a', presetId: 'preset-new', itemId: 'item-new' }),
            clearActiveBinding: operation(undefined),
            clearAllActiveBindings: operation(undefined),
            contentPresetScrollRegistry: {
                clearByPreset(id) { events.push(['preset', id]); if (failCleanup) throw new Error('cleanup failed'); },
                clearByBinding(binding) { events.push(['binding', { ...binding }]); if (failCleanup) throw new Error('cleanup failed'); },
            },
            enqueueContentPresetMutation: async (run, buildPatch, afterCommit) => {
                const result = await run();
                const current = index;
                const patch = await buildPatch(result, current);
                if (failCommit) throw new Error('index commit failed');
                index = { ...index, ...patch.indexPatch, revision: index.revision + 1 };
                events.push('commit');
                await afterCommit?.(result, current, patch);
                return result;
            },
            invalidateContentPresetInstances: () => { events.push('invalidate'); if (failInvalidation) throw new Error('invalidation failed'); },
            convergeCurrentContentPresetRoute: async () => { events.push('converge'); if (failConvergence) throw new Error('convergence failed'); },
        };
        return { service: __test__createContentPresetWorkshopService(deps, { getTableData: () => ({}) }), events };
    }

    {
        const h = harness();
        await h.service.importPrepared({ record: preset }, false);
        assert.equal(h.events.some((event) => Array.isArray(event)), false, '首次导入不得清理滚动缓存');
    }
    {
        const h = harness({ existing: { id: preset.id } });
        await h.service.importPrepared({ record: preset }, true);
        assert.deepEqual(h.events, ['repository', 'commit', ['preset', preset.id], 'invalidate', 'converge'], '覆盖必须按 commit、清理、失效、路由收敛的顺序完成');
    }
    {
        const h = harness();
        await h.service.deletePreset('preset-old');
        assert.deepEqual(h.events, ['repository', 'commit', ['preset', 'preset-old'], 'invalidate', 'converge'], '删除必须按完整 post-commit 顺序执行');
    }
    {
        const h = harness();
        await h.service.setActive('sheet-a', 'preset-new', 'item-new');
        assert.deepEqual(h.events.slice(0, 3), ['repository', 'commit', ['binding', old]], '设置新绑定只能清理该表旧 binding');
    }
    {
        const h = harness({ active: [] });
        await h.service.setActive('sheet-a', 'preset-new', 'item-new');
        assert.equal(h.events.some((event) => Array.isArray(event)), false, '无旧 binding 时不得误清滚动缓存');
    }
    {
        const h = harness();
        await h.service.clearActive('sheet-a');
        assert.deepEqual(h.events.slice(0, 3), ['repository', 'commit', ['binding', old]], '单表解绑必须在 commit 后清理旧 binding');
    }
    {
        const second = { sheetKey: 'sheet-b', presetId: 'preset-b', itemId: 'item-b' };
        const h = harness({ active: [old, second] });
        await h.service.clearAllActive();
        assert.deepEqual(h.events.slice(0, 4), ['repository', 'commit', ['binding', old], ['binding', second]], '全部解绑必须只清理提交前现存 binding');
    }

    for (const failure of [{ failOperation: true }, { failCommit: true }]) {
        const h = harness(failure);
        await assert.rejects(() => h.service.deletePreset('preset-old'), /failed/);
        assert.equal(h.events.some((event) => Array.isArray(event)), false, 'repository 未完成或 index commit 调用失败时不得清理滚动缓存');
        assert.equal(h.events.includes('invalidate'), false, '失败不得失效运行中实例');
        assert.equal(h.events.includes('converge'), false, '失败不得触发路由收敛');
    }

    for (const failure of [
        { failCleanup: true },
        { failInvalidation: true },
        { failConvergence: true },
        { failCleanup: true, failInvalidation: true, failConvergence: true },
    ]) {
        const h = harness(failure);
        const result = await h.service.deletePreset('preset-old');
        assert.equal(result.presetId, 'preset-old', '已提交 mutation 的后置失败不得向 UI reject');
        assert.ok(h.events.includes('invalidate'), '清理失败后仍必须尝试实例失效');
        assert.ok(h.events.includes('converge'), '前序后置失败后仍必须尝试路由收敛');
    }

    {
        let delivered = 0;
        const unsubscribeThrowing = indexState.subscribeContentPresetIndex(() => { throw new Error('fixture subscriber failed'); });
        const unsubscribeHealthy = indexState.subscribeContentPresetIndex(() => { delivered += 1; });
        const before = indexState.getContentPresetIndexSnapshot().revision;
        const committed = indexState.commitContentPresetIndex({ status: 'ready' });
        assert.equal(committed.revision, before + 1, 'subscriber 异常不得回滚已提交 revision');
        assert.equal(delivered, 1, '单个 subscriber 抛错不得阻断其他 subscriber');
        unsubscribeThrowing();
        unsubscribeHealthy();
    }

    {
        const firstBinding = { sheetKey: 'sheet-a', presetId: 'preset-first', itemId: 'item-first' };
        const secondBinding = { sheetKey: 'sheet-a', presetId: 'preset-second', itemId: 'item-second' };
        indexState.commitContentPresetIndex({
            status: 'ready',
            metadata: new Map(),
            activeByTable: new Map([[old.sheetKey, old]]),
        });

        const firstGate = createDeferred();
        let repositoryCalls = 0;
        const cleared = [];
        const records = [firstBinding, secondBinding];
        const service = __test__createContentPresetWorkshopService({
            isContentPresetFullPageRuntimeEnabled: () => true,
            enqueueContentPresetMutation: coordinator.enqueueContentPresetMutation,
            getContentPresetIndexSnapshot: indexState.getContentPresetIndexSnapshot,
            subscribeContentPresetIndex: indexState.subscribeContentPresetIndex,
            listPresetRecords: async () => [preset],
            buildContentPresetCatalog: () => [{
                sheetKey: 'sheet-a',
                candidates: [
                    { presetId: firstBinding.presetId, itemId: firstBinding.itemId },
                    { presetId: secondBinding.presetId, itemId: secondBinding.itemId },
                ],
            }],
            setActiveBinding: async () => {
                const call = repositoryCalls++;
                if (call === 0) await firstGate.promise;
                return records[call];
            },
            contentPresetScrollRegistry: {
                clearByBinding(binding) { cleared.push({ ...binding }); },
                clearByPreset() {},
            },
            invalidateContentPresetInstances: () => {},
            convergeCurrentContentPresetRoute: async () => {},
        }, { getTableData: () => ({}) });

        const first = service.setActive('sheet-a', firstBinding.presetId, firstBinding.itemId);
        const second = service.setActive('sheet-a', secondBinding.presetId, secondBinding.itemId);
        for (let turn = 0; turn < 10 && repositoryCalls === 0; turn += 1) {
            await immediateTurn();
        }
        assert.equal(repositoryCalls, 1, '第一个 mutation 必须已进入 repository，第二个仍需等待');
        firstGate.resolve();
        await Promise.all([first, second]);
        assert.deepEqual(cleared, [old, firstBinding], '第二个 mutation 必须清理第一个刚提交的 binding，而不是入队时旧快照');
        assert.deepEqual(indexState.getContentPresetIndexSnapshot().activeByTable.get('sheet-a'), secondBinding);
    }

    const dom = installFakeDom();
    try {
        const body = dom.document.createElement('div');
        body.scrollTop = 0;
        body.scrollHeight = 1000;
        body.clientHeight = 400;
        body.offsetHeight = 500;
        const container = dom.document.createElement('div');
        container.offsetHeight = 500;
        dom.document.body.appendChild(container);

        let renders = 0;
        Object.defineProperty(container, 'innerHTML', {
            get: () => '',
            set() {
                renders += 1;
                body.scrollTop = 0;
            },
        });
        container.querySelector = (selector) => (selector === '.phone-app-body.phone-settings-scroll' ? body : null);
        container.querySelectorAll = () => [];

        const frames = [];
        const runtime = {
            isDisposed: () => false,
            requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
        };
        let snapshot = { revision: 0 };
        let listener = null;
        let fetchCount = 0;
        const firstMutation = createDeferred();
        const service = {
            getSnapshot: () => snapshot,
            subscribe(callback) { listener = callback; return () => { listener = null; }; },
            getViewModel() {
                fetchCount += 1;
                if (fetchCount === 1) return Promise.resolve({ status: 'ready', revision: 0, presets: [], tables: [] });
                if (fetchCount === 2) return firstMutation.promise;
                return Promise.resolve({ status: 'ready', revision: 2, presets: [], tables: [] });
            },
        };
        const page = createBeautifyTemplatePage({ container, contentPresetWorkshopService: service, pageRuntime: runtime, state: {}, showToast: () => {} });
        page.mount();
        await immediateTurn();
        assert.equal(renders, 2, 'mount 只允许 loading 与初始 view-model 两次 render');

        body.scrollTop = 137;
        snapshot = { revision: 1 };
        listener(snapshot);
        snapshot = { revision: 2 };
        listener(snapshot);
        firstMutation.resolve({ status: 'ready', revision: 1, presets: [], tables: [] });
        await immediateTurn();
        while (frames.length) frames.shift()();

        assert.equal(fetchCount, 3, '连续 revision 必须合并，过期结果不得提交并只补取最新 revision');
        assert.equal(renders, 3, '连续 mutation 只能产生一次有效 view-model render');
        assert.equal(body.scrollTop, 137, '有效 refresh 后必须恢复 beautifyScrollTop');
        page.dispose();
    } finally {
        dom.restore();
    }
}

runSuite('content-presets-core-contract', [
    ['core paths/matcher/assets/context', testCorePathsMatcherAssetsAndContext],
    ['v2 bundle and trust contract', testV2BundleAndTrustContract],
    ['preset assets runtime', testPresetAssetsRuntime],
    ['chat identity and image scope', testChatIdentityAndImageScope],
    ['activation gate startup and settings', testActivationGateStartupAndSettings],
    ['p2 actions/scripts/instances/scroll', testP2ActionsScriptsInstancesAndScroll],
    ['entry routes and convergence', testEntryRoutesAndConvergence],
    ['workshop mutations and ui refresh', testWorkshopMutationsAndUiRefresh],
]);
