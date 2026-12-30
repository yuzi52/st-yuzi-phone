const assert = require('node:assert/strict');
(async () => {
    const { buildBuiltinTheaterSnapshot, getBuiltinImageCanvases } = await import('../modules/phone-theater/builtin/model.js');
    const { THEATER_SCENES } = await import('../modules/phone-theater/scenes/index.js');
    const { buildTableNavigationContext } = await import('../modules/table-navigation/catalog.js');
    const { buildTheaterSceneViewModel } = await import('../modules/phone-theater/data.js');
    const { buildTheaterScenePageHtml } = await import('../modules/phone-theater/templates.js');
    const fs = require('node:fs');
    const styles = fs.readFileSync('styles/phone-theater/index.css', 'utf8');
    const { FakeElement, installFakeDom } = require('./helpers/qq-ui-fixture.cjs');
    const { renderTheaterScene } = await import('../modules/phone-theater/render.js');
    installFakeDom();
    global.HTMLElement = FakeElement;
    const page = new FakeElement();
    let unrelatedReads = 0;
    const otherHeader = [{ toString() { unrelatedReads++; return '无关列'; } }];
    const calendar = {
        sheet_other: { name: '普通表', content: [otherHeader, ['内容']] },
        sheet_day: { name: '小日历表', content: [['日期', '与今天的关系', '内容'], ['2026-12-30', '今天', '今天的安排']] },
    };
    const navigationContext = buildTableNavigationContext(calendar);
    renderTheaterScene(page, 'calendar', {
        initialTableData: calendar, initialNavigationContext: navigationContext, navigationSheetKey: 'sheet_day',
    });
    assert.match(page.innerHTML, /今天的安排/);
    assert.equal(page.__phoneTheaterSceneState.navigationSheetKey, 'sheet_day');
    assert.equal(unrelatedReads, 0, '目录和小日历首屏都无需解析无关表头');
    for (const scene of THEATER_SCENES) {
        const sample = { sheet_main: { name: scene.primaryTableName, content: [['row_id'], ['1']] } };
        const navigation = buildTableNavigationContext(sample);
        const entry = navigation.targetBySheetKey.get('sheet_main');
        assert.equal(entry.sceneId, scene.id);
        assert.equal(navigation.theaterScenes[0].primarySheetKey, 'sheet_main');
        assert.equal(typeof scene.mountBuiltin === 'function', scene.id !== 'calendar', scene.id);
        assert.notEqual(typeof scene.mountBuiltin === 'function', typeof scene.renderContent === 'function',
            scene.id + ' 只能有一个负责显示的入口');
        const fallback = buildTheaterSceneViewModel({}, scene.id);
        assert.equal(fallback.available, false);
        assert.ok(buildTheaterScenePageHtml(fallback).includes(scene.emptyText), scene.id + ' 缺表仍有提示');
        const { styleFile, requiredClasses } = scene.contract;
        assert.ok(styles.includes(styleFile.replace('styles/phone-theater/', './')), styleFile);
        const css = fs.readFileSync(styleFile, 'utf8');
        for (const key of requiredClasses) assert.ok(css.includes('.' + key), styleFile + ' 缺少 ' + key);
    }
    const raw = { sheet_square: { name: '广场表', content: [['帖子ID', '发帖账号名', '图片描述', '视频描述'], ['old', '旧人', '旧图', ''], ['new', '新人', '新图', '新视频']] } };
    await checkMountedImages(raw);
    await checkSharedCover();
    const snapshot = buildBuiltinTheaterSnapshot(raw, 'sheet_square', 'square');
    assert.deepEqual(snapshot.rows.map(row => row[0]), ['new', 'old'], '用户先看到新动态');
    assert.equal(raw.sheet_square.content[1][0], 'old', '展示倒序不改变物理表');
    assert.deepEqual(snapshot.records.map(row => row.rowIndex), [1, 0], '编辑仍定位原始行');
    const canvases = getBuiltinImageCanvases(snapshot, snapshot.records[0]);
    assert.deepEqual(canvases.map(c => c.promptFields), [['发帖账号名', '图片描述'], ['发帖账号名', '视频描述']], '双画布不能混用描述');
    assert.deepEqual(canvases.map(c => c.canvas), ['image', 'video']);
    assert.equal(getBuiltinImageCanvases(snapshot, snapshot.records[1]).length, 1);
    assert.equal(getBuiltinImageCanvases(snapshot, { fields: {} }).length, 0, '没有描述不显示画布');
    const {createStableImageOwnershipTarget} = await import('../modules/image-generation/stable-image-ownership.js');
    const forum = buildBuiltinTheaterSnapshot({sheet_forum:{name:'论坛表',content:[['发帖账号名','帖子标题','帖子正文'],['网友','标题','内容']]}},'sheet_forum','forum');
    const cover = getBuiltinImageCanvases(forum, forum.records[0])[0];
    assert.doesNotThrow(()=>createStableImageOwnershipTarget({chatScope:'chat:one',physicalTable:'sheet_forum',identityFields:cover.stableIdentityFields,identityValues:forum.records[0].fields,canvas:'cover'}), '可选时间为空仍能建立安全归属');
    console.log('[theater-builtin-behavior] passed');
})().catch(error => { console.error(error); process.exitCode = 1; });

