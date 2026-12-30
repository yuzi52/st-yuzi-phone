const assert = require('node:assert/strict');
const fs = require('node:fs');

async function main() {
    const { createProfileImages } = await import('../modules/qq-v2/ui/profile-images.js');
    const { createProfilePages } = await import('../modules/qq-v2/ui/profile-pages.js');
    const app = fs.readFileSync('modules/qq-v2/ui/app.js', 'utf8');
    const library = app.slice(app.indexOf('const uploadImageLibraryAsset ='), app.indexOf('const openStickerUploadDialog ='));
    const profile = fs.readFileSync('modules/qq-v2/ui/profile-images.js', 'utf8');
    for (const body of [profile, library]) {
        assert.match(body, /pickImageFiles\(/);
        assert.doesNotMatch(body, /pickImageFile\(|cropPreset|cropTitle|compress\s*:|fetch\(dataUrl\)|fileToDataUrl/);
    }
    assert.match(library, /facade\.intent\.saveImageLibraryAssets\(/);
    assert.doesNotMatch(library, /multiple:\s*false/);
    assert.match(profile, /multiple:\s*false/);

    let input;
    global.window = new EventTarget();
    global.document = {
        createElement: () => Object.assign(new EventTarget(), { style: {}, click() {}, remove() {} }),
        body: { appendChild(node) { input = node; } },
    };
    const saved = [], patches = [], errors = [];
    const facade = { intent: {
        async saveMedia({ media }) { saved.push(media); return { ok: true, media: { assetId: 'original' } }; },
        async updatePrivateProfile(data) { patches.push(['private', data]); return { ok: true }; },
        async updateGroupProfile(data) { patches.push(['group', data]); return { ok: true }; },
    } };
    const images = createProfileImages({
        facade, profiles: createProfilePages({ facade }), report: error => errors.push(error),
        getConversation: async id => ({ kind: id }), getRenderEpoch: () => 1,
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
        await new Promise(resolve => setImmediate(resolve));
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
}
main().then(() => console.log('[qq-avatar-upload-quality-contract] passed')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
