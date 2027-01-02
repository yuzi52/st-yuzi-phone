const {
    assert,
    importModule,
    importFresh,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeElement, FakeEvent, installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const immediateTurn = () => new Promise((resolve) => setImmediate(resolve));

class FakeBlob {
    constructor(parts, options = {}) {
        this.parts = parts;
        this.type = options.type || '';
    }
}

function createUrlTracker(prefix) {
    const created = [];
    const revoked = [];
    return {
        created,
        revoked,
        createObjectURL() {
            const url = `blob:${prefix}-${created.length + 1}`;
            created.push(url);
            return url;
        },
        revokeObjectURL(url) {
            revoked.push(url);
        },
    };
}

function createReactiveSource(initialState) {
    let state = initialState;
    const listeners = new Set();
    let subscribed = 0;
    let unsubscribed = 0;
    return {
        get subscribed() { return subscribed; },
        get unsubscribed() { return unsubscribed; },
        getState: () => state,
        subscribe(listener) {
            subscribed += 1;
            listeners.add(listener);
            return () => {
                if (!listeners.delete(listener)) return;
                unsubscribed += 1;
            };
        },
        emit(nextState) {
            state = nextState;
            for (const listener of [...listeners]) listener(nextState);
        },
    };
}

function patchDomElement(el) {
    el._removed = false;
    const origRemove = el.remove.bind(el);
    el.remove = () => {
        el._removed = true;
        origRemove();
    };
    const origReplaceChildren = el.replaceChildren.bind(el);
    el.replaceChildren = (...nodes) => {
        el.lastReplacedChildren = nodes;
        origReplaceChildren(...nodes);
        el._innerHTML = '';
    };
    el.after = (...nodes) => {
        const parent = el.parentNode;
        if (!parent) return;
        const nextSibling = el.nextElementSibling;
        for (const node of nodes) {
            if (nextSibling) parent.insertBefore(node, nextSibling);
            else parent.appendChild(node);
        }
    };
    return el;
}

function installPatchedDom(options = {}) {
    const dom = installFakeDom(options);
    const created = [];
    const origCreate = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tagName) => {
        const el = patchDomElement(origCreate(tagName));
        created.push(el);
        return el;
    };
    return { ...dom, created };
}

function createDisplayBundle(displays, files = {
    'displays/mount.mjs': {
        mimeType: 'text/javascript',
        encoding: 'text',
        content: 'export function mount(context) {}',
    },
}, id = 'display-contract') {
    return {
        format: 'yuzi-beautify-preset',
        formatVersion: 3,
        apiVersion: 2,
        manifest: { id, name: '展示合同', version: '1.0.0', author: '测试者', items: [], displays },
        files,
    };
}

function createDisplayDecl(overrides = {}) {
    const value = {
        id: 'profile-inline',
        name: '人物任务总览',
        kind: 'inline',
        targets: [
            { tableName: '人物表', fields: ['角色ID', '姓名', '描述'] },
            { tableName: '任务表', fields: ['任务ID', '标题', '状态'] },
        ],
        entry: { mount: 'displays/mount.mjs' },
        assets: [],
        integrations: { theme: true, font: true },
        imageGeneration: {
            canvases: [{
                tableName: '人物表',
                stableIdentityFields: ['角色ID'],
                canvas: '人物肖像',
                promptFields: ['姓名', '描述'],
            }],
        },
        interactions: ['expand', 'tabs', 'append-input', 'image-generate'],
        ...overrides,
    };
    for (const [key, item] of Object.entries(value)) {
        if (item === undefined) delete value[key];
    }
    return value;
}

async function testDisplayContractAndMultiCanvas() {
    const [
        { isContentPresetBundle, isTrustedContentPresetRecord },
        { importContentPreset, exportContentPreset, readbackContentPreset },
        { listMatchingDisplays },
        { buildContentPresetCatalog },
    ] = await Promise.all([
        importFresh('modules/content-presets/format.js'),
        importFresh('modules/content-presets/import-export.js'),
        importFresh('modules/content-presets/matcher.js'),
        importFresh('modules/content-presets/catalog.js'),
    ]);

    const source = createDisplayBundle([
        createDisplayDecl(),
        createDisplayDecl({
            id: 'notice-popup',
            name: '人物浮窗',
            kind: 'popup',
            targets: [{ tableName: '人物表', fields: ['角色ID', '姓名'] }],
            integrations: { theme: true },
            imageGeneration: undefined,
            interactions: undefined,
        }),
        createDisplayDecl({
            id: 'notice-barrage',
            name: '任务弹幕',
            kind: 'barrage',
            targets: [{ tableName: '任务表', fields: ['任务ID', '标题'] }],
            integrations: undefined,
            imageGeneration: undefined,
            interactions: undefined,
        }),
    ]);

    assert.equal(isContentPresetBundle(source), true, 'v3 Bundle 必须接受三类正式展示声明');
    const record = importContentPreset(source);
    assert.equal(isTrustedContentPresetRecord(record), true, '导入后的三类展示记录必须可信');
    assert.deepEqual(record.displays.map((v) => v.kind), ['inline', 'popup', 'barrage']);
    assert.deepEqual(record.displays[0].integrations, { theme: true, font: true });
    assert.deepEqual(record.displays[0].imageGeneration, {
        canvases: [{
            tableName: '人物表',
            stableIdentityFields: ['角色ID'],
            canvas: '人物肖像',
            promptFields: ['姓名', '描述'],
        }],
    });
    assert.deepEqual(record.displays[0].interactions, ['expand', 'tabs', 'append-input', 'image-generate']);

    assert.deepEqual(exportContentPreset(record).manifest.displays, source.manifest.displays, '导出不得遗漏展示能力声明');
    assert.deepEqual(readbackContentPreset(record).record.displays, record.displays, '展示声明必须完整回读');

    const tables = [
        { tableName: '人物表', headers: ['角色ID', '姓名', '描述'] },
        { tableName: '任务表', headers: ['任务ID', '标题', '状态'] },
    ];
    const matches = listMatchingDisplays([record], tables);
    assert.deepEqual(matches.map((c) => c.presetId), ['display-contract'], '展示候选必须按预设来源聚合');
    assert.deepEqual(matches[0].displays.map((v) => v.displayId), ['profile-inline', 'notice-popup', 'notice-barrage']);
    assert.equal(
        listMatchingDisplays([record], [tables[0]])[0].displays.some((v) => v.displayId === 'profile-inline'),
        false,
        '组合展示缺少任一依赖表时不得伪装为可应用候选',
    );

    const catalog = buildContentPresetCatalog({
        sheet_people: { name: '人物表', content: [['角色ID', '姓名', '描述']] },
        sheet_tasks: { name: '任务表', content: [['任务ID', '标题', '状态']] },
    }, [record]);
    const peopleCandidates = catalog.find((t) => t.sheetKey === 'sheet_people').popupCandidates;
    const taskCandidates = catalog.find((t) => t.sheetKey === 'sheet_tasks').popupCandidates;
    assert.deepEqual(peopleCandidates.map((c) => c.presetId), ['display-contract']);
    assert.deepEqual(peopleCandidates[0].displays.map((v) => v.displayId), ['profile-inline', 'notice-popup']);
    assert.deepEqual(taskCandidates.map((c) => c.presetId), ['display-contract']);
    assert.deepEqual(taskCandidates[0].displays.map((v) => v.displayId), ['profile-inline', 'notice-barrage']);

    const invalid = [
        ['不支持的 kind', (v) => { v.kind = 'toast'; }],
        ['重复目标表', (v) => { v.targets.push({ tableName: '人物表', fields: ['角色ID'] }); }],
        ['空必需字段', (v) => { v.targets[0].fields = ['角色ID', '']; }],
        ['生图归属不在目标中', (v) => { v.imageGeneration.canvases[0].tableName = '不存在的表'; }],
        ['生图标识字段不在归属字段中', (v) => { v.imageGeneration.canvases[0].stableIdentityFields = ['不存在']; }],
        ['空画布', (v) => { v.imageGeneration.canvases[0].canvas = ' '; }],
        ['生图提示字段不在归属字段中', (v) => { v.imageGeneration.canvases[0].promptFields = ['标题']; }],
        ['浮窗交互', (v) => { v.kind = 'popup'; v.interactions = ['expand']; }],
        ['弹幕生图', (v) => { v.kind = 'barrage'; v.interactions = undefined; }],
        ['无意义的接入声明', (v) => { v.integrations = {}; }],
        ['未知接入声明', (v) => { v.integrations = { theme: true, contrast: true }; }],
        ['未知交互', (v) => { v.interactions = ['open-phone']; }],
        ['重复交互', (v) => { v.interactions = ['tabs', 'tabs']; }],
        ['生图按钮没有生图声明', (v) => { delete v.imageGeneration; v.interactions = ['image-generate']; }],
    ];
    for (const [name, mutate] of invalid) {
        const candidate = createDisplayDecl();
        mutate(candidate);
        assert.equal(isContentPresetBundle(createDisplayBundle([candidate])), false, `${name} 必须在原始格式校验阶段被拒绝`);
        assert.throws(() => importContentPreset(createDisplayBundle([candidate])), undefined, `${name} 必须在导入阶段被拒绝`);
    }

    const trusted = structuredClone(record);
    trusted.displays[0].imageGeneration.canvases[0].canvas = ' ';
    assert.equal(isTrustedContentPresetRecord(trusted), false, '可信记录校验不得放过失效的展示声明');

    // Multi-canvas roundtrip contract
    const multiCanvasDisplay = {
        id: 'gallery',
        name: '图集正文',
        kind: 'inline',
        targets: [{ tableName: '广场表', fields: ['帖子ID', '标题', '封面描述', '插图描述'] }],
        entry: { mount: 'display.mjs' },
        assets: [],
        imageGeneration: {
            canvases: [
                { tableName: '广场表', stableIdentityFields: ['帖子ID'], canvas: '封面', promptFields: ['标题', '封面描述'] },
                { tableName: '广场表', stableIdentityFields: ['帖子ID'], canvas: '插图', promptFields: ['标题', '插图描述'] },
            ],
        },
        interactions: ['image-generate'],
    };
    const multiRecord = importContentPreset(createDisplayBundle(
        [multiCanvasDisplay],
        { 'display.mjs': { mimeType: 'text/javascript', encoding: 'text', content: 'export function mount(context) {}' } },
        'multi-canvas',
    ));
    assert.deepEqual(multiRecord.displays[0].imageGeneration.canvases.map((i) => i.canvas), ['封面', '插图']);
    const restored = importContentPreset(exportContentPreset(multiRecord));
    assert.deepEqual(restored.displays[0].imageGeneration, multiRecord.displays[0].imageGeneration, '多画布声明必须完整导出并回读');
}