async function checkMountedImages(rawData) {
    const { mountBuiltinTheater } = await import('../modules/phone-theater/builtin/runtime.js');
    const { FakeElement } = require('./helpers/qq-ui-fixture.cjs');
    class ImageElement extends FakeElement {
        get firstElementChild() { return this.children[0]; }
    }
    document.createElement = tag => new ImageElement(tag);
    const page = document.createElement('div');
    let latest = structuredClone(rawData);
    let reads = 0;
    let update;
    let request;
    const loaded = [];
    const scene = {
        id: 'square',
        mountBuiltin(context) {
            function render() {
                const frame = document.createElement('div');
                frame.dataset.imageCanvas = 'image';
                frame.dataset.recordIndex = '0';
                context.root.replaceChildren(frame);
                context.mountImages();
            }
            render();
            return context.subscribe(render);
        },
    };
    const dispose = mountBuiltinTheater(page, {
        scene, rawData, sheetKey: 'sheet_square', lifecycle: { isActive: () => true },
    }, {
        getRawData() { reads++; return latest; },
        getChatScope: () => '模拟聊天',
        getSettings: () => ({ imageGeneration: { enabled: true, theaterEnabled: { square: true } } }),
        subscribeTables(callback) { update = callback; },
        subscribeSettings() {},
        imageService: {
            getState: input => ({ key: input.rowValues['帖子ID'], busy: false }),
            read(input) { loaded.push(input.rowValues['帖子ID']); },
            generate(input) { request = input; return { ok: true }; },
            subscribe: () => () => {},
        },
    });
    await new Promise(setImmediate);
    assert.deepEqual(loaded, ['new']);
    assert.equal(reads, 0, '首屏配图应复用正在显示的表，不重新导出数据库');
    latest.sheet_square.content.push(['next', '下一人', '另一张图', '']);
    update();
    assert.equal(reads, 1, '一次表更新只需读取一次');
    assert.deepEqual(loaded, ['new', 'next']);
    const button = page.querySelector('[data-theater-generate]');
    latest.sheet_square.content[3][2] = '已经修改';
    await button.click();
    assert.equal(request.rowValues['图片描述'], '另一张图');
    assert.equal(request.candidateRows[0]['图片描述'], '已经修改');
    assert.equal(request.requestContext.isStillCurrent(), false, '不能给改过描述的记录写入旧图');
    latest.sheet_square.content[3][2] = '另一张图';
    assert.equal(request.requestContext.isStillCurrent(), true);
    latest.sheet_square.content.push(['next', '另一人', '同名', '']);
    update();
    assert.equal(page.querySelector('[data-theater-generate]').disabled, true, '重复标识禁止生图');
    assert.equal(request.requestContext.isStillCurrent(), false);
    dispose();
    const readsAtDisposal = reads;
    update();
    assert.equal(reads, readsAtDisposal);
}

async function checkSharedCover() {
    const { createBuiltinImageController } = await import('../modules/phone-theater/builtin/image-controller.js');
    const { buildBuiltinTheaterSnapshot } = await import('../modules/phone-theater/builtin/model.js');
    const { createDeferred } = require('./helpers/deferred.cjs');
    const root = document.createElement('div');
    const pending = createDeferred();
    const controller = new AbortController();
    const snapshot = buildBuiltinTheaterSnapshot({
        sheet_forum: { name: '论坛表', content: [['帖子标题', '帖子正文'], ['甲', '文本'], ['乙', '其他']] },
    }, 'sheet_forum', 'forum');
    const frames = [1, 1, 0].map(index => {
        const frame = document.createElement('div');
        frame.dataset.imageCanvas = 'cover';
        frame.dataset.recordIndex = index;
        root.append(frame);
        return frame;
    });
    const images = createBuiltinImageController({
        root, signal: controller.signal, sceneId: 'forum',
        getChatScope: () => 'chat', isCurrent: () => true, getSettings: () => ({}),
        service: {
            read: input => input.rowValues['帖子标题'] === '甲' ? pending.promise : null,
            getState: input => ({ key: input.rowValues['帖子标题'] }),
            subscribe: () => () => {},
        },
    });
    images.mount(snapshot);
    await new Promise(setImmediate);
    let unrelatedChecks = 0;
    const contains = root.contains.bind(root);
    root.contains = node => {
        if (node === frames[2]) unrelatedChecks++;
        return contains(node);
    };
    pending.resolve({ imagePath: '甲.png' });
    await new Promise(setImmediate);
    assert.deepEqual(frames.map(frame => frame.querySelector('img').src), ['甲.png', '甲.png', undefined]);
    assert.equal(unrelatedChecks, 0, '单张图读取完成时只更新同帖的列表和详情');
    controller.abort();
}
