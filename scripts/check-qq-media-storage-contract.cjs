const { assert, importModule, readSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');

function image(label) {
    return new Blob([label], { type: 'image/png' });
}

function containsBlob(value, seen = new Set()) {
    if (value instanceof Blob) return true;
    if (!value || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    return Object.values(value).some((item) => containsBlob(item, seen));
}

async function testMediaStoreSeparationAndRollback() {
    const {
        createMemoryQQV2StateStore,
        createQQV2SharedResourceStorage,
    } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const { createQQV2ResourceService } = await importModule('modules/qq-v2/resources/service.js');

    const stateStore = createMemoryQQV2StateStore();
    const repository = createQQV2Repository({ stateStore });
    const resources = createQQV2ResourceService({
        storage: createQQV2SharedResourceStorage({ stateStore }),
        readMedia: (key) => stateStore.readMedia(key),
    });

    await repository.ensureScope('scope-a');
    const scopeAsset = await repository.saveScopeAsset('scope-a', { kind: 'avatar', blob: image('scope') });
    const libraryAsset = await repository.saveImageLibraryAsset('scope-a', { library: 'avatar', blob: image('library') });
    const sticker = await resources.saveSticker({ description: '挥手', blob: image('sticker') });

    const state = await stateStore.read();
    const storedScopeAsset = state.scopes['scope-a'].assets[scopeAsset.assetId];
    const storedLibraryAsset = state.sharedResources.imageLibraryAssets[libraryAsset.assetId];
    const storedSticker = state.sharedResources['qq-v2.resources.stickers'].stickers
        .find((item) => item.id === sticker.id);
    assert.equal(containsBlob(state), false, 'QQ 根状态不得包含任何图片 Blob');
    assert.equal(Boolean(storedScopeAsset.mediaKey), true);
    assert.equal(Boolean(storedLibraryAsset.mediaKey), true);
    assert.equal(Boolean(storedSticker.mediaKey), true);
    assert.equal(await (await stateStore.readMedia(storedScopeAsset.mediaKey)).text(), 'scope');
    assert.equal(await (await repository.getMediaAsset('scope-a', libraryAsset.assetId)).blob.text(), 'library');
    assert.equal(await (await resources.getStickerBlob(sticker.id)).text(), 'sticker');

    await repository.deleteImageLibraryAssets('scope-a', [libraryAsset.assetId]);
    await resources.deleteSticker(sticker.id);
    await stateStore.transact((draft) => {
        delete draft.scopes['scope-a'].assets[scopeAsset.assetId];
    });
    assert.equal(await stateStore.readMedia(storedScopeAsset.mediaKey), null, '删除作用域图片后必须释放媒体实体');
    assert.equal(await stateStore.readMedia(storedLibraryAsset.mediaKey), null, '删除图片资料后必须释放媒体实体');
    assert.equal(await stateStore.readMedia(storedSticker.mediaKey), null, '删除表情后必须释放媒体实体');

    const rollbackKey = 'scope:scope-a:asset:rollback';
    await assert.rejects(stateStore.transact((draft) => {
        draft.scopes['scope-a'].assets.rollback = {
            assetId: 'rollback',
            scopeId: 'scope-a',
            kind: 'avatar',
            blob: image('never-written'),
        };
        throw new Error('rollback');
    }));
    assert.equal(await stateStore.readMedia(rollbackKey), null, '失败事务不得留下孤立媒体');
    assert.equal(Boolean((await stateStore.read()).scopes['scope-a'].assets.rollback), false);

    const source = readSource('modules/qq-v2/storage/state-store.js');
    assert.match(source, /const DB_VERSION = 4;/u);
    assert.match(source, /const SCOPE_STORE_NAME = 'scopes';/u);
    assert.match(source, /const MEDIA_STORE_NAME = 'media';/u);
    // v1 媒体迁移及异常回滚由 check-qq-v2-state-store-slice-perf.cjs 实际打开旧库验证。
    assert.match(source, /db\.transaction\(\[STORE_NAME, SCOPE_STORE_NAME, MEDIA_STORE_NAME\], 'readwrite'\)/u,
        '共享状态、作用域分片与媒体实体必须在同一个 IndexedDB 事务中提交');
}

async function testAvatarAndLibraryUploadPreserveOriginalQuality() {
    const { createProfileImages } = await importModule('modules/qq-v2/ui/profile-images.js');
    const { createProfilePages } = await importModule('modules/qq-v2/ui/profile-pages.js');
    const app = readSource('modules/qq-v2/ui/app.js');
    const library = app.slice(app.indexOf('const uploadImageLibraryAsset ='), app.indexOf('const openStickerUploadDialog ='));
    const profile = readSource('modules/qq-v2/ui/profile-images.js');
    for (const body of [profile, library]) {
        assert.match(body, /pickImageFiles\(/);
        assert.doesNotMatch(body, /pickImageFile\(|cropPreset|cropTitle|compress\s*:|fetch\(dataUrl\)|fileToDataUrl/);
    }
    assert.match(library, /facade\.intent\.saveImageLibraryAssets\(/);
    assert.doesNotMatch(library, /multiple:\s*false/);
    assert.match(profile, /multiple:\s*false/);

    let input = null;
    await withGlobals({
        window: new EventTarget(),
        document: {
            createElement: () => Object.assign(new EventTarget(), { style: {}, click() {}, remove() {} }),
            body: { appendChild(node) { input = node; } },
        },
    }, async () => {
        const saved = [];
        const patches = [];
        const errors = [];
        const facade = {
            intent: {
                async saveMedia({ media }) { saved.push(media); return { ok: true, media: { assetId: 'original' } }; },
                async updatePrivateProfile(data) { patches.push(['private', data]); return { ok: true }; },
                async updateGroupProfile(data) { patches.push(['group', data]); return { ok: true }; },
            },
        };
        const images = createProfileImages({
            facade,
            profiles: createProfilePages({ facade }),
            report: (error) => errors.push(error),
            getConversation: async (id) => ({ kind: id }),
            getRenderEpoch: () => 1,
            withLocalRefresh: (_id, _reasons, task) => task(),
        });
        const file = new Blob(['original'], { type: 'image/webp' });
        for (const id of ['private', 'group']) {
            input = null;
            if (id === 'private') images.pickAvatar(id);
            else images.pickBackground(id);
            assert.equal(input.multiple, false);
            input.files = [file];
            input.dispatchEvent(new Event('change'));
            await new Promise((resolve) => setImmediate(resolve));
            assert.deepEqual(errors, []);
            assert.equal(saved.at(-1).blob, file, '保留原始文件对象');
            assert.equal(saved.at(-1).conversationId, id);
        }
        await images.clearBackground('group');
        assert.deepEqual(patches, [
            ['private', { conversationId: 'private', profile: { avatarAssetId: 'original' } }],
            ['group', { conversationId: 'group', profile: { backgroundAssetId: 'original' } }],
            ['group', { conversationId: 'group', profile: { backgroundAssetId: '' } }],
        ]);
    });
}

runSuite('qq-media-storage-contract', [
    ['media store separation, GC & transaction rollback', testMediaStoreSeparationAndRollback],
    ['avatar & library uploads preserve original file quality', testAvatarAndLibraryUploadPreserveOriginalQuality],
]);
