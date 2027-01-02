const { assert, importModule, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');
const { FakeElement, installFakeDom } = require('./helpers/qq-ui-fixture.cjs');

async function testBundleImportAndValidation() {
    const { importContentPreset, readbackContentPreset } = await importModule('modules/content-presets/import-export.js');
    const bundle = {
        format: 'yuzi-beautify-preset', formatVersion: 3, apiVersion: 2,
        manifest: {
            id: 'qq-sakura', name: '樱花 QQ', items: [], displays: [],
            qq: {
                theme: { css: 'qq.css' }, assets: ['frame.png'], popup: { css: 'notice.css' },
                resources: [{ id: 'frame', library: 'avatar-frame', file: 'frame.png' }, { id: 'bubble', library: 'bubble', file: 'frame.png' }],
                outfits: [{ id: 'sakura', avatarFrame: 'frame', bubble: 'bubble' }],
            },
        },
        files: {
            'qq.css': { mimeType: 'text/css', encoding: 'text', content: ':scope { --yuzi-qq-accent: #bd497d; }' },
            'notice.css': { mimeType: 'text/css', encoding: 'text', content: ':scope { border: 1px solid pink; }' },
            'frame.png': { mimeType: 'image/png', encoding: 'base64', content: 'AQID' },
        },
    };
    const record = importContentPreset(bundle);
    assert.deepEqual(record.qq, bundle.manifest.qq, 'QQ-only packages retain skins, library resources and paired outfits');
    assert.deepEqual(readbackContentPreset(record).record.qq, record.qq, 'QQ capabilities survive export and reimport');
    for (const mutate of [
        (b) => { b.manifest.qq.theme.css = 'missing.css'; },
        (b) => { b.manifest.qq.outfits[0].bubble = 'missing'; },
        (b) => { b.manifest.qq.resources[0].library = 'arbitrary'; },
        (b) => { b.manifest.qq.resources.push({ ...b.manifest.qq.resources[0] }); },
        (b) => { b.manifest.qq.theme.mount = 'script.js'; },
        (b) => { b.manifest.qq.resources[0].file = '../escape.png'; },
        (b) => { b.manifest.qq.resources[1].bubble = { padding: -1 }; },
        (b) => { b.manifest.qq.resources[1].bubble = { textColor: '#12345' }; },
    ]) {
        const invalid = structuredClone(bundle);
        mutate(invalid);
        assert.throws(() => importContentPreset(invalid), /QQ|资源|套装|气泡/, 'Invalid QQ packages must fail before persistence');
    }
}

async function testFacadeAndOverlayIntegration() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2ProductionRuntime } = await importModule('modules/qq-v2/application/production-runtime.js');
    const { createQQFullscreenOverlaySourceAdapter } = await importModule('modules/fullscreen-overlay/sources/qq.js');
    const host = {
        readScope: () => ({ scopeId: 'chat-a', chatId: 'a', chatFile: 'a', hostType: 'character', hostId: 'c' }),
        readUserIdentity: () => ({ name: '我' }),
        readStoryTime: () => '2042-01-01 12:00',
        readStoryMessages: () => [],
        readRawContext: () => ({}),
    };
    const runtime = createQQV2ProductionRuntime({
        stateStore: createMemoryQQV2StateStore(),
        host,
        worldbookGateway: {
            getCurrentCharacterBookNames: async () => ({ primary: '', additional: [] }),
            loadBook: async () => ({ entries: {} }),
            saveBook: async () => {},
        },
    });
    try {
        await runtime.initialize();
        const facade = runtime.getFacade();
        const preset = {
            id: 'beauty',
            qq: {
                resources: [
                    { id: 'frame', library: 'avatar-frame', file: 'f.png' },
                    { id: 'bubble', library: 'bubble', file: 'f.png', bubble: { padding: 11 } },
                ],
                outfits: [{ id: 'pair', avatarFrame: 'frame', bubble: 'bubble' }],
            },
            files: { 'f.png': { mimeType: 'image/png', encoding: 'base64', content: 'AQID' } },
        };
        assert.equal((await facade.intent.importBeautifyPreset({ preset })).ok, true);
        assert.equal((await facade.intent.createPrivateConversation({ name: '小樱' })).ok, true);
        const person = (await facade.query.conversations()).conversations.find((item) => item.formalName === '小樱');
        assert.ok(person.avatarFrameAssetId, 'Conversation API exposes live personal frame');
        assert.ok(person.bubbleAssetId);
        assert.ok((await facade.query.currentProfile()).profile.avatarFrameAssetId, 'Self profile exposes assigned frame');
        assert.equal((await facade.query.media({ assetId: person.bubbleAssetId })).media.bubble.padding, 11);
        assert.equal((await facade.query.imageLibrary({ library: 'avatar-frame' })).assets.length, 1);

        const adapter = createQQFullscreenOverlaySourceAdapter({ getFacade: () => facade, random: () => 0 });
        const events = adapter.readEvents({ events: await adapter.readTestEvents() });
        assert.equal(events[0].avatarFrameAssetId, person.avatarFrameAssetId, 'Notification receives the same personal avatar frame');
        assert.equal(events[0].text, '小樱给你发了1条消息');
    } finally {
        runtime.destroy();
    }
}

