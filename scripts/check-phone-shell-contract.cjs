const {
    assert,
    importModule,
    readSource,
    runSuite,
} = require('./helpers/test-env.cjs');
const {
    FakeElement,
    FakeEvent,
    FakeMutationObserver,
    installFakeDom,
} = require('./helpers/fake-dom.cjs');

const CROP_TOKEN_NAMES = [
    '--yuzi-phone-crop-overlay-hidden-opacity',
    '--yuzi-phone-crop-overlay-visible-opacity',
    '--yuzi-phone-crop-transition-timing',
    '--yuzi-phone-crop-dialog-inline-size',
    '--yuzi-phone-crop-dialog-compact-inline-size',
    '--yuzi-phone-crop-stage-min-height',
    '--yuzi-phone-crop-stage-compact-min-height',
    '--yuzi-phone-crop-image-max-height',
    '--yuzi-phone-crop-box-overlay-shadow',
    '--yuzi-phone-crop-grid-first-line-position',
    '--yuzi-phone-crop-grid-second-line-position',
    '--yuzi-phone-crop-handle-size',
    '--yuzi-phone-crop-handle-compact-size',
    '--yuzi-phone-crop-action-z-index',
    '--yuzi-phone-settings-home-quick-select-min-width',
    '--yuzi-phone-settings-home-quick-select-max-width',
];

const DEFAULT_COMPUTED_STYLE = () => ({
    background: '',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    display: 'block',
    pointerEvents: 'auto',
    visibility: 'visible',
});

const makeScrollRow = (key, top, bottom) => ({
    dataset: { key },
    getBoundingClientRect: () => ({ top, bottom }),
});

const makeScrollRoot = (rows = [], {
    top = 100,
    bottom = 300,
    scrollTop = 0,
    scrollHeight = 600,
    clientHeight = 200,
} = {}) => ({
    children: rows,
    scrollTop,
    scrollHeight,
    clientHeight,
    querySelectorAll: () => rows,
    getBoundingClientRect: () => ({ top, bottom }),
});

