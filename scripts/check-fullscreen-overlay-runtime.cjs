const vm = require('node:vm');
const {
    assert,
    importFresh,
    readSource,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeDocument, FakeEvent } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

function createInspectableClock() {
    const clock = createFakeClock(0);
    const dueById = new Map();
    return {
        get now() { return clock.now; },
        pendingCount: () => clock.pendingCount(),
        advance: (ms) => clock.advance(ms),
        setTimeout(cb, delay = 0, ...args) {
            const dueAt = clock.now + Math.max(0, Number(delay) || 0);
            const id = clock.setTimeout((...a) => {
                dueById.delete(id);
                cb(...a);
            }, delay, ...args);
            dueById.set(id, dueAt);
            return id;
        },
        clearTimeout(id) {
            dueById.delete(id);
            clock.clearTimeout(id);
        },
        get nextDelay() {
            const earliest = [...dueById.values()].sort((a, b) => a - b)[0];
            return Number.isFinite(earliest) ? earliest - clock.now : null;
        },
    };
}

class ControlledRenderer {
    constructor() {
        this.events = [];
        this.runs = new Map();
    }
    play(batch, { signal } = {}) {
        this.events.push(`start:${batch.sourceId}`);
        return new Promise((resolve) => {
            const run = {
                resolve,
                aborted: false,
                onAbort: () => {
                    run.aborted = true;
                    this.events.push(`abort:${batch.sourceId}`);
                },
            };
            signal?.addEventListener('abort', run.onAbort, { once: true });
            this.runs.set(batch.sourceId, run);
        });
    }
    finish(sourceId) {
        const run = this.runs.get(sourceId);
        if (!run) return;
        this.runs.delete(sourceId);
        run.resolve();
        this.events.push(`finish:${sourceId}`);
    }
    pause() { this.events.push('pause'); }
    resume() { this.events.push('resume'); }
    clear() {
        this.events.push('clear');
        for (const sourceId of [...this.runs.keys()]) this.finish(sourceId);
    }
    dispose() {
        this.events.push('dispose');
        this.clear();
    }
}

// --- 1. Layer Runtime & CSS Contract ---

