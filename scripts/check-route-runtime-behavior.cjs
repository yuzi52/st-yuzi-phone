const {
    assert,
    importModule,
    readSource,
    runSuite,
    withGlobals,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');
const { FakeElement } = require('./helpers/fake-dom.cjs');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

function createRouteRuntimeState(overrides = {}) {
    return {
        isDestroying: false,
        isPhoneActive: true,
        currentRoute: 'home',
        routeHistory: [],
        routeRenderToken: 0,
        routeRenderCleanup: null,
        routeRenderRegistered: false,
        ...overrides,
    };
}

async function importModules() {
    const [routeRuntimeModule, lifecycleModule, routingModule, stateModule] = await Promise.all([
        importModule('modules/phone-core/route-runtime.js'),
        importModule('modules/phone-core/lifecycle.js'),
        importModule('modules/phone-core/routing.js'),
        importModule('modules/phone-core/state.js'),
    ]);
    return { routeRuntimeModule, lifecycleModule, routingModule, stateModule };
}

async function testRouteRendererPageCleanup() {
    const source = readSource('modules/phone-core/route-renderer.js');
    assert.ok(source.includes('Array.from(screen.children)'), 'route renderer should enumerate direct screen children');
    assert.ok(source.includes("child.classList.contains('phone-page')"), 'route renderer should only clean direct phone-page children');

    const previousRemovalBlock = extractFunctionBody(source, 'removeStaleRoutePages');
    assert.ok(previousRemovalBlock.includes('removeRoutePage(routePage);'), 'replaced pages must release their lifecycle resources');
    assert.equal(previousRemovalBlock.includes('renderToken'), false, 'previous page removal should not accept or use renderToken');

    const commitBlock = extractFunctionBody(source, 'commitRoutePage');
    assert.ok(commitBlock.includes('removeStaleRoutePages(screen, [page]);'), 'direct switching must retain only the committed page');
    assert.ok(commitBlock.includes("page.classList.add('phone-page-active');"), 'the committed page is active without an entrance-animation delay');
    assert.doesNotMatch(source, /animationend|ROUTE_ANIMATION_FALLBACK_MS/, 'direct switching must not retain animation listeners or fallback timers');
    assert.match(commitBlock, /logger\.debug\(\{\s*action: 'commit\.schedule\.skip'/, 'stale frame skips should only be logged at debug level');

    const frames = new Map();
    let seq = 0;
    const screen = new FakeElement('div');
    screen._rootConnected = true;
    let candidate = null;
    await withGlobals({
        window: {
            requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; },
            cancelAnimationFrame(id) { frames.delete(id); },
        },
        HTMLElement: FakeElement,
        document: {
            querySelector: () => screen,
            createElement: (tag) => (candidate = new FakeElement(tag)),
            getElementById: () => null,
        },
    }, async () => {
        const [{ renderPhoneRoute }, { registerRoutePageCleanup }, { getPhoneCoreState, resetPhoneCoreState }] = await Promise.all([
            importModule('modules/phone-core/route-renderer.js'),
            importModule('modules/phone-core/route-page-lifecycle.js'),
            importModule('modules/phone-core/state.js'),
        ]);
        resetPhoneCoreState();
        const state = getPhoneCoreState();
        state.isPhoneActive = true;
        let disposed = 0;
        try {
            for (const reason of ['superseded', 'hidden']) {
                assert.equal(await renderPhoneRoute('table-generic:missing'), true);
                registerRoutePageCleanup(candidate, () => { disposed += 1; });
                if (reason === 'hidden') state.isPhoneActive = false;
                else state.routeRenderToken += 1;
                assert.equal(frames.size, 1);
                for (const run of frames.values()) run();
                frames.clear();
                assert.equal(disposed, reason === 'hidden' ? 2 : 1, 'stale candidate cleanup must run once');
                assert.equal(state.pendingRouteRefresh, reason === 'hidden');
            }
        } finally {
            resetPhoneCoreState();
        }
    });
}

async function testRouteRuntimeSkip() {
    const { routeRuntimeModule } = await importModules();
    const state = createRouteRuntimeState({ isDestroying: true, routeRenderToken: 7 });
    let renderCalls = 0;
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => state,
        getCurrentRoute: () => 'settings',
        renderPhoneRoute: async () => { renderCalls += 1; return true; },
    });
    assert.equal(await routeRuntimeModule.requestPhoneRouteRender(undefined, { isBack: true }), false);
    assert.equal(renderCalls, 0);
    assert.equal(state.routeRenderToken, 7);
}