async function testShellAppControlsAndTemporaryLayers() {
    const [controls, layers, shellUi, listTemplates, detailTemplates, variableTemplates] = await Promise.all([
        importModule('modules/phone-core/shell-app-controls.js'),
        importModule('modules/phone-core/shell-temporary-layer-host.js'),
        importModule('modules/phone-core/shell-ui.js'),
        importModule('modules/table-viewer/list-page-template.js'),
        importModule('modules/table-viewer/detail-page-template.js'),
        importModule('modules/variable-manager/templates.js'),
    ]);

    // Shell HTML & CSS namespacing / bottom-bar contracts
    const shellHtml = shellUi.buildPhoneShellHtml();
    const shellClassTokens = [...shellHtml.matchAll(/class="([^"]*)"/g)]
        .flatMap((m) => m[1].split(/\s+/).filter(Boolean));
    const namespacedShellClasses = [
        'yuzi-phone-shell', 'yuzi-phone-notch', 'yuzi-phone-status-bar', 'yuzi-phone-status-time',
        'yuzi-phone-status-icons', 'yuzi-phone-screen', 'yuzi-phone-temporary-layer-host', 'yuzi-phone-home-indicator',
    ];
    assert.deepEqual(
        namespacedShellClasses.filter((cls) => shellClassTokens.includes(cls)),
        namespacedShellClasses,
        '手机壳核心 DOM class 全部使用 Yuzi 独占命名空间',
    );
    assert.deepEqual(
        namespacedShellClasses.map((c) => c.replace(/^yuzi-/, '')).filter((cls) => shellClassTokens.includes(cls)),
        [],
        '手机壳不再暴露可被其他扩展全局 CSS 命中的旧 class',
    );
    assert.equal(shellClassTokens.filter((cls) => cls === 'yuzi-phone-status-bar').length, 1, '手机壳只渲染一套状态栏');
    assert.match(shellHtml, /data-yuzi-phone-home-indicator/);
    assert.match(shellHtml, /data-yuzi-phone-temporary-layer-host/);
    assert.doesNotMatch(shellHtml, /\bdata-phone-(?:home-indicator|temporary-layer-host)\b/);

    assert.doesNotMatch(listTemplates.buildGenericListBottomBarHtml(), /data-phone-bottom-bar/);
    assert.doesNotMatch(detailTemplates.buildGenericDetailPageHtml({
        genericStylePayload: { className: '', dataAttrs: '', styleAttr: '', templateId: '' },
        state: {},
    }), /data-phone-bottom-bar/);
    const variableHtml = variableTemplates.buildVariableManagerPageHtml(-1, false);
    assert.equal((variableHtml.match(/data-phone-bottom-bar/g) || []).length, 1);
    assert.match(variableHtml, /class="phone-entry-fab phone-list-fab vm-add-btn"/);

    const shellCss = readSource('styles/phone-base/01-shell-system.css');
    const lineCss = readSource('styles/phone-base/13-line-app.css');
    const contentPresetsCss = readSource('styles/13-content-presets.css');
    const bottomVizCss = readSource('styles/18-bottom-visualization.css');
    const variableCss = readSource('styles/12-variable-manager.css');
    assert.match(shellCss, /#yuzi-phone-standalone\s+\.phone-page\[data-yuzi-phone-bottom-bar="docked"\]\s*\{[^}]*padding-bottom:/s);
    assert.match(shellCss, /\.phone-page\[data-yuzi-phone-bottom-bar="docked"\]::after\s*\{[^}]*background:/s);
    assert.doesNotMatch(shellCss, /(^|[,{]\s*)\.phone-(?:shell|screen|home-indicator|notch|status-bar|status-time|status-icons|temporary-layer-host)\b/m);
    assert.doesNotMatch(shellCss, /mask-image\s*:/i, '手机壳禁止使用高开销 legacy mask-image');
    assert.doesNotMatch(shellCss, /\.yuzi-phone-shell:has\(/, '手机壳禁止使用后代 :has() 选择器');
    assert.match(shellCss, /#yuzi-phone-standalone\s+\.yuzi-phone-shell\s*\{[^}]*overflow:\s*hidden;[^}]*overflow:\s*clip;[^}]*isolation:\s*isolate;/s);
    assert.match(shellCss, /\.yuzi-phone-shell\[data-yuzi-phone-status-bar-mode="home-white"\]\s+\.yuzi-phone-status-bar/);
    assert.match(shellCss, /\.yuzi-phone-shell\[data-yuzi-phone-status-bar-mode="home-black"\]\s+\.yuzi-phone-status-bar/);
    assert.match(shellCss, /\.yuzi-phone-shell\[data-yuzi-phone-status-bar-mode="overlay-light"\]\s+\.yuzi-phone-status-bar/);
    assert.doesNotMatch(lineCss, /\.yuzi-phone-shell:has\(/, 'LINE 样式禁止使用 .yuzi-phone-shell:has()');
    assert.match(lineCss, /\.yuzi-phone-shell\[data-yuzi-phone-status-bar-mode="line-cover"\]\s+\.yuzi-phone-status-bar/);
    assert.match(contentPresetsCss, /\.phone-content-preset-root\s*\{[^}]*contain:\s*layout style paint;[^}]*isolation:\s*isolate;/s);
    assert.match(bottomVizCss, /\.yuzi-bottom-content\[data-beautified="true"\]\s*\{[^}]*contain:\s*layout style paint;[^}]*isolation:\s*isolate;/s);
    assert.match(bottomVizCss, /\.yuzi-bottom-content\[data-staging="true"\]\s*\{[^}]*contain:\s*layout style paint;/s);
    assert.match(variableCss, /\.vm-delete-bar\s*\{[^}]*background:\s*var\(--yuzi-variable-manager-surface-strong\);/s);

    // Runtime DOM behavior using shared FakeDom
    const env = installFakeDom({ globals: { requestAnimationFrame: undefined, cancelAnimationFrame: undefined } });
    try {
        env.document.defaultView = env.window;
        env.window.MutationObserver = FakeMutationObserver;
        env.window.requestAnimationFrame = undefined;
        env.window.cancelAnimationFrame = undefined;
        env.window.getComputedStyle = (el) => el._computedStyle || DEFAULT_COMPUTED_STYLE();
        globalThis.getComputedStyle = env.window.getComputedStyle;

        const makeEl = (classes = [], tag = 'div') => {
            const el = env.document.createElement(tag);
            el.classList.add(...classes);
            el._computedStyle = DEFAULT_COMPUTED_STYLE();
            return el;
        };

        const root = env.document.body.appendChild(makeEl());
        const shell = root.appendChild(makeEl(['yuzi-phone-shell']));
        let shellAttrWrites = 0;
        const origSetAttribute = shell.setAttribute.bind(shell);
        shell.setAttribute = (...args) => { shellAttrWrites += 1; return origSetAttribute(...args); };

        const screen = shell.appendChild(makeEl(['yuzi-phone-screen']));
        const temporaryLayerHost = shell.appendChild(makeEl(['yuzi-phone-temporary-layer-host']));
        temporaryLayerHost.setAttribute('data-yuzi-phone-temporary-layer-host', '');
        const indicator = shell.appendChild(makeEl(['yuzi-phone-home-indicator']));
        indicator.setAttribute('data-yuzi-phone-home-indicator', '');

        let route = 'home';
        const navigations = [];
        const controller = controls.bindPhoneShellAppControls(root, {
            getCurrentRoute: () => route,
            navigateTo: (nextRoute) => navigations.push(nextRoute),
        });

        assert.equal(indicator.hidden, true, '主页不显示 Home Indicator');
        route = 'qq';
        controller.refresh();
        assert.equal(indicator.hidden, false, '非主页显示 Home Indicator');
        assert.equal(shell.getAttribute('data-yuzi-phone-home-indicator-layout'), 'floating', '无底栏页面保留悬浮 Home Indicator');

        const pageWithBar = screen.appendChild(makeEl(['phone-page']));
        const bottomBar = pageWithBar.appendChild(makeEl());
        bottomBar.setAttribute('data-phone-bottom-bar', '');
        bottomBar._computedStyle.backgroundColor = 'rgb(245, 245, 245)';
        const observer = FakeMutationObserver.instances.at(-1);
        observer.trigger();
        assert.equal(shell.getAttribute('data-yuzi-phone-home-indicator-layout'), 'docked', '当前页存在可见底栏时 Home Indicator 自动停靠');
        assert.equal(pageWithBar.style.getPropertyValue('--yuzi-phone-home-region-background'), 'rgb(245, 245, 245)', '页面 Home 区域自动继承当前底栏背景');

        const composerInput = pageWithBar.appendChild(makeEl(['yuzi-qq-composer-input'], 'textarea'));
        const writesBeforeComposer = shellAttrWrites;
        observer.trigger([{ type: 'attributes', attributeName: 'style', target: composerInput }]);
        assert.equal(shellAttrWrites, writesBeforeComposer, 'textarea/composer 的普通 style.height 变化不刷新 Home Indicator');

        const assertMutationRefreshes = (record, message) => {
            const before = shellAttrWrites;
            observer.trigger([record]);
            assert.equal(shellAttrWrites, before + 1, message);
        };
        assertMutationRefreshes({ type: 'childList', target: screen }, '页面子树变化仍刷新 Home Indicator');
        assertMutationRefreshes({ type: 'attributes', attributeName: 'class', target: pageWithBar }, '页面 class 变化仍刷新 Home Indicator');
        assertMutationRefreshes({ type: 'attributes', attributeName: 'hidden', target: bottomBar }, '底栏 hidden 变化仍刷新 Home Indicator');
        assertMutationRefreshes({ type: 'attributes', attributeName: 'aria-hidden', target: bottomBar }, '底栏 aria-hidden 变化仍刷新 Home Indicator');
        assertMutationRefreshes({ type: 'attributes', attributeName: 'data-phone-bottom-bar', target: bottomBar }, '底栏契约属性变化仍刷新 Home Indicator');
        assertMutationRefreshes({ type: 'attributes', attributeName: 'style', target: bottomBar }, '底栏可见性 style 变化仍刷新 Home Indicator');
        assertMutationRefreshes({ type: 'attributes', attributeName: 'data-yuzi-phone-theme', target: root }, 'Yuzi 主题变化仍刷新 Home Indicator');

        bottomBar._computedStyle.pointerEvents = 'none';
        observer.trigger();
        assert.equal(shell.getAttribute('data-yuzi-phone-home-indicator-layout'), 'floating', '隐藏底栏不触发停靠');

        bottomBar._computedStyle.pointerEvents = 'auto';
        const pageWithoutBar = screen.appendChild(makeEl(['phone-page']));
        observer.trigger();
        assert.equal(shell.getAttribute('data-yuzi-phone-home-indicator-layout'), 'floating', '只检测当前活动页面，不读取历史页面底栏');

        screen.removeChild(pageWithoutBar);
        observer.trigger();
        assert.equal(shell.getAttribute('data-yuzi-phone-home-indicator-layout'), 'docked', '返回带底栏页面后自动恢复停靠');

        indicator.click();
        assert.deepEqual(navigations, ['home'], 'Home Indicator 只请求回到主页');

        let closed = 0;
        const disposeLayer = layers.mountPhoneTemporaryLayer(makeEl(), () => { closed += 1; });
        assert.equal(temporaryLayerHost.children.length, 1, '临时层挂载到手机壳宿主');
        layers.clearPhoneTemporaryLayers();
        assert.equal(closed, 1, '清理临时层时调用关闭回调');
        assert.equal(temporaryLayerHost.children.length, 0, '清理临时层时移除手机壳宿主内容');
        disposeLayer();

        controller.dispose();
        assert.equal(FakeMutationObserver.instances[0].disconnected, true, '销毁外壳控制器时停止底栏观察');
        assert.equal(env.window.listenerCount('resize'), 0, '销毁外壳控制器时移除尺寸监听');
        layers.resetPhoneTemporaryLayerHost();

        const firstController = controls.bindPhoneShellAppControls(root, { getCurrentRoute: () => route, navigateTo: (r) => navigations.push(r) });
        const replacementController = controls.bindPhoneShellAppControls(root, { getCurrentRoute: () => route, navigateTo: (r) => navigations.push(r) });
        let replacementClosed = 0;
        layers.mountPhoneTemporaryLayer(makeEl(), () => { replacementClosed += 1; });

        firstController.dispose();
        assert.equal(layers.getPhoneTemporaryLayerHost(), temporaryLayerHost, '旧控制器释放时不能清掉新一轮外壳注册');
        assert.equal(temporaryLayerHost.children.length, 1, '旧控制器释放时保留新一轮临时层');
        assert.equal(replacementClosed, 0, '旧控制器不触发新一轮临时层关闭回调');

        replacementController.dispose();
        assert.equal(layers.getPhoneTemporaryLayerHost(), null, '当前控制器释放时重置临时层宿主');
        assert.equal(temporaryLayerHost.children.length, 0, '当前控制器释放时清理临时层节点');
        assert.equal(replacementClosed, 1, '当前控制器释放时触发临时层关闭回调');
    } finally {
        layers.resetPhoneTemporaryLayerHost();
        env.restore();
    }
}

async function testImageCropTokensAndDialogLifecycle() {
    const imageCropCss = readSource('styles/phone-base/08-image-crop.css');
    const phoneTokens = readSource('styles/phone-base/00-phone-tokens.css');
    const variables = readSource('docs/phone-ui-variables.md');
    const cssWithoutMediaPrelude = imageCropCss.replace(/@media[^\{]+\{/g, '@media {');

    for (const token of CROP_TOKEN_NAMES) {
        assert.match(phoneTokens, new RegExp(`${token}:`), `crop token ${token} must be registered`);
        assert.match(variables, new RegExp(token), `crop token ${token} must be documented`);
        assert.match(imageCropCss, new RegExp(`var\\(${token}\\)`), `crop stylesheet must consume ${token}`);
    }
    assert.doesNotMatch(
        cssWithoutMediaPrelude,
        /#[0-9a-f]{3,8}\b|rgba?\(|\b\d+(?:\.\d+)?(?:px|rem|em|ms|s)\b/i,
        'crop component rules must not scatter raw visual literals',
    );

    const [layers, crop, { createRuntimeScope }] = await Promise.all([
        importModule('modules/phone-core/shell-temporary-layer-host.js'),
        importModule('modules/settings-app/services/media-upload/crop.js'),
        importModule('modules/runtime-manager.js'),
    ]);

    const env = installFakeDom();
    class FakeImg extends FakeElement {
        constructor(doc) {
            super('img', doc);
            this.naturalWidth = 400;
            this.naturalHeight = 400;
            this.complete = true;
            this._src = '';
        }
        get src() { return this._src; }
        set src(value) {
            this._src = value;
            queueMicrotask(() => this.onload?.());
        }
    }
    try {
        const host = env.document.createElement('div');
        let closed = 0;
        layers.registerPhoneTemporaryLayerHost(host);
        const dispose = crop.mountPhoneImageCropOverlay(env.document.createElement('div'), () => { closed += 1; });
        assert.equal(typeof dispose, 'function');
        assert.equal(host.children.length, 1);

        layers.clearPhoneTemporaryLayers();
        assert.equal(host.children.length, 0);
        assert.equal(closed, 1);
        dispose();

        let replacementClosed = 0;
        crop.mountPhoneImageCropOverlay(env.document.createElement('div'), () => { replacementClosed += 1; });
        assert.equal(host.children.length, 1);
        layers.registerPhoneTemporaryLayerHost(env.document.createElement('div'));
        assert.equal(host.children.length, 0);
        assert.equal(replacementClosed, 1);

        layers.resetPhoneTemporaryLayerHost();
        assert.equal(crop.mountPhoneImageCropOverlay(env.document.createElement('div')), null);

        // Regression: openImageCropDialog immediately unbinds all window listeners on close & parent dispose
        globalThis.HTMLImageElement = FakeImg;
        globalThis.Image = FakeImg;
        env.window.setTimeout = setTimeout;
        env.window.clearTimeout = clearTimeout;
        env.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
        env.window.cancelAnimationFrame = (id) => clearTimeout(id);

        let currentParts = null;
        let currentOverlay = null;
        const origCreateElement = env.document.createElement.bind(env.document);
        env.document.createElement = (tag) => {
            const el = origCreateElement(tag);
            el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 });
            if (tag === 'div') {
                const parts = {
                    '.phone-image-crop-image': new FakeImg(env.document),
                    '.phone-image-crop-stage': origCreateElement('div'),
                    '.phone-image-crop-box': origCreateElement('div'),
                    '.phone-image-crop-meta': origCreateElement('div'),
                    '.phone-image-crop-full': origCreateElement('button'),
                    '.phone-image-crop-title': origCreateElement('div'),
                    '.phone-image-crop-desc': origCreateElement('div'),
                    '.phone-image-crop-reset': origCreateElement('button'),
                    '.phone-image-crop-cancel': origCreateElement('button'),
                    '.phone-image-crop-confirm': origCreateElement('button'),
                };
                Object.values(parts).forEach((p) => { p.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 }); });
                el.querySelector = (sel) => parts[sel] || null;
                currentOverlay = el;
                currentParts = parts;
            }
            return el;
        };

        const cropHost = origCreateElement('div');
        layers.registerPhoneTemporaryLayerHost(cropHost);
        const pageRuntime = createRuntimeScope('test-settings-page');

        const dialogPromise = crop.openImageCropDialog('data:image/png;base64,AAAA', { runtime: pageRuntime });
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(cropHost.children.length, 1, '裁剪弹窗已挂载到手机壳临时层');
        for (const evt of ['pointermove', 'pointerup', 'pointercancel', 'keydown', 'resize']) {
            assert.equal(env.window.listenerCount(evt), 1, `必须绑定 window ${evt}`);
        }

        currentParts['.phone-image-crop-box'].dispatchEvent(new FakeEvent('pointerdown', {
            target: currentParts['.phone-image-crop-box'],
            clientX: 20,
            clientY: 20,
        }));
        assert.equal(currentOverlay.classList.contains('is-dragging'), true);
        env.window.dispatchEvent(new FakeEvent('pointercancel'));
        assert.equal(currentOverlay.classList.contains('is-dragging'), false, 'pointercancel 必须清除 is-dragging 状态');

        currentParts['.phone-image-crop-cancel'].click();
        assert.equal(await dialogPromise, null);
        assert.equal(pageRuntime.isDisposed(), false, '父 settings pageRuntime 仍处于存活状态');
        assert.equal(env.window.listenerCount(), 0, '关闭裁剪弹窗必须立即解绑所有 window 监听器');
        assert.equal(cropHost.children.length, 0);

        const secondDialogPromise = crop.openImageCropDialog('data:image/png;base64,BBBB', { runtime: pageRuntime });
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(env.window.listenerCount(), 5);
        pageRuntime.dispose();
        assert.equal(await secondDialogPromise, null);
        assert.equal(env.window.listenerCount(), 0, '父页面销毁时也必须关闭弹窗并清理全部 window 监听器');
    } finally {
        layers.resetPhoneTemporaryLayerHost();
        delete globalThis.HTMLImageElement;
        delete globalThis.Image;
        env.restore();
    }
}

async function testStableScrollAnchor() {
    const {
        DEFAULT_SCROLL_BOTTOM_THRESHOLD,
        captureStableScrollAnchor,
        isScrollContainerNearBottom,
        restoreStableScrollAnchor,
        scheduleStableScrollAnchorRestore,
    } = await importModule('modules/phone-core/stable-scroll-anchor.js');
    const getKey = (item) => item.dataset.key;

    assert.equal(DEFAULT_SCROLL_BOTTOM_THRESHOLD, 32);
    assert.equal(isScrollContainerNearBottom(makeScrollRoot([], { scrollTop: 368, scrollHeight: 600, clientHeight: 200 })), true);

    const bottomAnchor = captureStableScrollAnchor(makeScrollRoot([], { scrollTop: 370, scrollHeight: 600, clientHeight: 200 }), { getKey });
    assert.deepEqual(bottomAnchor, { mode: 'bottom' });
    const tallerRoot = makeScrollRoot([], { scrollHeight: 900, clientHeight: 200 });
    assert.equal(restoreStableScrollAnchor(tallerRoot, bottomAnchor, { getKey }), true);
    assert.equal(tallerRoot.scrollTop, 700);

    const previousRoot = makeScrollRoot([
        makeScrollRow('alice', 60, 100),
        makeScrollRow('bravo', 112, 152),
        makeScrollRow('charlie', 164, 204),
    ], { scrollTop: 140, scrollHeight: 360, clientHeight: 200 });
    const anchor = captureStableScrollAnchor(previousRoot, { getKey, stickToBottom: false });
    assert.deepEqual(anchor, { mode: 'anchor', key: 'bravo', viewportOffset: 12 });

    const refreshedRoot = makeScrollRoot([
        makeScrollRow('new-top', 112, 152),
        makeScrollRow('alice', 124, 164),
        makeScrollRow('bravo', 164, 204),
        makeScrollRow('charlie', 216, 256),
    ], { scrollTop: 140 });
    assert.equal(restoreStableScrollAnchor(refreshedRoot, anchor, { getKey }), true);
    assert.equal(refreshedRoot.scrollTop, 192);

    const missingRoot = makeScrollRoot([makeScrollRow('alice', 112, 152)], { scrollTop: 73 });
    assert.equal(restoreStableScrollAnchor(missingRoot, anchor, { getKey }), false);
    assert.equal(missingRoot.scrollTop, 73);

    const staleRoot = makeScrollRoot([makeScrollRow('bravo', 164, 204)], { scrollTop: 140 });
    let queuedRestore;
    scheduleStableScrollAnchorRestore({
        anchor,
        token: 4,
        isCurrent: () => false,
        getRoot: () => staleRoot,
        getKey,
        enqueue: (cb) => { queuedRestore = cb; },
    });
    queuedRestore();
    assert.equal(staleRoot.scrollTop, 140);

    const mountedRoot = makeScrollRoot([makeScrollRow('bravo', 164, 204)], { scrollTop: 140 });
    let queuedMounted;
    scheduleStableScrollAnchorRestore({
        anchor,
        token: 5,
        isCurrent: (token) => token === 5,
        getRoot: () => mountedRoot,
        getKey,
        enqueue: (cb) => { queuedMounted = cb; },
    });
    assert.equal(mountedRoot.scrollTop, 140);
    queuedMounted();
    assert.equal(mountedRoot.scrollTop, 192);

    const cancelledRoot = makeScrollRoot([makeScrollRow('bravo', 164, 204)], { scrollTop: 140 });
    let queuedCancelled;
    const cancel = scheduleStableScrollAnchorRestore({
        anchor,
        getRoot: () => cancelledRoot,
        getKey,
        enqueue: (cb) => { queuedCancelled = cb; },
    });
    cancel();
    queuedCancelled();
    assert.equal(cancelledRoot.scrollTop, 140);
}

async function testViewScrollState() {
    const { createPhoneViewScrollState } = await importModule('modules/phone-core/view-scroll-state.js');
    let scopeKey = 'scope-a';
    let viewKey = 'page:settings:context';
    let activeRoot = makeScrollRoot([], { scrollTop: 84 });
    let queued = null;
    const state = createPhoneViewScrollState({
        getScopeKey: () => scopeKey,
        getViewKey: () => viewKey,
        enqueue: (cb) => { queued = cb; },
    });
    state.register({ key: 'secondary', matches: (key) => key.startsWith('page:settings:'), getRoot: () => activeRoot });
    state.register({
        key: 'chat',
        matches: (key) => key.startsWith('page:chat:'),
        getRoot: () => activeRoot,
        mode: 'anchor',
        getItems: (el) => el.querySelectorAll(),
        getKey: (item) => item.dataset.key,
    });

    const settingsSnapshot = state.capture();
    activeRoot = makeScrollRoot([], { scrollTop: 0, scrollHeight: 700, clientHeight: 200 });
    state.restore(settingsSnapshot, { token: 4, isCurrent: (token) => token === 4 });
    queued();
    assert.equal(activeRoot.scrollTop, 84);

    activeRoot.scrollTop = 0;
    state.restore(settingsSnapshot, { token: 5, isCurrent: () => true });
    scopeKey = 'scope-b';
    queued();
    assert.equal(activeRoot.scrollTop, 0);

    scopeKey = 'scope-a';
    viewKey = 'page:chat:alice';
    activeRoot = makeScrollRoot([makeScrollRow('m1', 112, 152)], { scrollTop: 368, scrollHeight: 600, clientHeight: 200 });
    const bottomSnapshot = state.capture();
    activeRoot = makeScrollRoot([makeScrollRow('m1', 112, 152)], { scrollTop: 0, scrollHeight: 900, clientHeight: 200 });
    state.restore(bottomSnapshot, { token: 6, isCurrent: (token) => token === 6 });
    queued();
    assert.equal(activeRoot.scrollTop, 700);

    activeRoot.scrollTop = 20;
    state.restore(bottomSnapshot, { token: 7, isCurrent: () => true });
    viewKey = 'page:chat:bravo';
    queued();
    assert.equal(activeRoot.scrollTop, 20);

    state.dispose();
}

async function testShellStatusBarModeSync() {
    const [controls, layers] = await Promise.all([
        importModule('modules/phone-core/shell-app-controls.js'),
        importModule('modules/phone-core/shell-temporary-layer-host.js'),
    ]);

    const env = installFakeDom({ globals: { requestAnimationFrame: undefined, cancelAnimationFrame: undefined } });
    const observedCalls = [];
    const origObserve = FakeMutationObserver.prototype.observe;
    FakeMutationObserver.prototype.observe = function (target, options = {}) {
        observedCalls.push({ target, options });
        return origObserve.call(this, target, options);
    };
    try {
        env.document.defaultView = env.window;
        env.window.MutationObserver = FakeMutationObserver;
        env.window.requestAnimationFrame = undefined;
        env.window.cancelAnimationFrame = undefined;
        env.window.getComputedStyle = (el) => el._computedStyle || DEFAULT_COMPUTED_STYLE();
        globalThis.getComputedStyle = env.window.getComputedStyle;

        const makeEl = (classes = [], tag = 'div') => {
            const el = env.document.createElement(tag);
            el.classList.add(...classes);
            el._computedStyle = DEFAULT_COMPUTED_STYLE();
            return el;
        };

        const root = env.document.body.appendChild(makeEl());
        const shell = root.appendChild(makeEl(['yuzi-phone-shell']));
        let statusModeWrites = 0;
        let statusModeRemovals = 0;
        let totalShellWrites = 0;
        const origSetAttribute = shell.setAttribute.bind(shell);
        const origRemoveAttribute = shell.removeAttribute.bind(shell);
        shell.setAttribute = (name, value) => {
            totalShellWrites += 1;
            if (name === 'data-yuzi-phone-status-bar-mode') statusModeWrites += 1;
            return origSetAttribute(name, value);
        };
        shell.removeAttribute = (name) => {
            if (name === 'data-yuzi-phone-status-bar-mode') statusModeRemovals += 1;
            return origRemoveAttribute(name);
        };

        const screen = shell.appendChild(makeEl(['yuzi-phone-screen']));
        const temporaryLayerHost = shell.appendChild(makeEl(['yuzi-phone-temporary-layer-host']));
        temporaryLayerHost.setAttribute('data-yuzi-phone-temporary-layer-host', '');
        const indicator = shell.appendChild(makeEl(['yuzi-phone-home-indicator']));
        indicator.setAttribute('data-yuzi-phone-home-indicator', '');

        const controller = controls.bindPhoneShellAppControls(root, { getCurrentRoute: () => 'home' });
        const observer = FakeMutationObserver.instances.at(-1);

        const screenObs = observedCalls.find((call) => call.target === screen);
        const hostObs = observedCalls.find((call) => call.target === temporaryLayerHost);
        assert.ok(screenObs?.options?.attributeFilter?.includes('data-yuzi-phone-status-bar-tone'));
        assert.ok(screenObs?.options?.attributeFilter?.includes('data-home-app-label-color-mode'));
        assert.ok(screenObs?.options?.attributeFilter?.includes('data-ln-cover-open'));
        assert.deepEqual(hostObs?.options, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-yuzi-phone-status-bar-tone'],
        }, '必须观察 temporaryLayerHost 的状态栏色调变化');

        assert.equal(shell.hasAttribute('data-yuzi-phone-status-bar-mode'), false, '无状态栏模式时不写属性');
        assert.equal(statusModeWrites, 0);
        assert.equal(statusModeRemovals, 0);

        const page = screen.appendChild(makeEl(['phone-page']));
        const nestedWrapper = page.appendChild(makeEl(['nested-wrapper']));
        const nestedHome = nestedWrapper.appendChild(makeEl(['phone-home']));
        nestedHome.setAttribute('data-home-app-label-color-mode', 'white');
        controller.refresh();
        assert.equal(shell.hasAttribute('data-yuzi-phone-status-bar-mode'), false, '非直接子节点 .phone-home 不影响状态栏模式');

        const homeRoot = page.appendChild(makeEl(['phone-home']));
        homeRoot.setAttribute('data-home-app-label-color-mode', 'white');
        observer.trigger([{ type: 'childList', target: page, addedNodes: [homeRoot], removedNodes: [] }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'home-white');
        assert.equal(statusModeWrites, 1);

        // Unrelated style/class mutation on inner preset node must be ignored
        const innerNode = page.appendChild(makeEl(['preset-inner']));
        const writesBeforeInner = totalShellWrites;
        observer.trigger([
            { type: 'attributes', attributeName: 'style', target: innerNode },
            { type: 'attributes', attributeName: 'class', target: innerNode },
        ]);
        assert.equal(totalShellWrites, writesBeforeInner, '内部普通节点 style/class 变化不触发外壳刷新');

        // Re-refreshing with unchanged status bar mode must not rewrite data-yuzi-phone-status-bar-mode
        const statusWritesBeforeSame = statusModeWrites;
        controller.refresh();
        assert.equal(statusModeWrites, statusWritesBeforeSame, '状态栏模式未变化时不重复写入属性');

        homeRoot.setAttribute('data-home-app-label-color-mode', 'black');
        observer.trigger([{ type: 'attributes', attributeName: 'data-home-app-label-color-mode', target: homeRoot }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'home-black');

        // line-cover takes precedence over home-black
        const lnApp = page.appendChild(makeEl(['yuzi-ln-app']));
        lnApp.setAttribute('data-ln-cover-open', '1');
        observer.trigger([{ type: 'attributes', attributeName: 'data-ln-cover-open', target: lnApp }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'line-cover');

        // overlay-light (temporaryLayerHost) takes precedence over line-cover
        const hostOverlay = temporaryLayerHost.appendChild(makeEl(['yuzi-ux-call-screen']));
        hostOverlay.setAttribute('data-yuzi-phone-status-bar-tone', 'light');
        observer.trigger([{ type: 'childList', target: temporaryLayerHost, addedNodes: [hostOverlay], removedNodes: [] }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'overlay-light');

        // Removing host overlay falls back to line-cover
        temporaryLayerHost.removeChild(hostOverlay);
        observer.trigger([{ type: 'childList', target: temporaryLayerHost, addedNodes: [], removedNodes: [hostOverlay] }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'line-cover');

        // overlay-light inside page also overrides line-cover
        const pageOverlay = page.appendChild(makeEl(['yuzi-pf-media-viewer']));
        pageOverlay.setAttribute('data-yuzi-phone-status-bar-tone', 'light');
        observer.trigger([{ type: 'childList', target: page, addedNodes: [pageOverlay], removedNodes: [] }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'overlay-light');

        page.removeChild(pageOverlay);
        observer.trigger([{ type: 'childList', target: page, addedNodes: [], removedNodes: [pageOverlay] }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'line-cover');

        // Removing line-cover falls back to home-black, then removing home cleans attribute once
        lnApp.removeAttribute('data-ln-cover-open');
        observer.trigger([{ type: 'attributes', attributeName: 'data-ln-cover-open', target: lnApp }]);
        assert.equal(shell.getAttribute('data-yuzi-phone-status-bar-mode'), 'home-black');

        page.removeChild(homeRoot);
        observer.trigger([{ type: 'childList', target: page, addedNodes: [], removedNodes: [homeRoot] }]);
        assert.equal(shell.hasAttribute('data-yuzi-phone-status-bar-mode'), false, '恢复默认模式时清理属性');
        assert.equal(statusModeRemovals, 1);

        controller.refresh();
        assert.equal(statusModeRemovals, 1, '已清理后重复刷新不再调用 removeAttribute');

        controller.dispose();
    } finally {
        FakeMutationObserver.prototype.observe = origObserve;
        layers.resetPhoneTemporaryLayerHost();
        env.restore();
    }
}

runSuite('phone-shell-contract', [
    ['手机壳独占命名空间、Home Indicator 停靠/过滤与临时层宿主生命周期', testShellAppControlsAndTemporaryLayers],
    ['状态栏模式属性同步、优先级、观察器过滤与无冗余写入', testShellStatusBarModeSync],
    ['图片裁剪语义 token、壳内挂载与弹窗监听无泄漏清理', testImageCropTokensAndDialogLifecycle],
    ['稳定滚动锚点捕获、恢复与过期/取消保护', testStableScrollAnchor],
    ['视图滚动状态按 scope/view 隔离恢复', testViewScrollState],
]);
