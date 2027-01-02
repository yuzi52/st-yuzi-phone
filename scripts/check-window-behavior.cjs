const {
    assert,
    createFakeClock,
    importModule,
    runSuite,
} = require('./helpers/test-env.cjs');
const {
    FakeElement,
    FakeEvent,
    installFakeDom,
} = require('./helpers/fake-dom.cjs');

class PointerElement extends FakeElement {
    constructor(tagName = 'div', ownerDocument = null) {
        super(tagName, ownerDocument);
        this.capturedPointerIds = [];
        this.releasedPointerIds = [];
    }
    setPointerCapture(pointerId) { this.capturedPointerIds.push(pointerId); }
    releasePointerCapture(pointerId) { this.releasedPointerIds.push(pointerId); }
}

function createPointerEvent({ type = 'pointerdown', pointerId = 1, clientX = 0, clientY = 0, target = null } = {}) {
    return new FakeEvent(type, { pointerId, clientX, clientY, target, bubbles: false });
}

function createPhoneDom(env) {
    const phoneEl = new PointerElement('div', env.document);
    phoneEl.id = 'yuzi-phone-standalone';
    phoneEl.style.left = '0px';
    phoneEl.style.top = '0px';
    phoneEl.style.width = '320px';
    phoneEl.style.height = '640px';
    phoneEl.offsetWidth = 320;
    phoneEl.offsetHeight = 640;
    phoneEl.getBoundingClientRect = () => ({ left: 100, top: 120, width: phoneEl.offsetWidth, height: phoneEl.offsetHeight });

    const shell = phoneEl.appendChild(new PointerElement('div', env.document));
    shell.classList.add('yuzi-phone-shell');
    const notch = shell.appendChild(new PointerElement('div', env.document));
    notch.classList.add('yuzi-phone-notch');
    const statusBar = shell.appendChild(new PointerElement('div', env.document));
    statusBar.classList.add('yuzi-phone-status-bar');
    const resizeHandle = phoneEl.appendChild(new PointerElement('div', env.document));
    resizeHandle.classList.add('yuzi-phone-resize');
    resizeHandle.setAttribute('data-dir', 'se');

    env.document.body.appendChild(phoneEl);
    return { phoneEl, notch, statusBar, resizeHandle };
}

function createRuntimeStub() {
    const listeners = [];
    const cleanups = [];
    const animationFrames = new Map();
    let nextAnimationFrameId = 1;
    return {
        listeners,
        cleanups,
        animationFrames,
        requestAnimationFrame(cb) { const id = nextAnimationFrameId++; animationFrames.set(id, cb); return id; },
        cancelAnimationFrame(id) { animationFrames.delete(id); },
        flushAnimationFrames() {
            const cbs = [...animationFrames.values()];
            animationFrames.clear();
            cbs.forEach((cb) => cb(Date.now()));
        },
        addEventListener(target, type, handler, options) {
            target.addEventListener(type, handler, options);
            listeners.push({ target, type, handler, options });
            return () => target.removeEventListener(type, handler, options);
        },
        registerCleanup(cleanup) {
            cleanups.push(cleanup);
            return () => {
                const index = cleanups.indexOf(cleanup);
                if (index >= 0) cleanups.splice(index, 1);
            };
        },
        dispose() {
            while (cleanups.length > 0) cleanups.shift()?.();
            listeners.length = 0;
        },
    };
}

async function importModules() {
    const [
        runtimeModule,
        dragModule,
        resizeModule,
        toggleModule,
        settingsModule,
        contextBridgeModule,
        temporaryLayerModule,
    ] = await Promise.all([
        importModule('modules/window/runtime.js'),
        importModule('modules/window/drag.js'),
        importModule('modules/window/resize.js'),
        importModule('modules/bootstrap/toggle-button.js'),
        importModule('modules/settings.js'),
        importModule('modules/integration/context-bridge.js'),
        importModule('modules/phone-core/shell-temporary-layer-host.js'),
    ]);
    return { runtimeModule, dragModule, resizeModule, toggleModule, settingsModule, contextBridgeModule, temporaryLayerModule };
}

async function testRuntimeReset() {
    const { runtimeModule } = await importModules();
    const runtimeA = runtimeModule.getWindowInteractionRuntime();
    runtimeModule.destroyPhoneWindowInteractions();
    const runtimeB = runtimeModule.getWindowInteractionRuntime();
    assert.notEqual(runtimeA, runtimeB);
}

