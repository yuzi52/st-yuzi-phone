const { assert, importModule, readSource, withGlobals, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred: deferred } = require('./helpers/deferred.cjs');
const { FakeElement, installFakeDom, flushUi, privateConversation, createFakeFacade } = require('./helpers/qq-ui-fixture.cjs');

const bootstrap = (scopeId = 'scope-a') => ({ ok: true, context: { scopeId } });
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function createPage() {
    return {
        clearCount: 0,
        isConnected: true,
        replaceChildren() { this.clearCount += 1; },
    };
}

function createAppRecorder() {
    const created = [];
    const createApp = (options) => {
        const app = {
            options,
            mounts: [],
            mounted: null,
            refreshes: 0,
            destroys: 0,
            mount(page) { this.mounts.push(page); this.mounted = page; return this; },
            async refresh() { this.refreshes += 1; },
            destroy() { this.destroys += 1; },
        };
        created.push(app);
        return app;
    };
    return { created, createApp };
}

async function testRouteLifecycleCore() {
    const { createQQRouteLifecycle } = await importModule('modules/qq-v2/ui/route-lifecycle.js');

    const firstPage = createPage();
    const firstApps = createAppRecorder();
    let firstListener = null;
    const firstFacade = {
        query: { async bootstrap() { return bootstrap(); } },
        subscribe(listener) { firstListener = listener; return () => { firstListener = null; }; },
    };
    const shell = { toasts: [], showToast(message) { this.toasts.push(message); } };
    const first = createQQRouteLifecycle({
        page: firstPage, facade: firstFacade, createApp: firstApps.createApp, shell, isCurrent: () => true,
    });
    assert.equal(await first.mount(), true);
    await Promise.resolve();
    assert.equal(firstApps.created.length, 1, 'each QQ home launch creates a root app instance');
    assert.deepEqual(firstApps.created[0].mounts, [firstPage]);
    assert.equal(firstApps.created[0].options.facade, firstFacade);
    assert.equal(firstApps.created[0].options.shell, shell);
    await firstListener({ status: 'changed', scopeId: 'scope-a' });
    assert.equal(firstApps.created[0].refreshes, 1, 'same-scope Facade updates refresh the mounted QQ root');
    await firstListener({ status: 'changed', scopeId: 'scope-a', reason: 'conversation-opened', conversationId: 'private-1' });
    assert.equal(firstApps.created[0].refreshes, 1, 'opening a conversation updates external unread projections without rerendering the navigating QQ root');
    await firstListener({ status: 'changed', scopeId: 'scope-b' });
    assert.equal(firstApps.created[0].refreshes, 1, 'a mismatched scope event cannot update this QQ root');
    firstPage.isConnected = false;
    await firstListener({ status: 'changed', scopeId: 'scope-a' });
    assert.equal(firstApps.created[0].refreshes, 1, 'a detached QQ route page ignores later Facade updates');
    firstPage.isConnected = true;

    const secondApps = createAppRecorder();
    const second = createQQRouteLifecycle({
        page: createPage(), facade: { query: { async bootstrap() { return bootstrap(); } } },
        createApp: secondApps.createApp, shell, isCurrent: () => true,
    });
    assert.equal(await second.mount(), true);
    assert.notEqual(secondApps.created[0], firstApps.created[0], 'relaunches never restore the former QQ root state');

    const emptyScopePage = createPage();
    const emptyScopeApps = createAppRecorder();
    const emptyScopeShell = { toasts: [], showToast(message) { this.toasts.push(message); } };
    const emptyScope = createQQRouteLifecycle({
        page: emptyScopePage,
        facade: { query: { async bootstrap() { return { ok: true, status: 'unavailable', context: { scopeId: '' } }; } } },
        createApp: emptyScopeApps.createApp, shell: emptyScopeShell, isCurrent: () => true,
    });
    assert.equal(await emptyScope.mount(), true, 'no active Tavern chat still mounts the normal QQ root');
    assert.equal(emptyScopeApps.created.length, 1);
    assert.deepEqual(emptyScopeApps.created[0].mounts, [emptyScopePage]);
    assert.equal(emptyScopePage.clearCount, 0, 'an empty chat scope must not blank the QQ route page');
    assert.deepEqual(emptyScopeShell.toasts, [], 'an empty chat scope is not a QQ load failure');

    const scopeRead = deferred();
    let scopeListener = null;
    const scopedApps = createAppRecorder();
    const scoped = createQQRouteLifecycle({
        page: createPage(),
        facade: {
            query: { async bootstrap() { return scopeRead.promise; } },
            subscribe(listener) { scopeListener = listener; return () => { scopeListener = null; }; },
        },
        createApp: scopedApps.createApp, shell, isCurrent: () => true,
    });
    const scopedMount = scoped.mount();
    scopeRead.resolve(bootstrap());
    assert.equal(await scopedMount, true);
    await Promise.resolve();
    const refreshRead = deferred();
    scopedApps.created[0].options.facade.query.bootstrap = async () => refreshRead.promise;
    const staleRefresh = scopeListener({ status: 'changed', scopeId: 'scope-a' });
    refreshRead.resolve(bootstrap('scope-b'));
    await staleRefresh;
    assert.equal(scopedApps.created[0].refreshes, 0, 'scope changes during an async read cannot write stale results');

    const coalescedRead = deferred();
    let coalescedListener = null;
    let coalescedBootstrapCalls = 0;
    const coalescedApps = createAppRecorder();
    const coalesced = createQQRouteLifecycle({
        page: createPage(),
        facade: {
            query: {
                async bootstrap() {
                    coalescedBootstrapCalls += 1;
                    return coalescedBootstrapCalls === 2 ? coalescedRead.promise : bootstrap();
                },
            },
            subscribe(listener) { coalescedListener = listener; return () => { coalescedListener = null; }; },
        },
        createApp: coalescedApps.createApp, shell, isCurrent: () => true,
    });
    assert.equal(await coalesced.mount(), true);
    await Promise.resolve();
    const burst = [
        coalescedListener({ status: 'changed', scopeId: 'scope-a' }),
        coalescedListener({ status: 'changed', scopeId: 'scope-a' }),
        coalescedListener({ status: 'changed', scopeId: 'scope-a' }),
    ];
    coalescedRead.resolve(bootstrap());
    await Promise.all(burst);
    assert.equal(coalescedApps.created[0].refreshes, 2, 'notification bursts collapse to one active refresh plus one latest pending refresh');
    assert.equal(coalescedBootstrapCalls, 3, 'coalesced refreshes avoid redundant snapshot reads from the same burst');

    let routeToken = 20;
    const staleRead = deferred();
    const staleApps = createAppRecorder();
    const stale = createQQRouteLifecycle({
        page: createPage(), facade: { query: { async bootstrap() { return staleRead.promise; } } },
        createApp: staleApps.createApp, shell, isCurrent: () => routeToken === 20,
    });
    const staleMount = stale.mount();
    routeToken = 21;
    staleRead.resolve(bootstrap());
    assert.equal(await staleMount, false);
    assert.equal(staleApps.created.length, 0, 'a superseded render token cannot mount after an async load');

    const subscriptionRead = deferred();
    let pendingListener = null;
    let pendingUnsubscribed = 0;
    const pendingApps = createAppRecorder();
    const pending = createQQRouteLifecycle({
        page: createPage(),
        facade: {
            query: { async bootstrap() { return bootstrap(); } },
            subscribe(listener) { pendingListener = listener; return subscriptionRead.promise; },
        },
        createApp: pendingApps.createApp, shell, isCurrent: () => true,
    });
    assert.equal(await pending.mount(), true);
    pending.destroy();
    subscriptionRead.resolve(() => { pendingUnsubscribed += 1; });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(pendingUnsubscribed, 1, 'a subscription resolving after destroy is immediately released');
    await pendingListener({ status: 'changed', scopeId: 'scope-a' });
    assert.equal(pendingApps.created[0].refreshes, 0, 'destroyed QQ roots ignore late subscriptions');

    const failedPage = createPage();
    const failedApps = createAppRecorder();
    const failedShell = { toasts: [], showToast(message) { this.toasts.push(message); } };
    const failed = createQQRouteLifecycle({
        page: failedPage, facade: { query: { async bootstrap() { return { ok: false }; } } },
        createApp: failedApps.createApp, shell: failedShell, isCurrent: () => true,
    });
    assert.equal(await failed.mount(), false);
    await failed.mount();
    assert.equal(failedApps.created.length, 0);
    assert.equal(failedPage.clearCount > 0, true, 'a failed Facade read leaves the QQ shell blank');
    assert.equal(failedShell.toasts.length, 1, 'a failed QQ load produces exactly one user-facing toast');

    [first, second, emptyScope, scoped, coalesced, stale, failed].forEach((item) => item.destroy());
}

