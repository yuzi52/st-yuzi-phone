const { assert, importFresh, runSuite } = require('./helpers/test-env.cjs');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const canvas = Object.freeze({
    tableName: '广场表',
    stableIdentityFields: ['帖子ID'],
    canvas: '封面',
    promptFields: ['标题', '图片描述'],
    promptSuffix: '1∶1正方形构图；用户补充：柔和光线',
});

const pageItem = Object.freeze({
    id: 'square-page',
    target: { tableName: '广场表', fields: ['帖子ID', '标题', '图片描述'] },
    entry: { mount: 'pages/square-page/mount.js' },
    activatable: true,
    imageGeneration: { canvases: [canvas] },
});

const inlineDisplay = Object.freeze({
    id: 'square-inline',
    name: '广场正文卡片',
    kind: 'inline',
    targets: [{ tableName: '广场表', fields: ['帖子ID', '标题', '图片描述'] }],
    entry: { mount: 'displays/square-inline/mount.js' },
    activatable: true,
    interactions: ['image-generate'],
    imageGeneration: { canvases: [canvas] },
});

const rawData = Object.freeze({
    sheet_square: {
        name: '广场表',
        content: [
            ['帖子ID', '标题', '图片描述'],
            ['post-1', '第一帖', '雨夜咖啡店'],
        ],
    },
});

const rowValues = () => ({ 帖子ID: 'post-1', 标题: '第一帖', 图片描述: '雨夜咖啡店' });