async function testDragBehavior() {
    const { runtimeModule, dragModule } = await importModules();
    const env = installFakeDom({ innerWidth: 1280, innerHeight: 900 });
    try {
        const { phoneEl, notch, statusBar } = createPhoneDom(env);
        const runtimeStub = createRuntimeStub();
        const saveCalls = [];
        dragModule.__test__setDeps({
            getWindowInteractionRuntime: () => runtimeStub,
            constrainPosition: (x, y) => ({ x, y }),
            savePhoneSettingsPatch: (patch) => saveCalls.push(patch),
        });

        dragModule.initPhoneShellDrag();
        assert.equal(notch.dataset[runtimeModule.DRAG_BOUND_ATTR], '1');
        assert.equal(statusBar.dataset[runtimeModule.DRAG_BOUND_ATTR], '1');

        const firstListenerCount = runtimeStub.listeners.length;
        dragModule.initPhoneShellDrag();
        assert.equal(runtimeStub.listeners.length, firstListenerCount);

        const getHandler = (type) => runtimeStub.listeners.find((item) => item.target === notch && item.type === type).handler;
        getHandler('pointerdown')(createPointerEvent({ type: 'pointerdown', pointerId: 5, clientX: 140, clientY: 170, target: notch }));

        const moveHandler = getHandler('pointermove');
        moveHandler(createPointerEvent({ type: 'pointermove', pointerId: 5, clientX: 200, clientY: 230, target: notch }));
        moveHandler(createPointerEvent({ type: 'pointermove', pointerId: 5, clientX: 300, clientY: 350, target: notch }));
        assert.equal(phoneEl.style.left, '0px');
        assert.equal(phoneEl.style.top, '0px');
        assert.equal(runtimeStub.animationFrames.size, 1, 'drag updates in one frame should be coalesced');

        runtimeStub.flushAnimationFrames();
        assert.equal(phoneEl.style.transform, 'translate3d(160px, 180px, 0)');

        moveHandler(createPointerEvent({ type: 'pointermove', pointerId: 5, clientX: 200, clientY: 230, target: notch }));
        assert.equal(runtimeStub.animationFrames.size, 1);
        getHandler('pointerup')(createPointerEvent({ type: 'pointerup', pointerId: 5, clientX: 200, clientY: 230, target: notch }));
        assert.equal(runtimeStub.animationFrames.size, 0);
        assert.equal(phoneEl.style.left, '160px');
        assert.equal(phoneEl.style.top, '180px');
        assert.equal(phoneEl.style.transform, '');
        assert.deepEqual(saveCalls, [{ phoneContainerX: 160, phoneContainerY: 180 }]);

        runtimeStub.dispose();
        assert.equal(notch.dataset[runtimeModule.DRAG_BOUND_ATTR], undefined);
        assert.equal(statusBar.dataset[runtimeModule.DRAG_BOUND_ATTR], undefined);
    } finally {
        env.restore();
    }
}

