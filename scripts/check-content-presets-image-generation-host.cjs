const {
    assert,
    importFresh,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const immediateTurn = () => new Promise((resolve) => setImmediate(resolve));

function createCanvas(tableName, name, stableIdentityFields = ['ID'], promptFields = ['标题']) {
    return { tableName, stableIdentityFields, canvas: name, promptFields };
}

function createSquareFixture() {
    const item = {
        id: 'square-page',
        target: { tableName: '广场表', fields: ['帖子ID', '标题', '图片描述'] },
        entry: { mount: 'page.mjs' },
        activatable: true,
        imageGeneration: {
            canvases: [createCanvas('广场表', '封面', ['帖子ID'], ['标题', '图片描述'])],
        },
    };
    const rawData = {
        sheet_square: {
            name: '广场表',
            content: [
                ['帖子ID', '标题', '图片描述'],
                ['post-1', '第一帖', '雨夜咖啡店'],
                ['post-2', '第二帖', '晴天的公园'],
            ],
        },
    };
    return { item, rawData };
}

async function testImageGenerationHostPageAndBottomScope() {
    const { createContentPresetImageGenerationHost } = await importFresh('modules/content-presets/image-generation-host.js');
    const { item, rawData } = createSquareFixture();

    let settings = { imageGeneration: { enabled: true, tableDisplayEnabledBySheetKey: {} } };
    let index = {
        pageByTable: new Map([['sheet_square', { presetId: 'preset-square', itemId: 'square-page' }]]),
        activeByTable: new Map([['sheet_square', { presetId: 'preset-square', itemId: 'square-page' }]]),
        popupByTable: new Map(),
    };
    const settingsListeners = new Set();
    const calls = [];
    const host = createContentPresetImageGenerationHost({
        getPhoneSettings: () => settings,
        getContentPresetIndexSnapshot: () => index,
        getRawData: () => rawData,
        getChatScope: () => 'chat-alpha',
        subscribeSettings(listener) {
            settingsListeners.add(listener);
            return () => settingsListeners.delete(listener);
        },
        listPresetRecords: async () => [{ id: 'preset-square', items: [item], displays: [] }],
        imageGenerationService: {
            async generate(input) {
                calls.push(input);
                return { ok: true, status: 'generated', imagePath: 'user/images/yuzi-phone-generated/post-1.png' };
            },
            async read() { return null; },
        },
    });

    const row = { 帖子ID: 'post-1', 标题: '第一帖', 图片描述: '雨夜咖啡店' };
    const actions = host.createPageActions({
        item,
        presetId: 'preset-square',
        itemId: 'square-page',
        sheetKey: 'sheet_square',
        isCurrent: () => true,
    });

    assert.equal((await actions.generateImage('封面', row)).ok, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(await actions.getImageGenerationState('封面'), {
        available: true,
        status: 'ready',
        canvasName: '封面',
        sheetKey: 'sheet_square',
    });

    const updates = [];
    const unsubscribe = actions.subscribeImageGeneration((detail) => updates.push(detail));
    for (const listener of settingsListeners) listener({ key: 'imageGeneration' });
    assert.deepEqual(updates, [{ key: 'imageGeneration' }]);
    unsubscribe();
    assert.equal(settingsListeners.size, 0);

    assert.deepEqual(await host.getTableDisplaySources({ rawData }), [{
        sheetKey: 'sheet_square',
        tableName: '广场表',
        usageCount: 1,
    }]);

    settings = { imageGeneration: { enabled: true, tableDisplayEnabledBySheetKey: { sheet_square: false } } };
    assert.deepEqual(await actions.getImageGenerationState('封面'), {
        available: false,
        ok: false,
        status: 'disabled',
        reason: 'table-disabled',
        canvasName: '封面',
    });
    assert.deepEqual(await actions.generateImage('封面', row), { ok: false, status: 'disabled', reason: 'table-disabled' });
    assert.equal(calls.length, 1);

    index = {
        pageByTable: new Map(),
        activeByTable: new Map(),
        popupByTable: new Map(),
        bottomByTable: new Map([['sheet_square', { presetId: 'preset-square', itemId: 'square-page' }]]),
    };
    settings = { imageGeneration: { enabled: true, tableDisplayEnabledBySheetKey: {} } };
    assert.deepEqual(await actions.generateImage('封面', row), { ok: false, status: 'stale', reason: 'source-inactive' });

    const bottomActions = host.createPageActions({
        item,
        presetId: 'preset-square',
        itemId: 'square-page',
        sheetKey: 'sheet_square',
        surface: 'bottom',
        isCurrent: () => true,
    });
    assert.deepEqual(await bottomActions.getImageGenerationState('封面'), {
        available: true,
        status: 'ready',
        canvasName: '封面',
        sheetKey: 'sheet_square',
    });
    assert.equal((await bottomActions.generateImage('封面', row)).ok, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(await host.getTableDisplaySources({ rawData }), [{
        sheetKey: 'sheet_square',
        tableName: '广场表',
        usageCount: 1,
    }]);

    index = {
        pageByTable: new Map(),
        activeByTable: new Map(),
        popupByTable: new Map(),
        bottomByTable: new Map([['sheet_square', { kind: 'builtin', sceneId: 'square' }]]),
    };
    assert.deepEqual(await bottomActions.generateImage('封面', row), { ok: false, status: 'stale', reason: 'source-inactive' });
}

async function testImageGenerationDirectory() {
    const { buildActiveContentPresetImageGenerationDirectory } = await importFresh('modules/content-presets/image-generation-directory.js');
    const makeItem = (id, tableName, fields, canvases = []) => ({
        id,
        activatable: true,
        target: { tableName, fields },
        entry: { mount: `pages/${id}.mjs` },
        ...(canvases.length ? { imageGeneration: { canvases } } : {}),
    });
    const makeDisplay = (id, kind, targets, canvases = []) => ({
        id,
        kind,
        activatable: true,
        targets,
        entry: { mount: `displays/${id}.mjs` },
        ...(canvases.length ? { imageGeneration: { canvases } } : {}),
    });
    const registrations = (dir, sheetKey) => dir.bySheetKey.get(sheetKey) || [];

    const rawData = {
        sheet_square: { name: '广场表', content: [['ID', '标题', '描述']] },
        sheet_tasks: { name: '任务表', content: [['ID', '标题', '状态']] },
        sheet_missing: { name: '缺字段表', content: [['ID']] },
    };
    const pageCanvas = createCanvas('广场表', '页面封面', ['ID'], ['标题']);
    const inlineCanvas = createCanvas('广场表', '正文封面', ['ID'], ['标题', '描述']);
    const taskCanvas = createCanvas('任务表', '任务配图', ['ID'], ['标题']);
    const records = [
        {
            id: 'page-preset',
            items: [
                makeItem('square-page', '广场表', ['ID', '标题', '描述'], [pageCanvas]),
                makeItem('missing-page', '缺字段表', ['ID', '标题'], [createCanvas('缺字段表', '不应出现')]),
                makeItem('ghost-page', '不存在表', ['ID'], [createCanvas('不存在表', '缺表不应出现')]),
            ],
            displays: [],
        },
        {
            id: 'display-preset',
            items: [],
            displays: [
                makeDisplay('square-inline', 'inline', [{ tableName: '广场表', fields: ['ID', '标题', '描述'] }], [inlineCanvas]),
                makeDisplay('joined-inline', 'inline', [
                    { tableName: '广场表', fields: ['ID', '标题', '描述'] },
                    { tableName: '任务表', fields: ['ID', '标题', '状态'] },
                ], [inlineCanvas, taskCanvas]),
                makeDisplay('blocked-popup', 'popup', [{ tableName: '广场表', fields: ['ID', '标题'] }], [createCanvas('广场表', '浮窗禁止')]),
                makeDisplay('blocked-barrage', 'barrage', [{ tableName: '广场表', fields: ['ID', '标题'] }], [createCanvas('广场表', '弹幕禁止')]),
            ],
        },
        {
            id: 'unapplied-display-preset',
            items: [],
            displays: [makeDisplay('not-applied', 'inline', [{ tableName: '广场表', fields: ['ID', '标题'] }], [createCanvas('广场表', '未应用')])],
        },
    ];

    const directory = buildActiveContentPresetImageGenerationDirectory(
        rawData,
        records,
        new Map([
            ['sheet_square', { sheetKey: 'sheet_square', presetId: 'page-preset', itemId: 'square-page' }],
            ['sheet_missing', { sheetKey: 'sheet_missing', presetId: 'page-preset', itemId: 'missing-page' }],
            ['sheet_ghost', { sheetKey: 'sheet_ghost', presetId: 'page-preset', itemId: 'ghost-page' }],
        ]),
        new Map([
            ['sheet_square', { sheetKey: 'sheet_square', presetId: 'display-preset' }],
            ['sheet_tasks', { sheetKey: 'sheet_tasks', presetId: 'display-preset' }],
        ]),
    );

    assert.equal(Object.isFrozen(directory), true);
    assert(directory.bySheetKey instanceof Map);
    assert.deepEqual(registrations(directory, 'sheet_square'), [
        { presetId: 'page-preset', itemId: 'square-page', canvas: pageCanvas },
        { presetId: 'display-preset', displayId: 'square-inline', canvas: inlineCanvas },
        { presetId: 'display-preset', displayId: 'joined-inline', canvas: inlineCanvas },
    ]);
    assert.deepEqual(registrations(directory, 'sheet_tasks'), [
        { presetId: 'display-preset', displayId: 'joined-inline', canvas: taskCanvas },
    ]);
    assert.equal(registrations(directory, 'sheet_missing').length, 0);
    assert.equal(directory.bySheetKey.has('sheet_ghost'), false);
    assert.equal(registrations(directory, 'sheet_square').some((e) => ['浮窗禁止', '弹幕禁止', '未应用'].includes(e.canvas.canvas)), false);
    assert.equal(registrations(directory, 'sheet_square').filter((e) => e.displayId === 'square-inline').length, 1);
    assert.equal(Object.isFrozen(registrations(directory, 'sheet_square')), true);
    assert.equal(Object.isFrozen(registrations(directory, 'sheet_square')[0]), true);
    assert.equal(Object.isFrozen(registrations(directory, 'sheet_square')[0].canvas), true);

    const incomplete = buildActiveContentPresetImageGenerationDirectory(
        rawData,
        records,
        new Map(),
        new Map([['sheet_square', { sheetKey: 'sheet_square', presetId: 'display-preset' }]]),
    );
    assert.equal(registrations(incomplete, 'sheet_square').some((e) => e.displayId === 'joined-inline'), false);
    assert.equal(registrations(incomplete, 'sheet_square').some((e) => e.displayId === 'square-inline'), true);

    const bottomOnly = buildActiveContentPresetImageGenerationDirectory(
        rawData,
        records,
        new Map(),
        new Map(),
        new Map([
            ['sheet_square', { sheetKey: 'sheet_square', presetId: 'page-preset', itemId: 'square-page' }],
            ['sheet_tasks', { sheetKey: 'sheet_tasks', kind: 'builtin', sceneId: 'square' }],
        ]),
    );
    assert.deepEqual(registrations(bottomOnly, 'sheet_square'), [
        { presetId: 'page-preset', itemId: 'square-page', canvas: pageCanvas },
    ]);
    assert.equal(registrations(bottomOnly, 'sheet_tasks').length, 0);

    const pageAndBottomSame = buildActiveContentPresetImageGenerationDirectory(
        rawData,
        records,
        new Map([['sheet_square', { sheetKey: 'sheet_square', presetId: 'page-preset', itemId: 'square-page' }]]),
        new Map(),
        new Map([['sheet_square', { sheetKey: 'sheet_square', presetId: 'page-preset', itemId: 'square-page' }]]),
    );
    assert.equal(registrations(pageAndBottomSame, 'sheet_square').length, 1);

    const revoked = buildActiveContentPresetImageGenerationDirectory(rawData, records, new Map(), new Map(), new Map());
    assert.equal(revoked.bySheetKey.size, 0);
}

async function testImageActionsStatesAndSubscriptions() {
    const { createContentPresetImageActions } = await importFresh('modules/content-presets/image-actions.js');
    const { item, rawData } = createSquareFixture();
    const row = { 帖子ID: 'post-1', 标题: '第一帖', 图片描述: '雨夜咖啡店' };

    const calls = { generate: [], read: [] };
    const settingsListeners = new Set();
    let enabled = true;
    let imageGenerationEnabled = true;
    let sourceActive = true;
    let current = true;

    const actions = createContentPresetImageActions({
        declaration: { imageGeneration: item.imageGeneration },
        source: { kind: 'page', presetId: 'square-preset', itemId: 'square-page', originSheetKey: 'sheet_square' },
        getRawData: () => rawData,
        getChatScope: () => 'chat-alpha',
        isSourceActive: async () => sourceActive,
        isCurrent: () => current,
        isImageGenerationEnabled: async () => imageGenerationEnabled,
        isTableEnabled: async ({ sheetKey }) => enabled && sheetKey === 'sheet_square',
        subscribeSettings(listener) {
            settingsListeners.add(listener);
            return () => settingsListeners.delete(listener);
        },
        imageGenerationService: {
            async generate(input) {
                calls.generate.push(input);
                return { ok: true, status: 'generated', imagePath: 'user/images/yuzi-phone-generated/post-1.png' };
            },
            async read(input) {
                calls.read.push(input);
                return { imagePath: 'user/images/yuzi-phone-generated/post-1.png' };
            },
        },
    });

    assert.deepEqual(await actions.getImageGenerationState('封面', row), {
        available: true,
        status: 'ready',
        canvasName: '封面',
        sheetKey: 'sheet_square',
        generating: false,
    });

    assert.deepEqual(await actions.generateImage('封面', { ...row, 不应传给宿主: 'secret' }), {
        ok: true,
        status: 'generated',
        imagePath: 'user/images/yuzi-phone-generated/post-1.png',
    });
    assert.equal(calls.generate.length, 1);
    assert.deepEqual(calls.generate[0].canvas, {
        id: '封面',
        tableName: 'sheet_square',
        stableIdentityFields: ['帖子ID'],
        promptFields: ['标题', '图片描述'],
    });
    assert.deepEqual(calls.generate[0].candidateRows, [
        { 帖子ID: 'post-1', 标题: '第一帖', 图片描述: '雨夜咖啡店' },
        { 帖子ID: 'post-2', 标题: '第二帖', 图片描述: '晴天的公园' },
    ]);
    assert.deepEqual(calls.generate[0].requestContext.source, {
        kind: 'page',
        presetId: 'square-preset',
        itemId: 'square-page',
        originSheetKey: 'sheet_square',
    });

    const image = await actions.readImage('封面', row);
    assert.equal(image.ok, true);
    assert.equal(image.status, 'ready');
    assert.equal(image.imagePath, 'user/images/yuzi-phone-generated/post-1.png');

    imageGenerationEnabled = false;
    assert.deepEqual(await actions.getImageGenerationState('封面', row), {
        available: false, ok: false, status: 'disabled', reason: 'image-generation-disabled', canvasName: '封面',
    });
    assert.deepEqual(await actions.generateImage('封面', row), { ok: false, status: 'disabled', reason: 'image-generation-disabled' });
    assert.equal(calls.generate.length, 1);

    imageGenerationEnabled = true;
    enabled = false;
    assert.deepEqual(await actions.getImageGenerationState('封面', row), {
        available: false, ok: false, status: 'disabled', reason: 'table-disabled', canvasName: '封面',
    });
    assert.deepEqual(await actions.generateImage('封面', row), { ok: false, status: 'disabled', reason: 'table-disabled' });
    assert.equal(calls.generate.length, 1);

    enabled = true;
    sourceActive = false;
    assert.deepEqual(await actions.getImageGenerationState('封面', row), {
        available: false, ok: false, status: 'stale', reason: 'source-inactive', canvasName: '封面',
    });
    assert.deepEqual(await actions.generateImage('封面', row), { ok: false, status: 'stale', reason: 'source-inactive' });

    sourceActive = true;
    current = false;
    assert.deepEqual(await actions.getImageGenerationState('封面', row), {
        available: false, ok: false, status: 'stale', reason: 'instance-inactive', canvasName: '封面',
    });
    assert.deepEqual(await actions.generateImage('封面', row), { ok: false, status: 'stale', reason: 'instance-inactive' });

    current = true;
    const updates = [];
    const unsubscribe = actions.subscribeImageGeneration((detail) => updates.push(detail));
    assert.equal(settingsListeners.size, 1);
    for (const listener of settingsListeners) listener({ key: 'imageGeneration' });
    assert.deepEqual(updates, [{ key: 'imageGeneration' }]);

    const unsubscribeBroken = actions.subscribeImageGeneration(() => { throw new Error('作者刷新按钮失败'); });
    assert.doesNotThrow(() => {
        for (const listener of settingsListeners) listener({ key: 'imageGeneration' });
    });
    assert.equal(updates.length, 2);
    unsubscribeBroken();

    current = false;
    for (const listener of settingsListeners) listener({ key: 'imageGeneration' });
    assert.equal(updates.length, 2);
    unsubscribe();
    assert.equal(settingsListeners.size, 0);
}

async function testImageChatScopeIsolationAndInvalidation() {
    const [
        { createContentPresetImageGenerationHost },
        { createStableImageOwnershipService, createStableImageOwnershipTarget },
        { createStableImageOwnershipRepository },
        { createTableDisplayImageGenerationService },
    ] = await Promise.all([
        importFresh('modules/content-presets/image-generation-host.js'),
        importFresh('modules/image-generation/stable-image-ownership.js'),
        importFresh('modules/image-generation/stable-image-ownership-repository.js'),
        importFresh('modules/image-generation/table-display-image-generation-service.js'),
    ]);

    const records = new Map();
    const store = {
        async read(key) { return structuredClone(records.get(key) || null); },
        async write(record) { records.set(record.key, structuredClone(record)); },
    };
    const full = '报告大王！不要沉迷奇怪游戏（测试）';
    const half = full.normalize('NFKC');
    let scope = full;
    let uploadCount = 0;
    let generationCount = 0;
    let afterUpload = () => {};
    const canvas = createCanvas('主角信息', 'protagonist-avatar', ['姓名'], ['外貌特征']);
    const item = { id: 'hero', imageGeneration: { canvases: [canvas] } };
    const row = { 姓名: '吴志远', 外貌特征: '短发' };
    const options = {
        getPhoneSettings: () => ({ imageGeneration: { enabled: true, promptTranslationEnabled: false } }),
        getContentPresetIndexSnapshot: () => ({ pageByTable: new Map([['sheet_hero', { presetId: 'preset', itemId: 'hero' }]]) }),
        getRawData: () => ({ sheet_hero: { name: '主角信息', content: [Object.keys(row), Object.values(row)] } }),
        getChatScope: () => scope,
        ownershipStore: store,
        imageFiles: {
            async save() {
                const filePath = `user/images/yuzi-phone-generated/test-upload-${++uploadCount}.png`;
                afterUpload();
                return { ok: true, path: filePath };
            },
        },
        imageGenerationRuntime: {
            async composeCharacterImagePrompt() { return { prompt: 'TEST ONLY' }; },
            async generateAndStore() { generationCount += 1; return { ok: true, path: 'user/images/yuzi-phone-generated/test-generation.png' }; },
        },
    };
    const open = () => createContentPresetImageGenerationHost(options).createPageActions({
        item, presetId: 'preset', itemId: 'hero', sheetKey: 'sheet_hero', isCurrent: () => true,
    });
    const image = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
    const paths = new Map();

    for (const name of [full, half]) {
        scope = name;
        assert.equal((await open().readImage(canvas.canvas, row)).status, 'empty');
        const result = await open().saveImage(canvas.canvas, row, image);
        assert.equal(result.status, 'saved', `同一聊天上传不应误判 stale：${JSON.stringify(result)}`);
        assert.equal(result.record.chatScope, name);
        paths.set(name, result.imagePath);
        assert.equal((await open().readImage(canvas.canvas, row)).imagePath, result.imagePath);
    }
    assert.equal(generationCount, 0);
    assert.equal(records.size, 2, '全半角不同的聊天不能合并图片归属');

    scope = full;
    assert.equal((await open().deleteImage(canvas.canvas, row)).status, 'deleted');
    assert.equal((await open().readImage(canvas.canvas, row)).cleared, true);
    scope = half;
    assert.equal((await open().readImage(canvas.canvas, row)).imagePath, paths.get(half));

    scope = full;
    const generated = await open().generateImage(canvas.canvas, row);
    assert.equal(generated.status, 'generated');
    assert.equal((await open().readImage(canvas.canvas, row)).imagePath, generated.imagePath);

    afterUpload = () => { scope = half; };
    assert.equal((await open().saveImage(canvas.canvas, row, image)).status, 'stale');
    scope = full;
    assert.equal((await open().readImage(canvas.canvas, row)).imagePath, generated.imagePath);

    const ownership = createStableImageOwnershipService({ store: createStableImageOwnershipRepository({ store }) });
    const target = (name) => createStableImageOwnershipTarget({
        chatScope: name, physicalTable: 'sheet_hero', identityFields: ['姓名'], identityValues: ['吴志远'], canvas: canvas.canvas,
    });
    const first = await ownership.beginReplacement({ target: target(full), identityCandidates: [['吴志远']] });
    const second = await ownership.beginReplacement({ target: target(half), identityCandidates: [['吴志远']] });
    ownership.invalidateChatScope(full);
    assert.equal((await ownership.commitReplacement({ ticket: first.ticket, imagePath: 'test.png', recheckOwnership: async () => true })).status, 'stale');
    assert.equal((await ownership.commitReplacement({ ticket: second.ticket, imagePath: 'test.png', recheckOwnership: async () => true })).status, 'replaced');

    const inFlight = createDeferred();
    let started = false;
    const service = createTableDisplayImageGenerationService({
        ownershipService: ownership,
        isTableEnabled: async () => true,
        isCurrentTarget: async () => true,
        orchestrator: { generate: () => { started = true; return inFlight.promise; } },
    });
    const pending = service.generate({ canvas, chatScope: full, rowValues: row, candidateRows: [row], naturalPrompt: 'TEST ONLY' });
    await immediateTurn();
    assert.equal(started, true);
    service.invalidateChatScope(full);
    inFlight.resolve({ ok: true, path: 'late.png' });
    assert.equal((await pending).status, 'stale');
}

runSuite('content-presets-image-generation-host', [
    ['image generation host page and bottom scope', testImageGenerationHostPageAndBottomScope],
    ['image generation directory', testImageGenerationDirectory],
    ['image actions states and subscriptions', testImageActionsStatesAndSubscriptions],
    ['image chat scope isolation and invalidation', testImageChatScopeIsolationAndInvalidation],
]);