async function testDisplayDirectory() {
    const {
        CONTENT_PRESET_DISPLAY_SOURCE_ID,
        buildActiveContentPresetDisplayDirectory,
        contentPresetDisplayModelId,
    } = await importFresh('modules/content-presets/display-directory.js');

    const rawData = {
        sheet_profile: { name: '人物表', content: [['角色ID', '姓名', '描述'], ['a', 'Alice', '勇者']] },
        sheet_task: { name: '任务表', content: [['任务ID', '标题', '状态'], ['t1', '找猫', '进行中']] },
    };
    const inline = {
        id: 'profile-card', name: '人物卡片', kind: 'inline',
        targets: [{ tableName: '人物表', fields: ['角色ID', '姓名', '描述'] }],
        entry: { mount: 'displays/profile.mjs' }, assets: [], activatable: true,
    };
    const combo = {
        id: 'profile-task', name: '人物任务总览', kind: 'popup',
        targets: [
            { tableName: '人物表', fields: ['角色ID', '姓名', '描述'] },
            { tableName: '任务表', fields: ['任务ID', '标题', '状态'] },
        ],
        entry: { mount: 'displays/combo.mjs' }, assets: [], activatable: true,
    };
    const barrage = {
        id: 'task-barrage', name: '任务弹幕', kind: 'barrage',
        targets: [{ tableName: '任务表', fields: ['任务ID', '标题', '状态'] }],
        entry: { mount: 'displays/barrage.mjs' }, assets: [], activatable: true,
    };
    const binding = (sheetKey, presetId, displays) => ({ sheetKey, presetId, displays });

    const directory = buildActiveContentPresetDisplayDirectory(rawData, new Map([
        ['sheet_profile', binding('sheet_profile', 'preset-a', [inline, combo])],
        ['sheet_task', binding('sheet_task', 'preset-a', [combo, barrage])],
    ]));
    const inlineModel = contentPresetDisplayModelId('preset-a', 'profile-card');
    const comboModel = contentPresetDisplayModelId('preset-a', 'profile-task');
    const barrageModel = contentPresetDisplayModelId('preset-a', 'task-barrage');

    assert.equal(directory.singleBySheetKey.get('sheet_profile').length, 1);
    assert.equal(directory.singleBySheetKey.get('sheet_profile')[0].modelId, inlineModel);
    assert.equal(directory.singleBySheetKey.get('sheet_task')[0].modelId, barrageModel);
    assert.equal(directory.virtualSources.length, 1);
    assert.equal(directory.virtualSources[0].sourceId, CONTENT_PRESET_DISPLAY_SOURCE_ID);
    assert.equal(directory.virtualSources[0].modelId, comboModel);
    assert.deepEqual(directory.virtualSources[0].targetSheetKeys, ['sheet_profile', 'sheet_task']);
    assert.equal(directory.byModelId.get(comboModel).display, combo);

    const invalid = buildActiveContentPresetDisplayDirectory(rawData, new Map([
        ['sheet_profile', binding('sheet_profile', 'preset-a', [inline, combo])],
        ['sheet_task', binding('sheet_task', 'preset-b', [combo, barrage])],
    ]));
    assert.equal(invalid.virtualSources.length, 0, '组合的任一参与表换来源后，组合必须立即退出设置目录');
    assert.equal(invalid.singleBySheetKey.get('sheet_profile').length, 1, '组合失效不应误伤该表仍有效的单表展示');
}

