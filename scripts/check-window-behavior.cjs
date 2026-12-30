const assert = require('assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = process.cwd();

function toModuleUrl(relativePath) {
    return pathToFileURL(path.join(ROOT, relativePath)).href;
}

class FakePointerTarget {
    constructor(name = 'target') {
        this.name = name;
        this.dataset = {};
        this.style = {};
        this.listeners = new Map();
        this.capturedPointerIds = [];
        this.releasedPointerIds = [];
        this.children = [];
        this.parentNode = null;
    }

    addEventListener(type, handler) {
        this.listeners.set(type, handler);
    }

    removeEventListener(type, handler) {
        const current = this.listeners.get(type);
        if (current === handler) {
            this.listeners.delete(type);
        }
    }

    setPointerCapture(pointerId) {
        this.capturedPointerIds.push(pointerId);
    }

    releasePointerCapture(pointerId) {
        this.releasedPointerIds.push(pointerId);
    }

    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentNode = null;
        return child;
    }

    get firstChild() {
        return this.children[0] || null;
    }
}

class FakePhoneElement {
    constructor() {
        this.id = 'yuzi-phone-standalone';
        this.dataset = {};
        this.style = { left: '0px', top: '0px', width: '320px', height: '640px' };
        this.offsetWidth = 320;
        this.offsetHeight = 640;
        this._classes = new Set();
        this.classList = {
            add: (...tokens) => tokens.forEach((token) => this._classes.add(token)),
            remove: (...tokens) => tokens.forEach((token) => this._classes.delete(token)),
            contains: (token) => this._classes.has(token),
        };
        this.notch = new FakePointerTarget('notch');
        this.statusBar = new FakePointerTarget('statusBar');
        this.resizeHandle = new FakePointerTarget('resizeHandle');
        this.resizeHandle.getAttribute = (key) => (key === 'data-dir' ? 'se' : '');
    }

    getBoundingClientRect() {
        return {
            left: 100,
            top: 120,
            width: this.offsetWidth,
            height: this.offsetHeight,
        };
    }

    querySelector(selector) {
        if (selector === '.yuzi-phone-shell') {
            return {
                querySelector: (innerSelector) => {
                    if (innerSelector === '.yuzi-phone-notch') return this.notch;
                    if (innerSelector === '.yuzi-phone-status-bar') return this.statusBar;
                    return null;
                },
            };
        }
        return null;
    }

    querySelectorAll(selector) {
        if (selector === '.yuzi-phone-resize') {
            return [this.resizeHandle];
        }
        return [];
    }
}

function createFakeDocument(phoneEl) {
    return {
        getElementById(id) {
            if (id === 'yuzi-phone-standalone') {
                return phoneEl;
            }
            return null;
        },
    };
}

function createFakeWindow() {
    const dispatchedEvents = [];
    return {
        innerWidth: 1280,
        innerHeight: 900,
        dispatchedEvents,
        dispatchEvent(event) {
            dispatchedEvents.push(event);
            return true;
        },
        setTimeout: global.setTimeout,
        clearTimeout: global.clearTimeout,
        setInterval: global.setInterval,
        clearInterval: global.clearInterval,
        requestAnimationFrame(callback) {
            if (typeof callback === 'function') {
                callback(Date.now());
            }
            return 1;
        },
        cancelAnimationFrame() {},
    };
}