async function testResizeBehavior() {
    const { runtimeModule, resizeModule, temporaryLayerModule } = await importModules();
    const env = installFakeDom({ innerWidth: 1280, innerHeight: 900 });
    const dispatched = [];
    const origDispatch = env.window.dispatchEvent.bind(env.window);
    env.window.dispatchEvent = (event) => { dispatched.push(event); return origDispatch(event); };
    try {
        const { phoneEl, resizeHandle } = createPhoneDom(env);
        const runtimeStub = createRuntimeStub();
        const saveCalls = [];
        resizeModule.__test__setDeps({
            getWindowInteractionRuntime: () => runtimeStub,
            constrainPosition: (x, y) => ({ x: x + 5, y: y + 6 }),
            savePhoneSettingsPatch: (patch) => saveCalls.push(patch),
        });

        resizeModule.initPhoneShellResize();
        assert.equal(resizeHandle.dataset[runtimeModule.RESIZE_BOUND_ATTR], '1');
        const firstListenerCount = runtimeStub.listeners.length;
        resizeModule.initPhoneShellResize();
        assert.equal(runtimeStub.listeners.length, firstListenerCount);

        const getHandler = (type) => runtimeStub.listeners.find((item) => item.target === resizeHandle && item.type === type).handler;
        const down = createPointerEvent({ type: 'pointerdown', pointerId: 7, clientX: 100, clientY: 120, target: resizeHandle });
        const temporaryLayerHost = new PointerElement('div', env.document);
        temporaryLayerModule.registerPhoneTemporaryLayerHost(temporaryLayerHost);
        temporaryLayerModule.mountPhoneTemporaryLayer(new PointerElement('div', env.document));
        assert.equal(temporaryLayerHost.children.length, 1);

        getHandler('pointerdown')(down);
        assert.equal(temporaryLayerHost.children.length, 0, '开始缩放会立即关闭手机壳临时层');
        assert.deepEqual(dispatched.map((e) => e.type), ['yuzi-phone-resize-start']);

        const moveHandler = getHandler('pointermove');
        const move = createPointerEvent({ type: 'pointermove', pointerId: 7, clientX: 140, clientY: 160, target: resizeHandle });
        moveHandler(move);
        moveHandler(createPointerEvent({ type: 'pointermove', pointerId: 7, clientX: 180, clientY: 210, target: resizeHandle }));
        assert.equal(phoneEl.style.width, '320px', '缩放期间样式更新应合并到 rAF');
        assert.equal(phoneEl.style.height, '640px');
        assert.equal(runtimeStub.animationFrames.size, 1, '同一帧内多次 pointermove 仅调度 1 次 rAF');

        runtimeStub.flushAnimationFrames();
        assert.equal(runtimeStub.animationFrames.size, 0);
        assert.equal(phoneEl.style.width, '400px');
        assert.equal(phoneEl.style.height, '730px');

        Object.defineProperty(phoneEl, 'offsetWidth', { configurable: true, get: () => parseInt(phoneEl.style.width, 10) || 0 });
        Object.defineProperty(phoneEl, 'offsetHeight', { configurable: true, get: () => parseInt(phoneEl.style.height, 10) || 0 });

        moveHandler(createPointerEvent({ type: 'pointermove', pointerId: 7, clientX: 210, clientY: 250, target: resizeHandle }));
        assert.equal(runtimeStub.animationFrames.size, 1);
        assert.equal(phoneEl.style.width, '400px');

        phoneEl.style.left = '30px';
        phoneEl.style.top = '40px';
        getHandler('pointerup')(createPointerEvent({ type: 'pointerup', pointerId: 7, clientX: 210, clientY: 250, target: resizeHandle }));
        assert.equal(runtimeStub.animationFrames.size, 0, 'pointerup 应取消待执行的 rAF 并同步落盘最终尺寸');
        assert.equal(phoneEl.style.width, '430px');
        assert.equal(phoneEl.style.height, '770px');
        assert.deepEqual(saveCalls, [{ phoneContainerX: 35, phoneContainerY: 46, phoneContainerWidth: 430, phoneContainerHeight: 770 }]);

        // Cleanup cancels pending resize rAF and resets resizing state
        getHandler('pointerdown')(down);
        moveHandler(move);
        assert.equal(runtimeStub.animationFrames.size, 1);
        assert.equal(phoneEl.classList.contains('resizing'), true);

        runtimeStub.dispose();
        assert.equal(runtimeStub.animationFrames.size, 0);
        assert.equal(phoneEl.classList.contains('resizing'), false);
        assert.equal(resizeHandle.dataset[runtimeModule.RESIZE_BOUND_ATTR], undefined);
    } finally {
        temporaryLayerModule.resetPhoneTemporaryLayerHost();
        env.restore();
    }
}

