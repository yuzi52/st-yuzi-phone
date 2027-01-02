const {
    assert,
    importFresh,
    readSource,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeElement, FakeDocument, FakeEvent } = require('./helpers/fake-dom.cjs');

function createMeasuredDocument({ viewportWidth = 390, viewportHeight = 600, measuredWidths = null, popupMeasure = false } = {}) {
    const doc = new FakeDocument();
    doc.defaultView = { innerWidth: viewportWidth, innerHeight: viewportHeight };
    const widths = measuredWidths ? [...measuredWidths] : null;
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = (tagName) => {
        const el = origCreate(tagName);
        if (widths) {
            const measuredWidth = widths.shift() || 0;
            el.widthReadCount = 0;
            el.getBoundingClientRect = () => {
                el.widthReadCount += 1;
                return { width: measuredWidth };
            };
        } else if (popupMeasure) {
            el.getBoundingClientRect = () => (
                el.className.includes('table-popup')
                    ? { width: 300, height: 120 }
                    : { width: 0, height: 0 }
            );
        }
        return el;
    };
    return doc;
}

function createRuntimeStubOptions(overrides = {}) {
    return {
        settingKey: 'fullscreenOverlay',
        normalizeSettings: (value) => value,
        readSnapshot: async () => ({}),
        createLayerRuntime: () => ({
            mount: () => ({}),
            clear() {},
            dispose() {},
            isMounted: () => true,
            isDisposed: () => false,
            getState: () => ({ mounted: true, disposed: false }),
        }),
        createRendererRegistry: () => new Map(),
        createScheduler: () => ({
            replace: () => true,
            append: () => true,
            clear() {},
            dispose() {},
            pause() {},
            resume() {},
            getState: () => ({}),
        }),
        createCoordinator: () => ({
            start: () => true,
            stop() {},
            suspendForChatChange: () => true,
            resumeWithBaseline: async () => true,
            getState: () => ({}),
        }),
        logger: { warn() {} },
        ...overrides,
    };
}

// --- 1. Scrolling Barrage Flow ---

async function createBarrageHarness(settings, { measuredWidths = [], viewportWidth = 390 } = {}) {
    const { createScrollingBarrageRenderer } = await importFresh(
        'modules/fullscreen-overlay/renderers/scrolling-barrage.js',
    );
    const documentRef = createMeasuredDocument({ viewportWidth, measuredWidths });
    const clock = createFakeClock(0);
    const layer = documentRef.createElement('div');
    let currentSettings = settings;
    const renderer = createScrollingBarrageRenderer({
        documentRef,
        layerRuntime: { mount: () => layer, getElement: () => layer },
        getSettings: () => currentSettings,
        nowFn: () => clock.now,
        setTimeoutFn: clock.setTimeout,
        clearTimeoutFn: clock.clearTimeout,
        animationTimeoutPaddingMs: 50,
    });
    return {
        clock,
        layer,
        renderer,
        setSettings(next) {
            currentSettings = next;
        },
    };
}

const BARRAGE_BASE = {
    maxConcurrent: 1,
    intervalMs: 500,
    durationMs: 20000,
    fontSizePx: 14,
    opacity: 0.86,
    palette: ['#FFFFFF'],
};

