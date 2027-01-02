const path = require('node:path');
const { assert, ROOT, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');

async function testBeautifyAuthoringHandoff() {
    const imageDocs = readSource('玉子美化/docs/runtime/host-capabilities.md');
    assert.match(imageDocs, /互斥选择智慧姬或柏宝绘/, '作者文档应说明接口选择由小手机负责');
    assert.match(imageDocs, /制作期模拟不选择真实接口/, '模拟不得调用真实生图插件');

    const canvas = JSON.parse(readSource('玉子美化/examples/image-avatar/canvas.json'));
    const [
        { normalizePageItemHostCapabilities },
        { createContentPresetImageActions },
        { buildBundle, validateBundle },
        { importContentPreset, readbackContentPreset },
    ] = await Promise.all([
        importModule('modules/content-presets/display-contract.js'),
        importModule('modules/content-presets/image-actions.js'),
        importModule('玉子美化/tools/lib.mjs'),
        importModule('modules/content-presets/import-export.js'),
    ]);

    const target = { tableName: canvas.tableName, fields: [...new Set([...canvas.stableIdentityFields, ...canvas.promptFields])] };
    const normalized = normalizePageItemHostCapabilities({ target, imageGeneration: { canvases: [canvas] } });
    assert.deepEqual(normalized.imageGeneration.canvases[0], canvas);
    assert.throws(() => normalizePageItemHostCapabilities({ target, imageGeneration: { canvases: [{ ...canvas, promptSuffix: 1 }] } }));

    const actions = createContentPresetImageActions({
        declaration: { imageGeneration: { canvases: [canvas] } },
        imageGenerationService: { async generate() {}, async read() {} },
    });
    const types = readSource('玉子美化/docs/runtime/host-capabilities.d.ts');
    for (const name of Object.keys(actions)) {
        assert.ok(imageDocs.includes(name), `作者文档缺少宿主动作：${name}`);
        assert.ok(types.includes(`${name}(`), `作者类型缺少宿主动作：${name}`);
    }

    const handoff = readSource('docs/content-preset-authoring-handoff.md');
    const qqDocs = readSource('玉子美化/docs/runtime/qq-authoring-workflow.md');
    assert.ok(handoff.includes('qq-authoring-workflow.md'), '维护者交接必须登记 QQ 作者文档');
    for (const flag of ['--theme-css', '--theme-dark-css', '--popup-css', '--popup-dark-css', '--asset', '--resource', '--outfit', '--replace']) {
        assert.ok(qqDocs.includes(flag), `QQ 作者文档缺少 CLI 参数：${flag}`);
    }
    for (const term of ['manifest.qq', 'avatar-frame', 'bubble', 'profile-background', 'chat-background', 'padding', 'slice', 'radius', 'textColor']) {
        assert.ok(qqDocs.includes(term), `QQ 作者文档缺少合同说明：${term}`);
    }
    assert.match(qqDocs, /主题资源[\s\S]*人物图库|人物图库[\s\S]*主题资源/, 'QQ 作者文档必须区分主题资源与人物图库');
    assert.match(qqDocs, /不(?:得|能).*(?:位置|调度|生命周期|动画)|(?:位置|调度|生命周期|动画).*不(?:得|能)/, 'QQ 作者文档必须说明通知 CSS 的逻辑边界');
    assert.match(qqDocs, /真实小手机[\s\S]*待验收|待验收[\s\S]*真实小手机/, 'QQ 作者文档必须说明真实宿主验收边界');

    const packageJson = JSON.parse(readSource('玉子美化/package.json'));
    assert.match(packageJson.scripts?.['project:add-qq'] || '', /project-add-qq\.mjs/, '制作包必须公开 project:add-qq 命令');
    const qqBundle = await buildBundle(path.join(ROOT, '玉子美化/examples/qq-beautify/project.json'));
    assert.equal(qqBundle.manifest.items.length, 0, '纯 QQ 示例不得伪造表格 item');
    assert.deepEqual(qqBundle.manifest.displays, [], '纯 QQ 示例不得伪造展示应用');
    assert.ok(qqBundle.manifest.qq?.theme, '纯 QQ 示例必须包含主题声明');
    assert.ok(qqBundle.manifest.qq?.popup, '纯 QQ 示例必须包含通知浮窗声明');
    assert.ok(qqBundle.manifest.qq?.resources?.length >= 2, '纯 QQ 示例必须包含头像框和气泡人物素材');
    assert.ok(qqBundle.manifest.qq?.outfits?.length >= 1, '纯 QQ 示例必须包含人物装饰套装');
    assert.equal(validateBundle(qqBundle, { strict: true, tables: [] }).ok, true, '纯 QQ 示例必须通过制作端严格检查');

    const qqRecord = importContentPreset(qqBundle);
    assert.deepEqual(qqRecord.qq, qqBundle.manifest.qq, '宿主必须保留制作端生成的 QQ 声明');
    assert.deepEqual(readbackContentPreset(qqRecord).record.qq, qqRecord.qq, 'QQ 声明必须通过宿主导出回读');
}

runSuite('beautify-authoring-handoff', [
    ['beautify authoring handoff docs and examples', testBeautifyAuthoringHandoff],
]);