async function testInactiveRouteDeferAndCompletion() {
    const { routeRuntimeModule, stateModule } = await importModules();
    const inactiveState = createRouteRuntimeState({ isPhoneActive: false, routeRenderToken: 7 });
    let renderCalls = 0;
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => inactiveState,
        getCurrentRoute: () => 'settings',
        renderPhoneRoute: async () => { renderCalls += 1; return true; },
    });
    assert.equal(await routeRuntimeModule.requestCurrentPhoneRouteRender({ reason: 'inactive-route' }), true);
    assert.equal(renderCalls, 0);
    assert.equal(inactiveState.routeRenderToken, 7);
    assert.equal(inactiveState.pendingRouteRefresh, true);
    assert.equal(inactiveState.pendingRouteRefreshReason, 'inactive-route');
    assert.equal(stateModule.consumePhoneRouteRefreshPending(inactiveState), true);
    assert.equal(inactiveState.pendingRouteRefresh, false);

    const midRenderState = createRouteRuntimeState({
        currentRoute: 'app:message',
        routeHistory: [{ route: 'settings', timestamp: 1 }],
    });
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => midRenderState,
        getCurrentRoute: () => midRenderState.currentRoute,
        renderPhoneRoute: async () => { midRenderState.isPhoneActive = false; return false; },
    });
    assert.equal(await routeRuntimeModule.requestPhoneRouteRender('app:message', { fromRoute: 'settings', pushedHistory: true }), true);
    assert.equal(midRenderState.currentRoute, 'app:message');
    assert.deepEqual(midRenderState.routeHistory, [{ route: 'settings', timestamp: 1 }]);
    assert.equal(midRenderState.pendingRouteRefresh, true);
}

async function testCurrentHomeAndRollbackPaths() {
    const { routeRuntimeModule } = await importModules();
    const calls = [];
    const state = createRouteRuntimeState();
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => state,
        getCurrentRoute: () => 'settings',
        renderPhoneRoute: async (route, opts) => { calls.push({ route, opts }); return true; },
    });
    await routeRuntimeModule.requestCurrentPhoneRouteRender();
    await routeRuntimeModule.requestHomePhoneRouteRender({ isBack: true });
    assert.equal(calls[0].route, 'settings');
    assert.equal(calls[0].opts.requestMode, 'current');
    assert.equal(calls[0].opts.renderToken, 1);
    assert.equal(calls[1].route, 'home');
    assert.equal(calls[1].opts.requestMode, 'home');
    assert.equal(calls[1].opts.isBack, true);
    assert.equal(calls[1].opts.renderToken, 2);

    const pushFail = createRouteRuntimeState({
        currentRoute: 'app:message',
        routeHistory: [{ route: 'settings', timestamp: 1 }],
    });
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => pushFail,
        getCurrentRoute: () => 'app:message',
        renderPhoneRoute: async () => false,
    });
    assert.equal(await routeRuntimeModule.requestPhoneRouteRender('app:message', { fromRoute: 'settings', pushedHistory: true }), false);
    assert.equal(pushFail.currentRoute, 'settings');
    assert.equal(pushFail.routeHistory.length, 0);
    assert.equal(pushFail.routeRenderToken, 1);
}

async function testRoutingNavigationMetadata() {
    const { routingModule, stateModule } = await importModules();
    const state = stateModule.getPhoneCoreState();
    const events = [];
    state.currentRoute = 'settings';
    state.routeHistory = [];
    state.onRouteChangeCallbacks = [(route, opts) => events.push({ route, opts })];

    routingModule.navigateTo('fusion');
    assert.equal(events[0].opts.navigationMode, 'push');
    assert.equal(events[0].opts.fromRoute, 'settings');
    assert.equal(events[0].opts.pushedHistory, true);
    assert.equal(events[0].opts.isBack, false);

    const historyBeforeReplace = state.routeHistory.map((e) => ({ ...e }));
    routingModule.replaceCurrentRoute('variable-manager');
    assert.equal(events[1].opts.navigationMode, 'replace');
    assert.equal(events[1].opts.fromRoute, 'fusion');
    assert.equal(events[1].opts.pushedHistory, false);
    assert.deepEqual(state.routeHistory, historyBeforeReplace);

    state.currentRoute = 'table:sheet_c';
    state.routeHistory = [{ route: 'app:sheet_a', timestamp: 2 }];
    routingModule.navigateToReplacingHistoryTop('table-generic:sheet_c');
    assert.equal(events[2].opts.navigationMode, 'push-replace-history-top');
    assert.equal(events[2].opts.fromRoute, 'table:sheet_c');
    assert.equal(events[2].opts.pushedHistory, true);
    assert.equal(events[2].opts.displacedHistoryEntry.route, 'app:sheet_a');
    assert.deepEqual(state.routeHistory.map((e) => e.route), ['table:sheet_c']);

    routingModule.navigateBack();
    assert.equal(events[3].opts.navigationMode, 'back');
    assert.equal(events[3].opts.fromRoute, 'table-generic:sheet_c');
    assert.equal(events[3].opts.pushedHistory, false);
    assert.equal(events[3].opts.isBack, true);
    assert.equal(events[3].opts.poppedHistoryEntry.route, 'table:sheet_c');
    assert.equal(state.currentRoute, 'table:sheet_c');

    state.currentRoute = 'table:review_theater';
    state.routeHistory = [{ route: 'table-update-review', timestamp: 3 }];
    routingModule.navigateTo('table-generic:review_theater');
    assert.equal(events[4].opts.navigationMode, 'push');
    assert.deepEqual(state.routeHistory.map((e) => e.route), ['table-update-review', 'table:review_theater']);
}

