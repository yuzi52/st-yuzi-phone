const { assert, readSource, runSuite } = require('./helpers/test-env.cjs');

function assertIncludesAll(source, snippets, context) {
    for (const snippet of snippets) {
        assert.ok(source.includes(snippet), `${context} 缺少契约片段: ${snippet}`);
    }
}

function assertExcludesAll(source, snippets, context) {
    for (const snippet of snippets) {
        assert.equal(source.includes(snippet), false, `${context} 不应包含: ${snippet}`);
    }
}

function testUiComponentLifecycleGuards() {
    const scrollGuards = readSource('modules/phone-core/scroll-guards.js');
    assertIncludesAll(scrollGuards, [
        "const PHONE_TOUCH_GUARD_BOUND_ATTR = 'phoneTouchGuardBound';",
        "boundary.dataset[PHONE_TOUCH_GUARD_BOUND_ATTR] === '1'",
        "boundary.dataset[PHONE_TOUCH_GUARD_BOUND_ATTR] = '1';",
    ], 'scroll-guards');

    const tableContext = readSource('modules/table-viewer/context.js');
    assertIncludesAll(tableContext, [
        'runtime = null,',
        "runtime.addEventListener(backButton, 'click', navigateBack);",
        "backButton.addEventListener('click', navigateBack);",
    ], 'table-viewer/context');
    assertIncludesAll(readSource('modules/table-viewer/render.js'), ['runtime: viewerRuntime,'], 'table-viewer/render');

    const theaterRender = readSource('modules/phone-theater/render.js');
    assertIncludesAll(theaterRender, [
        'runtime: phoneRuntime,',
        'addEventListener: (...args) => phoneRuntime.addEventListener(...args),',
        "isDisposed: () => typeof phoneRuntime?.isDisposed === 'function' && phoneRuntime.isDisposed(),",
        "runtime.addEventListener(backButton, 'click', navigateBack);",
        'bindTheaterSceneEvents(container, lifecycle);',
    ], 'phone-theater/render');

    const theaterInteractions = readSource('modules/phone-theater/interactions.js');
    assertIncludesAll(theaterInteractions, [
        'function createSceneInteractionContext(options = {}) {',
        'addEventListener: (...args) => {',
        'registerCleanup: (...args) => {',
        "container.__phoneTheaterClickCleanup = lifecycle.addEventListener(container, 'click', container.__phoneTheaterClickHandler);",
        'container.__phoneTheaterClickCleanup = () => {',
    ], 'phone-theater/interactions');

    const live = readSource('modules/phone-theater/builtin/live.js');
    assertIncludesAll(live, [
        'export function mount(context)',
        "context.signal.addEventListener('abort', dispose, { once: true })",
        'return dispose;',
        "page.removeEventListener('click', click)",
        "document.removeEventListener('visibilitychange', visibilityChanged)",
        'unsubscribeActivity?.()',
        'unsubscribe()',
    ], 'phone-theater/builtin/live');
    assert.match(live, /if \(disposed\) return;\s*disposed = true;\s*stopRotation\(\)/, '直播离页停止弹幕，不重复清理');
}

function testExtensionDestroyAndSingletonGuards() {
    const index = readSource('index.js');
    const destroyStart = index.indexOf('export function destroy()');
    const destroyBody = destroyStart >= 0 ? index.slice(destroyStart) : '';

    assertIncludesAll(index, [
        'async function ensureInitialized(',
        'let isDestroying = false;',
        'function clearInitRetryTimeout() {',
        'function resetInitializationState() {',
        'destroyPhoneSettingsPanel',
        'host?.[INSTANCE_KEY]?.ownerToken === INSTANCE_OWNER_TOKEN',
        'function handlePhoneBackgroundChatChangedAndMarkRoute(',
        "markPhoneRouteRefreshPending('chat-changed');",
        'onBackgroundChatChanged: handlePhoneBackgroundChatChangedAndMarkRoute',
    ], 'index.js');
    assertIncludesAll(destroyBody, [
        'unregisterSlashCommands();',
        "stopPhoneBackgroundServices('extension-destroy');",
        'destroyPhoneRuntime();',
        'cleanupIntegration();',
        'destroyPhoneSettingsPanel();',
        'resetInitializationState();',
    ], 'index.js destroy()');
    assert.ok(
        destroyBody.indexOf("stopPhoneBackgroundServices('extension-destroy');") < destroyBody.indexOf('destroyPhoneRuntime();'),
        'destroy() 必须先停止后台派生服务再销毁 phone runtime',
    );
    assertIncludesAll(readSource('modules/settings-panel.js'), ['export function destroyPhoneSettingsPanel()'], 'settings-panel');
}