async function testFirstRenderReadiness() {
    const { createQQRouteLifecycle } = await importModule('modules/qq-v2/ui/route-lifecycle.js');
    const { createQQApp } = await importModule('modules/qq-v2/ui/app.js');
    const createApp = (options) => createQQApp({ ...options, getSettings: () => ({}) });

    await withGlobals({
        HTMLElement: FakeElement,
        Element: FakeElement,
        document: undefined,
        window: undefined,
        requestAnimationFrame: undefined,
        cancelAnimationFrame: undefined,
        getComputedStyle: undefined,
    }, async () => {
        installFakeDom().getElementById = () => null;

        const firstRead = deferred();
        const firstStarted = deferred();
        const { facade } = createFakeFacade({ initialConversations: [privateConversation('最新', 'latest')] });
        const readConversations = facade.query.conversations;
        let listener;
        let firstQuery = true;
        facade.query.conversations = () => {
            if (!firstQuery) return readConversations();
            firstQuery = false;
            firstStarted.resolve();
            return firstRead.promise;
        };
        facade.subscribe = (fn) => { listener = fn; return () => {}; };
        const page = new FakeElement();
        const prepared = createQQRouteLifecycle({ page, facade, createApp });
        let settled = false;
        const mounting = prepared.mount().then((result) => { settled = true; return result; });
        await firstStarted.promise;
        await flushUi();
        assert.equal(settled, false, 'mount waits for real first content, not App.mount returning');
        assert.equal(page.isConnected, false, 'QQ can prepare before the route is connected');
        await listener({ scopeId: 'scope-add-contact-ui' });
        assert.equal(await mounting, true, 'a preparation-time update can complete the latest first render');
        assert.ok(page.querySelector('[data-qq-conversation-id="latest"]'));
        assert.ok(page.querySelector('.yuzi-qq-root-tabbar'), 'the first ready frame includes navigation');
        firstRead.resolve({ ok: true, conversations: [privateConversation('旧数据', 'stale')] });
        await flushUi();
        assert.equal(page.querySelector('[data-qq-conversation-id="stale"]'), null, 'late first reads cannot replace a newer prepared frame');
        prepared.destroy();

        const hiddenRead = deferred();
        const hiddenStarted = deferred();
        const hiddenFixture = createFakeFacade();
        let visible = true;
        let activity;
        let hiddenFirst = true;
        hiddenFixture.facade.query.conversations = () => {
            if (!hiddenFirst) return Promise.resolve({ ok: true, conversations: [] });
            hiddenFirst = false;
            hiddenStarted.resolve();
            return hiddenRead.promise;
        };
        const hiddenToasts = [];
        const hidden = createQQRouteLifecycle({
            page: new FakeElement(), facade: hiddenFixture.facade, createApp,
            isVisible: () => visible, subscribeActivity(fn) { activity = fn; return () => {}; },
            shell: { showToast: (message) => hiddenToasts.push(message) },
        });
        let hiddenSettled = false;
        const hiddenMount = hidden.mount().then((result) => { hiddenSettled = true; return result; });
        await hiddenStarted.promise;
        visible = false;
        activity();
        hiddenRead.reject(new Error('obsolete hidden read'));
        await flushUi();
        assert.equal(hiddenSettled, false, 'a suspended first render keeps readiness pending');
        assert.deepEqual(hiddenToasts, [], 'a hidden obsolete failure does not report a first-render failure');
        visible = true;
        activity();
        assert.equal(await hiddenMount, true, 'the resumed successful frame settles readiness');
        hidden.destroy();

        const failedFixture = createFakeFacade();
        failedFixture.facade.query.conversations = async () => { throw new Error('first render failed'); };
        const toasts = [];
        const failed = createQQRouteLifecycle({
            page: new FakeElement(), facade: failedFixture.facade, createApp,
            shell: { showToast: (message) => toasts.push(message) },
        });
        assert.equal(await failed.mount(), false, 'a real first-render failure rejects the candidate route');
        await flushUi();
        assert.equal(toasts.length, 1, 'a first-render failure reports only one toast');
        failed.destroy();

        const contextRead = deferred();
        let created = 0;
        const cancelled = createQQRouteLifecycle({
            page: createPage(),
            facade: { query: { currentContext: () => contextRead.promise } },
            createApp() { created += 1; throw new Error('cancelled route must not mount'); },
        });
        const cancelledMount = cancelled.mount();
        cancelled.destroy();
        assert.equal(await cancelledMount, false, 'destroy settles mount while the initial context read is still pending');
        contextRead.resolve(bootstrap());
        await flushUi();
        assert.equal(created, 0);

        const cancelledRead = deferred();
        const cancelledStarted = deferred();
        const cancelledFixture = createFakeFacade();
        cancelledFixture.facade.query.conversations = () => { cancelledStarted.resolve(); return cancelledRead.promise; };
        let cancelledApp;
        const cancelledPage = new FakeElement();
        const pending = createQQRouteLifecycle({
            page: cancelledPage, facade: cancelledFixture.facade,
            createApp(options) { cancelledApp = createApp(options); return cancelledApp; },
        });
        const pendingMount = pending.mount();
        await cancelledStarted.promise;
        pending.destroy();
        assert.equal(await pendingMount, false, 'destroy settles mount while the real App is still preparing');
        assert.equal(await cancelledApp.whenReady(), false, 'destroy also settles App readiness');
        cancelledRead.resolve({ ok: true, conversations: [] });
        await flushUi();
        assert.equal(cancelledPage.children.length, 0, 'a cancelled first render cannot repopulate its page');

        await withGlobals({ indexedDB: { open() { throw new Error('skin repository unavailable'); } } }, async () => {
            const fallback = createQQRouteLifecycle({ page: new FakeElement(), facade: createFakeFacade().facade, createApp });
            try {
                assert.equal(await fallback.mount(), true, 'an unavailable skin falls back to the default and still becomes ready');
            } finally {
                fallback.destroy();
            }
        });
    });
}