async function testReplaceBackAndCompressedPushRollback() {
    const { routeRuntimeModule } = await importModules();

    const historyEntry = { route: 'review', timestamp: 1 };
    const replaceState = createRouteRuntimeState({ currentRoute: 'table:sheet_b', routeHistory: [historyEntry] });
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => replaceState,
        getCurrentRoute: () => replaceState.currentRoute,
        renderPhoneRoute: async () => false,
    });
    await routeRuntimeModule.requestPhoneRouteRender('table:sheet_b', { navigationMode: 'replace', fromRoute: 'table:sheet_a', pushedHistory: false });
    assert.equal(replaceState.currentRoute, 'table:sheet_a');
    assert.deepEqual(replaceState.routeHistory, [historyEntry]);

    const poppedEntry = { route: 'review', timestamp: 2 };
    const backState = createRouteRuntimeState({ currentRoute: 'review', routeHistory: [] });
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => backState,
        getCurrentRoute: () => backState.currentRoute,
        renderPhoneRoute: async () => false,
    });
    await routeRuntimeModule.requestPhoneRouteRender('review', {
        navigationMode: 'back', fromRoute: 'table:sheet_a', pushedHistory: false, poppedHistoryEntry: poppedEntry, isBack: true,
    });
    assert.equal(backState.currentRoute, 'table:sheet_a');
    assert.deepEqual(backState.routeHistory, [poppedEntry]);

    const displacedEntry = { route: 'app:sheet_a', timestamp: 3 };
    const compressedState = createRouteRuntimeState({
        currentRoute: 'table-generic:sheet_c',
        routeHistory: [{ route: 'table:sheet_c', timestamp: 4 }],
    });
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => compressedState,
        getCurrentRoute: () => compressedState.currentRoute,
        renderPhoneRoute: async () => false,
    });
    await routeRuntimeModule.requestPhoneRouteRender('table-generic:sheet_c', {
        navigationMode: 'push-replace-history-top', fromRoute: 'table:sheet_c', pushedHistory: true, displacedHistoryEntry: displacedEntry,
    });
    assert.equal(compressedState.currentRoute, 'table:sheet_c');
    assert.deepEqual(compressedState.routeHistory, [displacedEntry], '压缩编辑失败必须原子恢复被替换的旧浏览锚点');
}