function createPointerEvent({ pointerId = 1, clientX = 0, clientY = 0, target = null } = {}) {
    return {
        pointerId,
        clientX,
        clientY,
        target,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
            this.defaultPrevented = true;
        },
        stopPropagation() {
            this.propagationStopped = true;
        },
    };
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
        requestAnimationFrame(callback) {
            const id = nextAnimationFrameId++;
            animationFrames.set(id, callback);
            return id;
        },
        cancelAnimationFrame(id) {
            animationFrames.delete(id);
        },
        flushAnimationFrames() {
            const callbacks = [...animationFrames.values()];
            animationFrames.clear();
            callbacks.forEach((callback) => callback(Date.now()));
        },
        addEventListener(target, type, handler, options) {
            target.addEventListener(type, handler, options);
            const record = { target, type, handler, options };
            listeners.push(record);
            return () => {
                target.removeEventListener(type, handler, options);
            };
        },
        registerCleanup(cleanup) {
            cleanups.push(cleanup);
            return () => {
                const index = cleanups.indexOf(cleanup);
                if (index >= 0) cleanups.splice(index, 1);
            };
        },
        dispose() {
            while (cleanups.length > 0) {
                const cleanup = cleanups.shift();
                cleanup?.();
            }
            listeners.length = 0;
        },
    };
}

async function importModules() {
    const runtimeModule = await import(toModuleUrl('modules/window/runtime.js'));
    const dragModule = await import(toModuleUrl('modules/window/drag.js'));
    const resizeModule = await import(toModuleUrl('modules/window/resize.js'));
    const toggleModule = await import(toModuleUrl('modules/bootstrap/toggle-button.js'));
    const settingsModule = await import(toModuleUrl('modules/settings.js'));
    const contextBridgeModule = await import(toModuleUrl('modules/integration/context-bridge.js'));
    const temporaryLayerModule = await import(toModuleUrl('modules/phone-core/shell-temporary-layer-host.js'));
    return {
        runtimeModule,
        dragModule,
        resizeModule,
        toggleModule,
        settingsModule,
        contextBridgeModule,
        temporaryLayerModule,
    };
}

async function testRuntimeReset(runtimeModule) {
    const runtimeA = runtimeModule.getWindowInteractionRuntime();
    runtimeModule.destroyPhoneWindowInteractions();
    const runtimeB = runtimeModule.getWindowInteractionRuntime();

    assert.notEqual(runtimeA, runtimeB);
}

async function testDragBehavior(runtimeModule, dragModule) {
    const phoneEl = new FakePhoneElement();
    global.document = createFakeDocument(phoneEl);
    global.window = createFakeWindow();
    global.HTMLElement = FakePointerTarget;

    const runtimeStub = createRuntimeStub();
    const saveCalls = [];
    dragModule.__test__setDeps({
        getWindowInteractionRuntime: () => runtimeStub,
        constrainPosition: (x, y) => ({ x, y }),
        savePhoneSettingsPatch: (patch) => saveCalls.push(patch),
    });

    dragModule.initPhoneShellDrag();
    assert.equal(phoneEl.notch.dataset[runtimeModule.DRAG_BOUND_ATTR], '1');
    assert.equal(phoneEl.statusBar.dataset[runtimeModule.DRAG_BOUND_ATTR], '1');

    const firstListenerCount = runtimeStub.listeners.length;
    dragModule.initPhoneShellDrag();
    assert.equal(runtimeStub.listeners.length, firstListenerCount);

    const down = createPointerEvent({ pointerId: 5, clientX: 140, clientY: 170, target: phoneEl.notch });
    runtimeStub.listeners.find((item) => item.target === phoneEl.notch && item.type === 'pointerdown').handler(down);

    const move = createPointerEvent({ pointerId: 5, clientX: 200, clientY: 230, target: phoneEl.notch });
    const fartherMove = createPointerEvent({ pointerId: 5, clientX: 300, clientY: 350, target: phoneEl.notch });
    const moveHandler = runtimeStub.listeners.find(
        (item) => item.target === phoneEl.notch && item.type === 'pointermove',
    ).handler;
    moveHandler(move);
    moveHandler(fartherMove);
    assert.equal(phoneEl.style.left, '0px');
    assert.equal(phoneEl.style.top, '0px');
    assert.equal(runtimeStub.animationFrames.size, 1, 'drag updates in one frame should be coalesced');
    runtimeStub.flushAnimationFrames();
    assert.equal(phoneEl.style.transform, 'translate3d(160px, 180px, 0)');

    moveHandler(move);
    assert.equal(runtimeStub.animationFrames.size, 1);
    const up = createPointerEvent({ pointerId: 5, clientX: 200, clientY: 230, target: phoneEl.notch });
    runtimeStub.listeners.find((item) => item.target === phoneEl.notch && item.type === 'pointerup').handler(up);
    assert.equal(runtimeStub.animationFrames.size, 0);
    assert.equal(phoneEl.style.left, '160px');
    assert.equal(phoneEl.style.top, '180px');
    assert.equal(phoneEl.style.transform, '');
    assert.deepEqual(saveCalls, [
        { phoneContainerX: 160, phoneContainerY: 180 },
    ]);

    runtimeStub.dispose();
    assert.equal(phoneEl.notch.dataset[runtimeModule.DRAG_BOUND_ATTR], undefined);
    assert.equal(phoneEl.statusBar.dataset[runtimeModule.DRAG_BOUND_ATTR], undefined);
}