async function testDisplayRuntimeLifecycle() {
    const dom = installPatchedDom();
    try {
        const { createContentPresetDisplayRuntime } = await importFresh('modules/content-presets/display-runtime.js');
        assert.equal(typeof createContentPresetDisplayRuntime, 'function', '展示运行时必须暴露公开工厂 seam');

        function makeRecord(kind = 'inline', integrations) {
            const resolvedIntegrations = arguments.length < 2 ? { theme: true, font: true } : integrations;
            return {
                id: 'display-runtime-test',
                files: {
                    'displays/profile.html': { content: '<img src="../images/avatar.svg">', mimeType: 'text/html' },
                    'displays/profile.css': { content: '.avatar{background:url("../images/avatar.svg")}', mimeType: 'text/css' },
                    'displays/profile.mjs': { content: 'export function mount(context) {}', mimeType: 'text/javascript' },
                    'images/avatar.svg': { content: '<svg/>', mimeType: 'image/svg+xml' },
                },
                displays: [{
                    id: `${kind}-profile`,
                    kind,
                    integrations: resolvedIntegrations,
                    interactions: kind === 'inline' ? ['expand', 'tabs', 'append-input'] : [],
                    entry: { html: 'displays/profile.html', css: 'displays/profile.css', mount: 'displays/profile.mjs' },
                }],
            };
        }

        const makeOptions = ({ preset, root, mount, theme, font, signal, interactions, assetUrls, moduleUrls, importModule }) => ({
            record: preset,
            display: preset.displays[0],
            root,
            initialState: Object.freeze({ version: 1, rows: [] }),
            signal,
            inlineInteractions: interactions,
            theme,
            font,
            assetRuntimeOptions: { BlobCtor: FakeBlob, ...assetUrls },
            moduleOptions: { BlobCtor: FakeBlob, ...moduleUrls, importModule: importModule || (async () => ({ mount })) },
        });

        // 1. Mount, assets, context, appearance, inline interactions, dispose
        {
            const root = dom.document.createElement('div');
            root.style.setProperty('--author-card-color', '#bada55');
            const theme = createReactiveSource({ mode: 'dark' });
            const font = createReactiveSource({ family: 'YuZi Test Font' });
            const assetUrls = createUrlTracker('asset');
            const moduleUrls = createUrlTracker('module');
            const calls = [];
            let context = null;
            const runtime = createContentPresetDisplayRuntime(makeOptions({
                preset: makeRecord(),
                root,
                theme,
                font,
                assetUrls,
                moduleUrls,
                interactions: {
                    expand: (...args) => calls.push(['expand', ...args]),
                    tab: (...args) => calls.push(['tab', ...args]),
                    appendToComposer: (...args) => calls.push(['append', ...args]),
                },
                mount(nextContext) {
                    context = nextContext;
                    nextContext.subscribe((state, meta) => calls.push(['state', state.version, meta.reason]));
                    return () => calls.push(['author-dispose']);
                },
            }));

            assert.equal(await runtime.mount(), true, '成功挂载必须返回 true');
            assert.match(root.innerHTML, /blob:asset-1/);
            assert.equal(root.children.length, 1);
            const styleEl = root.children[0];
            assert.match(styleEl.textContent, /blob:asset-1/);
            assert.equal(root.style.getPropertyValue('--yuzi-content-preset-theme-mode'), 'dark');
            assert.equal(root.style.getPropertyValue('--yuzi-content-preset-font-family'), 'YuZi Test Font');
            assert.equal(root.style.getPropertyValue('--author-card-color'), '#bada55');
            assert.equal(theme.subscribed, 1);
            assert.equal(font.subscribed, 1);
            assert.deepEqual(Object.keys(context.actions).sort(), ['appendToComposer', 'expand', 'tab']);

            context.actions.expand('detail');
            context.actions.tab('profile');
            context.actions.appendToComposer('你好');
            assert.deepEqual(calls.slice(0, 3), [['expand', 'detail'], ['tab', 'profile'], ['append', '你好']]);

            assert.equal(runtime.update(Object.freeze({ version: 2, rows: [] })), true);
            assert.deepEqual(calls.at(-1), ['state', 2, 'table-data']);
            theme.emit({ mode: 'light' });
            font.emit({ family: 'Second Font' });
            assert.equal(root.style.getPropertyValue('--yuzi-content-preset-theme-mode'), 'light');
            assert.equal(root.style.getPropertyValue('--yuzi-content-preset-font-family'), 'Second Font');

            runtime.dispose();
            runtime.dispose();
            assert.deepEqual(calls.at(-1), ['author-dispose']);
            assert.equal(root.innerHTML, '');
            assert.equal(styleEl._removed, true);
            assert.deepEqual(assetUrls.revoked, ['blob:asset-1']);
            assert.deepEqual(moduleUrls.revoked, ['blob:module-1']);
            assert.equal(theme.unsubscribed, 1);
            assert.equal(font.unsubscribed, 1);
        }

        // 2. Inline exposes author image generation state actions
        {
            const root = dom.document.createElement('div');
            const preset = makeRecord();
            preset.displays[0].interactions.push('image-generate');
            let context = null;
            const expectedState = Object.freeze({ available: true, status: 'ready' });
            const unsubscribe = () => {};
            const runtime = createContentPresetDisplayRuntime(makeOptions({
                preset,
                root,
                assetUrls: createUrlTracker('image-state-asset'),
                moduleUrls: createUrlTracker('image-state-module'),
                interactions: {
                    getImageGenerationState: async () => expectedState,
                    subscribeImageGeneration: () => unsubscribe,
                },
                mount(nextContext) { context = nextContext; },
            }));
            await runtime.mount();
            assert.equal(typeof context.actions.getImageGenerationState, 'function');
            assert.equal(typeof context.actions.subscribeImageGeneration, 'function');
            assert.strictEqual(await context.actions.getImageGenerationState('封面'), expectedState);
            assert.strictEqual(context.actions.subscribeImageGeneration(() => {}), unsubscribe);
            runtime.dispose();
        }

        // 3. Non-inline displays do not expose appearance or inline interactions
        for (const kind of ['popup', 'barrage']) {
            const root = dom.document.createElement('div');
            const theme = createReactiveSource({ mode: 'dark' });
            const font = createReactiveSource({ family: 'Ignored Font' });
            const preset = makeRecord(kind, undefined);
            preset.displays[0].interactions = ['image-generate'];
            let context = null;
            const runtime = createContentPresetDisplayRuntime(makeOptions({
                preset,
                root,
                theme,
                font,
                assetUrls: createUrlTracker(`${kind}-asset`),
                moduleUrls: createUrlTracker(`${kind}-module`),
                interactions: {
                    expand() { throw new Error(`${kind} 不应获得交互`); },
                    getImageGenerationState() { throw new Error(`${kind} 不应获得生图状态`); },
                    subscribeImageGeneration() { throw new Error(`${kind} 不应获得生图订阅`); },
                },
                mount(nextContext) { context = nextContext; },
            }));
            await runtime.mount();
            assert.deepEqual(Object.keys(context.actions), []);
            assert.equal(theme.subscribed, 0);
            assert.equal(font.subscribed, 0);
            assert.equal(root.style.getPropertyValue('--yuzi-content-preset-theme-mode'), '');
            assert.equal(root.style.getPropertyValue('--yuzi-content-preset-font-family'), '');
            runtime.dispose();
        }

        // 4. Mount failure cleans every resource
        {
            const root = dom.document.createElement('div');
            const assetUrls = createUrlTracker('failure-asset');
            const moduleUrls = createUrlTracker('failure-module');
            const beforeCreated = dom.created.length;
            const runtime = createContentPresetDisplayRuntime(makeOptions({
                preset: makeRecord(),
                root,
                assetUrls,
                moduleUrls,
                mount() { throw new Error('author mount failed'); },
            }));
            await assert.rejects(runtime.mount(), /author mount failed/);
            assert.equal(root.innerHTML, '');
            assert.equal(dom.created[beforeCreated]?._removed, true);
            assert.deepEqual(assetUrls.revoked, ['blob:failure-asset-1']);
            assert.deepEqual(moduleUrls.revoked, ['blob:failure-module-1']);
        }

        // 5. Abort cleans pending module and never mounts
        {
            const root = dom.document.createElement('div');
            const controller = new AbortController();
            const assetUrls = createUrlTracker('abort-asset');
            const moduleUrls = createUrlTracker('abort-module');
            const importGate = createDeferred();
            let mounted = false;
            const runtime = createContentPresetDisplayRuntime(makeOptions({
                preset: makeRecord(),
                root,
                signal: controller.signal,
                assetUrls,
                moduleUrls,
                importModule: () => importGate.promise,
                mount() { mounted = true; },
            }));
            const pending = runtime.mount();
            controller.abort();
            await assert.rejects(pending, (error) => error?.name === 'AbortError');
            importGate.resolve({ mount() { mounted = true; } });
            await immediateTurn();
            assert.equal(mounted, false);
            assert.equal(root.innerHTML, '');
            assert.deepEqual(assetUrls.revoked, ['blob:abort-asset-1']);
            assert.deepEqual(moduleUrls.revoked, ['blob:abort-module-1']);
        }
    } finally {
        dom.restore();
    }
}