async function testLayerRuntimeAndCssContract() {
    const { createFullscreenOverlayLayerRuntime } = await importFresh('modules/fullscreen-overlay/layer-runtime.js');
    const doc = new FakeDocument();
    const runtime = createFullscreenOverlayLayerRuntime({ documentRef: doc });

    const layer = runtime.mount();
    assert.equal(layer.parentNode, doc.body);
    assert.equal(layer.id, 'yuzi-phone-fullscreen-overlay-layer');
    assert.equal(layer.className, 'yuzi-phone-fullscreen-overlay-layer');
    assert.equal(layer.getAttribute('aria-hidden'), 'true');
    assert.equal(runtime.mount(), layer, '重复 mount 必须复用宿主 body 下的单一图层');

    layer.appendChild(doc.createElement('span'));
    runtime.clear();
    assert.equal(layer.children.length, 0);

    runtime.dispose();
    assert.equal(doc.getElementById(layer.id), null);
    assert.equal(runtime.mount(), null, 'dispose 后不得复活图层');

    const staleDoc = new FakeDocument();
    const staleContainer = staleDoc.createElement('section');
    const staleLayer = staleDoc.createElement('div');
    staleLayer.id = 'yuzi-phone-fullscreen-overlay-layer';
    staleContainer.appendChild(staleLayer);
    staleDoc.body.appendChild(staleContainer);
    const staleRuntime = createFullscreenOverlayLayerRuntime({ documentRef: staleDoc });
    assert.equal(staleRuntime.mount().parentNode, staleDoc.body, '复用旧图层时也必须保证它是宿主 body 的直属子元素');
    staleRuntime.dispose();

    const css = readSource('styles/fullscreen-overlay/00-runtime.css');
    assert.match(css, /\.yuzi-phone-fullscreen-overlay-layer\s*\{/);
    assert.match(css, /position:\s*fixed/);
    assert.match(css, /inset:\s*0/);
    assert.match(css, /overflow:\s*hidden/);
    assert.match(css, /pointer-events:\s*none/);
    assert.match(css, /z-index:\s*8998/);
    assert.match(css, /--yuzi-phone-fullscreen-overlay-safe-top:\s*8%/);
    assert.match(css, /--yuzi-phone-fullscreen-overlay-safe-bottom:\s*78%/);
    assert.doesNotMatch(css, /backdrop-filter|requestAnimationFrame|setInterval/i);
    const keyframes = css.match(/@keyframes\s+yuzi-phone-fullscreen-overlay-scroll\s*\{([\s\S]*?)\n\}/);
    assert.ok(keyframes, '必须提供 Yuzi 独占命名的滚动动画');
    assert.match(keyframes[1], /transform:/);
    assert.match(keyframes[1], /opacity:/);
    assert.doesNotMatch(keyframes[1], /\b(?:left|right|top|bottom|width|height)\s*:/);
}

// --- 2. Scheduler Lifecycle, Serial Replace, Visibility & Abort ---

async function testSchedulerSerialReplaceVisibilityAndAbortHandling() {
    const { createFullscreenOverlayScheduler } = await importFresh('modules/fullscreen-overlay/scheduler.js');

    // Strict serial + replace
    const clock = createFakeClock(0);
    const renderer = new ControlledRenderer();
    const scheduler = createFullscreenOverlayScheduler({
        documentRef: new FakeDocument(),
        resolveRenderer: () => renderer,
        sourceGapMs: 300,
        setTimeoutFn: clock.setTimeout,
        clearTimeoutFn: clock.clearTimeout,
    });
    scheduler.replace([
        { sourceId: 'live', rendererId: 'scrolling-barrage', items: ['一'] },
        { sourceId: 'diary', rendererId: 'popup', items: ['二'] },
    ]);
    await flushMicrotasks(8);
    assert.deepEqual(renderer.events, ['start:live']);
    renderer.finish('live');
    await flushMicrotasks(8);
    clock.advance(299);
    await flushMicrotasks(8);
    assert.ok(!renderer.events.includes('start:diary'), '来源间隔未满 300ms 前不得启动下一来源');
    clock.advance(1);
    await flushMicrotasks(8);
    assert.ok(renderer.events.includes('start:diary'));
    renderer.finish('diary');
    await scheduler.whenIdle();
    scheduler.dispose();

    const repRenderer = new ControlledRenderer();
    const repScheduler = createFullscreenOverlayScheduler({
        documentRef: new FakeDocument(),
        resolveRenderer: () => repRenderer,
        sourceGapMs: 300,
        setTimeoutFn: clock.setTimeout,
        clearTimeoutFn: clock.clearTimeout,
    });
    repScheduler.replace([
        { sourceId: 'old-live', rendererId: 'scrolling-barrage', items: ['旧'] },
        { sourceId: 'old-diary', rendererId: 'popup', items: ['旧日记'] },
    ]);
    await flushMicrotasks(8);
    repScheduler.replace([{ sourceId: 'new-live', rendererId: 'scrolling-barrage', items: ['新'] }]);
    await flushMicrotasks(8);
    assert.ok(repRenderer.events.includes('abort:old-live'));
    assert.ok(!repRenderer.events.includes('start:new-live'));
    repRenderer.finish('old-live');
    await flushMicrotasks(8);
    clock.advance(300);
    await flushMicrotasks(8);
    assert.ok(repRenderer.events.includes('start:new-live'));
    assert.ok(!repRenderer.events.includes('start:old-diary'));
    repScheduler.clear();
    await flushMicrotasks(8);
    assert.ok(repRenderer.events.includes('clear'));
    assert.equal(repScheduler.getState().pendingSourceCount, 0);
    repScheduler.dispose();

    // Visibility lifecycle & clear active while hidden
    const hiddenDoc = new FakeDocument();
    hiddenDoc.hidden = true;
    const visRenderer = new ControlledRenderer();
    const visScheduler = createFullscreenOverlayScheduler({
        documentRef: hiddenDoc,
        resolveRenderer: () => visRenderer,
        setTimeoutFn: globalThis.setTimeout,
        clearTimeoutFn: globalThis.clearTimeout,
    });
    visScheduler.replace([{ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['一'] }]);
    await flushMicrotasks(8);
    assert.ok(!visRenderer.events.includes('start:live'), '后台标签不得发射新来源');

    let clearedWhilePausedIdle = false;
    const pausedIdle = visScheduler.whenIdle().then(() => { clearedWhilePausedIdle = true; });
    visScheduler.clear();
    await flushMicrotasks(8);
    assert.equal(clearedWhilePausedIdle, true, '后台暂停期间 clear 也必须立即清空调度泵');
    await pausedIdle;

    visScheduler.replace([{ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['一'] }]);
    hiddenDoc.hidden = false;
    hiddenDoc.dispatchEvent(new FakeEvent('visibilitychange', { bubbles: false }));
    await flushMicrotasks(8);
    assert.ok(visRenderer.events.includes('start:live'));
    hiddenDoc.hidden = true;
    hiddenDoc.dispatchEvent(new FakeEvent('visibilitychange', { bubbles: false }));
    assert.ok(visRenderer.events.includes('pause'));
    hiddenDoc.hidden = false;
    hiddenDoc.dispatchEvent(new FakeEvent('visibilitychange', { bubbles: false }));
    assert.ok(visRenderer.events.includes('resume'));
    visScheduler.dispose();
    assert.ok(visRenderer.events.includes('dispose'));
    assert.equal(hiddenDoc.listenerCount('visibilitychange'), 0);

    // Clear active source while hidden becomes idle without returning to foreground
    const activeHiddenDoc = new FakeDocument();
    const activeHiddenRenderer = new ControlledRenderer();
    const activeHiddenScheduler = createFullscreenOverlayScheduler({
        documentRef: activeHiddenDoc,
        resolveRenderer: () => activeHiddenRenderer,
    });
    activeHiddenScheduler.replace([{ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['一'] }]);
    await flushMicrotasks(8);
    activeHiddenDoc.hidden = true;
    activeHiddenDoc.dispatchEvent(new FakeEvent('visibilitychange', { bubbles: false }));
    assert.ok(activeHiddenRenderer.events.includes('pause'));
    let activeHiddenIdle = false;
    const activeHiddenPromise = activeHiddenScheduler.whenIdle().then(() => { activeHiddenIdle = true; });
    activeHiddenScheduler.clear();
    await flushMicrotasks(8);
    assert.equal(activeHiddenIdle, true);
    await activeHiddenPromise;
    activeHiddenScheduler.dispose();

    // Dispose abort rejection & replace abort rejection do not report onBatchFailure
    const disposeFailures = [];
    const disposeScheduler = createFullscreenOverlayScheduler({
        documentRef: new FakeDocument(),
        resolveRenderer: () => ({
            play: (_batch, { signal }) => new Promise((_res, rej) => {
                signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
            }),
            clear() {},
            dispose() {},
        }),
        onBatchFailure: (...args) => disposeFailures.push(args),
    });
    disposeScheduler.replace([{ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['一'] }]);
    await flushMicrotasks(8);
    disposeScheduler.dispose();
    await assert.doesNotReject(() => disposeScheduler.whenIdle());
    assert.equal(disposeFailures.length, 0);

    const replaceFailures = [];
    const playedSources = [];
    const replaceAbortScheduler = createFullscreenOverlayScheduler({
        documentRef: new FakeDocument(),
        resolveRenderer: () => ({
            play(batch, { signal }) {
                playedSources.push(batch.sourceId);
                if (batch.sourceId !== 'old-source') return Promise.resolve();
                return new Promise((_res, rej) => {
                    signal.addEventListener('abort', () => rej(new Error('replace aborted old source')), { once: true });
                });
            },
            clear() {},
            dispose() {},
        }),
        sourceGapMs: 0,
        onBatchFailure: (...args) => replaceFailures.push(args),
    });
    replaceAbortScheduler.replace([{ sourceId: 'old-source', rendererId: 'scrolling-barrage', sourceSignature: 'old', items: ['旧'] }]);
    await flushMicrotasks(8);
    replaceAbortScheduler.replace([{ sourceId: 'new-source', rendererId: 'scrolling-barrage', sourceSignature: 'new', items: ['新'] }]);
    await replaceAbortScheduler.whenIdle();
    assert.deepEqual(playedSources, ['old-source', 'new-source']);
    assert.equal(replaceFailures.length, 0);
    replaceAbortScheduler.dispose();
}

// --- 3. Scheduler Handoff, Append, Replace, Clear & Pause ---

async function testSchedulerHandoffAppendAndPauseSemantics() {
    const { createFullscreenOverlayScheduler } = await importFresh('modules/fullscreen-overlay/scheduler.js');

    // Default short 100ms handoff gap without waiting for visual DOM cleanup
    const clock = createFakeClock(0);
    const handoffs = new Map();
    const visualCleanups = new Map();
    const visualSettled = new Map();
    const starts = [];
    const handoffScheduler = createFullscreenOverlayScheduler({
        resolveRenderer: () => ({
            play(batch) {
                starts.push(batch.sourceId);
                const h = createDeferred();
                const v = createDeferred();
                handoffs.set(batch.sourceId, h);
                visualCleanups.set(batch.sourceId, v);
                visualSettled.set(batch.sourceId, false);
                v.promise.then(() => visualSettled.set(batch.sourceId, true));
                return h.promise;
            },
            clear() {},
            dispose() {},
        }),
        sourceGapMs: undefined,
        setTimeoutFn: clock.setTimeout,
        clearTimeoutFn: clock.clearTimeout,
    });
    handoffScheduler.replace([
        { sourceId: 'live', rendererId: 'barrage', items: ['第一来源'] },
        { sourceId: 'diary', rendererId: 'popup', items: ['第二来源'] },
    ]);
    await flushMicrotasks(8);
    assert.deepEqual(starts, ['live']);
    handoffs.get('live').resolve();
    await flushMicrotasks(8);
    clock.advance(99);
    await flushMicrotasks(8);
    assert.deepEqual(starts, ['live']);
    clock.advance(1);
    await flushMicrotasks(8);
    assert.deepEqual(starts, ['live', 'diary']);
    handoffs.get('diary').resolve();
    await handoffScheduler.whenIdle();
    assert.equal(visualSettled.get('live'), false);
    visualCleanups.get('live').resolve();
    visualCleanups.get('diary').resolve();
    handoffScheduler.dispose();

    // Replace keeps newest batch & emits abort reason 'replace'
    const repStarts = [];
    const repAbortReasons = [];
    const repScheduler = createFullscreenOverlayScheduler({
        resolveRenderer: () => ({
            play(batch, { signal }) {
                repStarts.push(batch.sourceId);
                if (batch.sourceId !== 'old-live') return Promise.resolve();
                return new Promise((resolve) => {
                    signal.addEventListener('abort', () => { repAbortReasons.push(signal.reason); resolve(); }, { once: true });
                });
            },
            clear() {},
            dispose() {},
        }),
        sourceGapMs: 0,
    });
    repScheduler.replace([
        { sourceId: 'old-live', rendererId: 'barrage', items: ['旧直播'] },
        { sourceId: 'old-diary', rendererId: 'popup', items: ['旧日记'] },
    ]);
    await flushMicrotasks(8);
    repScheduler.replace([{ sourceId: 'new-live', rendererId: 'barrage', items: ['新直播'] }]);
    await repScheduler.whenIdle();
    assert.deepEqual(repStarts, ['old-live', 'new-live']);
    assert.deepEqual(repAbortReasons, ['replace']);
    repScheduler.dispose();

    // Append keeps current and pending batches without aborting
    const appStarts = [];
    const appAborts = [];
    const appCurrent = createDeferred();
    const appScheduler = createFullscreenOverlayScheduler({
        resolveRenderer: () => ({
            play(batch, { signal }) {
                appStarts.push(batch.sourceId);
                signal.addEventListener('abort', () => { appAborts.push(signal.reason); appCurrent.resolve(); }, { once: true });
                return batch.sourceId === 'chronicle' ? appCurrent.promise : Promise.resolve();
            },
            clear() {},
            dispose() {},
        }),
        sourceGapMs: 0,
    });
    appScheduler.replace([
        { sourceId: 'chronicle', rendererId: 'popup', items: ['纪要'] },
        { sourceId: 'protagonist', rendererId: 'popup', items: ['主角'] },
        { sourceId: 'important', rendererId: 'popup', items: ['重要角色'] },
    ]);
    await flushMicrotasks(8);
    appScheduler.append([{ sourceId: 'global', rendererId: 'popup', items: ['全局数据'] }]);
    appCurrent.resolve();
    await appScheduler.whenIdle();
    assert.deepEqual(appStarts, ['chronicle', 'protagonist', 'important', 'global']);
    assert.deepEqual(appAborts, []);
    appScheduler.dispose();

    // Clear aborts queue & becomes idle
    const clrStarts = [];
    let clrCount = 0;
    const clrScheduler = createFullscreenOverlayScheduler({
        resolveRenderer: () => ({
            play(batch, { signal }) {
                clrStarts.push(batch.sourceId);
                return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            },
            clear() { clrCount += 1; },
            dispose() {},
        }),
        sourceGapMs: 0,
    });
    clrScheduler.replace([
        { sourceId: 'live', rendererId: 'barrage', items: ['直播'] },
        { sourceId: 'diary', rendererId: 'popup', items: ['日记'] },
    ]);
    await flushMicrotasks(8);
    clrScheduler.clear();
    await clrScheduler.whenIdle();
    assert.deepEqual(clrStarts, ['live']);
    assert.equal(clrCount, 1);
    assert.equal(clrScheduler.getState().pendingSourceCount, 0);
    clrScheduler.dispose();

    // Pause & resume sync active renderer
    const pauseEvents = [];
    const pauseHandoff = createDeferred();
    const pauseScheduler = createFullscreenOverlayScheduler({
        resolveRenderer: () => ({
            play(batch) { pauseEvents.push(`start:${batch.sourceId}`); return pauseHandoff.promise; },
            pause() { pauseEvents.push('pause'); },
            resume() { pauseEvents.push('resume'); },
            clear() {},
            dispose() {},
        }),
        sourceGapMs: 0,
    });
    pauseScheduler.pause();
    pauseScheduler.replace([{ sourceId: 'live', rendererId: 'barrage', items: ['直播'] }]);
    await flushMicrotasks(8);
    assert.deepEqual(pauseEvents, []);
    pauseScheduler.resume();
    await flushMicrotasks(8);
    assert.deepEqual(pauseEvents, ['start:live']);
    pauseScheduler.pause();
    pauseScheduler.resume();
    assert.deepEqual(pauseEvents, ['start:live', 'pause', 'resume']);
    pauseHandoff.resolve();
    await pauseScheduler.whenIdle();
    pauseScheduler.dispose();
}

// --- 4. Scrolling Barrage Runtime Settings, Concurrency & Fallback ---

async function testScrollingRendererRuntimeSettingsAndPauseFallback() {
    const [{ createFullscreenOverlayLayerRuntime }, { createScrollingBarrageRenderer, normalizeScrollingBarrageRuntimeSettings }] = await Promise.all([
        importFresh('modules/fullscreen-overlay/layer-runtime.js'),
        importFresh('modules/fullscreen-overlay/renderers/scrolling-barrage.js'),
    ]);

    assert.deepEqual(
        normalizeScrollingBarrageRuntimeSettings({ maxConcurrent: 99, intervalMs: 1, durationMs: 1, fontSizePx: 1, opacity: 0, palette: ['invalid'] }),
        { maxConcurrent: 6, intervalMs: 500, durationMs: 4000, fontSizePx: 12, opacity: 0.3, areaPercent: 75, eternalEnabled: false, palette: ['#FFFFFF'] },
    );

    const makeHarness = ({ initialSettings, randomValues = [0], animationTimeoutPaddingMs = 50 }) => {
        const doc = new FakeDocument();
        const clock = createFakeClock(0);
        const layerRuntime = createFullscreenOverlayLayerRuntime({ documentRef: doc });
        let settings = initialSettings;
        let randomIndex = 0;
        const renderer = createScrollingBarrageRenderer({
            layerRuntime,
            documentRef: doc,
            getSettings: () => settings,
            random: () => randomValues[randomIndex++ % randomValues.length],
            nowFn: () => clock.now,
            setTimeoutFn: clock.setTimeout,
            clearTimeoutFn: clock.clearTimeout,
            animationTimeoutPaddingMs,
        });
        return { clock, layerRuntime, renderer, getLayer: () => layerRuntime.getElement(), setSettings: (s) => { settings = s; } };
    };

    // Reads latest settings dynamically & clears
    const h1 = makeHarness({
        initialSettings: { maxConcurrent: 1, intervalMs: 500, durationMs: 4000, fontSizePx: 14, opacity: 0.86, palette: ['#FFFFFF', '#FF0000'] },
    });
    const p1 = h1.renderer.play({ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['第一条', { text: '第二条' }, '第三条'] });
    await flushMicrotasks(8);
    const first = h1.getLayer().children[0];
    assert.equal(h1.getLayer().children.length, 1);
    assert.equal(first.className, 'yuzi-phone-fullscreen-overlay-barrage');
    assert.equal(first.textContent, '第一条');
    assert.equal(first.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-duration'), '4000ms');
    assert.equal(first.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-font-size'), '14px');
    assert.equal(first.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-opacity'), '0.86');

    h1.setSettings({ maxConcurrent: 1, intervalMs: 500, durationMs: 5000, fontSizePx: 20, opacity: 0.5, palette: ['#00FF00'] });
    h1.clock.advance(500);
    await flushMicrotasks(8);
    assert.equal(h1.getLayer().children.length, 1);
    first.dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    await flushMicrotasks(8);
    const second = h1.getLayer().children[0];
    assert.equal(second.textContent, '第二条');
    assert.equal(second.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-duration'), '5000ms');
    assert.equal(second.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-font-size'), '20px');
    assert.equal(second.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-opacity'), '0.5');
    assert.equal(second.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-color'), '#00FF00');
    h1.renderer.clear();
    assert.equal((await p1).status, 'cleared');
    assert.equal(h1.getLayer().children.length, 0);
    assert.equal(h1.renderer.getActiveCount(), 0);
    h1.renderer.dispose();
    h1.layerRuntime.dispose();

    // refreshSettings releases concurrency wait immediately
    const h2 = makeHarness({
        initialSettings: { maxConcurrent: 1, intervalMs: 500, durationMs: 4000, fontSizePx: 14, opacity: 0.86, palette: ['#FFFFFF'] },
    });
    const p2 = h2.renderer.play({ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['第一条', '第二条'] });
    await flushMicrotasks(8);
    h2.clock.advance(500);
    await flushMicrotasks(8);
    assert.equal(h2.getLayer().children.length, 1);
    h2.setSettings({ maxConcurrent: 2, intervalMs: 500, durationMs: 4000, fontSizePx: 14, opacity: 0.86, palette: ['#FFFFFF'] });
    assert.equal(typeof h2.renderer.refreshSettings, 'function');
    h2.renderer.refreshSettings();
    await flushMicrotasks(8);
    assert.equal(h2.getLayer().children.length, 2);
    h2.renderer.clear();
    assert.equal((await p2).status, 'cleared');
    h2.renderer.dispose();
    h2.layerRuntime.dispose();

    // Pause freezes interval + animation fallback timer, palette avoids consecutive duplicates
    const h3 = makeHarness({
        initialSettings: { maxConcurrent: 2, intervalMs: 500, durationMs: 4000, fontSizePx: 14, opacity: 1, palette: ['#FFFFFF', '#FF0000'] },
        randomValues: [0, 0],
        animationTimeoutPaddingMs: 50,
    });
    const p3 = h3.renderer.play({ sourceId: 'live', rendererId: 'scrolling-barrage', items: ['甲', '乙'] });
    await flushMicrotasks(8);
    const elA = h3.getLayer().children[0];
    assert.equal(elA.style.getPropertyValue('--yuzi-phone-fullscreen-overlay-color'), '#FFFFFF');
    h3.renderer.pause();
    h3.clock.advance(1000);
    await flushMicrotasks(8);
    assert.equal(h3.getLayer().children.length, 1);
    h3.renderer.resume();
    h3.clock.advance(500);
    await flushMicrotasks(8);
    assert.equal(h3.getLayer().children.length, 2);
    assert.equal(h3.getLayer().children[1].style.getPropertyValue('--yuzi-phone-fullscreen-overlay-color'), '#FF0000');

    elA.dispatchEvent(new FakeEvent('animationend', { bubbles: false }));
    h3.renderer.pause();
    h3.clock.advance(1000);
    await flushMicrotasks(8);
    assert.equal(h3.getLayer().children.length, 1);
    assert.equal(h3.getLayer().getAttribute('data-yuzi-phone-overlay-paused'), 'true');
    h3.renderer.resume();
    h3.clock.advance(4049);
    await flushMicrotasks(8);
    assert.equal(h3.getLayer().children.length, 1);
    h3.clock.advance(1);
    await flushMicrotasks(8);
    assert.equal((await p3).status, 'completed');
    assert.equal(h3.getLayer().children.length, 0);
    h3.renderer.dispose();
    h3.layerRuntime.dispose();
}

// --- 5. Coordinator Startup Recovery & Baseline Synchronization ---

async function createStartupHarness(outcomes, options = {}) {
    const { createFullscreenOverlayRuntime } = await importFresh('modules/fullscreen-overlay/runtime.js');
    const clock = createInspectableClock();
    const startOutcomes = [...outcomes];
    const resumeOutcomes = [...(options.resumeOutcomes || [true])];
    const snapshotOutcomes = [...(options.snapshotOutcomes || [{}])];
    let startAttempts = 0;
    let resumeCount = 0;

    const coordinator = {
        start() {
            startAttempts += 1;
            return startOutcomes.length > 0 ? startOutcomes.shift() : false;
        },
        suspendForChatChange: () => true,
        async resumeWithBaseline() {
            resumeCount += 1;
            return resumeOutcomes.length > 0 ? resumeOutcomes.shift() : true;
        },
        stop() {},
        getState: () => ({ started: startAttempts > 0 }),
    };

    const runtime = createFullscreenOverlayRuntime({
        getSettings: () => ({ fullscreenOverlay: { enabled: true, sourceOrder: [], enabledSourceSheetKeys: [] } }),
        normalizeSettings: (v) => v,
        readSnapshot: async () => (snapshotOutcomes.length > 0 ? snapshotOutcomes.shift() : {}),
        getSnapshotSignature: (snapshot) => JSON.stringify(snapshot),
        buildSourceCatalog: () => [],
        registry: { get: () => null },
        createLayerRuntime: () => ({ clear() {}, dispose() {}, getState: () => ({ mounted: true, disposed: false }) }),
        createRendererRegistry: () => new Map(),
        createScheduler: () => ({ replace: () => true, clear() {}, dispose() {}, getState: () => ({ disposed: false }) }),
        createCoordinator: () => coordinator,
        coordinatorRetryDelaysMs: [1000, 2000, 5000],
        setTimeoutFn: clock.setTimeout,
        clearTimeoutFn: clock.clearTimeout,
    });

    return {
        clock,
        runtime,
        get startAttempts() { return startAttempts; },
        get resumeCount() { return resumeCount; },
    };
}

async function testCoordinatorStartupRetryBackoffAndChatBarrier() {
    // 1. Unavailable coordinator recovers without duplicate start
    const h1 = await createStartupHarness([false, false, true]);
    assert.equal(h1.runtime.start('initial-enable'), true);
    assert.equal(h1.runtime.start('duplicate-enable'), true);
    assert.equal(h1.startAttempts, 1);
    assert.equal(h1.clock.pendingCount(), 1);
    assert.equal(h1.clock.nextDelay, 1000);
    assert.deepEqual(
        {
            started: h1.runtime.getState().started,
            coordinatorStarted: h1.runtime.getState().coordinatorStarted,
            coordinatorStatus: h1.runtime.getState().coordinatorStatus,
            retryAttempt: h1.runtime.getState().coordinatorRetryAttempt,
            hasRetryTimer: h1.runtime.getState().hasCoordinatorRetryTimer,
            nextRetryDelayMs: h1.runtime.getState().nextCoordinatorRetryDelayMs,
        },
        { started: true, coordinatorStarted: false, coordinatorStatus: 'waiting', retryAttempt: 1, hasRetryTimer: true, nextRetryDelayMs: 1000 },
    );
    h1.clock.advance(1000);
    assert.equal(h1.startAttempts, 2);
    assert.equal(h1.clock.pendingCount(), 1);
    assert.equal(h1.clock.nextDelay, 2000);
    h1.clock.advance(2000);
    await flushMicrotasks(8);
    assert.equal(h1.startAttempts, 3);
    assert.equal(h1.runtime.getState().coordinatorStarted, true);
    assert.equal(h1.runtime.getState().coordinatorStatus, 'ready');
    assert.equal(h1.runtime.getState().hasCoordinatorRetryTimer, false);
    assert.equal(h1.runtime.getState().nextCoordinatorRetryDelayMs, null);
    assert.equal(h1.clock.pendingCount(), 0);
    assert.ok(h1.resumeCount >= 1);
    h1.clock.advance(30000);
    assert.equal(h1.startAttempts, 3);

    // 2. Retry backoff is capped and keeps a single timer
    const h2 = await createStartupHarness([false, false, false, false, false]);
    h2.runtime.start('initial-enable');
    assert.equal(h2.clock.nextDelay, 1000);
    h2.clock.advance(1000);
    assert.equal(h2.clock.pendingCount(), 1);
    assert.equal(h2.clock.nextDelay, 2000);
    h2.clock.advance(2000);
    assert.equal(h2.clock.pendingCount(), 1);
    assert.equal(h2.clock.nextDelay, 5000);
    h2.clock.advance(5000);
    assert.equal(h2.clock.pendingCount(), 1);
    assert.equal(h2.clock.nextDelay, 5000);
    assert.equal(h2.runtime.getState().coordinatorRetryAttempt, 4);

    // 3. Recovered subscription cannot cross external chat barrier
    const h3 = await createStartupHarness([false, true]);
    h3.runtime.start('initial-enable');
    await flushMicrotasks(8);
    assert.equal(h3.runtime.getState().suspended, false);
    assert.equal(h3.resumeCount, 0);
    assert.equal(h3.runtime.suspendForChatChange('chat-b'), true);
    assert.equal(h3.runtime.getState().suspended, true);
    assert.equal(h3.runtime.getState().awaitingExternalChatResume, true);
    h3.clock.advance(1000);
    await flushMicrotasks(8);
    assert.equal(h3.startAttempts, 2);
    assert.equal(h3.runtime.getState().coordinatorStarted, true);
    assert.equal(h3.resumeCount, 0);
    assert.equal(h3.runtime.getState().suspended, true);
    assert.equal(h3.runtime.getState().coordinatorStatus, 'suspended');
    assert.equal(h3.clock.pendingCount(), 0);
    h3.clock.advance(30000);
    await flushMicrotasks(8);
    assert.equal(h3.resumeCount, 0);
    assert.equal(await h3.runtime.resumeAfterChatChange({}), true);
    assert.equal(h3.resumeCount, 1);
    assert.equal(h3.runtime.getState().awaitingExternalChatResume, false);
    assert.equal(h3.runtime.getState().suspended, false);
    assert.equal(h3.runtime.getState().coordinatorStatus, 'ready');

    // 4. Stop clears pending recovery timer
    const h4 = await createStartupHarness([false, true]);
    h4.runtime.start('initial-enable');
    assert.equal(h4.clock.pendingCount(), 1);
    assert.equal(h4.runtime.stop('extension-disabled'), true);
    assert.equal(h4.clock.pendingCount(), 0);
    assert.deepEqual(
        {
            started: h4.runtime.getState().started,
            coordinatorStarted: h4.runtime.getState().coordinatorStarted,
            coordinatorStatus: h4.runtime.getState().coordinatorStatus,
            hasRetryTimer: h4.runtime.getState().hasCoordinatorRetryTimer,
        },
        { started: false, coordinatorStarted: false, coordinatorStatus: 'stopped', hasRetryTimer: false },
    );
    h4.clock.advance(30000);
    await flushMicrotasks(8);
    assert.equal(h4.startAttempts, 1);
}

async function testBaselineSyncRetriesSnapshotsCrossRealmAndTimerCleanup() {
    // 1. Baseline sync retries with capped backoff until ready
    const h1 = await createStartupHarness([true], { resumeOutcomes: [false, false, false, false, true] });
    h1.runtime.start('initial-enable');
    await flushMicrotasks(8);
    assert.equal(h1.resumeCount, 1);
    assert.equal(h1.runtime.getState().suspended, true);
    assert.equal(h1.runtime.getState().coordinatorStatus, 'synchronizing');
    assert.equal(h1.runtime.getState().hasBaselineSyncRetryTimer, true);
    assert.equal(h1.runtime.getState().nextBaselineSyncRetryDelayMs, 1000);
    assert.equal(h1.clock.nextDelay, 1000);

    for (const [delay, expectedCount, expectedNext] of [[1000, 2, 2000], [2000, 3, 5000], [5000, 4, 5000]]) {
        h1.clock.advance(delay);
        await flushMicrotasks(8);
        assert.equal(h1.resumeCount, expectedCount);
        assert.equal(h1.runtime.getState().coordinatorStatus, 'synchronizing');
        assert.equal(h1.runtime.getState().nextBaselineSyncRetryDelayMs, expectedNext);
    }
    h1.clock.advance(5000);
    await flushMicrotasks(8);
    assert.equal(h1.resumeCount, 5);
    assert.equal(h1.runtime.getState().coordinatorStatus, 'ready');
    assert.equal(h1.runtime.getState().suspended, false);
    assert.equal(h1.runtime.getState().hasBaselineSyncRetryTimer, false);
    assert.equal(h1.runtime.getState().nextBaselineSyncRetryDelayMs, null);
    assert.equal(h1.clock.pendingCount(), 0);

    // 2. Non-plain snapshots stay synchronizing until plain object arrives
    const h2 = await createStartupHarness([true], {
        snapshotOutcomes: [null, undefined, [], new Map(), new Date('2026-08-29T00:00:00.000Z'), {}],
    });
    h2.runtime.start('initial-enable');
    await flushMicrotasks(8);
    assert.equal(h2.resumeCount, 0);
    assert.equal(h2.runtime.getState().coordinatorBaselineReady, false);
    assert.equal(h2.runtime.getState().coordinatorStatus, 'synchronizing');
    assert.equal(h2.runtime.getState().nextBaselineSyncRetryDelayMs, 1000);
    for (const delay of [1000, 2000, 5000, 5000]) {
        h2.clock.advance(delay);
        await flushMicrotasks(8);
        assert.equal(h2.resumeCount, 0);
        assert.equal(h2.runtime.getState().coordinatorBaselineReady, false);
        assert.equal(h2.runtime.getState().coordinatorStatus, 'synchronizing');
    }
    assert.equal(h2.runtime.getState().nextBaselineSyncRetryDelayMs, 5000);
    h2.clock.advance(5000);
    await flushMicrotasks(8);
    assert.equal(h2.resumeCount, 1);
    assert.equal(h2.runtime.getState().coordinatorBaselineReady, true);
    assert.equal(h2.runtime.getState().coordinatorStatus, 'ready');
    assert.equal(h2.runtime.getState().hasBaselineSyncRetryTimer, false);

    // 3. Cross-realm parent/iframe snapshot resumes automatic runtime
    const crossRealmSnapshot = vm.runInNewContext(`({
        sheet_live: {
            name: '直播表',
            content: [
                ['row_id', '剧情弹幕串', '推角弹幕串', '对线弹幕串'],
                [1, '父窗口直播内容', '', ''],
            ],
        },
    })`);
    const h3 = await createStartupHarness([true], { snapshotOutcomes: [crossRealmSnapshot] });
    h3.runtime.start('initial-enable');
    await flushMicrotasks(8);
    assert.equal(h3.resumeCount, 1);
    assert.equal(h3.runtime.getState().suspended, false);
    assert.equal(h3.runtime.getState().coordinatorBaselineReady, true);
    assert.equal(h3.runtime.getState().coordinatorStatus, 'ready');
    assert.equal(h3.runtime.getState().hasBaselineSyncRetryTimer, false);
    assert.equal(h3.clock.pendingCount(), 0);

    // 4. Chat suspend and stop clear baseline sync timer
    const chatHarness = await createStartupHarness([true], { resumeOutcomes: [false, true] });
    chatHarness.runtime.start('initial-enable');
    await flushMicrotasks(8);
    assert.equal(chatHarness.clock.pendingCount(), 1);
    chatHarness.runtime.suspendForChatChange('chat-b');
    assert.equal(chatHarness.clock.pendingCount(), 0);
    assert.equal(chatHarness.runtime.getState().hasBaselineSyncRetryTimer, false);
    chatHarness.clock.advance(30000);
    await flushMicrotasks(8);
    assert.equal(chatHarness.resumeCount, 1);
    assert.equal(await chatHarness.runtime.resumeAfterChatChange({}), true);
    assert.equal(chatHarness.resumeCount, 2);
    assert.equal(chatHarness.runtime.getState().coordinatorStatus, 'ready');

    const stopHarness = await createStartupHarness([true], { resumeOutcomes: [false, true] });
    stopHarness.runtime.start('initial-enable');
    await flushMicrotasks(8);
    assert.equal(stopHarness.clock.pendingCount(), 1);
    stopHarness.runtime.stop('extension-disabled');
    assert.equal(stopHarness.clock.pendingCount(), 0);
    stopHarness.clock.advance(30000);
    await flushMicrotasks(8);
    assert.equal(stopHarness.resumeCount, 1);
}

runSuite('fullscreen-overlay-runtime', [
    ['layer runtime public seam and overlay CSS performance contract', testLayerRuntimeAndCssContract],
    ['scheduler strict serial, replace, visibility lifecycle, and abort handling', testSchedulerSerialReplaceVisibilityAndAbortHandling],
    ['scheduler handoff short gap, append, replace, clear, and pause semantics', testSchedulerHandoffAppendAndPauseSemantics],
    ['scrolling barrage canonical settings, dynamic updates, refreshSettings, and pause fallback', testScrollingRendererRuntimeSettingsAndPauseFallback],
    ['coordinator startup retry backoff, chat barrier, and stop timer cleanup', testCoordinatorStartupRetryBackoffAndChatBarrier],
    ['baseline synchronization retries, non-plain & cross-realm snapshots, and cleanup', testBaselineSyncRetriesSnapshotsCrossRealmAndTimerCleanup],
]);