async function testResizeBehavior(runtimeModule, resizeModule, temporaryLayerModule) {
    const phoneEl = new FakePhoneElement();
    global.document = createFakeDocument(phoneEl);
    global.window = createFakeWindow();
    global.HTMLElement = FakePointerTarget;

    const runtimeStub = createRuntimeStub();
    const saveCalls = [];
    resizeModule.__test__setDeps({
        getWindowInteractionRuntime: () => runtimeStub,
        constrainPosition: (x, y) => ({ x: x + 5, y: y + 6 }),
        savePhoneSettingsPatch: (patch) => saveCalls.push(patch),
    });

    resizeModule.initPhoneShellResize();
    assert.equal(phoneEl.resizeHandle.dataset[runtimeModule.RESIZE_BOUND_ATTR], '1');

    const firstListenerCount = runtimeStub.listeners.length;
    resizeModule.initPhoneShellResize();
    assert.equal(runtimeStub.listeners.length, firstListenerCount);

    const down = createPointerEvent({ pointerId: 7, clientX: 100, clientY: 120, target: phoneEl.resizeHandle });
    const temporaryLayerHost = new FakePointerTarget('temporaryLayerHost');
    temporaryLayerModule.registerPhoneTemporaryLayerHost(temporaryLayerHost);
    temporaryLayerModule.mountPhoneTemporaryLayer(new FakePointerTarget('temporaryLayer'));
    assert.equal(temporaryLayerHost.children.length, 1);
    runtimeStub.listeners.find((item) => item.target === phoneEl.resizeHandle && item.type === 'pointerdown').handler(down);
    assert.equal(temporaryLayerHost.children.length, 0, '开始缩放会立即关闭手机壳临时层');

    assert.deepEqual(global.window.dispatchedEvents.map((event) => event.type), ['yuzi-phone-resize-start']);

    const move = createPointerEvent({ pointerId: 7, clientX: 140, clientY: 160, target: phoneEl.resizeHandle });
    const fartherMove = createPointerEvent({ pointerId: 7, clientX: 180, clientY: 210, target: phoneEl.resizeHandle });
    const moveHandler = runtimeStub.listeners.find(
        (item) => item.target === phoneEl.resizeHandle && item.type === 'pointermove',
    ).handler;
    moveHandler(move);
    moveHandler(fartherMove);
    assert.equal(phoneEl.style.width, '320px', '缩放期间样式更新应合并到 rAF');
    assert.equal(phoneEl.style.height, '640px');
    assert.equal(runtimeStub.animationFrames.size, 1, '同一帧内多次 pointermove 仅调度 1 次 rAF');

    runtimeStub.flushAnimationFrames();
    assert.equal(runtimeStub.animationFrames.size, 0);
    assert.equal(phoneEl.style.width, '400px');
    assert.equal(phoneEl.style.height, '730px');

    Object.defineProperty(phoneEl, 'offsetWidth', {
        configurable: true,
        get: () => parseInt(phoneEl.style.width, 10) || 0,
    });
    Object.defineProperty(phoneEl, 'offsetHeight', {
        configurable: true,
        get: () => parseInt(phoneEl.style.height, 10) || 0,
    });

    const finalMove = createPointerEvent({ pointerId: 7, clientX: 210, clientY: 250, target: phoneEl.resizeHandle });
    moveHandler(finalMove);
    assert.equal(runtimeStub.animationFrames.size, 1);
    assert.equal(phoneEl.style.width, '400px');

    phoneEl.style.left = '30px';
    phoneEl.style.top = '40px';
    const up = createPointerEvent({ pointerId: 7, clientX: 210, clientY: 250, target: phoneEl.resizeHandle });
    runtimeStub.listeners.find((item) => item.target === phoneEl.resizeHandle && item.type === 'pointerup').handler(up);

    assert.equal(runtimeStub.animationFrames.size, 0, 'pointerup 应取消待执行的 rAF 并同步落盘最终尺寸');
    assert.equal(phoneEl.style.width, '430px');
    assert.equal(phoneEl.style.height, '770px');
    assert.deepEqual(saveCalls, [
        { phoneContainerX: 35, phoneContainerY: 46, phoneContainerWidth: 430, phoneContainerHeight: 770 },
    ]);

    // Verify cleanup cancels any pending resize rAF and resets resizing state.
    runtimeStub.listeners.find((item) => item.target === phoneEl.resizeHandle && item.type === 'pointerdown').handler(down);
    moveHandler(move);
    assert.equal(runtimeStub.animationFrames.size, 1);
    assert.equal(phoneEl.classList.contains('resizing'), true);

    runtimeStub.dispose();
    temporaryLayerModule.resetPhoneTemporaryLayerHost();
    assert.equal(runtimeStub.animationFrames.size, 0);
    assert.equal(phoneEl.classList.contains('resizing'), false);
    assert.equal(phoneEl.resizeHandle.dataset[runtimeModule.RESIZE_BOUND_ATTR], undefined);
}