async function testOverlayRendererAndInlineRaces() {
    const dom = installPatchedDom();
    try {
        const { createContentPresetOverlayRenderer } = await importFresh('modules/content-presets/overlay-renderer.js');
        const host = dom.document.createElement('div');
        const inlineTarget = dom.document.createElement('div');
        host.appendChild(inlineTarget);

        const display = { id: 'custom', name: '自定义展示', kind: 'popup', entry: { mount: 'd.mjs' }, integrations: { theme: true, font: true }, activatable: true };
        const record = { id: 'preset', displays: [display], files: {} };
        const mounted = [];
        const disposed = [];
        const createRuntime = (options) => {
            mounted.push(options);
            return { mount: async () => true, dispose: () => disposed.push(options.root) };
        };
        const appearance = {
            theme: { getState: () => ({ mode: 'dark' }), subscribe: () => () => {} },
            font: { getState: () => ({ family: 'Demo' }), subscribe: () => () => {} },
        };

        const popup = createContentPresetOverlayRenderer({
            modelId: 'content-preset-display:preset:custom',
            documentRef: dom.document,
            layerRuntime: { mount: () => host },
            getPresetRecord: async () => record,
            createContentPresetDisplayRuntime: createRuntime,
            hostAppearance: appearance,
            waitForDuration: async () => true,
        });
        await popup.play({
            customDisplay: { modelId: 'content-preset-display:preset:custom', presetId: 'preset', displayId: 'custom', display, targetSheetKeys: ['sheet_a'] },
            snapshot: { sheet_a: { name: '表A', content: [['ID'], ['1']] } },
            targetSheetKeys: ['sheet_a'],
            modelSettings: { durationMs: 1, opacity: 0.5 },
            items: [{}],
        });
        assert.equal(mounted.length, 1);
        assert.equal(mounted[0].theme, appearance.theme);
        assert.equal(mounted[0].font, appearance.font);
        assert.equal(mounted[0].root.style.getPropertyValue('pointer-events'), 'none', '浮窗必须强制点击穿透');
        assert.deepEqual(mounted[0].initialState.tables.map((t) => t.sheetKey), ['sheet_a']);
        popup.clear();
        assert.equal(disposed.length, 1);

        const inlineDisplay = {
            ...display,
            id: 'inline',
            kind: 'inline',
            imageGeneration: {
                canvases: [{ tableName: '表A', stableIdentityFields: ['ID'], canvas: '封面', promptFields: ['ID'] }],
            },
            interactions: ['expand', 'tabs', 'append-input', 'image-generate'],
        };
        let imageActionOptions = null;
        const inline = createContentPresetOverlayRenderer({
            modelId: 'content-preset-display:preset:inline',
            documentRef: dom.document,
            getInlineTarget: () => ({ element: inlineTarget, messageId: 5 }),
            getInlineEpoch: () => 0,
            getPresetRecord: async () => ({ ...record, displays: [inlineDisplay] }),
            createContentPresetDisplayRuntime: createRuntime,
            hostAppearance: appearance,
            createInlineInteractions: () => ({ expand() {}, tab() {}, appendToComposer() {} }),
            contentPresetImageGenerationHost: {
                createInlineDisplayActions(options) {
                    imageActionOptions = options;
                    return { generateImage() {}, readImage() {}, getImageGenerationState() {}, subscribeImageGeneration() {} };
                },
            },
        });
        await inline.play({
            inlineEpoch: 0,
            customDisplay: { modelId: 'content-preset-display:preset:inline', presetId: 'preset', displayId: 'inline', display: inlineDisplay, targetSheetKeys: ['sheet_a'] },
            snapshot: { sheet_a: { name: '表A', content: [['ID'], ['1']] } },
            targetSheetKeys: ['sheet_a'],
            modelSettings: {},
            items: [{}],
        });
        const inlineOptions = mounted.at(-1);
        assert.equal(inlineOptions.root.parentNode, host);
        assert.equal(typeof inlineOptions.inlineInteractions.expand, 'function');
        assert.equal(typeof inlineOptions.inlineInteractions.generateImage, 'function');
        assert.equal(typeof inlineOptions.inlineInteractions.readImage, 'function');
        assert.equal(typeof inlineOptions.inlineInteractions.getImageGenerationState, 'function');
        assert.equal(typeof inlineOptions.inlineInteractions.subscribeImageGeneration, 'function');
        assert.deepEqual(
            { presetId: imageActionOptions.presetId, displayId: imageActionOptions.displayId, modelId: imageActionOptions.modelId },
            { presetId: 'preset', displayId: 'inline', modelId: 'content-preset-display:preset:inline' },
        );
        assert.equal(inlineOptions.root.style.getPropertyValue('pointer-events'), '');
        inline.dispose();

        function raceFixture(kind = 'inline', loadGate = null, mountGate = null) {
            const parent = dom.document.createElement('div');
            const target = dom.document.createElement('div');
            parent.appendChild(target);
            const shown = [];
            let cleanups = 0;
            let epoch = 0;
            const d = { ...inlineDisplay, kind };
            const r = createContentPresetOverlayRenderer({
                modelId: 'race',
                documentRef: dom.document,
                getInlineEpoch: () => epoch,
                getInlineTarget: () => ({ element: target }),
                layerRuntime: { mount: () => parent },
                hostAppearance: appearance,
                getPresetRecord: async () => {
                    if (loadGate) await loadGate.promise;
                    return { displays: [d] };
                },
                contentPresetImageGenerationHost: {},
                createInlineInteractions: () => ({}),
                createContentPresetDisplayRuntime: (options) => {
                    shown.push(options.root);
                    return {
                        async mount() { if (mountGate) await mountGate.promise; },
                        dispose() { cleanups += 1; },
                    };
                },
            });
            const batch = { inlineEpoch: 0, customDisplay: { modelId: 'race', presetId: 'p', displayId: d.id, display: d }, targetSheetKeys: [], items: [] };
            return { r, batch, parent, shown, invalidate() { epoch += 1; r.invalidateInline(); }, get cleanups() { return cleanups; } };
        }

        {
            const f = raceFixture();
            await f.r.play(f.batch);
            f.invalidate();
            assert.equal(f.parent.children.length, 1);
            assert.equal(f.cleanups, 1);
            f.r.dispose();
            assert.equal(f.cleanups, 1);
        }
        for (const kind of ['popup', 'barrage']) {
            const f = raceFixture(kind);
            await f.r.play(f.batch);
            f.invalidate();
            assert.equal(f.parent.children.length, 2, '正文失效不得误清浮窗或弹幕');
            f.r.dispose();
        }
        {
            const gate = createDeferred();
            const f = raceFixture('inline', gate);
            const pending = f.r.play(f.batch);
            f.invalidate();
            gate.resolve();
            assert.equal((await pending).status, 'stale');
            assert.equal(f.shown.length, 0);
            f.r.dispose();
        }
        for (const rejected of [false, true]) {
            const gate = createDeferred();
            const f = raceFixture('inline', null, gate);
            const pending = f.r.play(f.batch);
            await immediateTurn();
            f.invalidate();
            assert.equal(f.cleanups, 1);
            assert.equal(f.parent.children.length, 1);
            if (rejected) gate.reject(new Error('cancelled mount'));
            else gate.resolve();
            assert.equal((await pending).status, 'stale');
            assert.equal(f.parent.children.length, 1);
            f.r.dispose();
        }
        {
            const gate = createDeferred();
            const f = raceFixture('inline', null, gate);
            const first = f.r.play(f.batch);
            await immediateTurn();
            const second = f.r.play(f.batch);
            await immediateTurn();
            gate.resolve();
            assert.equal((await first).status, 'stale');
            assert.equal((await second).status, 'completed');
            assert.equal(f.parent.children.length, 2);
            f.r.dispose();
        }
    } finally {
        dom.restore();
    }
}

