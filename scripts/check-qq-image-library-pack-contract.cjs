const { webcrypto } = require('node:crypto');
const { resolveObjectURL } = require('node:buffer');
const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');

const IMAGE_LIBRARY_KEY = 'imageLibraryAssets';
const STICKERS_KEY = 'qq-v2.resources.stickers';
const INSTALLATION_KEY = 'qq-v2.resources.default-image-library-installed';
const FORMAT = 'yuzi-phone-qq-image-library-pack';

const imageAsset = (id, library, kind, bytes, mimeType, createdAt) => ({
    assetId: id, scopeId: '', conversationId: '', library, kind,
    blob: new Blob([Uint8Array.from(bytes)], { type: mimeType }), mimeType, createdAt,
});

const sticker = (id, description, bytes, mimeType, order) => ({
    id, description, blob: new Blob([Uint8Array.from(bytes)], { type: mimeType }),
    mimeType, size: bytes.length, order,
});

const packEntry = (id = 'asset-next') => ({
    id, mimeType: 'image/png', createdAt: 42, dataUrl: 'data:image/png;base64,AQID',
});

const validPack = (overrides = {}) => ({
    format: FORMAT, schemaVersion: 1,
    libraries: { avatars: [], profileBackgrounds: [], chatBackgrounds: [], stickers: [], ...overrides },
});

const toBytes = async (blob) => [...new Uint8Array(await blob.arrayBuffer())];

async function storedBytes(stateStore, record) {
    assert.equal(Object.hasOwn(record, 'blob'), false, 'QQ 根状态不得继续内嵌 Blob');
    assert.equal(typeof record.mediaKey, 'string');
    assert.notEqual(record.mediaKey, '');
    return toBytes(await stateStore.readMedia(record.mediaKey));
}

function imageResponse(url) {
    const blob = new Blob([url], { type: 'image/jpeg' });
    return {
        ok: true,
        headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
        async blob() { return blob; },
    };
}