async function testToggleButtonDragBehavior() {
    const { toggleModule, settingsModule, contextBridgeModule } = await importModules();
    const clock = createFakeClock();
    const env = installFakeDom({ innerWidth: 1280, innerHeight: 900 });
    const animationFrames = new Map();
    let nextRafId = 1;
    const flushRaf = () => {
        const cbs = [...animationFrames.values()];
        animationFrames.clear();
        cbs.forEach((cb) => cb(Date.now()));
    };

    const toggleBtn = new PointerElement('button', env.document);
    toggleBtn.id = toggleModule.DOM_IDS.toggle;
    toggleBtn.style.left = '100px';
    toggleBtn.style.top = '120px';
    toggleBtn.style.transform = '';
    toggleBtn.style.transition = '';
    toggleBtn.offsetMetricReads = 0;
    Object.defineProperty(toggleBtn, 'offsetWidth', { configurable: true, get: () => { toggleBtn.offsetMetricReads += 1; return 40; } });
    Object.defineProperty(toggleBtn, 'offsetHeight', { configurable: true, get: () => { toggleBtn.offsetMetricReads += 1; return 40; } });
    toggleBtn.getBoundingClientRect = () => ({
        left: parseFloat(toggleBtn.style.left) || 0,
        top: parseFloat(toggleBtn.style.top) || 0,
        width: 40,
        height: 40,
    });
    const textEl = env.document.createElement('span');
    textEl.classList.add('yuzi-phone-toggle-text');
    toggleBtn.appendChild(textEl);
    env.document.body.appendChild(toggleBtn);

    const fakeContext = {
        extensionSettings: {
            [settingsModule.extensionName]: {
                ...settingsModule.defaultSettings,
                phoneToggleX: 100,
                phoneToggleY: 120,
                phoneToggleStyleSize: 40,
                phoneToggleStyleShape: 'circle',
                floatingToggleEnabled: true,
            },
        },
        saveSettingsDebounced() {},
    };
    Object.assign(env.window, {
        SillyTavern: { getContext: () => fakeContext },
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval,
        clearInterval: clock.clearInterval,
        requestAnimationFrame(cb) { const id = nextRafId++; animationFrames.set(id, cb); return id; },
        cancelAnimationFrame(id) { animationFrames.delete(id); },
    });

    try {
        contextBridgeModule.clearSillyTavernContextCache();
        let toggleClicks = 0;
        toggleModule.disposePhoneToggleInteractions();
        const btn = toggleModule.createPhoneToggleButton({ onToggle: () => { toggleClicks += 1; } });
        assert.equal(btn, toggleBtn);
        assert.equal(btn.style.left, '100px');
        assert.equal(btn.style.top, '120px');

        const send = (type, props) => {
            assert.ok(btn.listenerCount(type) > 0, `toggle button should listen to ${type}`);
            btn.dispatchEvent(createPointerEvent({ type, target: btn, ...props }));
        };

        // 1. Drag past 5px threshold coalesces into rAF + translate3d with 0 offsetWidth/Height reads
        send('pointerdown', { pointerId: 9, clientX: 120, clientY: 140 });
        assert.equal(btn.classList.contains('dragging'), true);

        btn.offsetMetricReads = 0;
        send('pointermove', { pointerId: 9, clientX: 123, clientY: 143 });
        assert.equal(animationFrames.size, 0, '移动未超过 5px 阈值不应启动拖拽 rAF');
        assert.equal(btn.style.transform, '');

        send('pointermove', { pointerId: 9, clientX: 160, clientY: 190 });
        send('pointermove', { pointerId: 9, clientX: 220, clientY: 260 });
        assert.equal(btn.offsetMetricReads, 0, 'pointermove 内严禁读取 offsetWidth/offsetHeight');
        assert.equal(animationFrames.size, 1, '同一帧内多次拖拽移动仅调度 1 次 rAF');
        assert.equal(btn.style.left, '100px');
        assert.equal(btn.style.top, '120px');

        flushRaf();
        assert.equal(btn.style.transform, 'translate3d(100px, 120px, 0)');
        assert.equal(btn.style.transition, 'none');

        send('pointermove', { pointerId: 9, clientX: 250, clientY: 300 });
        assert.equal(animationFrames.size, 1);
        send('pointerup', { pointerId: 9, clientX: 250, clientY: 300 });
        assert.equal(animationFrames.size, 0, 'pointerup 应取消待执行的 rAF');
        assert.equal(btn.style.left, '230px');
        assert.equal(btn.style.top, '280px');
        assert.equal(btn.style.transform, '');
        assert.equal(btn.style.transition, '');
        assert.equal(btn.classList.contains('dragging'), false);
        assert.equal(toggleClicks, 0);
        assert.equal(settingsModule.getPhoneSettings().phoneToggleX, 230);
        assert.equal(settingsModule.getPhoneSettings().phoneToggleY, 280);

        // 2. Short tap invokes onToggle; pointercancel does not
        send('pointerdown', { pointerId: 10, clientX: 240, clientY: 290 });
        send('pointerup', { pointerId: 10, clientX: 242, clientY: 292 });
        assert.equal(toggleClicks, 1);

        send('pointerdown', { pointerId: 11, clientX: 240, clientY: 290 });
        send('pointercancel', { pointerId: 11, clientX: 240, clientY: 290 });
        assert.equal(toggleClicks, 1);

        // 3. disposePhoneToggleInteractions cancels pending rAF and clears transform/dragging state
        send('pointerdown', { pointerId: 12, clientX: 240, clientY: 290 });
        send('pointermove', { pointerId: 12, clientX: 300, clientY: 350 });
        flushRaf();
        assert.equal(btn.style.transform, 'translate3d(60px, 60px, 0)');
        send('pointermove', { pointerId: 12, clientX: 320, clientY: 370 });
        assert.equal(animationFrames.size, 1);

        toggleModule.disposePhoneToggleInteractions();
        assert.equal(animationFrames.size, 0);
        assert.equal(btn.style.transform, '');
        assert.equal(btn.style.transition, '');
        assert.equal(btn.classList.contains('dragging'), false);
        assert.equal(btn.listenerCount(), 0);
    } finally {
        settingsModule.flushPhoneSettingsSave();
        await settingsModule.waitForPhoneSettingsSave();
        contextBridgeModule.clearSillyTavernContextCache();
        env.restore();
    }
}