async function testPageRendererBehavior() {
    const dom = installPatchedDom();
    try {
        const {
            __test__createTryRenderContentPreset: factory,
            clearScopedPageStyleCache,
        } = await importModule('modules/content-presets/renderer.js');

        function createFixture(overrides = {}) {
            const state = { routeRenderToken: 7, currentRoute: 'table:sheet-a' };
            const rawData = { 'sheet-a': { name: '测试表', orderNo: 1, content: [['字段'], ['值']] } };
            const rootState = {
                root: null,
                rawData,
                fallbackCalls: 0,
                commitCalls: 0,
                importCalls: 0,
                mountCalls: 0,
                assetDisposeCalls: 0,
                presetAssetsDisposeCalls: 0,
                presetAssetsCreateArgs: [],
                presetAssets: null,
                contextOptions: null,
                moduleDisposeCalls: 0,
                contextDisposeCalls: 0,
                releaseCalls: 0,
                publishCalls: [],
                scrollWrites: [],
                scrollRestoreCalls: [],
                scrollCancelCalls: 0,
                appearanceBridgeArgs: null,
                appearanceBridgeDisposeCalls: 0,
                imageActionsArgs: null,
                updateCallback: null,
                activityCallback: null,
                activitySubscribeCalls: 0,
                activityUnsubscribeCalls: 0,
                getTableDataCalls: 0,
                instanceOptions: null,
                instance: null,
            };
            const record = {
                id: 'preset-a',
                files: { 'page.html': { content: '<main>ok</main>' }, 'page.js': { content: 'export function mount() {}' } },
                items: [{
                    id: 'item-a',
                    activatable: true,
                    target: { tableName: '测试表', fields: ['字段'] },
                    entry: { html: 'page.html', mount: 'page.js' },
                    integrations: { theme: true, font: true },
                    imageGeneration: {
                        canvases: [{ tableName: '测试表', stableIdentityFields: ['字段'], canvas: '封面', promptFields: ['字段'] }],
                    },
                }],
            };
            const deps = {
                isContentPresetFullPageRuntimeEnabled: () => true,
                getContentPresetIndexSnapshot: () => ({ status: 'ready', activeByTable: new Map([['sheet-a', { presetId: 'preset-a', itemId: 'item-a' }]]) }),
                getPhoneCoreState: () => state,
                getTableData: () => { rootState.getTableDataCalls += 1; return rawData; },
                getPresetRecord: async () => record,
                acquireCurrentViewingSheet: () => ({}),
                releaseCurrentViewingSheet: () => { rootState.releaseCalls += 1; },
                createContentPresetInstance: (options) => {
                    rootState.instanceOptions = options;
                    let disposer = null;
                    let disposerCalled = false;
                    let disposed = false;
                    const callDisposer = (value) => {
                        if (disposerCalled || typeof value !== 'function') return;
                        disposerCalled = true;
                        value();
                    };
                    const instance = {
                        signal: {},
                        isCurrent: () => !disposed,
                        transition: () => true,
                        setAuthorDisposer: (value) => {
                            if (disposed) { callDisposer(value); return; }
                            if (typeof value === 'function') disposer = value;
                        },
                        dispose: () => {
                            if (disposed) return;
                            disposed = true;
                            options.onStopUpdates?.();
                            options.onCaptureScroll?.();
                            callDisposer(disposer);
                            options.onHostCleanup?.();
                        },
                    };
                    rootState.instance = instance;
                    return instance;
                },
                registerRoutePageCleanup: () => () => {},
                createAssetRuntime: () => ({ rewriteHtml: (v) => v, rewriteCss: (v) => v, resolveAsset: () => '', dispose: () => { rootState.assetDisposeCalls += 1; } }),
                createPresetAssetsRuntime: (presetId) => {
                    rootState.presetAssetsCreateArgs.push(presetId);
                    rootState.presetAssets = { dispose: () => { rootState.presetAssetsDisposeCalls += 1; } };
                    return rootState.presetAssets;
                },
                createContentPresetActions: () => ({}),
                contentPresetHostAppearance: { theme: { id: 'theme' }, font: { id: 'font' } },
                createContentPresetAppearanceBridge: (root, item, appearance) => {
                    rootState.appearanceBridgeArgs = { root, item, appearance };
                    return () => { rootState.appearanceBridgeDisposeCalls += 1; };
                },
                contentPresetImageGenerationHost: {
                    createPageActions(options) {
                        rootState.imageActionsArgs = options;
                        return { generateImage() {}, readImage() {}, getImageGenerationState() {}, subscribeImageGeneration() {} };
                    },
                },
                createContentPresetRuntimeContextController: (options) => {
                    rootState.contextOptions = options;
                    return { context: {}, publish: (stateValue) => { rootState.publishCalls.push(stateValue); }, dispose: () => { rootState.contextDisposeCalls += 1; } };
                },
                importContentPresetModule: async () => { rootState.importCalls += 1; return { mount: () => {}, disposeModuleUrl: () => { rootState.moduleDisposeCalls += 1; } }; },
                invokeContentPresetMount: async ({ mount }) => { rootState.mountCalls += 1; return mount(); },
                matchesPresetItem: () => true,
                resolveStableChatId: () => 'chat-a',
                subscribePhoneActivity: (callback) => {
                    rootState.activitySubscribeCalls += 1;
                    rootState.activityCallback = callback;
                    return () => {
                        rootState.activityUnsubscribeCalls += 1;
                        if (rootState.activityCallback === callback) rootState.activityCallback = null;
                    };
                },
                subscribeTableUpdate: (callback) => { rootState.updateCallback = callback; return () => {}; },
                contentPresetScrollRegistry: {
                    write: (...args) => rootState.scrollWrites.push(args),
                    restore: (...args) => { rootState.scrollRestoreCalls.push(args); return () => { rootState.scrollCancelCalls += 1; }; },
                },
                ...(typeof overrides === 'function' ? overrides(rootState) : overrides),
            };
            return { deps, rootState };
        }

        async function renderCase(overrides = {}, options = {}) {
            const { deps, rootState } = createFixture(overrides);
            const render = factory(deps);
            const page = dom.document.createElement('page');
            const result = await render(page, { sheetKey: 'sheet-a', route: 'table:sheet-a' }, {
                ...options,
                renderToken: 7,
                onCommitted() { rootState.commitCalls += 1; options.onCommitted?.(); },
                originalRenderer() { rootState.fallbackCalls += 1; },
            });
            rootState.root = page.children[0] || page.lastReplacedChildren?.[0] || null;
            return { result, rootState };
        }

        let enumerations = 0;
        const initialTableData = new Proxy({ 'sheet-a': { name: '测试表', content: [['字段'], ['值']] } }, {
            ownKeys(target) { enumerations += 1; return Reflect.ownKeys(target); },
        });
        const initialNavigationContext = { catalog: [{ sheetKey: 'sheet-a' }, { sheetKey: 'sheet-b' }] };
        const routed = await renderCase({}, { initialTableData, initialNavigationContext });
        assert.equal(enumerations, 0, '首屏已有目录时不再枚举整库');
        assert.equal(routed.rootState.contextOptions.initialState.canNext, true);
        routed.rootState.updateCallback();
        assert.equal(routed.rootState.publishCalls[0].canNext, false, '刷新时不沿用首屏目录');
        routed.rootState.instance.dispose();

        for (const [name, overrides, options] of [
            ['onCommitted 异常', {}, { onCommitted: () => { throw new Error('observer'); } }],
            ['订阅注册异常', { subscribeTableUpdate: () => { throw new Error('subscribe'); } }, {}],
            ['滚动恢复异常', { contentPresetScrollRegistry: { write: () => {}, restore: () => { throw new Error('restore'); } } }, {}],
        ]) {
            const { result, rootState } = await renderCase(overrides, options);
            assert.equal(result, true, `${name} 后 committed renderer 必须保持成功`);
            assert.equal(rootState.commitCalls, 1);
            assert.equal(rootState.fallbackCalls, 0);
            assert.equal(rootState.root?._removed, false);
        }

        for (const [name, overrides] of [
            ['import reject', { importContentPresetModule: async () => { throw new Error('import'); } }],
            ['mount throw', { invokeContentPresetMount: async () => { throw new Error('mount'); } }],
            ['mount reject', { invokeContentPresetMount: () => Promise.reject(new Error('mount reject')) }],
            ['mount timeout', { invokeContentPresetMount: async () => { throw new Error('玉子美化模块接入超时'); } }],
        ]) {
            const { result, rootState } = await renderCase(overrides);
            assert.equal(result, true, `${name} 后必须精确回退`);
            assert.equal(rootState.fallbackCalls, 1);
            assert.equal(rootState.commitCalls, 0);
            assert.equal(rootState.root?._removed, true);
        }

        const failedMount = await renderCase({ invokeContentPresetMount: async () => { throw new Error('mount cleanup'); } });
        assert.equal(failedMount.rootState.assetDisposeCalls, 1);
        assert.equal(failedMount.rootState.presetAssetsDisposeCalls, 1);
        assert.equal(failedMount.rootState.moduleDisposeCalls, 1);
        assert.equal(failedMount.rootState.releaseCalls, 1);
        assert.equal(failedMount.rootState.contextDisposeCalls >= 1, true);

        const committed = await renderCase();
        const committedRoot = committed.rootState.root;
        assert.equal(committed.rootState.importCalls, 1);
        assert.equal(committed.rootState.mountCalls, 1);
        assert.deepEqual(committed.rootState.presetAssetsCreateArgs, ['preset-a']);
        assert.strictEqual(committed.rootState.contextOptions.presetAssets, committed.rootState.presetAssets);
        assert.equal(committed.rootState.scrollRestoreCalls.length, 1);
        assert.strictEqual(committed.rootState.appearanceBridgeArgs.root, committedRoot);
        assert.deepEqual(committed.rootState.appearanceBridgeArgs.item.integrations, { theme: true, font: true });
        assert.deepEqual(committed.rootState.appearanceBridgeArgs.appearance, { theme: { id: 'theme' }, font: { id: 'font' } });
        assert.deepEqual(
            {
                presetId: committed.rootState.imageActionsArgs.presetId,
                itemId: committed.rootState.imageActionsArgs.itemId,
                sheetKey: committed.rootState.imageActionsArgs.sheetKey,
            },
            { presetId: 'preset-a', itemId: 'item-a', sheetKey: 'sheet-a' },
        );
        for (const key of ['generateImage', 'readImage', 'getImageGenerationState', 'subscribeImageGeneration']) {
            assert.equal(typeof committed.rootState.contextOptions.actions[key], 'function');
        }
        committed.rootState.updateCallback();
        assert.equal(committed.rootState.publishCalls.length, 0, '表数据未变化时必须跳过 publish');
        committed.rootState.rawData['sheet-a'].content[1][0] = '新值';
        committed.rootState.updateCallback();
        assert.strictEqual(committed.rootState.root, committedRoot);
        assert.equal(committed.rootState.importCalls, 1);
        assert.equal(committed.rootState.mountCalls, 1);
        assert.equal(committed.rootState.publishCalls.length, 1);
        assert.equal(committed.rootState.publishCalls[0].version, 1);
        assert.equal(committed.rootState.publishCalls[0].rows[0][0], '新值');
        committed.rootState.updateCallback();
        assert.equal(committed.rootState.publishCalls.length, 1, '再次收到未变化更新时不得重复 publish');
        committedRoot.scrollTop = 240;
        committed.rootState.instance.dispose();
        assert.equal(committed.rootState.scrollWrites.length, 1);
        assert.equal(committed.rootState.scrollWrites[0][1], 240);
        assert.equal(committed.rootState.scrollCancelCalls, 1);
        assert.equal(committed.rootState.appearanceBridgeDisposeCalls, 1);
        assert.equal(committed.rootState.assetDisposeCalls, 1);
        assert.equal(committed.rootState.presetAssetsDisposeCalls, 1);
        assert.equal(committed.rootState.moduleDisposeCalls, 1);
        assert.equal(committed.rootState.releaseCalls, 1);
        assert.equal(committed.rootState.activityUnsubscribeCalls, 1);
        assert.equal(committedRoot._removed, true);

        // Phone-hidden suspension disables styles, defers updates, and flushes once on resume
        {
            const makeStyledRecord = (cssText) => ({
                id: 'preset-styled',
                files: {
                    'page.html': { content: '<main>styled</main>' },
                    'page.css': { content: cssText },
                    'page.js': { content: 'export function mount() {}' },
                },
                items: [{
                    id: 'item-a',
                    activatable: true,
                    target: { tableName: '测试表', fields: ['字段'] },
                    entry: { html: 'page.html', css: 'page.css', mount: 'page.js' },
                }],
            });
            let authorStyle = null;
            let preDisabledStyle = null;
            const suspendedCase = await renderCase((rootState) => ({
                getPresetRecord: async () => makeStyledRecord('.card { color: red; }'),
                invokeContentPresetMount: async () => {
                    rootState.mountCalls += 1;
                    authorStyle = dom.document.createElement('style');
                    authorStyle.textContent = '.author { opacity: 1; }';
                    authorStyle.sheet = { disabled: false };
                    preDisabledStyle = dom.document.createElement('style');
                    preDisabledStyle.textContent = '.off { display: none; }';
                    preDisabledStyle.disabled = true;
                    preDisabledStyle.sheet = { disabled: true };
                    rootState.contextOptions.root.append(authorStyle, preDisabledStyle);
                },
            }));
            const hostStyle = suspendedCase.rootState.root.querySelectorAll('style')[0];
            hostStyle.sheet = { disabled: false };
            assert.equal(suspendedCase.rootState.activitySubscribeCalls, 1);
            assert.equal(hostStyle.disabled, false);
            assert.equal(authorStyle.disabled, false);

            suspendedCase.rootState.activityCallback(false);
            assert.equal(hostStyle.disabled, true);
            assert.equal(hostStyle.sheet.disabled, true);
            assert.equal(authorStyle.disabled, true);
            assert.equal(authorStyle.sheet.disabled, true);
            assert.equal(suspendedCase.rootState.root.dataset.yuziPresetSuspended, 'true');

            const readsBeforeHiddenUpdates = suspendedCase.rootState.getTableDataCalls;
            suspendedCase.rootState.rawData['sheet-a'].content[1][0] = '隐藏变更1';
            suspendedCase.rootState.updateCallback();
            suspendedCase.rootState.rawData['sheet-a'].content[1][0] = '隐藏变更2';
            suspendedCase.rootState.updateCallback();
            assert.equal(suspendedCase.rootState.getTableDataCalls, readsBeforeHiddenUpdates, '隐藏期间不得读取表数据');
            assert.equal(suspendedCase.rootState.publishCalls.length, 0, '隐藏期间不得 publish');

            suspendedCase.rootState.activityCallback(true);
            assert.equal(hostStyle.disabled, false);
            assert.equal(hostStyle.sheet.disabled, false);
            assert.equal(authorStyle.disabled, false);
            assert.equal(authorStyle.sheet.disabled, false);
            assert.equal(preDisabledStyle.disabled, true, '作者原本禁用的 style 恢复后仍需保持禁用');
            assert.equal(preDisabledStyle.sheet.disabled, true);
            assert.equal(suspendedCase.rootState.root.dataset.yuziPresetSuspended, undefined);
            assert.equal(suspendedCase.rootState.publishCalls.length, 1, '恢复可见后应合并刷新一次');
            assert.equal(suspendedCase.rootState.publishCalls[0].rows[0][0], '隐藏变更2');

            suspendedCase.rootState.activityCallback(false);
            suspendedCase.rootState.activityCallback(true);
            assert.equal(suspendedCase.rootState.publishCalls.length, 1, '隐藏期间无更新时恢复不得触发 publish');
            suspendedCase.rootState.instance.dispose();

            // Closing phone while async mount is still in flight suspends styles immediately on commit
            const mountGate = createDeferred();
            const pendingMountFixture = createFixture({
                getPresetRecord: async () => makeStyledRecord('.pending { color: green; }'),
                invokeContentPresetMount: async () => { await mountGate.promise; },
            });
            const pendingPage = dom.document.createElement('page');
            const pendingRender = factory(pendingMountFixture.deps)(
                pendingPage,
                { sheetKey: 'sheet-a', route: 'table:sheet-a' },
                { renderToken: 7 },
            );
            await immediateTurn();
            await immediateTurn();
            pendingMountFixture.rootState.activityCallback(false);
            mountGate.resolve();
            await pendingRender;
            const pendingRoot = pendingPage.children[0];
            assert.equal(pendingRoot.dataset.yuziPresetSuspended, 'true');
            assert.equal(pendingRoot.querySelectorAll('style')[0].disabled, true);
            pendingMountFixture.rootState.instance.dispose();

            // Bottom-surface presets must not subscribe to phone activity
            const bottomCase = await renderCase({}, {
                surface: 'bottom',
                binding: { presetId: 'preset-a', itemId: 'item-a' },
                isCurrent: () => true,
            });
            assert.equal(bottomCase.rootState.activitySubscribeCalls, 0, '底部面板不得订阅手机显隐状态');
            bottomCase.rootState.instance.dispose();
        }

        // scopePageStyle caches successful @scope CSSOM results and skips head append on repeat mounts
        {
            clearScopedPageStyleCache();
            let headAppends = 0;
            let simulateScopeCssom = true;
            const origHeadAppend = dom.document.head.append.bind(dom.document.head);
            dom.document.head.append = (...nodes) => {
                headAppends += 1;
                for (const node of nodes) {
                    if (simulateScopeCssom && String(node?.tagName || '').toLowerCase() === 'style') {
                        const match = String(node.textContent || '').match(/^@scope \(([^)]+)\) \{([\s\S]*)\}$/);
                        if (match) {
                            const [, scopeExpr, innerCss] = match;
                            const ruleMatch = innerCss.trim().match(/^([^{]+)\{([\s\S]*)\}$/);
                            const innerRule = { selectorText: ruleMatch ? ruleMatch[1].trim() : ':root .box', body: ruleMatch ? ruleMatch[2].trim() : 'color: red;' };
                            node.sheet = {
                                cssRules: [{
                                    cssRules: [innerRule],
                                    get cssText() { return `@scope (${scopeExpr}) { ${innerRule.selectorText} { ${innerRule.body} } }`; },
                                }],
                            };
                        }
                    }
                }
                return origHeadAppend(...nodes);
            };
            try {
                const cssRecord = (css) => ({
                    id: 'preset-cache',
                    files: {
                        'page.html': { content: '<div class="box"></div>' },
                        'page.css': { content: css },
                        'page.js': { content: 'export function mount() {}' },
                    },
                    items: [{
                        id: 'item-a',
                        activatable: true,
                        target: { tableName: '测试表', fields: ['字段'] },
                        entry: { html: 'page.html', css: 'page.css', mount: 'page.js' },
                    }],
                });
                const cssA = ':root .box { color: red; }';
                const cssB = ':host .alt { color: blue; }';

                const first = await renderCase({ getPresetRecord: async () => cssRecord(cssA) });
                assert.equal(headAppends, 1);
                const firstScope = first.rootState.root.getAttribute('data-yuzi-preset-scope');
                const firstCss = first.rootState.root.querySelectorAll('style')[0].textContent;
                assert.match(firstCss, /^@scope \(\[data-yuzi-preset-scope="yuzi-preset-\d+"\]\) \{ :scope \.box \{ color: red; \} \}$/);

                const second = await renderCase({ getPresetRecord: async () => cssRecord(cssA) }, {
                    surface: 'bottom',
                    binding: { presetId: 'preset-cache', itemId: 'item-a' },
                    isCurrent: () => true,
                });
                assert.equal(headAppends, 1, '相同 CSS 二次挂载必须命中缓存，跳过 document.head.append 与 CSSOM 解析');
                assert.equal(second.rootState.root.getAttribute('data-yuzi-preset-scope'), firstScope);
                assert.equal(second.rootState.root.querySelectorAll('style')[0].textContent, firstCss);

                const third = await renderCase({ getPresetRecord: async () => cssRecord(cssB) });
                assert.equal(headAppends, 2);
                assert.notEqual(third.rootState.root.getAttribute('data-yuzi-preset-scope'), firstScope);

                clearScopedPageStyleCache();
                const fourth = await renderCase({ getPresetRecord: async () => cssRecord(cssA) });
                assert.equal(headAppends, 3, '清空缓存后应重新执行 CSSOM 作用域解析');

                simulateScopeCssom = false;
                const fallbackCss = '.no-scope { color: gray; }';
                const noScope1 = await renderCase({ getPresetRecord: async () => cssRecord(fallbackCss) });
                const noScope2 = await renderCase({ getPresetRecord: async () => cssRecord(fallbackCss) });
                assert.equal(headAppends, 5, '不支持 @scope CSSOM 时不得写入缓存');
                assert.equal(noScope1.rootState.root.querySelectorAll('style')[0].textContent, fallbackCss);
                assert.equal(noScope2.rootState.root.querySelectorAll('style')[0].textContent, fallbackCss);

                for (const c of [first, second, third, fourth, noScope1, noScope2]) c.rootState.instance.dispose();
            } finally {
                dom.document.head.append = origHeadAppend;
                clearScopedPageStyleCache();
            }
        }
    } finally {
        dom.restore();
    }
}