async function testPhoneRouteIntegration() {
    const { __test__loadRouteRenderer } = await importModule('modules/phone-core/route-renderer.js');
    const { disposeRoutePage } = await importModule('modules/phone-core/route-page-lifecycle.js');
    const { notifyPhoneActivity, resetPhoneRuntimeScope, resetPhoneCoreState } = await importModule('modules/phone-core/state.js');

    const apps = createAppRecorder();
    const shell = { toasts: [], showToast(message) { this.toasts.push(message); } };
    const facade = {
        query: { async bootstrap() { return bootstrap(); } },
        subscribe() { return () => {}; },
    };
    const routeDeps = {
        loadQQRouteDependencies: async () => ({
            createQQApp: apps.createApp,
            createQQRouteLifecycle: (options) => ({
                async mount() {
                    const app = options.createApp({ facade: options.facade, shell: options.shell });
                    app.mount(options.page);
                    return true;
                },
                destroy() { apps.created.at(-1)?.destroy(); },
            }),
            getQQV2Facade: () => facade,
        }),
        getQQRouteShell: () => shell,
    };

    const rootRoute = await __test__loadRouteRenderer('qq', 401, routeDeps);
    assert.equal(rootRoute.routeType, 'qq');
    const rootPage = {};
    assert.equal(await rootRoute.render(rootPage), true);
    await nextTurn();
    assert.equal(apps.created.length, 1);
    assert.equal(apps.created[0].mounted, rootPage);
    assert.equal(apps.created[0].options.facade, facade);
    assert.equal(apps.created[0].options.shell, shell);
    disposeRoutePage(rootPage);
    assert.equal(apps.created[0].destroys, 1, 'route page cleanup destroys the QQ root');

    const nestedRoute = await __test__loadRouteRenderer('qq:old-chat-state-must-not-restore', 402, routeDeps);
    const nestedPage = {};
    await nestedRoute.render(nestedPage);
    await nextTurn();
    assert.equal(apps.created.length, 2, 'every qq:* launch receives a new QQ root instance');
    assert.equal(apps.created[1].mounted, nestedPage);

    let blanked = 0;
    const missingFacadeRoute = await __test__loadRouteRenderer('qq', 403, {
        ...routeDeps,
        loadQQRouteDependencies: async () => ({
            createQQApp: createAppRecorder().createApp,
            createQQRouteLifecycle: () => { throw new Error('must not create without a Facade'); },
            getQQV2Facade: () => null,
        }),
    });
    assert.equal(await missingFacadeRoute.render({ replaceChildren() { blanked += 1; } }), false);
    await nextTurn();
    assert.equal(blanked, 0, 'missing Facade rejects the candidate instead of submitting an empty QQ page');
    assert.equal(shell.toasts.length, 1, 'missing Facade reports one shell toast');

    const failedShell = { toasts: [], showToast(message) { this.toasts.push(message); } };
    const loadFailure = await __test__loadRouteRenderer('qq', 404, {
        loadQQRouteDependencies: async () => { throw new Error('simulated dynamic import failure'); },
        getQQRouteShell: () => failedShell,
    });
    let failedBlanked = 0;
    assert.equal(await loadFailure.render({ replaceChildren() { failedBlanked += 1; } }), false);
    await nextTurn();
    assert.equal(loadFailure.routeType, 'qq');
    assert.equal(failedBlanked, 0, 'dynamic loader failures leave the displayed page untouched');
    assert.equal(failedShell.toasts.length, 1, 'dynamic loader failures produce one safe toast');

    const delayedDeps = deferred();
    let delayedLifecycleCreated = 0;
    const delayedRoute = await __test__loadRouteRenderer('qq', 405, {
        ...routeDeps,
        loadQQRouteDependencies: () => delayedDeps.promise,
    });
    const delayedPage = {};
    const delayedRender = delayedRoute.render(delayedPage);
    assert.equal(typeof delayedRender?.then, 'function', 'QQ 路由等到真实首屏就绪才允许外壳提交');
    disposeRoutePage(delayedPage);
    assert.equal(await delayedRender, false, '取消必须立即结束等待，无需等动态依赖返回');
    delayedDeps.resolve({
        createQQApp: createAppRecorder().createApp,
        createQQRouteLifecycle: () => {
            delayedLifecycleCreated += 1;
            return { async mount() {}, destroy() {} };
        },
        getQQV2Facade: () => facade,
    });
    await nextTurn();
    assert.equal(delayedLifecycleCreated, 0, '路由页提前销毁后不得再挂载迟到的 QQ App');

    const readyGate = deferred();
    let readyDestroyed = 0;
    const waitingRoute = await __test__loadRouteRenderer('qq', 406, {
        ...routeDeps,
        loadQQRouteDependencies: async () => ({
            createQQApp: createAppRecorder().createApp,
            createQQRouteLifecycle: () => ({
                mount: () => readyGate.promise,
                destroy() { readyDestroyed += 1; },
            }),
            getQQV2Facade: () => facade,
        }),
    });
    const waitingPage = {};
    let submitted = false;
    const waitingRender = waitingRoute.render(waitingPage).then((result) => { submitted = result; return result; });
    await nextTurn();
    assert.equal(submitted, false, '创建 App 后，首屏未完成仍不能提交 QQ 页面');
    readyGate.resolve(true);
    assert.equal(await waitingRender, true);
    disposeRoutePage(waitingPage);
    assert.equal(readyDestroyed, 1);

    try {
        for (const cancel of [notifyPhoneActivity, resetPhoneRuntimeScope]) {
            const finishLoad = deferred();
            const closingRoute = await __test__loadRouteRenderer('qq', 407, {
                ...routeDeps,
                loadQQRouteDependencies: () => finishLoad.promise,
            });
            const closingRender = closingRoute.render({});
            cancel();
            assert.equal(await closingRender, false, '隐藏或销毁 runtime 必须立即取消未提交的 QQ 页面');
            finishLoad.resolve({ ...routeDeps, createQQRouteLifecycle: () => { throw new Error('cancelled page must not mount'); } });
            await nextTurn();
        }
    } finally {
        resetPhoneCoreState();
    }

    const routeSource = readSource('modules/phone-core/route-renderer.js');
    assert.doesNotMatch(routeSource, /qqRouteSkeleton|renderQQRouteSkeleton/u, 'QQ 首次进入不再创建可见骨架');
    assert.match(routeSource, /await lifecycle\.mount\(\)/u, 'QQ 首屏就绪信号必须传回路由提交层');

    const appSource = readSource('modules/qq-v2/ui/app.js');
    assert.doesNotMatch(appSource, /phone-status-bar|phone-home-indicator/, 'QQ must consume shell status and Home Indicator instead of duplicating them');
    assert.doesNotMatch(appSource, /navigateTo\(|replaceCurrentRoute\(|routeHistory|currentRoute\s*=/,
        'QQ root tab switches must stay inside the app and never mutate phone route history');
}

runSuite('qq-route-lifecycle-contract', [
    ['route lifecycle core, coalescing & failure handling', testRouteLifecycleCore],
    ['first-render readiness & skin fallback', testFirstRenderReadiness],
    ['phone shell route integration & cancellation', testPhoneRouteIntegration],
]);