async function testRoundTripAndAtomicAppend() {
    const { createQQImageLibraryPackService } = await importModule('modules/qq-v2/resources/image-library-pack.js');
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const initialState = {
        version: 2,
        scopes: { 'scope-a': { conversations: { keep: { name: '不得改动' } } } },
        sharedResources: {
            keepMe: { enabled: true },
            [IMAGE_LIBRARY_KEY]: {
                'avatar-1': imageAsset('avatar-1', 'avatar', 'avatar', [1, 2, 3], 'image/png', 30),
                'profile-1': imageAsset('profile-1', 'profile-background', 'profile-background', [4, 5], 'image/webp', 20),
                'chat-1': imageAsset('chat-1', 'chat-background', 'background', [6, 7, 8], 'image/jpeg', 10),
            },
            [STICKERS_KEY]: { stickers: [sticker('sticker-1', '挥手', [9, 10], 'image/gif', 0)] },
        },
    };
    const pack = await createQQImageLibraryPackService({ stateStore: createMemoryQQV2StateStore(initialState) }).exportPack();
    assert.equal(pack.format, FORMAT);
    assert.equal(pack.schemaVersion, 1);
    assert.match(pack.exportedAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.deepEqual(Object.keys(pack.libraries), ['avatars', 'profileBackgrounds', 'chatBackgrounds', 'stickers']);
    assert.deepEqual(pack.libraries.avatars.map((item) => item.id), ['avatar-1']);
    assert.deepEqual(pack.libraries.profileBackgrounds.map((item) => item.id), ['profile-1']);
    assert.deepEqual(pack.libraries.chatBackgrounds.map((item) => item.id), ['chat-1']);
    assert.deepEqual(pack.libraries.stickers.map((item) => item.id), ['sticker-1']);

    const targetStore = createMemoryQQV2StateStore({
        version: 2,
        scopes: initialState.scopes,
        sharedResources: {
            keepMe: { enabled: true },
            [IMAGE_LIBRARY_KEY]: {
                old: imageAsset('old', 'avatar', 'avatar', [99], 'image/png', 1),
                'avatar-1': imageAsset('avatar-1', 'avatar', 'avatar', [98], 'image/png', 2),
            },
            [STICKERS_KEY]: {
                stickers: [
                    sticker('old-sticker', '旧表情', [97], 'image/png', 0),
                    sticker('sticker-1', '同 ID 表情', [98], 'image/png', 10),
                ],
            },
        },
    });
    const service = createQQImageLibraryPackService({ stateStore: targetStore });
    assert.deepEqual(await service.importPack(JSON.stringify(pack)), { avatars: 1, profileBackgrounds: 1, chatBackgrounds: 1, stickers: 1 });
    const state = await targetStore.read();
    assert.deepEqual(state.scopes, initialState.scopes, '导入不得修改任何聊天作用域');
    assert.deepEqual(state.sharedResources.keepMe, { enabled: true }, '导入不得修改其他共享资源');
    assert.deepEqual(Object.keys(state.sharedResources[IMAGE_LIBRARY_KEY]).sort(), ['avatar-1', 'avatar-1(1)', 'chat-1', 'old', 'profile-1']);
    assert.deepEqual(await storedBytes(targetStore, state.sharedResources[IMAGE_LIBRARY_KEY]['avatar-1']), [98], '同 ID 旧图片必须保留');
    assert.deepEqual(await storedBytes(targetStore, state.sharedResources[IMAGE_LIBRARY_KEY]['avatar-1(1)']), [1, 2, 3]);
    assert.equal(state.sharedResources[IMAGE_LIBRARY_KEY]['avatar-1(1)'].mimeType, 'image/png');
    assert.deepEqual(state.sharedResources[STICKERS_KEY].stickers.map((item) => item.id), ['old-sticker', 'sticker-1', 'sticker-1(1)']);
    assert.deepEqual(await storedBytes(targetStore, state.sharedResources[STICKERS_KEY].stickers[1]), [98], '同 ID 旧表情必须保留');
    assert.deepEqual(await storedBytes(targetStore, state.sharedResources[STICKERS_KEY].stickers[2]), [9, 10]);
    assert.equal(state.sharedResources[STICKERS_KEY].stickers[2].order, 11, '导入表情必须排在现有最大顺序之后');

    await service.importPack(pack);
    const repeatedState = await targetStore.read();
    assert.equal(Object.hasOwn(repeatedState.sharedResources[IMAGE_LIBRARY_KEY], 'avatar-1(2)'), true);
    assert.equal(Object.hasOwn(repeatedState.sharedResources[IMAGE_LIBRARY_KEY], 'profile-1(1)'), true);
    assert.equal(Object.hasOwn(repeatedState.sharedResources[IMAGE_LIBRARY_KEY], 'chat-1(1)'), true);
    assert.equal(repeatedState.sharedResources[STICKERS_KEY].stickers.at(-1).id, 'sticker-1(2)');

    // Export normalizes MIME type
    const asset = imageAsset('avatar-mime', 'avatar', 'avatar', [11, 12], 'image/png', 1);
    asset.mimeType = 'IMAGE/WEBP';
    const mimeStore = createMemoryQQV2StateStore({ version: 2, scopes: {}, sharedResources: { [IMAGE_LIBRARY_KEY]: { [asset.assetId]: asset } } });
    const mimeService = createQQImageLibraryPackService({ stateStore: mimeStore });
    const mimePack = await mimeService.exportPack();
    assert.equal(mimePack.libraries.avatars[0].mimeType, 'image/webp');
    assert.match(mimePack.libraries.avatars[0].dataUrl, /^data:image\/webp;base64,/u);
    await mimeService.importPack(mimePack);
    const mimeState = await mimeStore.read();
    const originalBlob = await mimeStore.readMedia(mimeState.sharedResources[IMAGE_LIBRARY_KEY]['avatar-mime'].mediaKey);
    const importedBlob = await mimeStore.readMedia(mimeState.sharedResources[IMAGE_LIBRARY_KEY]['avatar-mime(1)'].mediaKey);
    assert.equal(originalBlob.type, 'image/png');
    assert.equal(importedBlob.type, 'image/webp');
    assert.deepEqual(await toBytes(importedBlob), [11, 12]);
}

async function testInvalidPacksAndRuntimeAppendCalibration() {
    const { createQQImageLibraryPackService } = await importModule('modules/qq-v2/resources/image-library-pack.js');
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');

    const invalidCases = [
        ['错误格式', { ...validPack(), format: 'wrong' }],
        ['缺少数组', { format: FORMAT, schemaVersion: 1, libraries: { avatars: [] } }],
        ['重复图片 ID', validPack({ avatars: [packEntry('same')], chatBackgrounds: [packEntry('same')] })],
        ['重复表情 ID', validPack({ stickers: [{ ...packEntry('same-sticker'), description: '一' }, { ...packEntry('same-sticker'), description: '二' }] })],
        ['非图片 MIME', validPack({ avatars: [{ ...packEntry(), mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,AQID' }] })],
        ['超过 8MB', validPack({ avatars: [{ ...packEntry(), dataUrl: `data:image/png;base64,${'A'.repeat(Math.ceil((8 * 1024 * 1024) / 3) * 4 + 1)}` }] })],
    ];
    for (const [label, candidate] of invalidCases) {
        let writes = 0;
        const sentinel = { version: 2, scopes: { keep: { id: 1 } }, sharedResources: { keep: { id: 2 } } };
        await assert.rejects(
            createQQImageLibraryPackService({ stateStore: { async read() { return sentinel; }, async transact() { writes += 1; } } }).importPack(candidate),
            undefined,
            label,
        );
        assert.equal(writes, 0, `${label}不得开始写入事务`);
    }

    const scopeId = 'st:character:alice:images';
    const runtime = createQQV2ProductionRuntime({
        stateStore: createMemoryQQV2StateStore(),
        objectUrlApi: URL,
        worldbookGateway: {
            getCurrentCharacterBookNames: async () => ({ primary: '', additional: [] }),
            loadBook: async () => ({ entries: {} }),
            saveBook: async () => assert.fail('图片导入不应写入世界书'),
        },
        host: {
            readScope: () => ({ scopeId, hostType: 'character', hostId: 'alice', chatId: 'images', chatFile: 'images' }),
            readUserIdentity: () => ({ name: 'Reader' }),
            readStoryTime: () => '',
            readStoryMessages: () => [],
        },
    });
    try {
        await runtime.initialize();
        const facade = runtime.getFacade();
        const source = JSON.stringify(validPack({ avatars: [packEntry('avatar')], stickers: [{ ...packEntry('sticker'), description: '挥手' }] }));
        assert.equal((await facade.intent.importImageLibraryPack({ source })).ok, true);
        const avatar = await facade.query.mediaRender({ assetId: 'avatar' });
        const stickerRender = await facade.query.stickerRender({ stickerId: 'sticker' });
        assert.ok(avatar.ok && stickerRender.ok);
        const events = [];
        const unsubscribe = await facade.subscribe((event) => events.push(event));
        assert.equal((await facade.intent.importImageLibraryPack({ source })).ok, true);
        unsubscribe();
        assert.ok(events.some((event) => event.scopeId === scopeId && event.reason === 'image-library-pack-imported'));
        for (const { render } of [avatar, stickerRender]) {
            assert.ok(resolveObjectURL(render.url) instanceof Blob, '追加导入不能撤销已显示的头像或表情');
        }
        assert.deepEqual((await facade.query.imageLibraryPack()).pack.libraries.avatars.map((item) => item.id).sort(), ['avatar', 'avatar(1)']);

        // Avatar frame calibration
        const outfit = { id: 'set', avatarFrame: 'frame', bubble: 'bubble' };
        const frameSource = JSON.stringify({ ...validPack({ avatarFrames: [packEntry('frame')], bubbles: [packEntry('bubble')] }), outfits: [outfit] });
        assert.equal((await facade.intent.importImageLibraryPack({ source: frameSource })).ok, true);
        const { result } = await facade.intent.createPrivateConversation({ name: '林月' });
        const conversationId = result.conversation.conversationId;
        const contact = async () => (await facade.query.conversation({ conversationId })).conversation;
        assert.equal((await contact()).avatarFrameAssetId, 'frame');
        const mounted = await facade.query.mediaRender({ assetId: 'frame' });
        const transform = { x: 0.2, y: -0.1, scale: 1.2 };
        assert.equal((await facade.intent.updateAvatarFrameTransform({ assetId: 'frame', transform })).ok, true);
        assert.equal((await contact()).avatarFrameAssetId, 'frame', '校准不解除人物已佩戴的头像框');
        assert.ok(resolveObjectURL(mounted.render.url) instanceof Blob, '现有预览仍然有效');
        assert.deepEqual((await facade.query.mediaRender({ assetId: 'frame' })).media.avatarFrameTransform, transform);
        const { pack } = await facade.query.imageLibraryPack();
        assert.deepEqual(pack.outfits, [outfit], '套装继续引用原图');
        assert.deepEqual(pack.libraries.avatarFrames, [{ ...packEntry('frame'), avatarFrameTransform: transform }]);
        for (const assetId of ['missing', 'bubble', 'avatar']) {
            assert.equal((await facade.intent.updateAvatarFrameTransform({ assetId, transform })).ok, false);
        }
    } finally {
        await runtime.destroy();
    }
}

async function testFacadeAndUiWiring() {
    const { createQQV2Facade } = await importModule('modules/qq-v2/application/facade.js');
    const calls = [];
    const facade = createQQV2Facade({
        runtime: {
            async exportImageLibraryPack() { calls.push(['export']); return validPack(); },
            async importImageLibraryPack(input) { calls.push(['import', input]); return { avatars: 1, profileBackgrounds: 2, chatBackgrounds: 3, stickers: 4 }; },
        },
    });
    assert.equal((await facade.query.imageLibraryPack()).pack.format, FORMAT);
    assert.deepEqual(await facade.intent.importImageLibraryPack({ source: '{"pack":true}' }), {
        ok: true, status: 'accepted', imported: { avatars: 1, profileBackgrounds: 2, chatBackgrounds: 3, stickers: 4 },
    });
    assert.deepEqual(calls, [['export'], ['import', { source: '{"pack":true}' }]]);

    const uiSource = readSource('modules/qq-v2/ui/image-library.js');
    const app = readSource('modules/qq-v2/ui/app.js');
    const selectionCleanupSource = uiSource.slice(uiSource.indexOf('const clearImageLibrarySelection'), uiSource.indexOf('const disposeImageLibraryLazyLoading'));
    const deleteHandlerSource = uiSource.slice(uiSource.indexOf('const confirmImageLibraryDeletion'), uiSource.indexOf('const handlesChange'));
    const backHandlerSource = app.slice(app.indexOf('const back ='), app.indexOf('const openChat ='));
    assert.match(uiSource, /facade\.query\.imageLibraryPack\(\)/u);
    assert.match(uiSource, /facade\.intent\.importImageLibraryPack\(\{ source \}\)/u);
    assert.match(uiSource, /data-qq-image-library-pack-menu/u, '图片资料页需要右上角资源包菜单入口');
    assert.match(uiSource, /导入会追加头像、资料背景、聊天背景和表情/u);
    assert.match(uiSource, /相同资源 ID 会自动添加 \(1\)、\(2\)/u);
    assert.doesNotMatch(uiSource, /覆盖图片资料|覆盖导入|导入会整体覆盖/u, '图片资料导入不得再表达覆盖语义');
    assert.match(uiSource, /status\.textContent\s*=\s*result\?\.error\?\.message/u, '导入校验错误必须留在确认弹窗内显示');
    assert.match(uiSource, /已导出 QQ 图片资料"\), false/u, '导出成功需要使用成功 toast');
    assert.match(uiSource, /已导入：头像[\s\S]*false\)/u, '导入成功需要使用成功 toast');
    assert.match(selectionCleanupSource, /selectedImageAssetIds\.clear\(\)[\s\S]*selectedStickerIds\.clear\(\)[\s\S]*imageLibrarySelectionMode = false/u, '图片资料选择态清理必须清空选择并退出删除模式');
    assert.match(deleteHandlerSource, /clearImageLibrarySelection\(\)/u, '图片资料删除成功后必须退出删除模式');
    assert.match(deleteHandlerSource, /facade\.intent\.deleteStickers\(\{ stickerIds \}\)/u, '表情多选删除必须走批量 Facade 接口');
    assert.doesNotMatch(deleteHandlerSource, /Promise\.all\(stickerIds\.map/u, '表情多选删除不得并发调用单条删除');
    assert.match(backHandlerSource, /page\?\.type === 'settings' && page\.kind === 'image-library'[\s\S]*clearImageLibrarySelection\(\)/u, '从图片资料返回设置一级页时必须退出删除模式');
    assert.doesNotMatch(uiSource, /indexedDB/u, 'QQ 图片资料页面不得绕过 Facade 访问 IndexedDB');
    assert.match(readSource('styles/phone-base/12-qq-app.css'), /\.yuzi-qq-image-library-view\.is-selection-mode\s+\.yuzi-qq-image-library-pack-action\s*\{[\s\S]*display:\s*none/u, '长按选择模式必须隐藏资源包入口');
}

async function testDefaultImageLibraryInstallationAndRetry() {
    const { QQ_DEFAULT_IMAGE_LIBRARY, createQQDefaultImageLibraryInstaller } = await importModule('modules/qq-v2/resources/default-image-library.js');
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');

    assert.deepEqual(
        QQ_DEFAULT_IMAGE_LIBRARY.images.reduce((counts, entry) => ({ ...counts, [entry.library]: (counts[entry.library] || 0) + 1 }), {}),
        { avatar: 8, 'profile-background': 1, 'chat-background': 1 },
    );
    assert.deepEqual(QQ_DEFAULT_IMAGE_LIBRARY.stickers.map((entry) => entry.description), ['正经', '不正经']);
    assert.equal([...QQ_DEFAULT_IMAGE_LIBRARY.images, ...QQ_DEFAULT_IMAGE_LIBRARY.stickers].every((entry) => entry.url.startsWith('https://cdn.jsdelivr.net/gh/niccolecantdoit-rgb/pic-bed@main/')), true);

    const store = createMemoryQQV2StateStore({
        version: 2,
        scopes: { keep: { value: '聊天数据不能改' } },
        sharedResources: {
            keep: { value: '其他共享资源不能改' },
            [IMAGE_LIBRARY_KEY]: { existing: { assetId: 'existing', library: 'avatar', kind: 'avatar' } },
            [STICKERS_KEY]: { custom: '保留字段', stickers: [{ id: 'existing-sticker', order: 5, description: '已有表情' }] },
        },
    });
    let fetches = 0;
    const installer = createQQDefaultImageLibraryInstaller({
        stateStore: {
            ...store,
            read: () => assert.fail('检查安装标记不应复制所有聊天记录'),
            readSlice: (selector) => store.readSlice(selector),
        },
        async fetchImpl(url) { fetches += 1; return imageResponse(url); },
    });
    assert.deepEqual(await installer.ensureInstalled(), { installed: true });
    const state = await store.read();
    assert.deepEqual(state.scopes, { keep: { value: '聊天数据不能改' } });
    assert.deepEqual(state.sharedResources.keep, { value: '其他共享资源不能改' });
    assert.equal(Object.keys(state.sharedResources[IMAGE_LIBRARY_KEY]).length, 11);
    assert.deepEqual(
        Object.values(state.sharedResources[IMAGE_LIBRARY_KEY]).filter((a) => a.library === 'avatar').sort((l, r) => Number(r.createdAt || 0) - Number(l.createdAt || 0)).map((a) => a.assetId),
        ['builtin-avatar-01', 'builtin-avatar-02', 'builtin-avatar-03', 'builtin-avatar-04', 'builtin-avatar-05', 'builtin-avatar-06', 'builtin-avatar-07', 'builtin-avatar-08', 'existing'],
    );
    assert.deepEqual(state.sharedResources[STICKERS_KEY].stickers.map((entry) => [entry.id, entry.description, entry.order]), [
        ['existing-sticker', '已有表情', 5], ['builtin-sticker-serious', '正经', 6], ['builtin-sticker-playful', '不正经', 7],
    ]);
    assert.equal(state.sharedResources[STICKERS_KEY].custom, '保留字段');
    assert.deepEqual(state.sharedResources[INSTALLATION_KEY], { version: 1 });
    assert.equal(fetches, 12);

    await store.transact((draft) => {
        delete draft.sharedResources[IMAGE_LIBRARY_KEY]['builtin-avatar-01'];
        draft.sharedResources[STICKERS_KEY].stickers = draft.sharedResources[STICKERS_KEY].stickers.filter((entry) => entry.id !== 'builtin-sticker-serious');
    });
    assert.deepEqual(await installer.ensureInstalled(), { installed: false });
    const afterDeletion = await store.read();
    assert.equal(Object.hasOwn(afterDeletion.sharedResources[IMAGE_LIBRARY_KEY], 'builtin-avatar-01'), false);
    assert.equal(afterDeletion.sharedResources[STICKERS_KEY].stickers.some((entry) => entry.id === 'builtin-sticker-serious'), false);
    assert.equal(fetches, 12, '完成标记存在后不得重新下载或恢复用户删除的默认资源');

    // Failure leaves no partial state and retries cleanly
    const retryStore = createMemoryQQV2StateStore({ version: 2, scopes: {}, sharedResources: { keep: true } });
    let shouldFail = true;
    const retryInstaller = createQQDefaultImageLibraryInstaller({
        stateStore: retryStore,
        async fetchImpl(url) {
            if (shouldFail && url.includes('fb9476fc-57e2-428f-ab60-b86784712979')) return { ok: false };
            return imageResponse(url);
        },
    });
    await assert.rejects(retryInstaller.ensureInstalled(), /默认图片下载失败/u);
    assert.deepEqual(await retryStore.read(), { version: 2, scopes: {}, sharedResources: { keep: true } });
    shouldFail = false;
    assert.deepEqual(await retryInstaller.ensureInstalled(), { installed: true });
    assert.deepEqual((await retryStore.read()).sharedResources[INSTALLATION_KEY], { version: 1 });

    // Production runtime continues gracefully when CDN installation fails
    const warnings = [];
    let attempts = 0;
    const scope = { scopeId: 'st:character:default-images:chat', chatId: 'chat', chatFile: 'chat', hostType: 'character', hostId: 'default-images' };
    const runtime = createQQV2ProductionRuntime({
        host: {
            readScope: () => scope, readUserIdentity: () => ({ name: '用户', avatar: '' }),
            readStoryTime: () => '', readStoryMessages: () => [], readRawContext: () => ({ getRequestHeaders: () => ({}) }),
        },
        stateStore: createMemoryQQV2StateStore(),
        cryptoApi: webcrypto,
        defaultImageLibrary: { async ensureInstalled() { attempts += 1; throw new Error('CDN unavailable'); } },
        logger: { warn(...args) { warnings.push(args); } },
        backend: { async generate() {}, async loadModels() { return []; } },
        worldbookGateway: { async getCurrentCharacterBookNames() { return { primary: '', additional: [] }; }, async loadBook() { return { entries: {} }; }, async saveBook() {} },
    });
    try {
        assert.deepEqual(await runtime.initialize(), scope);
        assert.equal(runtime.getStatus().phase, 'ready');
        assert.equal(attempts, 1);
        assert.equal(warnings.length, 1);
    } finally {
        runtime.destroy();
    }
}

runSuite('qq-image-library-pack-contract', [
    ['round-trip export, atomic append & MIME normalization', testRoundTripAndAtomicAppend],
    ['invalid pack rejection, mounted image stability & frame calibration', testInvalidPacksAndRuntimeAppendCalibration],
    ['facade & UI selection/menu wiring', testFacadeAndUiWiring],
    ['default image library atomic install, retry & graceful degradation', testDefaultImageLibraryInstallationAndRetry],
]);