async function testInlineInteractions() {
    const { createContentPresetInlineInteractions } = await importFresh('modules/content-presets/inline-interactions.js');
    assert.equal(typeof createContentPresetInlineInteractions, 'function');

    const createComposer = (value = '') => ({
        value,
        focused: 0,
        selectionStart: 0,
        selectionEnd: 0,
        events: [],
        sent: 0,
        focus() { this.focused += 1; },
        send() { this.sent += 1; },
        dispatchEvent(event) { this.events.push(event.type); return true; },
    });
    const createDoc = (composer) => ({
        querySelector(selector) {
            assert.equal(selector, '#send_textarea');
            return composer;
        },
    });
    const createEvent = (type, init) => ({ type, ...init });

    const states = [];
    const local = createContentPresetInlineInteractions({
        document: createDoc(createComposer()),
        createEvent,
        initialState: { expanded: false, activeTab: 'overview' },
        onStateChange: (state) => states.push(state),
    });
    assert.deepEqual(local.getState(), { expanded: false, activeTab: 'overview' });
    assert.deepEqual(local.expand(), { expanded: true, activeTab: 'overview' });
    assert.deepEqual(local.tab('details'), { expanded: true, activeTab: 'details' });
    assert.deepEqual(states, [
        { expanded: true, activeTab: 'overview' },
        { expanded: true, activeTab: 'details' },
    ]);

    const composer = createComposer('已有草稿');
    const append = createContentPresetInlineInteractions({ document: createDoc(composer), createEvent });
    assert.deepEqual(append.appendToComposer('，追加内容'), { ok: true, value: '已有草稿，追加内容' });
    assert.equal(composer.value, '已有草稿，追加内容');
    assert.equal(composer.selectionStart, composer.value.length);
    assert.equal(composer.selectionEnd, composer.value.length);
    assert.equal(composer.focused, 1);
    assert.deepEqual(composer.events, ['input', 'change']);
    assert.equal(composer.sent, 0);

    const missing = createContentPresetInlineInteractions({ document: { querySelector: () => null }, createEvent });
    assert.deepEqual(missing.appendToComposer('不会发送'), { ok: false, reason: 'composer-not-found' });
}