class FakeToggleElement extends FakePointerTarget {
    constructor(id = 'yuzi-phone-toggle') {
        super(id);
        this.id = id;
        this.hidden = false;
        this.title = '';
        this.attributes = new Map();
        this._classes = new Set();
        this.offsetMetricReads = 0;
        this._width = 40;
        this._height = 40;
        this.style = {
            left: '100px',
            top: '120px',
            transform: '',
            transition: '',
            display: '',
            visibility: '',
            backgroundImage: '',
            setProperty: (key, value) => {
                this.style[key] = value;
            },
        };
        this.classList = {
            add: (...tokens) => tokens.forEach((token) => this._classes.add(token)),
            remove: (...tokens) => tokens.forEach((token) => this._classes.delete(token)),
            contains: (token) => this._classes.has(token),
            toggle: (token, force) => {
                const shouldAdd = force === undefined ? !this._classes.has(token) : Boolean(force);
                if (shouldAdd) this._classes.add(token);
                else this._classes.delete(token);
                return shouldAdd;
            },
        };
        this._textEl = { textContent: '' };
    }

    get offsetWidth() {
        this.offsetMetricReads += 1;
        return this._width;
    }

    get offsetHeight() {
        this.offsetMetricReads += 1;
        return this._height;
    }

    setAttribute(key, value) {
        this.attributes.set(key, String(value));
    }

    getAttribute(key) {
        return this.attributes.get(key) ?? null;
    }

    querySelector(selector) {
        if (selector === '.yuzi-phone-toggle-text') return this._textEl;
        return null;
    }

    getBoundingClientRect() {
        return {
            left: parseFloat(this.style.left) || 0,
            top: parseFloat(this.style.top) || 0,
            width: this._width,
            height: this._height,
        };
    }
}