async function testBarrageMeasuredWidthTrackReuseAndDensityOwnership() {
    // Measured element width controls right-side handoff
    const measured = await createBarrageHarness(BARRAGE_BASE, { measuredWidths: [300, 300], viewportWidth: 390 });
    const measuredPlay = measured.renderer.play({ sourceId: 'live', items: ['短字', '第二条'] });
    await flushMicrotasks(8);
    assert.equal(measured.layer.children[0].widthReadCount, 1, '每条弹幕 append 后应只读取一次实际宽度');
    measured.clock.advance(500);
    await flushMicrotasks(8);
    measured.clock.advance(7833);
    await flushMicrotasks(8);
    assert.equal(measured.layer.children.length, 1, '300px 元素沿 390px + 110% 元素宽度路径移动时，8333ms 尚未完整进入');
    measured.clock.advance(1);
    await flushMicrotasks(8);
    assert.equal(measured.layer.children.length, 2, '入口时长必须按实际 300px 宽度与 CSS 100vw→-110% 路径计算');
    assert.equal(measured.layer.children[1].widthReadCount, 1, '复用轨道后的新弹幕也只能读取一次实际宽度');
    measured.renderer.clear();
    assert.equal((await measuredPlay).status, 'cleared');
    measured.renderer.dispose();

    // Density change keeps stable physical track owners
    const densitySettings = { ...BARRAGE_BASE, maxConcurrent: 6, areaPercent: 75 };
    const density = await createBarrageHarness(densitySettings, { measuredWidths: Array(7).fill(300), viewportWidth: 390 });
    const densityPlay = density.renderer.play({
        sourceId: 'live',
        items: Array.from({ length: 7 }, (_, i) => `固定轨道${i + 1}`),
    });
    await flushMicrotasks(8);
    for (let i = 0; i < 5; i += 1) {
        density.clock.advance(500);
        await flushMicrotasks(8);
    }
    assert.equal(density.layer.children.length, 6);
    assert.equal(density.layer.children.filter((el) => el.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-track-top') === '75%').length, 1);

    density.setSettings({ ...densitySettings, maxConcurrent: 3 });
    density.layer.children[2].dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    density.renderer.refreshSettings();
    density.clock.advance(500);
    await flushMicrotasks(8);
    assert.equal(density.layer.children.length, 5, '密度 6→3 后只释放旧物理槽 2，不得误认为分布槽 5 已空闲');
    assert.equal(
        density.layer.children.filter((el) => el.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-track-top') === '75%').length,
        1,
        '动态密度变化不得让不同 owner 同时占用相同的物理 top',
    );
    density.renderer.clear();
    assert.deepEqual(await densityPlay, { status: 'cleared', emittedCount: 6 });
    density.renderer.dispose();

    // Track reused before full traversal
    const reuse = await createBarrageHarness(BARRAGE_BASE);
    const reusePlay = reuse.renderer.play({ sourceId: 'live', items: ['第一条弹幕', '第二条弹幕'] });
    await flushMicrotasks(8);
    assert.equal(reuse.layer.children.length, 1);
    reuse.clock.advance(500);
    await flushMicrotasks(8);
    reuse.clock.advance(4500);
    await flushMicrotasks(8);
    assert.equal(reuse.layer.children.length, 2, '单轨弹幕完整进入右侧入口后必须复用轨道，不得等待 20 秒穿屏结束');
    for (const el of [...reuse.layer.children]) el.dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    assert.deepEqual(await reusePlay, { status: 'completed', emittedCount: 2 });
    reuse.renderer.dispose();
}

async function testBarrageHandoffDomCapPauseAbortAndArea() {
    // Play hands off after last item enters
    const handoff = await createBarrageHarness({ ...BARRAGE_BASE, maxConcurrent: 2 });
    let handoffResult = null;
    const handoffPlay = handoff.renderer.play({ sourceId: 'live', items: ['第一条弹幕', '第二条弹幕'] }).then((r) => (handoffResult = r));
    await flushMicrotasks(8);
    handoff.clock.advance(500);
    await flushMicrotasks(8);
    handoff.clock.advance(4500);
    await flushMicrotasks(8);
    assert.deepEqual(handoffResult, { status: 'completed', emittedCount: 2 }, '最后一条完整进入右侧入口后 play() 必须交还调度权');
    assert.equal(handoff.renderer.getActiveCount(), 2, 'play() 交接后，已发出的弹幕应继续动画而不是被提前销毁');
    for (const el of [...handoff.layer.children]) el.dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    await handoffPlay;
    assert.equal(handoff.renderer.getActiveCount(), 0);
    handoff.renderer.dispose();

    // Active DOM hard cap (18) independent from visual density (6)
    const cap = await createBarrageHarness({ ...BARRAGE_BASE, maxConcurrent: 6 });
    const capPlay = cap.renderer.play({ sourceId: 'live', items: Array.from({ length: 30 }, (_, i) => `弹幕${i + 1}`) });
    await flushMicrotasks(8);
    let peakActive = cap.renderer.getActiveCount();
    for (let step = 0; step < 38; step += 1) {
        cap.clock.advance(500);
        await flushMicrotasks(8);
        peakActive = Math.max(peakActive, cap.renderer.getActiveCount());
    }
    assert.equal(peakActive, 18, '视觉密度为 6 时允许轨道复用，但活动 DOM 必须受独立的 18 条硬上限保护');
    assert.equal(cap.renderer.getActiveCount(), 18);
    cap.layer.children[0].dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    await flushMicrotasks(8);
    assert.equal(cap.renderer.getActiveCount(), 18, '活动记录完成后应立即释放硬上限名额并继续流式发射');
    cap.renderer.clear();
    const capResult = await capPlay;
    assert.equal(capResult.status, 'cleared');
    assert.equal(capResult.emittedCount, 19);
    assert.equal(cap.renderer.getActiveCount(), 0);
    cap.renderer.dispose();

    // Pause freezes handoff, clear still settles
    const paused = await createBarrageHarness(BARRAGE_BASE);
    let pausedResult = null;
    const pausedPlay = paused.renderer.play({ sourceId: 'live', items: ['暂停中的弹幕'] }).then((r) => (pausedResult = r));
    await flushMicrotasks(8);
    paused.renderer.pause();
    paused.clock.advance(10000);
    await flushMicrotasks(8);
    assert.equal(pausedResult, null, '暂停期间不得完成入口交接');
    assert.equal(paused.renderer.getActiveCount(), 1);
    assert.equal(paused.layer.getAttribute('data-yuzi-phone-overlay-paused'), 'true');
    paused.renderer.clear();
    assert.deepEqual(await pausedPlay, { status: 'cleared', emittedCount: 1 });
    assert.equal(paused.renderer.getActiveCount(), 0);
    assert.equal(paused.layer.children.length, 0);
    paused.renderer.dispose();

    // Abort stops pending emission without destroying visible records
    const aborted = await createBarrageHarness(BARRAGE_BASE);
    const controller = new AbortController();
    const abortPlay = aborted.renderer.play({ sourceId: 'old-live', items: ['已经出现', '不得再出现'] }, { signal: controller.signal });
    await flushMicrotasks(8);
    aborted.clock.advance(500);
    await flushMicrotasks(8);
    controller.abort();
    assert.deepEqual(await abortPlay, { status: 'replaced', emittedCount: 1 }, 'Abort 必须尽快结束旧批次并阻止尚未发射的弹幕');
    assert.equal(aborted.renderer.getActiveCount(), 1, 'Abort 不应销毁已经出现在屏幕上的弹幕');
    aborted.clock.advance(10000);
    await flushMicrotasks(8);
    assert.equal(aborted.layer.children.length, 1);
    aborted.layer.children[0].dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    assert.equal(aborted.renderer.getActiveCount(), 0);
    aborted.renderer.dispose();

    // Area only changes new tracks (25% -> 75% -> 100% with 92% bottom safety)
    const areaSettings = { ...BARRAGE_BASE, maxConcurrent: 2, durationMs: 4000, areaPercent: 25 };
    const area = await createBarrageHarness(areaSettings);
    const oldPlay = area.renderer.play({ sourceId: 'live', items: ['旧区域一', '旧区域二'] });
    await flushMicrotasks(8);
    area.clock.advance(500);
    await flushMicrotasks(8);
    const oldTracks = area.layer.children
        .filter((el) => el.textContent.startsWith('旧区域'))
        .map((el) => el.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-track-top'));
    assert.deepEqual(oldTracks, ['8%', '25%'], '上方 25% 必须把用户选择的全部轨道压入顶部区域');

    area.setSettings({ ...areaSettings, areaPercent: 75 });
    area.renderer.refreshSettings();
    area.clock.advance(800);
    await flushMicrotasks(8);
    await oldPlay;

    const newPlay = area.renderer.play({ sourceId: 'live', items: ['新区域一', '新区域二'] });
    await flushMicrotasks(8);
    area.clock.advance(500);
    await flushMicrotasks(8);
    const newTracks = area.layer.children
        .filter((el) => el.textContent.startsWith('新区域'))
        .map((el) => el.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-track-top'));
    assert.deepEqual(newTracks, ['8%', '75%'], '修改为上方 75% 后，新弹幕必须立即使用更大的发送区域');
    assert.deepEqual(oldTracks, ['8%', '25%'], '已经出现的旧弹幕必须保留原路线并自然飞完');

    area.clock.advance(800);
    await flushMicrotasks(8);
    await newPlay;
    area.setSettings({ ...areaSettings, areaPercent: 100 });
    area.renderer.refreshSettings();
    const fullPlay = area.renderer.play({ sourceId: 'live', items: ['全屏一', '全屏二'] });
    await flushMicrotasks(8);
    area.clock.advance(500);
    await flushMicrotasks(8);
    assert.equal(
        area.layer.children.find((el) => el.textContent === '全屏二')?.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-track-top'),
        '92%',
        '全屏选项仍必须保留底部安全距离，避免文字被浏览器边缘裁切',
    );
    area.renderer.clear();
    await Promise.all([oldPlay, newPlay, fullPlay]);
    area.renderer.dispose();
}

async function testBarrageEternalLoopDefaultEnabledAndModelSwitch() {
    // 1. Repeats without blocking & replacement keeps visible items
    const eternal = await createBarrageHarness({ ...BARRAGE_BASE, maxConcurrent: 2, durationMs: 4000, eternalEnabled: true });
    const oldPlay = eternal.renderer.play({ sourceId: 'live', sheetKey: 'sheet_live', items: ['旧内容'] });
    await flushMicrotasks(8);
    eternal.clock.advance(1000);
    await flushMicrotasks(8);
    assert.deepEqual(await oldPlay, { status: 'completed', emittedCount: 1 }, '永恒弹幕的首轮完成入口交接后必须正常 resolve');
    assert.equal(eternal.layer.children.filter((el) => el.textContent === '旧内容').length, 2, '首轮交接后必须在后台开始下一轮');

    const newPlay = eternal.renderer.play({ sourceId: 'live', sheetKey: 'sheet_live', items: ['新内容'] });
    await flushMicrotasks(8);
    assert.ok(eternal.layer.children.some((el) => el.textContent === '旧内容'), '新内容接管循环时，已经可见的旧弹幕必须自然飞完');
    assert.ok(eternal.layer.children.some((el) => el.textContent === '新内容'), '新内容必须立即进入自己的首轮发射');

    eternal.clock.advance(2000);
    await flushMicrotasks(8);
    assert.deepEqual(await newPlay, { status: 'completed', emittedCount: 1 });
    assert.equal(eternal.layer.children.filter((el) => el.textContent === '旧内容').length, 2, '新内容接管后，旧循环不得继续发射新的旧内容');
    assert.ok(eternal.layer.children.filter((el) => el.textContent === '新内容').length >= 2, '新内容首轮完成后必须接管为新的后台循环');

    eternal.renderer.clear();
    eternal.clock.advance(10000);
    await flushMicrotasks(8);
    assert.equal(eternal.layer.children.length, 0, '清空必须停止永恒循环并移除当前内容');
    assert.equal(eternal.renderer.getActiveCount(), 0);
    eternal.renderer.dispose();

    // 2. Supports defaultEnabled, stops on model switch, respects explicit false
    const makeEternalRootSettings = (overrides = {}) => ({
        enabled: true,
        sourceEnabledBySheetKey: {},
        sourceModelBySheetKey: {},
        models: {
            'scrolling-barrage': { maxConcurrent: 2, intervalMs: 500, durationMs: 4000, fontSizePx: 14, opacity: 0.86, eternalEnabled: true, palette: ['#FFFFFF'] },
        },
        ...overrides,
    });
    const harness = await createBarrageHarness(makeEternalRootSettings());
    const firstPlay = harness.renderer.play({
        sourceId: 'live-table',
        sheetKey: 'sheet_live_new_chat',
        defaultEnabled: true,
        items: ['新聊天永恒弹幕'],
    });
    await flushMicrotasks(8);
    harness.clock.advance(1000);
    await flushMicrotasks(8);
    assert.deepEqual(await firstPlay, { status: 'completed', emittedCount: 1 });
    assert.equal(
        harness.layer.children.filter((el) => el.textContent === '新聊天永恒弹幕').length,
        2,
        '新聊天默认启用的直播表在 sourceEnabledBySheetKey 为空时也必须启动永恒弹幕循环',
    );

    harness.setSettings(makeEternalRootSettings({ sourceModelBySheetKey: { sheet_live_new_chat: 'table-popup' } }));
    harness.renderer.refreshSettings();
    const countAfterModelSwitch = harness.layer.children.filter((el) => el.textContent === '新聊天永恒弹幕').length;
    harness.clock.advance(10000);
    await flushMicrotasks(8);
    assert.equal(harness.layer.children.filter((el) => el.textContent === '新聊天永恒弹幕').length, 0, '已飞出的弹幕自然结束后，切走模型的源不得再继续发射新的永恒弹幕');
    assert.equal(countAfterModelSwitch, 2);

    harness.setSettings(makeEternalRootSettings({ sourceEnabledBySheetKey: { sheet_live_new_chat: false } }));
    const disabledPlay = harness.renderer.play({
        sourceId: 'live-table',
        sheetKey: 'sheet_live_new_chat',
        defaultEnabled: true,
        items: ['已关闭源'],
    });
    await flushMicrotasks(8);
    harness.clock.advance(1000);
    await flushMicrotasks(8);
    assert.deepEqual(await disabledPlay, { status: 'completed', emittedCount: 1 });
    assert.equal(harness.layer.children.filter((el) => el.textContent === '已关闭源').length, 1, '显式关闭的源不得启动永恒弹幕循环');
    harness.renderer.dispose();

    // 3. Runtime passes defaultEnabled and stops old loop when switching renderers
    const { createFullscreenOverlayRuntime } = await importFresh('modules/fullscreen-overlay/runtime.js');
    let currentModelId = 'scrolling-barrage';
    let runtimeSettings = {
        enabled: true,
        sourceEnabledBySheetKey: {},
        sourceOrder: ['sheet_live_new'],
        sourceModelBySheetKey: {},
        models: { 'scrolling-barrage': { eternalEnabled: true }, 'table-popup': {} },
    };
    const scheduledBatches = [];
    const loopStops = [];
    const liveAdapter = {
        id: 'live-table',
        modelId: 'scrolling-barrage',
        defaultEnabled: true,
        getSignature: () => 'sig-1',
        readEvents: () => [{ text: '直播弹幕' }],
    };
    const runtime = createFullscreenOverlayRuntime(createRuntimeStubOptions({
        getSettings: () => runtimeSettings,
        readSnapshot: async () => ({ sheet_live_new: { name: '直播表', content: [['剧情弹幕串'], ['弹幕']] } }),
        registry: { get: () => liveAdapter },
        buildSourceCatalog: () => [{
            sheetKey: 'sheet_live_new',
            tableName: '直播表',
            sourceId: 'live-table',
            modelId: currentModelId,
            modelIds: ['scrolling-barrage', 'table-popup'],
            supported: true,
            enabled: true,
        }],
        createRendererRegistry: () => new Map([
            ['scrolling-barrage', { id: 'scrolling-barrage', play: async () => ({ status: 'completed', emittedCount: 1 }), stopLoop: () => loopStops.push('scrolling-barrage'), refreshSettings() {}, clear() {}, dispose() {} }],
            ['table-popup', { id: 'table-popup', play: async () => ({ status: 'completed', emittedCount: 1 }), refreshSettings() {}, clear() {}, dispose() {} }],
        ]),
        createScheduler: () => ({ replace: (batches) => { scheduledBatches.push(batches); return true; }, clear() {}, dispose() {}, getState: () => ({}) }),
    }));
    try {
        runtime.start();
        await flushMicrotasks(8);
        assert.equal((await runtime.testSelectedSources()).ok, true);
        assert.equal(scheduledBatches[0][0].defaultEnabled, true, 'runtime 必须把 adapter.defaultEnabled 透传给 batch');
        const stopsBeforeSwitch = loopStops.length;
        currentModelId = 'table-popup';
        runtimeSettings = { ...runtimeSettings, sourceModelBySheetKey: { sheet_live_new: 'table-popup' } };
        runtime.refreshSettings(runtimeSettings);
        assert.equal((await runtime.testSelectedSources()).ok, true);
        assert.ok(loopStops.length > stopsBeforeSwitch, '来源切换到其他渲染器时，runtime 必须停止原 scrolling-barrage 循环');
    } finally {
        runtime.stop();
    }
}

// --- 2. Table Popup Flow ---

async function testTablePopupFlowAndContracts() {
    const indexSource = readSource('modules/fullscreen-overlay/index.js');
    assert.match(indexSource, /createGenericTableSourceAdapter/u);
    assert.match(indexSource, /createTablePopupRenderer/u);
    assert.match(indexSource, /\[TABLE_POPUP_MODEL_ID,\s*popupRenderer\]/u);
    const popupRendererStart = indexSource.indexOf('const popupRenderer');
    const popupRendererWiring = indexSource.slice(popupRendererStart, indexSource.indexOf('return new Map', popupRendererStart));
    assert.match(popupRendererWiring, /acquireMediaRender:\s*acquireQQMediaRender/u, '生产入口必须把 QQ 头像媒体租约接入弹窗渲染器');

    const css = readSource('styles/fullscreen-overlay/00-runtime.css');
    assert.match(css, /\.yuzi-phone-fullscreen-overlay-table-popup\s*\{/u);
    assert.match(css, /grid-template-columns:\s*repeat\(/u);
    assert.match(css, /pointer-events:\s*none/u);
    assert.match(css, /white-space:\s*pre-wrap/u, '完整长文本不得被单行截断');
    assert.match(css, /\.yuzi-phone-fullscreen-overlay-message-notification/u);
    assert.match(css, /\.yuzi-phone-fullscreen-overlay-message-notification-avatar/u);
    assert.doesNotMatch(
        css.match(/\.yuzi-phone-fullscreen-overlay-table-popup\s*\{[^}]*\}/su)?.[0] || '',
        /\b(?:border|box-shadow)\s*:/u,
        '普通表格弹窗外框必须保持无边框无阴影',
    );

    const { createTablePopupRenderer } = await importFresh('modules/fullscreen-overlay/renderers/table-popup.js');
    const documentRef = createMeasuredDocument({ viewportWidth: 800, viewportHeight: 600, popupMeasure: true });

    // Random placement with concurrency cap
    const layer = documentRef.createElement('div');
    const clock = createFakeClock(0);
    const randomValues = [0, 0, 1, 1, 0.5, 0.5];
    const renderer = createTablePopupRenderer({
        documentRef,
        layerRuntime: { mount: () => layer, getElement: () => layer },
        getSettings: () => ({
            maxConcurrent: 2,
            placementMode: 'random',
            areaPercent: 75,
            intervalMs: 200,
            durationMs: 4000,
            columnCount: 2,
            sizePreset: 'large',
            borderRadiusPx: 20,
            backgroundColor: '#123456',
            opacity: 0.94,
        }),
        random: () => randomValues.shift() ?? 0.5,
        setTimeoutFn: clock.setTimeout,
        clearTimeoutFn: clock.clearTimeout,
    });

    const play = renderer.play({
        sourceId: 'generic-table',
        sheetKey: 'sheet_square',
        items: [
            { cells: [{ label: '标题', value: '第一条' }, { label: '备注', value: '' }] },
            { cells: [{ label: '标题', value: '第二条' }, { label: '正文', value: '完整内容' }] },
            { cells: [{ label: '标题', value: '第三条' }] },
        ],
    });
    await flushMicrotasks(8);
    assert.equal(layer.children.length, 1, '首张卡片必须立即出现');
    const first = layer.children[0];
    assert.equal(first.className, 'yuzi-phone-fullscreen-overlay-table-popup');
    assert.equal(first.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-popup-columns'), '2');
    assert.equal(first.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-popup-background'), 'rgba(18, 52, 86, 0.94)');
    assert.equal(first.children[0].children[0].textContent, '标题');
    assert.equal(first.children[0].children[1].textContent, '第一条');
    assert.equal(first.children[1].children[1].textContent, '—');
    assert.equal(first.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-popup-value-size'), '16.24px');

    clock.advance(200);
    await flushMicrotasks(8);
    assert.equal(layer.children.length, 2);
    clock.advance(400);
    await flushMicrotasks(8);
    assert.equal(layer.children.length, 2);
    clock.advance(3400);
    await flushMicrotasks(8);
    assert.equal(layer.children.length, 2);
    clock.advance(200);
    await flushMicrotasks(8);
    assert.deepEqual(await play, { status: 'completed', emittedCount: 3 });

    renderer.pause();
    assert.equal(layer.getAttribute('data-yuzi-phone-overlay-paused'), 'true');
    renderer.resume();
    assert.equal(layer.hasAttribute('data-yuzi-phone-overlay-paused'), false);
    renderer.clear();
    assert.equal(layer.children.length, 0);
    assert.equal(renderer.getActiveCount(), 0);
    renderer.dispose();

    // Centered placement
    const centeredLayer = documentRef.createElement('div');
    const centeredClock = createFakeClock(0);
    const centeredRenderer = createTablePopupRenderer({
        documentRef,
        layerRuntime: { mount: () => centeredLayer, getElement: () => centeredLayer },
        getSettings: () => ({
            maxConcurrent: 6,
            placementMode: 'center',
            areaPercent: 50,
            intervalMs: 0,
            durationMs: 1000,
            columnCount: 1,
            sizePreset: 'normal',
            borderRadiusPx: 20,
            backgroundColor: '#FFFFFF',
            opacity: 0.94,
        }),
        setTimeoutFn: centeredClock.setTimeout,
        clearTimeoutFn: centeredClock.clearTimeout,
    });
    const centeredPlay = centeredRenderer.play({
        sourceId: 'generic-table',
        sheetKey: 'sheet_centered',
        items: [{ cells: [{ label: '标题', value: '第一张' }] }, { cells: [{ label: '标题', value: '第二张' }] }],
    });
    await flushMicrotasks(8);
    assert.equal(centeredLayer.children.length, 1);
    const centeredCard = centeredLayer.children[0];
    assert.equal(centeredCard.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-popup-left'), '250px');
    assert.equal(centeredCard.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-popup-top'), '114px');
    assert.equal(centeredCard.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-popup-transform-origin'), 'center center');
    centeredClock.advance(1000);
    await flushMicrotasks(8);
    assert.equal(centeredLayer.children.length, 1);
    centeredClock.advance(1180);
    await flushMicrotasks(8);
    assert.deepEqual(await centeredPlay, { status: 'completed', emittedCount: 2 });
    centeredRenderer.dispose();

    // QQ message notification & media lease release
    const notificationLayer = documentRef.createElement('div');
    const notificationClock = createFakeClock(0);
    let releasedAvatarCount = 0;
    const notificationRenderer = createTablePopupRenderer({
        documentRef,
        layerRuntime: { mount: () => notificationLayer, getElement: () => notificationLayer },
        getSettings: () => ({
            maxConcurrent: 1,
            placementMode: 'center',
            areaPercent: 25,
            intervalMs: 0,
            durationMs: 1000,
            columnCount: 2,
            sizePreset: 'normal',
            borderRadiusPx: 20,
            backgroundColor: '#FFFFFF',
            opacity: 0.94,
        }),
        async acquireMediaRender(assetId) {
            assert.equal(assetId, 'avatar-1');
            return { url: 'blob:avatar-1', release() { releasedAvatarCount += 1; } };
        },
        setTimeoutFn: notificationClock.setTimeout,
        clearTimeoutFn: notificationClock.clearTimeout,
    });
    const notificationPlay = notificationRenderer.play({
        sourceId: 'qq',
        sheetKey: 'qq',
        items: [{ kind: 'message-notification', senderName: '林知夏', avatarAssetId: 'avatar-1', text: '林知夏给你发了1条消息' }],
    });
    await flushMicrotasks(8);
    assert.equal(notificationLayer.children.length, 1);
    const notificationCard = notificationLayer.children[0];
    assert.match(notificationCard.className, /yuzi-phone-fullscreen-overlay-message-notification/u);
    assert.equal(notificationCard.children[0].children[0].src, 'blob:avatar-1');
    assert.equal(notificationCard.children[1].textContent, '林知夏给你发了1条消息');
    notificationClock.advance(1180);
    await flushMicrotasks(8);
    assert.deepEqual(await notificationPlay, { status: 'completed', emittedCount: 1 });
    assert.equal(releasedAvatarCount, 1, 'QQ 弹窗消失后必须释放头像媒体租约');
    notificationRenderer.dispose();
}

// --- 3. Inline Table Popup Flow ---

async function testInlineTablePopupFlowAndIntegration() {
    const [
        { createInlineTablePopupRenderer },
        { createFullscreenOverlayRuntime },
        { createFullscreenOverlayScheduler },
        { createOverlaySourceRegistry },
        { createGenericTableSourceAdapter },
        { buildOverlaySourceCatalog },
        { normalizeFullscreenOverlaySettings },
        { createReviewResultCoordinator },
    ] = await Promise.all([
        importFresh('modules/fullscreen-overlay/renderers/inline-table-popup.js'),
        importFresh('modules/fullscreen-overlay/runtime.js'),
        importFresh('modules/fullscreen-overlay/scheduler.js'),
        importFresh('modules/fullscreen-overlay/source-registry.js'),
        importFresh('modules/fullscreen-overlay/sources/generic-table.js'),
        importFresh('modules/fullscreen-overlay/source-catalog.js'),
        importFresh('modules/fullscreen-overlay/settings.js'),
        importFresh('modules/fullscreen-overlay/review-result-coordinator.js'),
    ]);

    const doc = new FakeDocument();
    const parent = doc.createElement('div');
    const text = doc.createElement('div');
    const foreign = doc.createElement('div');
    parent.appendChild(text);
    parent.appendChild(foreign);
    text.after = (node) => {
        parent.insertBefore(node, text.nextElementSibling);
    };
    let target = { element: text, messageId: 0 };

    const renderer = createInlineTablePopupRenderer({
        documentRef: doc,
        getSettings: () => ({}),
        getTarget: () => target,
    });
    const batch = (key, value) => ({ inlineGroupKey: key, sheetKey: 'sheet_1', items: [{ cells: [{ label: '内容', value }] }] });
    await renderer.play(batch('a', '一'));
    assert.equal(parent.children.length, 3);
    const first = parent.children[1];
    assert.equal(first.className, 'yuzi-phone-inline-table-popup-container');
    await renderer.play(batch('a', '二'));
    assert.equal(first.children.length, 2, '同一批次不同来源连续追加');
    await renderer.play(batch('b', '三'));
    assert.equal(parent.children.length, 3);
    assert.equal(parent.children[1].children.length, 1, '新批次替换旧组');
    assert.equal(parent.children[2], foreign, '不删除外部节点');
    renderer.clear();
    assert.equal(parent.children.length, 2);
    const aborted = new AbortController();
    aborted.abort();
    await renderer.play(batch('c', '四'), { signal: aborted.signal });
    assert.equal(parent.children.length, 2);
    target = null;
    await assert.rejects(renderer.play(batch('d', '五')), /no-ai-message/);
    renderer.dispose();

    // Full runtime + scheduler + adapter + inline renderer integration
    let config = normalizeFullscreenOverlaySettings({
        enabled: true,
        sourceOrder: ['sheet_b', 'sheet_a'],
        sourceModelBySheetKey: { sheet_a: 'inline-table-popup', sheet_b: 'inline-table-popup' },
    });
    const snapshot = { sheet_a: { name: 'A', content: [['内容'], ['甲']] }, sheet_b: { name: 'B', content: [['内容'], ['乙']] } };
    target = { element: text, messageId: 0 };
    let scheduled;
    let invalidation;
    let reviewSubscriber;
    const runtime = createFullscreenOverlayRuntime({
        getSettings: () => config,
        normalizeSettings: normalizeFullscreenOverlaySettings,
        readSnapshot: () => snapshot,
        getInlineTarget: () => target,
        registry: createOverlaySourceRegistry([createGenericTableSourceAdapter()]),
        buildSourceCatalog: buildOverlaySourceCatalog,
        subscribeInlineInvalidation: (callback) => { invalidation = callback; return () => { invalidation = null; }; },
        createRendererRegistry: ({ getSettings, getInlineEpoch }) => new Map([
            ['inline-table-popup', createInlineTablePopupRenderer({ documentRef: doc, getSettings, getInlineEpoch, getTarget: () => target })],
        ]),
        createScheduler: (options) => (scheduled = createFullscreenOverlayScheduler({ ...options, documentRef: doc, sourceGapMs: 0 })),
        createCoordinator: ({ onStableSnapshot }) => createReviewResultCoordinator({
            onStableSnapshot,
            subscribeResults: (callback) => { reviewSubscriber = callback; return () => { reviewSubscriber = null; }; },
        }),
    });
    try {
        runtime.start();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal((await runtime.testSelectedSources()).ok, true);
        await scheduled.whenIdle();
        assert.deepEqual(parent.children[1].children.map((card) => card.children[0].children[1].textContent), ['乙', '甲']);
        scheduled.pause();
        await runtime.testSelectedSources();
        invalidation();
        scheduled.resume();
        await scheduled.whenIdle();
        assert.equal(parent.children.length, 2, '清理后排队旧批次不能复活');
        target = null;
        assert.equal((await runtime.testSelectedSources()).reason, 'no-ai-message');
        config.enabled = false;
        runtime.refreshSettings();
        assert.equal(invalidation, null);
        assert.equal(reviewSubscriber, null);
        assert.equal((await runtime.testSelectedSources()).reason, 'disabled');
    } finally {
        runtime.stop();
    }
}

// --- 4. Dynamic Content Preset Display Runtime & QQ Integration ---

async function testContentPresetDisplayRuntimeAndQQIntegration() {
    const { createFullscreenOverlayRuntime } = await importFresh('modules/fullscreen-overlay/runtime.js');

    // Dynamic content preset display runtime
    let invalidate;
    let invalidations = 0;
    const dynamicRenderer = {
        batches: [],
        async play(batch) { this.batches.push(batch); return { emittedCount: batch.items.length }; },
        dispose() {},
        clear() {},
        invalidateInline() { invalidations += 1; },
    };
    const display = {
        modelId: 'content-preset-display:preset:combo',
        presetId: 'preset',
        displayId: 'combo',
        display: { id: 'combo', kind: 'inline', name: '人物任务总览' },
        targetSheetKeys: ['sheet_people', 'sheet_tasks'],
    };
    const displayAdapter = {
        id: 'content-preset-display',
        modelId: 'content-preset-display',
        modelIds: [],
        defaultEnabled: true,
        matches: () => true,
        getSignature: (ctx) => JSON.stringify(ctx.rawData),
        readEvents: (ctx) => [{ customDisplay: ctx.customDisplay, tables: ctx.customDisplay.targetSheetKeys.map((sheetKey) => ({ sheetKey })) }],
    };
    let resolveDynamicCalls = 0;
    const displayRuntime = createFullscreenOverlayRuntime(createRuntimeStubOptions({
        getSettings: () => ({ enabled: true, sourceEnabledBySheetKey: { [display.modelId]: true }, sourceModelBySheetKey: { [display.modelId]: display.modelId }, models: {} }),
        buildSourceCatalog: () => [{
            sheetKey: display.modelId,
            tableName: '人物任务总览',
            sourceId: 'content-preset-display',
            modelId: display.modelId,
            modelIds: [display.modelId],
            supported: true,
            enabled: true,
            customDisplay: display,
            targetSheetKeys: display.targetSheetKeys,
        }],
        registry: { get: () => displayAdapter },
        resolveDynamicRenderer(rendererId) {
            resolveDynamicCalls += 1;
            return rendererId === display.modelId ? dynamicRenderer : null;
        },
        createScheduler: ({ resolveRenderer }) => ({
            async replace(batches) {
                for (const batch of batches) await resolveRenderer(batch.rendererId)?.play(batch, {});
                return true;
            },
            async append(batches) { return this.replace(batches); },
            clear() {},
            dispose() {},
            getState: () => ({}),
        }),
        subscribeInlineInvalidation: async (callback) => { invalidate = callback; return () => {}; },
    }));
    try {
        displayRuntime.start();
        const snapshot = {
            sheet_people: { name: '人物表', content: [['ID', '姓名'], ['p1', 'Alice']] },
            sheet_tasks: { name: '任务表', content: [['ID', '标题'], ['t1', '找猫']] },
        };
        const result = await displayRuntime.testSelectedSources(snapshot);
        assert.equal(result.ok, true);
        assert.equal(dynamicRenderer.batches.length, 1);
        assert.equal(resolveDynamicCalls, 1);
        assert.equal(dynamicRenderer.batches[0].customDisplay, display);
        assert.equal(dynamicRenderer.batches[0].snapshot, snapshot);
        assert.deepEqual(dynamicRenderer.batches[0].targetSheetKeys, ['sheet_people', 'sheet_tasks']);
        const before = invalidations;
        invalidate();
        assert.equal(invalidations, before + 1);
    } finally {
        displayRuntime.stop();
    }

    // QQ proactive & manual test integration
    let sourceListener = null;
    let unsubscribed = false;
    const qqAdapter = {
        id: 'qq',
        modelId: 'table-popup',
        modelIds: ['table-popup'],
        defaultEnabled: true,
        getSignature: () => 'qq',
        readEvents: (ctx) => ctx.events || [],
        readTestEvents: async () => [{ kind: 'message-notification', senderName: '测试人物', text: '测试人物给你发了1条消息' }],
        subscribe(listener) {
            sourceListener = listener;
            return () => { unsubscribed = true; sourceListener = null; };
        },
    };
    const replaceCalls = [];
    const appendCalls = [];
    const qqRuntime = createFullscreenOverlayRuntime(createRuntimeStubOptions({
        getSettings: () => ({
            fullscreenOverlay: {
                enabled: true,
                sourceEnabledBySheetKey: { qq: true },
                sourceOrder: ['qq'],
                sourceModelBySheetKey: { qq: 'table-popup' },
                models: { 'table-popup': {} },
            },
        }),
        registry: { list: () => [qqAdapter], get: (id) => (id === 'qq' ? qqAdapter : null) },
        buildSourceCatalog: () => [{ sheetKey: 'qq', tableName: 'QQ', sourceId: 'qq', modelId: 'table-popup', modelIds: ['table-popup'], supported: true, enabled: true }],
        createRendererRegistry: () => new Map([['table-popup', { play: async () => ({ status: 'completed' }), clear() {}, dispose() {} }]]),
        createScheduler: () => ({
            replace(batches) { replaceCalls.push(batches); return true; },
            append(batches) { appendCalls.push(batches); return true; },
            clear() {},
            dispose() {},
            pause() {},
            resume() {},
            getState: () => ({}),
        }),
    }));
    try {
        qqRuntime.start();
        await flushMicrotasks(12);
        assert.equal(typeof sourceListener, 'function');
        assert.equal(qqRuntime.getState().suspended, false);

        await sourceListener([{ kind: 'message-notification', senderName: '林知夏', text: '林知夏给你发了1条消息' }]);
        assert.equal(appendCalls.length, 1);
        assert.equal(appendCalls[0][0].sourceId, 'qq');
        assert.equal(appendCalls[0][0].rendererId, 'table-popup');
        assert.equal(appendCalls[0][0].items[0].senderName, '林知夏');

        const testResult = await qqRuntime.testSelectedSources({});
        assert.equal(testResult.ok, true);
        assert.equal(replaceCalls.at(-1)[0].sourceId, 'qq');
        assert.equal(replaceCalls.at(-1)[0].items[0].text, '测试人物给你发了1条消息');
    } finally {
        qqRuntime.stop();
    }
    assert.equal(unsubscribed, true);
}

// --- 5. Content Preset Combination Review ---

async function testContentPresetCombinationReview() {
    const { createFullscreenOverlayRuntime } = await importFresh('modules/fullscreen-overlay/runtime.js');

    const createReviewMetadata = (sessionKey = 'floor-1') => ({
        reviewResult: { chatKey: 'chat-alpha', sessionKey },
        changedSheetKeys: ['sheet_alpha', 'sheet_beta'],
        changedRowsBySheetKey: {
            sheet_alpha: { rowIndexes: [0], rowIds: ['alpha-1'] },
            sheet_beta: { rowIndexes: [0], rowIds: ['beta-1'] },
        },
    });
    const createEntry = ({ sheetKey, sourceId, targetSheetKeys, label }) => ({
        sheetKey,
        sourceId,
        tableName: label,
        enabled: true,
        supported: true,
        modelId: 'custom-preset-renderer',
        targetSheetKeys,
        customDisplay: { display: { kind: 'popup' } },
    });

    async function createReviewHarness(allEntries, getCatalog) {
        const replacements = [];
        const adapters = new Map();
        let emitStableSnapshot = null;
        const snapshot = {
            sheet_alpha: { name: '甲表', header: ['id', '内容'], content: [['alpha-1', '甲表内容']] },
            sheet_beta: { name: '乙表', header: ['id', '内容'], content: [['beta-1', '乙表内容']] },
        };
        for (const entry of allEntries) {
            adapters.set(entry.sourceId, {
                id: entry.sourceId,
                modelId: 'custom-preset-renderer',
                getSignature: (ctx) => JSON.stringify((entry.targetSheetKeys || [entry.sheetKey]).map((k) => ctx.snapshot[k]?.content || [])),
                readEvents: () => [{ text: `展示：${entry.tableName}` }],
            });
        }
        const runtime = createFullscreenOverlayRuntime(createRuntimeStubOptions({
            getSettings: () => ({ enabled: true, models: {} }),
            readSnapshot: () => snapshot,
            buildSourceCatalog: () => getCatalog(),
            registry: { get: (id) => adapters.get(id) || null, list: () => [] },
            createRendererRegistry: () => new Map([['custom-preset-renderer', { clear() {}, dispose() {}, refreshSettings() {}, pause() {}, resume() {} }]]),
            createScheduler: () => ({ async replace(batches) { replacements.push(batches); return true; }, clear() {}, dispose() {}, getState: () => ({}) }),
            createCoordinator: ({ onStableSnapshot }) => {
                emitStableSnapshot = onStableSnapshot;
                return { start: () => true, suspendForChatChange() {}, resumeWithBaseline: async () => true, stop() {}, getState: () => ({}) };
            },
        }));
        runtime.start('combination-review-contract');
        await flushMicrotasks(12);
        replacements.length = 0;
        return {
            replacements,
            runtime,
            async review(metadata = createReviewMetadata()) {
                const accepted = await emitStableSnapshot(snapshot, metadata);
                await flushMicrotasks(12);
                return accepted;
            },
        };
    }

    const combo = createEntry({ sheetKey: 'content-preset:weekly-summary', sourceId: 'content-preset:weekly-summary', targetSheetKeys: ['sheet_alpha', 'sheet_beta'], label: '甲乙组合弹窗' });
    const single = createEntry({ sheetKey: 'sheet_alpha', sourceId: 'content-preset:alpha', targetSheetKeys: ['sheet_alpha'], label: '甲表单表弹窗' });
    const replacement = createEntry({ sheetKey: 'sheet_beta', sourceId: 'content-preset:beta-replacement', targetSheetKeys: ['sheet_beta'], label: '乙表替换后的单表弹窗' });

    // 1. Combination schedules once when both targets change
    const h1 = await createReviewHarness([combo], () => [combo]);
    try {
        assert.equal(await h1.review(), true);
        assert.equal(h1.replacements.length, 1);
        assert.deepEqual(h1.replacements[0].map((b) => b.sheetKey), ['content-preset:weekly-summary']);
    } finally {
        h1.runtime.stop('test-cleanup');
    }

    // 2. Single and combination each schedule once
    const h2 = await createReviewHarness([single, combo], () => [single, combo]);
    try {
        assert.equal(await h2.review(), true);
        assert.equal(h2.replacements.length, 1);
        assert.deepEqual(h2.replacements[0].map((b) => b.sheetKey).sort(), ['content-preset:weekly-summary', 'sheet_alpha']);
    } finally {
        h2.runtime.stop('test-cleanup');
    }

    // 3. Stops after source replacement or revocation
    let activeCatalog = [combo];
    const h3 = await createReviewHarness([combo, replacement], () => activeCatalog);
    try {
        activeCatalog = [replacement];
        assert.equal(await h3.review(createReviewMetadata('floor-replaced')), true);
        assert.deepEqual(h3.replacements[0].map((b) => b.sheetKey), ['sheet_beta']);

        activeCatalog = [];
        assert.equal(await h3.review(createReviewMetadata('floor-revoked')), true);
        assert.equal(h3.replacements.length, 1);
    } finally {
        h3.runtime.stop('test-cleanup');
    }
}

runSuite('fullscreen-overlay-flows', [
    ['barrage measured width, density track ownership, and track reuse', testBarrageMeasuredWidthTrackReuseAndDensityOwnership],
    ['barrage handoff, 18-DOM hard cap, pause, abort, and area bounds', testBarrageHandoffDomCapPauseAbortAndArea],
    ['barrage eternal loop, defaultEnabled, and model switch teardown', testBarrageEternalLoopDefaultEnabledAndModelSwitch],
    ['table popup flow, placement modes, CSS/wiring contracts, and QQ avatar lease', testTablePopupFlowAndContracts],
    ['inline table popup rendering, isolation, invalidation, and full runtime flow', testInlineTablePopupFlowAndIntegration],
    ['content preset dynamic display runtime and QQ proactive integration', testContentPresetDisplayRuntimeAndQQIntegration],
    ['content preset combination review deduplication, replacement, and revocation', testContentPresetCombinationReview],
]);