async function testMessageAndRouteIntegration() {
    const [
        { buildContentPresetCatalog },
        { __test__createContentPresetWorkshopService },
        { resolveTableNavigationTarget },
        { __test__loadRouteRenderer },
    ] = await Promise.all([
        importModule('modules/content-presets/catalog.js'),
        importModule('modules/content-presets/workshop-service.js'),
        importModule('modules/table-navigation/catalog.js'),
        importModule('modules/phone-core/route-renderer.js'),
    ]);

    const rawData = {
        sheet_contacts: { name: '联系人表', orderNo: 1, content: [['姓名', '关系'], ['Alice', '朋友']] },
    };
    const preset = {
        id: 'contacts-preset', name: '联系人美化', version: '1.0.0', author: 'test', issues: [], importedAt: 1,
        files: { 'contacts.html': { content: '<main></main>' }, 'contacts.js': { content: 'export function mount() {}' } },
        items: [{
            id: 'contacts-item', activatable: true,
            target: { tableName: '联系人表', fields: ['姓名', '关系'] },
            entry: { html: 'contacts.html', mount: 'contacts.js' },
        }],
    };
    const catalog = buildContentPresetCatalog(rawData, [preset], new Map());
    const contactsTable = catalog.find((entry) => entry.sheetKey === 'sheet_contacts');
    assert.equal(contactsTable.presentation, 'generic');
    assert.equal(contactsTable.specialType, undefined);
    assert.deepEqual(contactsTable.candidates.map((item) => [item.presetId, item.itemId]), [['contacts-preset', 'contacts-item']]);

    let index = { status: 'ready', error: null, revision: 0, metadata: new Map(), activeByTable: new Map() };
    const bindingCalls = [];
    const service = __test__createContentPresetWorkshopService({
        isContentPresetFullPageRuntimeEnabled: () => true,
        listPresetRecords: async () => [preset],
        getContentPresetIndexSnapshot: () => index,
        subscribeContentPresetIndex: () => () => {},
        setActiveBinding: async (sheetKey, presetId, itemId) => {
            const binding = { sheetKey, presetId, itemId };
            bindingCalls.push(binding);
            return binding;
        },
        enqueueContentPresetMutation: async (operation, buildPatch) => {
            const result = await operation();
            const patch = buildPatch(result, index);
            index = { ...index, ...patch.indexPatch, revision: index.revision + 1 };
            return result;
        },
        invalidateContentPresetInstances: () => {},
        convergeCurrentContentPresetRoute: async () => {},
    }, { getTableData: () => rawData });

    const view = await service.getViewModel();
    assert.equal(view.tables[0].candidates.length, 1);
    await service.setActive('sheet_contacts', 'contacts-preset', 'contacts-item');
    assert.deepEqual(bindingCalls, [{ sheetKey: 'sheet_contacts', presetId: 'contacts-preset', itemId: 'contacts-item' }]);
    assert.deepEqual(index.activeByTable.get('sheet_contacts'), bindingCalls[0]);
    await assert.rejects(() => service.setActive('sheet_contacts', 'contacts-preset', 'missing'), /不可绑定/);

    const presetCalls = [];
    const originalCalls = [];
    const routeDeps = {
        getTableData: () => rawData,
        resolveTableNavigationTarget,
        renderTableViewer: (...args) => originalCalls.push(args),
    };
    const committedRoute = await __test__loadRouteRenderer('table:sheet_contacts', 101, {
        ...routeDeps,
        tryRenderContentPreset: async (_page, target) => { presetCalls.push(target); return true; },
    });
    assert.equal(committedRoute.routeType, 'table-generic-auto');
    await committedRoute.render({ page: 'contacts-committed' });
    assert.equal(presetCalls.length, 1);
    assert.equal(presetCalls[0].catalogEntry.presentation, 'generic');
    assert.equal(originalCalls.length, 0);

    const fallbackRoute = await __test__loadRouteRenderer('table:sheet_contacts', 102, {
        ...routeDeps,
        tryRenderContentPreset: async () => false,
    });
    await fallbackRoute.render({ page: 'contacts-fallback' });
    const fallbackCall = originalCalls.pop();
    assert.deepEqual(fallbackCall.slice(0, 2), [{ page: 'contacts-fallback' }, 'sheet_contacts']);
    assert.equal(fallbackCall[2].forceGenericList, true);
    assert.equal(fallbackCall[2].navigationSheetKey, 'sheet_contacts');
    assert.equal(fallbackCall[2].initialTableData, rawData);
    assert.equal(fallbackCall[2].initialNavigationContext.catalog[0].sheetKey, 'sheet_contacts');

    let bypassPresetCalls = 0;
    const bypassCalls = [];
    const bypassRoute = await __test__loadRouteRenderer('table-generic:sheet_contacts', 103, {
        tryRenderContentPreset: async () => { bypassPresetCalls += 1; return true; },
        renderTableViewer: (...args) => bypassCalls.push(args),
    });
    await bypassRoute.render({ page: 'contacts-generic' });
    assert.equal(bypassPresetCalls, 0);
    assert.deepEqual(bypassCalls, [[{ page: 'contacts-generic' }, 'sheet_contacts', { forceGenericList: true }]]);
}