async function testDefaultImageGenerationHostChain() {
    const [{ createContentPresetImageGenerationHost }, { contentPresetDisplayModelId }] = await Promise.all([
        importFresh('modules/content-presets/image-generation-host.js'),
        importFresh('modules/content-presets/display-directory.js'),
    ]);

    const indexedDB = createMemoryIndexedDB();
    let settings = {
        imageGeneration: {
            enabled: true,
            timeoutMs: 300000,
            promptTranslationEnabled: true,
            promptTranslationApiPresetId: 'api-character',
            promptTranslationPresetId: 'preset-character',
            promptTranslationExtractTag: '',
            promptTranslationExcludeTags: [],
            tableDisplayEnabledBySheetKey: {},
        },
    };
    const index = {
        pageByTable: new Map([['sheet_square', { sheetKey: 'sheet_square', presetId: 'square-preset', itemId: 'square-page' }]]),
        popupByTable: new Map([['sheet_square', { presetId: 'square-preset', displays: [inlineDisplay] }]]),
    };
    const records = [{ id: 'square-preset', items: [pageItem], displays: [inlineDisplay] }];
    const composed = [];
    const translated = [];
    const generated = [];
    const runtime = {
        async composeCharacterImagePrompt(input) {
            composed.push(input);
            return { prompt: '角色解析后的自然提示词' };
        },
        async generateAndStore(input) {
            generated.push(input);
            return { ok: true, status: 'generated', path: 'user/images/yuzi-phone-generated/post-1.png' };
        },
    };
    const options = {
        indexedDB,
        now: () => 100,
        getPhoneSettings: () => settings,
        getContentPresetIndexSnapshot: () => index,
        getRawData: () => rawData,
        getChatScope: () => 'chat-alpha',
        listPresetRecords: async () => records,
        imageGenerationRuntime: runtime,
        getQQV2Facade: () => ({
            intent: {
                async translateImagePrompt(input) {
                    translated.push(input);
                    return { ok: true, status: 'translated', content: 'translated square cover' };
                },
            },
        }),
    };
    const openPageActions = (hostOptions = options, isCurrent = () => true) => createContentPresetImageGenerationHost(hostOptions).createPageActions({
        item: pageItem,
        presetId: 'square-preset',
        itemId: 'square-page',
        sheetKey: 'sheet_square',
        isCurrent,
    });

    // 1. Page generate -> compose + translate + store, then rehydrated inline readImage
    const pageActions = openPageActions();
    assert.deepEqual(await pageActions.getImageGenerationState('封面', rowValues()), {
        available: true,
        status: 'ready',
        canvasName: '封面',
        sheetKey: 'sheet_square',
        generating: false,
    });

    const first = await pageActions.generateImage('封面', rowValues());
    assert.equal(first.ok, true, `默认宿主链必须完成页面画布生图：${JSON.stringify(first)}`);
    assert.deepEqual(composed, [{
        explicitNames: [],
        description: '标题：第一帖\n图片描述：雨夜咖啡店\n1∶1正方形构图；用户补充：柔和光线',
        scanDescription: true,
    }]);
    assert.ok(translated[0].signal instanceof AbortSignal, '提示词转换使用聊天级取消信号');
    assert.deepEqual(translated.map(({ signal: _signal, ...input }) => input), [{
        prompt: '角色解析后的自然提示词',
        apiPresetId: 'api-character',
        imageGenerationPresetId: 'preset-character',
        timeoutMs: 300000,
    }]);
    assert.equal(generated.length, 1);
    assert.equal(generated[0].prompt, 'translated square cover');
    assert.equal(generated[0].folder, 'yuzi-phone-generated');
    assert.equal(generated[0].timeoutMs, 300000);

    const rehydratedHost = createContentPresetImageGenerationHost(options);
    const inlineActions = rehydratedHost.createInlineDisplayActions({
        display: inlineDisplay,
        presetId: 'square-preset',
        displayId: 'square-inline',
        modelId: contentPresetDisplayModelId('square-preset', 'square-inline'),
        isCurrent: () => true,
    });
    const sharedImage = await inlineActions.readImage('封面', rowValues());
    assert.equal(sharedImage.ok, true);
    assert.equal(sharedImage.status, 'ready');
    assert.equal(sharedImage.imagePath, 'user/images/yuzi-phone-generated/post-1.png');

    // 2. Table-level disable blocks generator
    settings = { imageGeneration: { ...settings.imageGeneration, tableDisplayEnabledBySheetKey: { sheet_square: false } } };
    const beforeDisabled = generated.length;
    assert.deepEqual(await pageActions.generateImage('封面', rowValues()), { ok: false, status: 'disabled', reason: 'table-disabled' });
    assert.equal(generated.length, beforeDisabled);

    // 3. Leaving page does not cancel in-flight generation; re-entering reads saved image
    settings = { imageGeneration: { ...settings.imageGeneration, tableDisplayEnabledBySheetKey: {} } };
    const lateGeneration = createDeferred();
    let current = true;
    const lateActions = openPageActions({
        ...options,
        imageGenerationRuntime: {
            ...runtime,
            async generateAndStore(input) {
                generated.push(input);
                return lateGeneration.promise;
            },
        },
    }, () => current);
    const latePending = lateActions.generateImage('封面', rowValues());
    await new Promise((resolve) => setTimeout(resolve, 20));
    current = false;
    lateGeneration.resolve({ ok: true, status: 'generated', path: 'user/images/yuzi-phone-generated/post-1-late.png' });
    const late = await latePending;
    assert.equal(late.ok, true);
    assert.equal(late.status, 'generated');
    assert.equal((await openPageActions().readImage('封面', rowValues())).imagePath, 'user/images/yuzi-phone-generated/post-1-late.png');

    // 4. Author save/delete share persistence without invoking image generation, even when generation disabled
    const uploads = [];
    const editOptions = {
        ...options,
        imageFiles: {
            async save(input) {
                uploads.push(input);
                return { ok: true, path: 'user/images/yuzi-phone-generated/manual.png' };
            },
        },
    };
    const edits = openPageActions(editOptions);
    settings = { imageGeneration: { ...settings.imageGeneration, enabled: false } };
    const generationCount = generated.length;
    const uploaded = await edits.saveImage('封面', rowValues(), new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }));
    assert.equal(uploaded.status, 'saved');
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].format, 'png');
    assert.equal(uploads[0].imageData, 'iVBORw0KGgo=');
    assert.equal((await openPageActions(editOptions).readImage('封面', rowValues())).imagePath, uploaded.imagePath);
    assert.equal((await edits.deleteImage('封面', rowValues())).status, 'deleted');
    assert.deepEqual(await openPageActions(editOptions).readImage('封面', rowValues()), { ok: true, status: 'empty', cleared: true });
    assert.equal((await edits.deleteImage('封面', rowValues())).status, 'deleted');
    assert.equal((await edits.saveImage('封面', rowValues(), 'not-a-blob')).status, 'invalid-input');
    assert.equal((await edits.deleteImage('封面', { ...rowValues(), 帖子ID: '' })).status, 'invalid-target');
    assert.equal(generated.length, generationCount);
}

runSuite('content-presets-default-image-generation-host', [
    ['default image generation host chain', testDefaultImageGenerationHostChain],
]);