async function testToggleButtonDragBehavior(toggleModule, settingsModule, contextBridgeModule) {
    const toggleBtn = new FakeToggleElement(toggleModule.DOM_IDS.toggle);
    const animationFrames = new Map();
    let nextAnimationFrameId = 1;
    let nextTimerId = 1;
    const timers = new Map();
    const extensionSettings = {
        [settingsModule.extensionName]: {
            ...settingsModule.defaultSettings,
            phoneToggleX: 100,
            phoneToggleY: 120,
            phoneToggleStyleSize: 40,
            phoneToggleStyleShape: 'circle',
            floatingToggleEnabled: true,
        },
    };
    const fakeContext = {
        extensionSettings,
        saveSettingsDebounced() {},
    };

    global.HTMLElement = FakePointerTarget;
    global.document = {
        getElementById(id) {
            return id === toggleModule.DOM_IDS.toggle ? toggleBtn : null;
        },
        body: new FakePointerTarget('body'),
    };
    global.window = {
        innerWidth: 1280,
        innerHeight: 900,
        SillyTavern: {
            getContext: () => fakeContext,
        },
        dispatchEvent() {
            return true;
        },
        addEventListener() {},
        removeEventListener() {},
        setTimeout(cb) {
            const id = nextTimerId++;
            timers.set(id, cb);
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
        setInterval() {
            return 1;
        },
        clearInterval() {},
        requestAnimationFrame(callback) {
            const id = nextAnimationFrameId++;
            animationFrames.set(id, callback);
            return id;
        },
        cancelAnimationFrame(id) {
            animationFrames.delete(id);
        },
        flushAnimationFrames() {
            const callbacks = [...animationFrames.values()];
            animationFrames.clear();
            callbacks.forEach((callback) => callback(Date.now()));
        },
    };
    contextBridgeModule.clearSillyTavernContextCache();

    let toggleClicks = 0;
    toggleModule.disposePhoneToggleInteractions();
    const btn = toggleModule.createPhoneToggleButton({
        onToggle: () => {
            toggleClicks += 1;
        },
    });
    assert.equal(btn, toggleBtn);
    assert.equal(btn.style.left, '100px');
    assert.equal(btn.style.top, '120px');

    const dispatch = (type, event) => {
        const handler = btn.listeners.get(type);
        assert.equal(typeof handler, 'function', `toggle button should listen to ${type}`);
        handler({ type, ...event });
    };

    // 1. Drag past threshold coalesces into rAF + translate3d without reading offsetWidth/offsetHeight in pointermove
    dispatch('pointerdown', createPointerEvent({ pointerId: 9, clientX: 120, clientY: 140, target: btn }));
    assert.equal(btn.classList.contains('dragging'), true);

    btn.offsetMetricReads = 0;
    dispatch('pointermove', createPointerEvent({ pointerId: 9, clientX: 123, clientY: 143, target: btn }));
    assert.equal(animationFrames.size, 0, '移动未超过 5px 阈值不应启动拖拽 rAF');
    assert.equal(btn.style.transform, '');

    dispatch('pointermove', createPointerEvent({ pointerId: 9, clientX: 160, clientY: 190, target: btn }));
    dispatch('pointermove', createPointerEvent({ pointerId: 9, clientX: 220, clientY: 260, target: btn }));
    assert.equal(btn.offsetMetricReads, 0, 'pointermove 内严禁读取 offsetWidth/offsetHeight');
    assert.equal(animationFrames.size, 1, '同一帧内多次拖拽移动仅调度 1 次 rAF');
    assert.equal(btn.style.left, '100px');
    assert.equal(btn.style.top, '120px');

    global.window.flushAnimationFrames();
    assert.equal(btn.style.transform, 'translate3d(100px, 120px, 0)');
    assert.equal(btn.style.transition, 'none');

    // Queue another frame and finish drag before it flushes
    dispatch('pointermove', createPointerEvent({ pointerId: 9, clientX: 250, clientY: 300, target: btn }));
    assert.equal(animationFrames.size, 1);

    dispatch('pointerup', createPointerEvent({ pointerId: 9, clientX: 250, clientY: 300, target: btn }));
    assert.equal(animationFrames.size, 0, 'pointerup 应取消待执行的 rAF');
    assert.equal(btn.style.left, '230px');
    assert.equal(btn.style.top, '280px');
    assert.equal(btn.style.transform, '');
    assert.equal(btn.style.transition, '');
    assert.equal(btn.classList.contains('dragging'), false);
    assert.equal(toggleClicks, 0);
    assert.equal(settingsModule.getPhoneSettings().phoneToggleX, 230);
    assert.equal(settingsModule.getPhoneSettings().phoneToggleY, 280);

    // 2. Short tap without movement invokes onToggle; pointercancel does not
    dispatch('pointerdown', createPointerEvent({ pointerId: 10, clientX: 240, clientY: 290, target: btn }));
    dispatch('pointerup', createPointerEvent({ pointerId: 10, clientX: 242, clientY: 292, target: btn }));
    assert.equal(toggleClicks, 1);

    dispatch('pointerdown', createPointerEvent({ pointerId: 11, clientX: 240, clientY: 290, target: btn }));
    dispatch('pointercancel', createPointerEvent({ pointerId: 11, clientX: 240, clientY: 290, target: btn }));
    assert.equal(toggleClicks, 1);

    // 3. disposePhoneToggleInteractions cancels pending rAF and clears transform/dragging state
    dispatch('pointerdown', createPointerEvent({ pointerId: 12, clientX: 240, clientY: 290, target: btn }));
    dispatch('pointermove', createPointerEvent({ pointerId: 12, clientX: 300, clientY: 350, target: btn }));
    global.window.flushAnimationFrames();
    assert.equal(btn.style.transform, 'translate3d(60px, 60px, 0)');
    dispatch('pointermove', createPointerEvent({ pointerId: 12, clientX: 320, clientY: 370, target: btn }));
    assert.equal(animationFrames.size, 1);

    toggleModule.disposePhoneToggleInteractions();
    assert.equal(animationFrames.size, 0);
    assert.equal(btn.style.transform, '');
    assert.equal(btn.style.transition, '');
    assert.equal(btn.classList.contains('dragging'), false);
    assert.equal(btn.listeners.size, 0);

    settingsModule.flushPhoneSettingsSave();
    contextBridgeModule.clearSillyTavernContextCache();
}

async function main() {
    const {
        runtimeModule,
        dragModule,
        resizeModule,
        toggleModule,
        settingsModule,
        contextBridgeModule,
        temporaryLayerModule,
    } = await importModules();

    await testRuntimeReset(runtimeModule);
    await testDragBehavior(runtimeModule, dragModule);
    await testResizeBehavior(runtimeModule, resizeModule, temporaryLayerModule);
    await testToggleButtonDragBehavior(toggleModule, settingsModule, contextBridgeModule);

    console.log('[window-behavior-check] 检查通过');
    console.log('- OK | destroyPhoneWindowInteractions() 会重建 runtime scope');
    console.log('- OK | initPhoneShellDrag() 防止重复绑定并在拖拽结束后写入位置设置');
    console.log('- OK | initPhoneShellResize() 合并 rAF 更新并在缩放结束后同步落盘尺寸设置');
    console.log('- OK | createPhoneToggleButton() 拖拽使用 rAF + translate3d 且不在 pointermove 触发强制布局');
    console.log('- OK | cleanup 后 drag/resize/toggle 绑定标记与待执行 rAF 会被清理');
}

main().catch((error) => {
    console.error('[window-behavior-check] 检查失败：');
    console.error(error);
    process.exitCode = 1;
});