async function testFontFamilyBehavior() {
    const { extensionName } = await importModule('modules/settings/schema.js');
    const host = { extensionSettings: { [extensionName]: {} } };
    const dom = installFakeDom({ globals: { getContext: () => host } });
    try {
        const phone = dom.document.createElement('div');
        phone.id = 'yuzi-phone-standalone';
        dom.document.body.appendChild(phone);

        // Track style textContent writes cleanly on elements created in head
        const origCreateElement = dom.document.createElement.bind(dom.document);
        dom.document.createElement = (tagName) => {
            const el = origCreateElement(tagName);
            el.textContentWrites = 0;
            const desc = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'textContent');
            Object.defineProperty(el, 'textContent', {
                get() { return desc.get.call(this); },
                set(value) { this.textContentWrites += 1; desc.set.call(this, value); },
                configurable: true,
            });
            return el;
        };

        const [settings, fonts, { createContentPresetHostAppearance, createContentPresetAppearanceBridge }] = await Promise.all([
            importModule('modules/settings.js'),
            importModule('modules/settings-app/services/appearance-settings/font-library-service.js'),
            importModule('modules/content-presets/host-appearance.js'),
        ]);

        const local = { id: 'user.local', name: '本地测试字体', family: 'Local Test', format: 'woff2', mime: 'font/woff2', dataUrl: 'data:font/woff2;base64,AAAA', bytes: 3, hash: 'local', createdAt: 1 };
        const remote = { id: 'user.remote', name: '远程测试字体', family: 'Remote Test', sourceType: 'css-url', cssUrl: 'https://example.invalid/font.css', hash: 'remote', createdAt: 1 };
        const setLibrary = (library) => { settings.getPhoneSettings().appearanceFontLibrary = library; };
        const appearance = createContentPresetHostAppearance();
        const root = dom.document.createElement('div');
        const variable = '--yuzi-content-preset-font-family';
        const stop = createContentPresetAppearanceBridge(root, { integrations: { font: true } }, appearance);

        const cases = [
            ...fonts.getAppearanceBuiltinFonts().map((font) => ({ activeFontId: font.id, userFonts: [] })),
            { activeFontId: local.id, userFonts: [local, remote] },
            { activeFontId: remote.id, userFonts: [local, remote] },
            { activeFontId: 'missing', userFonts: [local] },
            { activeFontId: local.id, userFonts: [remote] },
            { activeFontId: 'broken', userFonts: [{ id: 'broken', dataUrl: 'invalid' }] },
        ];
        for (const library of cases) {
            setLibrary(library);
            const expected = fonts.getAppearanceFontLibraryViewModel().activeFont.cssFamily;
            assert.equal(fonts.getAppearanceFontFamily(), expected, library.activeFontId);
            assert.deepEqual(appearance.font.getState(), { family: expected });
            assert.equal(fonts.applyAppearanceFontLibrary(phone), true);
            assert.equal(phone.style.getPropertyValue('--yuzi-phone-font-family'), expected);
            dom.window.dispatchEvent(new FakeEvent(settings.PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'appearanceFontLibrary' } }));
            assert.equal(root.style.getPropertyValue(variable), expected, '真实解析、手机应用和内容预设必须一致');
        }

        setLibrary({ activeFontId: 'builtin.chill-round', userFonts: [] });
        fonts.applyAppearanceFontLibrary(phone);
        const style = dom.document.getElementById('yuzi-phone-font-library-style');
        const writes = style.textContentWrites;
        fonts.applyAppearanceFontLibrary(phone);
        assert.equal(style.textContentWrites, writes, '字体未变时不得重写寒蝉圆体的 font-face');
        setLibrary({ activeFontId: 'builtin.chill-round', userFonts: [local] });
        fonts.applyAppearanceFontLibrary(phone);
        assert.equal(style.textContentWrites, writes + 1, '当前字体 ID 不变、字体库变化时仍需更新样式');
        assert.match(style.textContent, /Local Test/);

        stop();
        setLibrary({ activeFontId: remote.id, userFonts: [remote] });
        dom.window.dispatchEvent(new FakeEvent(settings.PHONE_SETTINGS_UPDATED_EVENT));
        assert.equal(root.style.getPropertyValue(variable), '', '销毁后清理变量且停止更新');

        setLibrary({ activeFontId: local.id, userFonts: [local, remote] });
        const origStringify = JSON.stringify;
        let fontListCopies = 0;
        JSON.stringify = function (value, ...args) {
            if (Array.isArray(value) && value.some((item) => item?.id === local.id && item?.dataUrl)) fontListCopies += 1;
            return origStringify.call(this, value, ...args);
        };
        try {
            fonts.getAppearanceFontLibraryViewModel();
            assert.equal(fontListCopies, 1, '对照路径确实复制完整字体列表');
            fontListCopies = 0;
            appearance.font.getState();
            assert.equal(fontListCopies, 0, '生产字体读取路径不得再 JSON 深复制字体列表');
        } finally {
            JSON.stringify = origStringify;
        }
    } finally {
        dom.restore();
    }
}

runSuite('content-presets-display-and-render', [
    ['display contract and multi-canvas', testDisplayContractAndMultiCanvas],
    ['display directory', testDisplayDirectory],
    ['display runtime lifecycle', testDisplayRuntimeLifecycle],
    ['overlay renderer and inline races', testOverlayRendererAndInlineRaces],
    ['page renderer behavior', testPageRendererBehavior],
    ['inline interactions', testInlineInteractions],
    ['message and route integration', testMessageAndRouteIntegration],
    ['font family behavior', testFontFamilyBehavior],
]);