async function testLibraryOutfitsAndDeduplication() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQImageLibraryPackService } = await importModule('modules/qq-v2/resources/image-library-pack.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');

    const store = createMemoryQQV2StateStore();
    const library = createQQImageLibraryPackService({ stateStore: store });
    const asset = (id) => ({ id, mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' });
    const pack = {
        format: 'yuzi-phone-qq-image-library-pack', schemaVersion: 1,
        libraries: {
            avatars: [], profileBackgrounds: [], chatBackgrounds: [], stickers: [],
            avatarFrames: [asset('pink-frame')],
            bubbles: [{ ...asset('pink-bubble'), bubble: { padding: 12, textColor: '#123456' } }],
        },
        outfits: [{ id: 'pink', avatarFrame: 'pink-frame', bubble: 'pink-bubble' }],
    };
    const firstImport = await library.importPack(pack);
    assert.deepEqual(firstImport, { avatars: 0, profileBackgrounds: 0, chatBackgrounds: 0, avatarFrames: 1, bubbles: 1, stickers: 0, outfits: 1 });
    const exported = await library.exportPack();
    assert.equal(exported.libraries.avatarFrames.length, 1);
    assert.deepEqual(exported.libraries.bubbles[0].bubble, { padding: 12, textColor: '#123456' });
    assert.deepEqual(exported.outfits, pack.outfits, 'Library export preserves outfit relationships');

    const beauty = {
        id: 'sakura-preset',
        qq: {
            resources: [
                { id: 'frame', library: 'avatar-frame', file: 'f.png' },
                { id: 'bubble', library: 'bubble', file: 'f.png', bubble: { padding: 9 } },
            ],
            outfits: [{ id: 'matched', avatarFrame: 'frame', bubble: 'bubble' }],
        },
        files: { 'f.png': { mimeType: 'image/png', encoding: 'base64', content: 'BAUG' } },
    };
    await library.importBeautifyPreset(beauty);
    await library.importBeautifyPreset(beauty);
    assert.equal((await library.exportPack()).libraries.avatarFrames.length, 2, 'Same beauty resource imported twice is appended only once');

    const revised = structuredClone(beauty);
    revised.files['f.png'].content = 'BwgJ';
    await library.importBeautifyPreset(revised);
    assert.equal((await library.exportPack()).libraries.avatarFrames.length, 3, 'Revised resource appends without replacing the old one');
    assert.equal((await library.exportPack()).outfits.length, 3, 'Revised outfits retain previous references');

    const fallbackStore = createMemoryQQV2StateStore();
    const fallbackLibrary = createQQImageLibraryPackService({ stateStore: fallbackStore });
    await fallbackLibrary.importBeautifyPreset(beauty);
    await withGlobals({ crypto: {} }, async () => {
        await fallbackLibrary.importBeautifyPreset(beauty);
    });
    assert.equal((await fallbackLibrary.exportPack()).libraries.avatarFrames.length, 1, 'Stable deduplication works when WebCrypto is unavailable');

    const repository = createQQV2Repository({ stateStore: store, random: () => 0 });
    await repository.ensureScope('chat-a');
    const created = await repository.createPrivateConversation('chat-a', { name: '小樱' });
    assert.equal(created.person.avatarFrameAssetId, 'pink-frame');
    assert.equal(created.person.bubbleAssetId, 'pink-bubble');
    assert.equal((await repository.getCurrentProfile('chat-a')).avatarFrameAssetId, 'pink-frame');
    await repository.ensureScope('chat-a');
    assert.equal((await repository.getPerson('chat-a', created.person.personId)).bubbleAssetId, 'pink-bubble', 'Entering again preserves assigned outfit');

    const lateStore = createMemoryQQV2StateStore();
    const lateRepository = createQQV2Repository({ stateStore: lateStore, random: () => 0 });
    await lateRepository.ensureScope('old-chat');
    const oldPerson = await lateRepository.createPrivateConversation('old-chat', { name: '老朋友' });
    const lateLibrary = createQQImageLibraryPackService({ stateStore: lateStore });
    await lateLibrary.importPack(pack);
    await lateRepository.ensureScope('old-chat');
    const oldAppearance = await lateRepository.getPerson('old-chat', oldPerson.person.personId);
    assert.deepEqual([oldAppearance.avatarFrameAssetId || '', oldAppearance.bubbleAssetId || ''], ['', ''], 'Importing materials does not fill existing NPC decoration slots');
    await lateRepository.updatePrivateProfile('old-chat', oldPerson.conversation.conversationId, { avatarFrameAssetId: 'pink-frame' });
    await lateRepository.deleteImageLibraryAssets('old-chat', ['pink-frame']);
    assert.equal((await lateLibrary.exportPack()).outfits?.length || 0, 0, 'Deleting core material cannot export dangling outfits');
    assert.equal((await lateRepository.getPerson('old-chat', oldPerson.person.personId)).avatarFrameAssetId || '', '', 'Deleted frame is removed from personal references');
}

async function testWorkshopAndSkinScoping() {
    await withGlobals({ indexedDB: createMemoryIndexedDB() }, async () => {
        // 1) Workshop binding and non-destructive material forwarding
        const {
            __test__createContentPresetWorkshopService,
            createUnavailableContentPresetWorkshopService,
        } = await importModule('modules/content-presets/workshop-service.js');
        const { buildBeautifyTemplatePageHtml } = await importModule('modules/settings-app/layout/page-builders/editor-builders.js');

        const unavailable = createUnavailableContentPresetWorkshopService();
        assert.equal(typeof unavailable.setQQActive, 'function', 'Unavailable workshop keeps the same QQ mutation interface');
        await assert.rejects(unavailable.setQQActive('theme', ''), /完整页面运行时/);

        const importedResources = [];
        const service = __test__createContentPresetWorkshopService({
            importQQPresetResources: async (preset) => importedResources.push(structuredClone(preset.qq)),
        }, { getTableData: () => ({}) });
        const bundle = {
            format: 'yuzi-beautify-preset', formatVersion: 3, apiVersion: 2,
            manifest: { id: 'qq-skin', name: '樱花QQ', items: [], displays: [], qq: { theme: { css: 'skin.css' }, popup: { css: 'skin.css' } } },
            files: { 'skin.css': { mimeType: 'text/css', encoding: 'text', content: ':scope { color: pink; }' } },
        };
        await service.importPrepared(await service.prepareImport(bundle));
        await service.setQQActive('theme', 'qq-skin');
        await service.setQQActive('popup', 'qq-skin');
        let model = await service.getViewModel();
        assert.equal(model.tables.length, 0, 'QQ does not fabricate a table');
        assert.equal(model.qq.bindings.theme, 'qq-skin');
        assert.match(buildBeautifyTemplatePageHtml(model), /QQ/);
        assert.match(buildBeautifyTemplatePageHtml(model), /data-qq-preset-application="theme"/);
        await service.setQQActive('theme', '');
        model = await service.getViewModel();
        assert.equal(model.qq.bindings.theme, '');
        assert.equal(model.qq.bindings.popup, 'qq-skin', 'Restoring theme leaves popup untouched');
        await service.deletePreset('qq-skin');
        assert.equal((await service.getViewModel()).qq.bindings.popup, '', 'Deleting a package removes its QQ bindings');

        const materials = structuredClone(bundle);
        materials.manifest.id = 'qq-materials';
        materials.manifest.qq = { resources: [{ id: 'frame', library: 'avatar-frame', file: 'frame.png' }] };
        materials.files['frame.png'] = { mimeType: 'image/png', encoding: 'base64', content: 'AQID' };
        await service.importPrepared(await service.prepareImport(materials));
        assert.deepEqual(importedResources, [materials.manifest.qq], 'Workshop forwards declared materials through the QQ import boundary');
        await service.deletePreset('qq-materials');
        assert.equal(importedResources.length, 1, 'Deleting preset never calls a destructive QQ library operation');

        // 2) Skin CSS scoping & disposal
        await withGlobals({
            CSSStyleSheet: class {
                replaceSync(css) {
                    this.cssRules = [
                        { selectorText: ':scope', style: { cssText: css.includes('pink') ? 'color: pink;' : 'color: white;' } },
                        { selectorText: 'body, .yuzi-qq-nav', style: { cssText: 'border-radius: 12px;' } },
                        { selectorText: '.yuzi-qq-bubble::after, textarea::placeholder', style: { cssText: 'opacity: 0.6;' } },
                        { selectorText: '::before, .yuzi-qq-view::-webkit-scrollbar-thumb', style: { cssText: 'background: red;' } },
                        { selectorText: ':scope::before, :is(.a, .b)::after', style: { cssText: 'content: "";' } },
                        { selectorText: '.a + .b', style: { cssText: 'margin-top: 4px;' } },
                    ];
                }
            },
        }, async () => {
            await withGlobals({ document: undefined, window: undefined, requestAnimationFrame: undefined, cancelAnimationFrame: undefined, getComputedStyle: undefined }, async () => {
                installFakeDom();
                const { importContentPreset } = await importModule('modules/content-presets/import-export.js');
                const repository = await importModule('modules/content-presets/repository.js');
                const { prepareQQSkin } = await importModule('modules/content-presets/qq-skin.js');
                const preset = importContentPreset({
                    format: 'yuzi-beautify-preset', formatVersion: 3, apiVersion: 2,
                    manifest: { id: 'skin', items: [], displays: [], qq: { theme: { css: 'light.css', darkCss: 'dark.css' } } },
                    files: {
                        'light.css': { mimeType: 'text/css', encoding: 'text', content: ':scope { color: pink; }' },
                        'dark.css': { mimeType: 'text/css', encoding: 'text', content: ':scope { color: white; }' },
                    },
                });
                await repository.replacePresetRecord(preset);
                await repository.setQQBinding('theme', 'skin');
                const root = new FakeElement('div');
                root.removeAttribute = (name) => root._attributes.delete(name);
                const skin = await prepareQQSkin('theme', { mode: 'dark' });
                skin.apply(root);
                const scopedCss = root.querySelector('style').textContent;
                const token = root.getAttribute('data-qq-skin');
                const scopeAttr = `[data-qq-skin="${token}"]`;
                assert.match(scopedCss, /color: white/);
                assert.match(scopedCss, /\[data-qq-skin=/, 'Every rule is confined to this QQ root');
                assert.doesNotMatch(scopedCss, /:is\([^)]*::/, 'Pseudo-elements must never be wrapped inside :is(...)');
                assert.ok(scopedCss.includes(`${scopeAttr}.yuzi-qq-bubble::after, ${scopeAttr} .yuzi-qq-bubble::after`), 'Class pseudo-element matches root and descendants validly');
                assert.ok(scopedCss.includes(`${scopeAttr} textarea::placeholder`), 'Tag pseudo-element uses valid descendant combinator');
                assert.ok(!scopedCss.includes(`${scopeAttr}textarea`), 'Tag selector must never be concatenated directly onto scope attribute');
                assert.ok(scopedCss.includes(`${scopeAttr}::before, ${scopeAttr} ::before`), 'Bare pseudo-element matches root and descendants validly');
                assert.ok(scopedCss.includes(`${scopeAttr}.yuzi-qq-view::-webkit-scrollbar-thumb, ${scopeAttr} .yuzi-qq-view::-webkit-scrollbar-thumb`), 'Vendor pseudo-element is scoped validly');
                assert.ok(scopedCss.includes(`${scopeAttr}::before, ${scopeAttr}:is(.a, .b)::after, ${scopeAttr} :is(.a, .b)::after`), 'Top-level comma split preserves nested :is(...) commas and :scope::before');
                assert.ok(scopedCss.includes(`${scopeAttr} .a + .b {margin-top: 4px;}`) && !scopedCss.includes(`${scopeAttr}.a + .b`), 'Leading sibling combinator cannot escape outside QQ root');
                skin.dispose();
                assert.equal(root.querySelector('style'), null, 'Disposal removes authored CSS');
                await repository.setQQBinding('theme', '');
                assert.equal(await prepareQQSkin('theme'), null, 'Default theme adds no extra CSS');
            });
        });
    });
}

runSuite('qq-beautify-contract', [
    ['bundle import & validation', testBundleImportAndValidation],
    ['facade & fullscreen overlay integration', testFacadeAndOverlayIntegration],
    ['library outfits & deduplication', testLibraryOutfitsAndDeduplication],
    ['workshop & skin scoping', testWorkshopAndSkinScoping],
]);