function testCoreLifecycleAndHiddenStateContracts() {
    const state = readSource('modules/phone-core/state.js');
    assertIncludesAll(state, [
        'isPhoneActive: false,',
        'isDestroying: false,',
        'shellInteractionTimerId: null,',
        'routeRenderCleanup: null,',
        'routeRenderToken: 0,',
        'pendingRouteRefresh: false,',
        "pendingRouteRefreshReason: '',",
        'export function markPhoneRouteRefreshPending(',
        'export function consumePhoneRouteRefreshPending(',
    ], 'phone-core/state');

    const lifecycle = readSource('modules/phone-core/lifecycle.js');
    assertIncludesAll(lifecycle, [
        'function clearStatusClockTimer(',
        'function startStatusClock(',
        'function initializePhoneRuntimeBindings(',
        'function deactivatePhoneRuntimeState(',
        'function cleanupPhoneRuntimeBindings(',
        'return ensureRouteRuntimeSubscription(state);',
        'initializePhoneRuntimeBindings(state);',
        "activatePhoneRuntimeState(state, { routeMode: 'home' });",
        'deactivatePhoneRuntimeState(state);',
        'cleanupPhoneRuntimeBindings(state);',
        'function hasCommittedPhoneRoutePage(',
        'const shouldRefreshRoute = consumePhoneRouteRefreshPending(state)',
        'activatePhoneRuntimeState(state, { requestRoute: shouldRefreshRoute });',
    ], 'phone-core/lifecycle');
    assertExcludesAll(lifecycle, [
        'startSmallCalendarDerivedFieldsInjection',
        'startChronicleTodayRelationInjection',
    ], 'phone-core/lifecycle 不直接拥有派生器启停');

    const callbacks = readSource('modules/phone-core/callbacks.js');
    assertIncludesAll(callbacks, ["markPhoneRouteRefreshPending('table-update', state);"], 'phone-core/callbacks');
    assert.ok(
        callbacks.indexOf('if (state.isPhoneActive === false)') < callbacks.indexOf('const newVersion = computeDataVersion(sheetData);'),
        '隐藏期表格更新必须在 hash 与 UI 事件前提前返回',
    );

    const backgroundServices = readSource('modules/phone-core/background-services.js');
    assertIncludesAll(backgroundServices, [
        'startSmallCalendarDerivedFieldsInjection',
        'stopSmallCalendarDerivedFieldsInjection',
        'startChronicleTodayRelationInjection',
        'stopChronicleTodayRelationInjection',
        'TABLE_UPDATE_SIGNAL_TARGET = 2',
        'CHAT_CHANGE_SETTLE_DELAY_MS = 250',
        'CHAT_CHANGE_WAIT_TIMEOUT_MS = 3500',
    ], 'phone-core/background-services');

    const routeRuntime = readSource('modules/phone-core/route-runtime.js');
    assertIncludesAll(routeRuntime, [
        'export function requestPhoneRouteRender(',
        'export function requestCurrentPhoneRouteRender(',
        'export function requestHomePhoneRouteRender(',
        'export function ensureRouteRuntimeSubscription(',
        'export function clearRouteRuntimeSubscription(',
        '}).catch((error) => {',
        "markPhoneRouteRefreshPending(opts.reason || 'route-request', state);",
    ], 'phone-core/route-runtime');

    const routeRenderer = readSource('modules/phone-core/route-renderer.js');
    assertIncludesAll(routeRenderer, [
        "message: '加载 route renderer 失败'",
        "message: 'route 页面渲染失败'",
        '&& state.isPhoneActive !== false',
        'function deferInactivePhoneRouteRender(',
        "markPhoneRouteRefreshPending('route-render-inactive', state);",
    ], 'phone-core/route-renderer');

    const shellAppControls = readSource('modules/phone-core/shell-app-controls.js');
    assertIncludesAll(shellAppControls, [
        'const scheduleRefresh = () => {',
        'refreshFrameId = requestFrame(() => {',
        'cancelFrame?.(refreshFrameId);',
    ], 'phone-core/shell-app-controls');

    assertIncludesAll(
        readSource('modules/table-update-review/service.js'),
        ['const SUBSCRIPTION_HEALTH_CHECK_INTERVAL_MS = 30000;'],
        'table-update-review/service',
    );
}

function testManagedDisconnectionContracts() {
    assertIncludesAll(readSource('modules/runtime-manager.js'), [
        'const observeManagedDisconnection = (target, callback, options = {}) => {',
        'observeDisconnection: observeManagedDisconnection,',
    ], 'runtime-manager');

    assertIncludesAll(readSource('modules/utils/event-manager.js'), [
        'observeDisconnection(target, callback, options = {}) {',
        'return this.ensureRuntime().observeDisconnection(target, callback, options);',
    ], 'utils/event-manager');

    const fusionRuntime = readSource('modules/phone-fusion/runtime.js');
    assertIncludesAll(fusionRuntime, [
        "import { createRuntimeScope } from '../runtime-manager.js';",
        'runtime.observeDisconnection(container, dispose, {',
        'cleanupFusionPageResources();',
    ], 'phone-fusion/runtime');
    assertExcludesAll(fusionRuntime, ['new MutationObserver('], 'phone-fusion/runtime 不应保留裸 MutationObserver');
}

runSuite('p1-lifecycle-contract', [
    ['滚动守卫 / 表格错误页 / 剧场与直播页面生命周期托管', testUiComponentLifecycleGuards],
    ['扩展销毁顺序、单实例 ownerToken 与设置面板清理', testExtensionDestroyAndSingletonGuards],
    ['核心状态机、隐藏态延后刷新、后台派生器与外壳 rAF 合并契约', testCoreLifecycleAndHiddenStateContracts],
    ['runtime-manager / EventManager / fusion-runtime 托管断开观察', testManagedDisconnectionContracts],
]);