async function testPhoneContainerInitialPosition() {
    const { toggleModule, settingsModule, contextBridgeModule } = await importModules();
    const env = installFakeDom({ innerWidth: 1280, innerHeight: 900 });
    const fakeContext = {
        extensionSettings: {
            [settingsModule.extensionName]: {
                ...settingsModule.defaultSettings,
                phoneContainerX: null,
                phoneContainerY: null,
            },
        },
        saveSettingsDebounced() {},
    };
    env.window.SillyTavern = { getContext: () => fakeContext };

    const setCoords = (x, y) => {
        const current = settingsModule.getPhoneSettings();
        current.phoneContainerX = x;
        current.phoneContainerY = y;
    };

    try {
        contextBridgeModule.clearSillyTavernContextCache();
        const width = settingsModule.defaultSettings.phoneContainerWidth;
        const height = settingsModule.defaultSettings.phoneContainerHeight;
        const expectedDefaultX = Math.max(10, 1280 - width - 40);
        const expectedDefaultY = Math.max(60, Math.floor((900 - height) / 2));

        // 1. null coordinates fall back to default position (not 0px/0px)
        setCoords(null, null);
        const freshContainer = toggleModule.createPhoneContainer();
        assert.equal(freshContainer.style.left, `${expectedDefaultX}px`, '首次安装 phoneContainerX=null 必须使用默认位置而非 0px');
        assert.equal(freshContainer.style.top, `${expectedDefaultY}px`, '首次安装 phoneContainerY=null 必须使用默认位置而非 0px');
        freshContainer.remove();

        // 2. undefined coordinates also fall back to defaults
        setCoords(undefined, undefined);
        const undefinedContainer = toggleModule.createPhoneContainer();
        assert.equal(undefinedContainer.style.left, `${expectedDefaultX}px`, 'undefined phoneContainerX 必须回退默认位置');
        assert.equal(undefinedContainer.style.top, `${expectedDefaultY}px`, 'undefined phoneContainerY 必须回退默认位置');
        undefinedContainer.remove();

        // 3. explicit saved 0 is still honored
        setCoords(0, 0);
        const zeroContainer = toggleModule.createPhoneContainer();
        assert.equal(zeroContainer.style.left, '0px', '显式保存的 phoneContainerX=0 必须保留 0px');
        assert.equal(zeroContainer.style.top, '0px', '显式保存的 phoneContainerY=0 必须保留 0px');
        zeroContainer.remove();

        // 4. applyPhoneTogglePosition treats empty string / null as unset while honoring 0
        const fakeBtn = env.document.createElement('button');
        fakeBtn.offsetWidth = 40;
        fakeBtn.offsetHeight = 40;
        const togglePos = toggleModule.applyPhoneTogglePosition(fakeBtn, {
            settings: { ...settingsModule.defaultSettings, phoneToggleX: '', phoneToggleY: null },
        });
        const expectedToggleDefault = settingsModule.getDefaultPhoneTogglePosition(40, 40);
        assert.equal(togglePos.x, expectedToggleDefault.x, '空字符串 phoneToggleX 必须回退默认位置');
        assert.equal(togglePos.y, expectedToggleDefault.y, 'null phoneToggleY 必须回退默认位置');

        const toggleZeroPos = toggleModule.applyPhoneTogglePosition(fakeBtn, {
            settings: { ...settingsModule.defaultSettings, phoneToggleX: 0, phoneToggleY: 0 },
        });
        assert.equal(toggleZeroPos.x, 0, '显式保存的 phoneToggleX=0 必须保留 0');
        assert.equal(toggleZeroPos.y, 0, '显式保存的 phoneToggleY=0 必须保留 0');
    } finally {
        setCoords(null, null);
        contextBridgeModule.clearSillyTavernContextCache();
        env.restore();
    }
}

runSuite('window-behavior', [
    ['destroyPhoneWindowInteractions 重建 runtime scope', testRuntimeReset],
    ['initPhoneShellDrag 幂等绑定、rAF 合并与落盘位置', testDragBehavior],
    ['initPhoneShellResize 关闭临时层、rAF 合并与清理', testResizeBehavior],
    ['createPhoneToggleButton 拖拽 rAF/translate3d、零强制布局与清理', testToggleButtonDragBehavior],
    ['createPhoneContainer 与 toggle 初始坐标回退及显式 0 保留', testPhoneContainerInitialPosition],
]);