async function testStaleAndOverlappingTokenRollbackGuards() {
    const { routeRuntimeModule } = await importModules();

    // ABA + reject stale failures
    const stateA = createRouteRuntimeState({ currentRoute: 'table:sheet_b' });
    const pendingA = [];
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => stateA,
        getCurrentRoute: () => stateA.currentRoute,
        renderPhoneRoute: () => { const d = createDeferred(); pendingA.push(d); return d.promise; },
    });
    const oldB = routeRuntimeModule.requestPhoneRouteRender('table:sheet_b', { navigationMode: 'replace', fromRoute: 'table:sheet_a' });
    stateA.currentRoute = 'table:sheet_c';
    const middleC = routeRuntimeModule.requestPhoneRouteRender('table:sheet_c', { navigationMode: 'replace', fromRoute: 'table:sheet_b' });
    stateA.currentRoute = 'table:sheet_b';
    const latestB = routeRuntimeModule.requestPhoneRouteRender('table:sheet_b', { navigationMode: 'replace', fromRoute: 'table:sheet_c' });

    stateA.routeHistory = [{ route: 'table:latest', timestamp: 5 }];
    pendingA[0].resolve(false);
    assert.equal(await oldB, false);
    assert.equal(stateA.currentRoute, 'table:sheet_b', 'ABA 旧 B 失败不得回滚最新 B');
    assert.deepEqual(stateA.routeHistory.map((e) => e.route), ['table:latest']);

    pendingA[1].reject(new Error('stale C reject'));
    assert.equal(await middleC, false);
    assert.equal(stateA.currentRoute, 'table:sheet_b', '旧 route reject 不得回滚当前 route');

    pendingA[2].resolve(true);
    assert.equal(await latestB, true);
    assert.equal(stateA.routeRenderToken, 3);

    // Same-route overlap & latest failure rollback
    const stateB = createRouteRuntimeState({ currentRoute: 'table:sheet_b' });
    const pendingB = [];
    routeRuntimeModule.__test__setRouteRuntimeDeps({
        getPhoneCoreState: () => stateB,
        getCurrentRoute: () => stateB.currentRoute,
        renderPhoneRoute: () => { const d = createDeferred(); pendingB.push(d); return d.promise; },
    });
    const first = routeRuntimeModule.requestPhoneRouteRender('table:sheet_b', { navigationMode: 'replace', fromRoute: 'table:sheet_a' });
    const second = routeRuntimeModule.requestPhoneRouteRender('table:sheet_b', { navigationMode: 'replace', fromRoute: 'table:sheet_c' });
    pendingB[0].resolve(false);
    assert.equal(await first, false);
    assert.equal(stateB.currentRoute, 'table:sheet_b', '同 route 旧请求失败不得回滚新请求');
    pendingB[1].resolve(false);
    assert.equal(await second, false);
    assert.equal(stateB.currentRoute, 'table:sheet_c', '最新 token 失败必须恢复其 fromRoute');
}

async function testLifecycleActivationRoutePaths() {
    const { lifecycleModule } = await importModules();
    const calls = [];
    lifecycleModule.__test__setLifecycleRouteRequestDeps({
        requestPhoneRouteRender: (route, opts) => { calls.push({ kind: 'explicit', route, opts }); return Promise.resolve(true); },
        requestCurrentPhoneRouteRender: (opts) => { calls.push({ kind: 'current', opts }); return Promise.resolve(true); },
        requestHomePhoneRouteRender: (opts) => { calls.push({ kind: 'home', opts }); return Promise.resolve(true); },
    });

    assert.equal(lifecycleModule.__test__requestPhoneRuntimeActivationRoute({ requestRoute: false }), false);
    assert.equal(calls.length, 0);

    assert.equal(lifecycleModule.__test__requestPhoneRuntimeActivationRoute({ routeMode: 'home', requestOptions: { isBack: true } }), 'home');
    assert.deepEqual(calls[0], { kind: 'home', opts: { isBack: true } });

    assert.equal(lifecycleModule.__test__requestPhoneRuntimeActivationRoute({ route: 'fusion', requestOptions: { source: 'manual' } }), 'explicit');
    assert.equal(calls[1].kind, 'explicit');
    assert.equal(calls[1].route, 'fusion');
    assert.equal(calls[1].opts.requestMode, 'explicit');
    assert.equal(calls[1].opts.source, 'manual');

    assert.equal(lifecycleModule.__test__requestPhoneRuntimeActivationRoute({ requestOptions: { source: 'activate' } }), 'current');
    assert.deepEqual(calls[2], { kind: 'current', opts: { source: 'activate' } });
}

runSuite('route-runtime-behavior', [
    ['route-renderer 直接切换、旧页移除与过期/隐藏候选项生命周期释放', testRouteRendererPageCleanup],
    ['destroying 时命中 skip 分支', testRouteRuntimeSkip],
    ['隐藏状态延后刷新与异步渲染中隐藏不回滚', testInactiveRouteDeferAndCompletion],
    ['current/home 分流与 push 渲染失败回退', testCurrentHomeAndRollbackPaths],
    ['push / replace / back / history-top replacement 导航元数据', testRoutingNavigationMetadata],
    ['replace / back / 压缩编辑失败的 history 保持或原子恢复', testReplaceBackAndCompressedPushRollback],
    ['ABA、旧 route reject、同 route overlap 过期 token 保护', testStaleAndOverlappingTokenRollbackGuards],
    ['requestPhoneRuntimeActivationRoute disabled/home/current/explicit 路径语义', testLifecycleActivationRoutePaths],
]);
