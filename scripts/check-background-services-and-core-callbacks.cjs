const {
    assert,
    createFakeClock,
    importFresh,
    importModule,
    readSource,
    runSuite,
    withGlobals,
} = require('./helpers/test-env.cjs');

function createBackgroundHarness(mod, options = {}) {
    const clock = createFakeClock(0);
    const dueById = new Map();
    const subscribers = new Set();
    const state = {
        chronicleStarts: 0,
        chronicleStops: 0,
        smallStarts: 0,
        smallStops: 0,
        subscriptions: 0,
        unsubscriptions: 0,
    };

    const setTimeoutTracked = (callback, delay = 0, ...args) => {
        const wait = Math.max(0, Number(delay) || 0);
        const dueAt = clock.now + wait;
        const id = clock.setTimeout((...cbArgs) => {
            dueById.delete(id);
            return callback(...cbArgs);
        }, wait, ...args);
        dueById.set(id, dueAt);
        return id;
    };
    const clearTimeoutTracked = (id) => {
        dueById.delete(id);
        clock.clearTimeout(id);
    };

    mod.__test__setPhoneBackgroundServiceDeps({
        startChronicle: () => {
            state.chronicleStarts += 1;
            return typeof options.startChronicle === 'function' ? options.startChronicle() : true;
        },
        stopChronicle: () => {
            state.chronicleStops += 1;
            return typeof options.stopChronicle === 'function' ? options.stopChronicle() : true;
        },
        startSmallCalendar: () => {
            state.smallStarts += 1;
            return typeof options.startSmallCalendar === 'function' ? options.startSmallCalendar() : true;
        },
        stopSmallCalendar: () => {
            state.smallStops += 1;
            return typeof options.stopSmallCalendar === 'function' ? options.stopSmallCalendar() : true;
        },
        subscribeTableUpdate: options.subscribeTableUpdate || ((callback) => {
            state.subscriptions += 1;
            subscribers.add(callback);
            return () => {
                if (subscribers.delete(callback)) state.unsubscriptions += 1;
            };
        }),
        setTimeout: setTimeoutTracked,
        clearTimeout: clearTimeoutTracked,
        logger: options.logger || { debug() {}, warn() {} },
    });

    return {
        clock,
        state,
        tick: (ms) => clock.advanceAsync(ms, 1),
        delays: () => [...dueById.values()].map((at) => at - clock.now).sort((a, b) => a - b),
        pendingCount: () => clock.pendingCount(),
        notify: () => [...subscribers].forEach((cb) => cb()),
        captureSubscribers: () => [...subscribers],
        subscriberCount: () => subscribers.size,
    };
}

async function testBackgroundServicesBehavior() {
    const mod = await importFresh('modules/phone-core/background-services.js', 'bg-behavior');
    try {
        // 1. Idempotent start, second signal & 250ms settle
        {
            const h = createBackgroundHarness(mod);
            assert.equal(mod.startPhoneBackgroundServices('test-enable'), true);
            assert.equal(mod.startPhoneBackgroundServices('test-idempotent'), true);
            assert.equal(h.state.chronicleStarts, 1);
            assert.equal(h.state.smallStarts, 1);

            assert.equal(mod.handlePhoneBackgroundChatChanged('chat-b'), true);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);
            assert.deepEqual(h.delays(), [3500]);
            assert.equal(h.subscriberCount(), 1);

            h.notify();
            assert.deepEqual(h.delays(), [3500], '第一次 table-update 是中间态，必须继续等待');
            assert.equal(h.subscriberCount(), 1);
            assert.equal(h.state.unsubscriptions, 0);

            h.notify();
            assert.deepEqual(h.delays(), [250], '第二次 table-update 后必须稳定等待 250ms');
            assert.equal(h.state.unsubscriptions, 1);
            assert.equal(h.subscriberCount(), 0);

            await h.tick(249);
            assert.equal(h.state.chronicleStarts, 1);
            await h.tick(1);
            assert.equal(h.state.chronicleStarts, 2);
            assert.equal(h.state.smallStarts, 2);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), true);
            assert.equal(h.state.unsubscriptions, 1);
            assert.equal(h.subscriberCount(), 0);
        }

        // 2. 3500ms timeout fallback
        {
            const h = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-timeout');
            assert.equal(h.subscriberCount(), 1);
            h.notify();
            await h.tick(3499);
            assert.equal(h.state.chronicleStarts, 1);
            assert.equal(h.state.unsubscriptions, 0);
            assert.equal(h.subscriberCount(), 1);
            await h.tick(1);
            assert.equal(h.state.chronicleStarts, 2);
            assert.equal(h.state.smallStarts, 2);
            assert.equal(h.pendingCount(), 0);
            assert.equal(h.state.unsubscriptions, 1);
            assert.equal(h.subscriberCount(), 0);
        }

        // 3. Continuous chat changes reject old settling generation
        {
            const h = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-old');
            const [oldCallback] = h.captureSubscribers();
            oldCallback();
            oldCallback();
            assert.deepEqual(h.delays(), [250]);
            assert.equal(h.state.unsubscriptions, 1);
            assert.equal(h.subscriberCount(), 0);

            mod.handlePhoneBackgroundChatChanged('chat-new');
            assert.equal(h.state.unsubscriptions, 1);
            assert.equal(h.subscriberCount(), 1);
            oldCallback();
            await h.tick(250);
            assert.equal(h.state.chronicleStarts, 1, '旧 generation 的回调和 settle timer 不得重启派生器');

            h.notify();
            h.notify();
            await h.tick(250);
            assert.equal(h.state.chronicleStarts, 2);
            assert.equal(h.state.smallStarts, 2);
            assert.equal(h.state.unsubscriptions, 2);
            assert.equal(h.subscriberCount(), 0);
        }

        // 4. Continuous waiting chat changes dispose old generation
        {
            const h = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-a');
            const [chatACallback] = h.captureSubscribers();
            mod.handlePhoneBackgroundChatChanged('chat-b');
            const [chatBCallback] = h.captureSubscribers();
            assert.equal(h.state.unsubscriptions, 1);
            assert.equal(h.subscriberCount(), 1);
            mod.handlePhoneBackgroundChatChanged('chat-c');
            assert.equal(h.state.unsubscriptions, 2);
            assert.equal(h.subscriberCount(), 1);

            chatACallback();
            chatBCallback();
            assert.equal(h.state.unsubscriptions, 2);
            assert.equal(h.subscriberCount(), 1);

            h.notify();
            h.notify();
            assert.equal(h.state.unsubscriptions, 3);
            assert.equal(h.subscriberCount(), 0);
            await h.tick(250);
            assert.equal(h.state.chronicleStarts, 2);
            assert.equal(h.state.smallStarts, 2);
            assert.equal(h.state.unsubscriptions, 3);
            assert.equal(h.subscriberCount(), 0);
        }

        // 5. Disable cancels waiting & settling barrier phases
        {
            const waiting = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-waiting');
            const [waitingCallback] = waiting.captureSubscribers();
            mod.stopPhoneBackgroundServices('test-disable');
            assert.equal(waiting.state.unsubscriptions, 1);
            assert.equal(waiting.subscriberCount(), 0);
            waitingCallback();
            await waiting.tick(5000);
            assert.equal(waiting.state.chronicleStarts, 1);
            assert.equal(waiting.pendingCount(), 0);
            assert.equal(waiting.state.unsubscriptions, 1);

            const settling = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-settling');
            const [settlingCallback] = settling.captureSubscribers();
            settlingCallback();
            settlingCallback();
            assert.equal(settling.state.unsubscriptions, 1);
            assert.equal(settling.subscriberCount(), 0);
            mod.stopPhoneBackgroundServices('test-destroy');
            await settling.tick(5000);
            assert.equal(settling.state.chronicleStarts, 1);
            assert.equal(settling.pendingCount(), 0);
            assert.equal(settling.state.unsubscriptions, 1);
            assert.equal(settling.subscriberCount(), 0);
        }

        // 6. Disabled chat change & throwing / null subscribeTableUpdate fallback
        {
            const disabled = createBackgroundHarness(mod);
            assert.equal(mod.handlePhoneBackgroundChatChanged('disabled-chat'), false);
            assert.equal(disabled.state.subscriptions, 0);
            assert.equal(disabled.pendingCount(), 0);

            for (const subscribeTableUpdate of [
                () => { throw new Error('subscription unavailable'); },
                () => null,
            ]) {
                const h = createBackgroundHarness(mod, { subscribeTableUpdate });
                mod.startPhoneBackgroundServices('test-enable');
                mod.handlePhoneBackgroundChatChanged('chat-fallback');
                assert.deepEqual(h.delays(), [3500]);
                await h.tick(3500);
                assert.equal(h.state.chronicleStarts, 2);
                assert.equal(h.state.smallStarts, 2);
            }
        }

        // 7. Partial start failure rolls back both sides
        {
            const smallFails = createBackgroundHarness(mod, { startSmallCalendar() { throw new Error('small failed'); } });
            assert.equal(mod.startPhoneBackgroundServices('test-small-start-failure'), false);
            assert.deepEqual([smallFails.state.chronicleStarts, smallFails.state.smallStarts, smallFails.state.chronicleStops, smallFails.state.smallStops], [1, 1, 1, 1]);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);

            const chronicleFails = createBackgroundHarness(mod, { startChronicle: () => false });
            assert.equal(mod.startPhoneBackgroundServices('test-chronicle-start-failure'), false);
            assert.deepEqual([chronicleFails.state.chronicleStarts, chronicleFails.state.smallStarts, chronicleFails.state.chronicleStops, chronicleFails.state.smallStops], [1, 1, 1, 1]);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);
        }

        // 8. Reentrant generation invalidation rolls back both sides (chronicle & small calendar)
        {
            let reentered = false;
            const h1 = createBackgroundHarness(mod, {
                startChronicle() {
                    if (!reentered) {
                        reentered = true;
                        assert.equal(mod.startPhoneBackgroundServices('nested-start'), true);
                    }
                    return true;
                },
            });
            assert.equal(mod.startPhoneBackgroundServices('outer-start'), false);
            assert.deepEqual([h1.state.chronicleStarts, h1.state.smallStarts, h1.state.chronicleStops, h1.state.smallStops], [2, 1, 1, 1]);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);

            let reenteredSmall = false;
            const h2 = createBackgroundHarness(mod, {
                startSmallCalendar() {
                    if (!reenteredSmall) {
                        reenteredSmall = true;
                        assert.equal(mod.startPhoneBackgroundServices('nested-small-start'), true);
                    }
                    return true;
                },
            });
            assert.equal(mod.startPhoneBackgroundServices('outer-small-start'), false);
            assert.deepEqual([h2.state.chronicleStarts, h2.state.smallStarts, h2.state.chronicleStops, h2.state.smallStops], [2, 2, 1, 1]);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);
        }

        // 9. Rollback & lifecycle survive stop / warn / debug logger failures
        {
            const h1 = createBackgroundHarness(mod, {
                stopSmallCalendar() { throw new Error('stop failed'); },
                logger: { debug() {}, warn() { throw new Error('warn failed'); } },
            });
            assert.equal(mod.startPhoneBackgroundServices('test-stop-failure'), true);
            assert.doesNotThrow(() => mod.stopPhoneBackgroundServices('test-stop-and-logger-failure'));
            assert.equal(h1.state.smallStops, 1);
            assert.equal(h1.state.chronicleStops, 1);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);

            const h2 = createBackgroundHarness(mod, {
                logger: { debug() { throw new Error('debug failed'); }, warn() {} },
            });
            let started = null;
            assert.doesNotThrow(() => { started = mod.startPhoneBackgroundServices('test-debug-start'); });
            assert.equal(started, true);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), true);
            assert.doesNotThrow(() => mod.stopPhoneBackgroundServices('test-debug-stop'));
            assert.equal(h2.state.smallStops, 1);
            assert.equal(h2.state.chronicleStops, 1);
            assert.equal(mod.isPhoneBackgroundServicesStarted(), false);
        }

        // 10. Synchronous double-notification inside subscribeTableUpdate
        {
            let unsubscribeCalls = 0;
            const h = createBackgroundHarness(mod, {
                subscribeTableUpdate(callback) {
                    callback();
                    callback();
                    return () => { unsubscribeCalls += 1; };
                },
            });
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-sync-subscription');
            assert.deepEqual(h.delays(), [250]);
            assert.equal(unsubscribeCalls, 1);
            await h.tick(250);
            assert.equal(h.state.chronicleStarts, 2);
            assert.equal(h.state.smallStarts, 2);
        }

        // 11. Timeout vs second signal races
        {
            const timeoutWins = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-timeout-wins');
            const [lateCallback] = timeoutWins.captureSubscribers();
            lateCallback();
            await timeoutWins.tick(3500);
            assert.equal(timeoutWins.state.chronicleStarts, 2);
            assert.equal(timeoutWins.state.unsubscriptions, 1);
            assert.equal(timeoutWins.subscriberCount(), 0);
            lateCallback();
            await timeoutWins.tick(250);
            assert.equal(timeoutWins.state.chronicleStarts, 2);
            assert.equal(timeoutWins.state.unsubscriptions, 1);
            assert.equal(timeoutWins.subscriberCount(), 0);

            const signalWins = createBackgroundHarness(mod);
            mod.startPhoneBackgroundServices('test-enable');
            mod.handlePhoneBackgroundChatChanged('chat-signal-wins');
            signalWins.notify();
            await signalWins.tick(3499);
            signalWins.notify();
            assert.equal(signalWins.state.unsubscriptions, 1);
            assert.equal(signalWins.subscriberCount(), 0);
            await signalWins.tick(1);
            assert.equal(signalWins.state.chronicleStarts, 1);
            await signalWins.tick(249);
            assert.equal(signalWins.state.chronicleStarts, 2);
            assert.equal(signalWins.state.unsubscriptions, 1);
            assert.equal(signalWins.subscriberCount(), 0);
        }
    } finally {
        mod.__test__resetPhoneBackgroundServices();
    }
}

function testCallbacksSourceContract() {
    const callbacksSrc = readSource('modules/phone-core/callbacks.js');
    const lifecycleSrc = readSource('modules/phone-core/lifecycle.js');
    for (const snippet of [
        "const logger = Logger.withScope({ scope: 'phone-core/callbacks', feature: 'callbacks' });",
        'function shouldSkipSmartRefresh(',
        'function dispatchSmartRefreshEvent(',
        "action: 'table-update'",
        "action: 'table-fill-start'",
        "action: action + '.register'",
        "action: action + '.unregister'",
        "action: 'smart-refresh.setup'",
        "action: 'smart-refresh.skip'",
        "action: 'smart-refresh.dispatch'",
        'function createTableSignal(',
        'const subscribers = new Set();',
    ]) {
        assert.ok(callbacksSrc.includes(snippet), `callbacks.js 缺少: ${snippet}`);
    }
    assert.ok(lifecycleSrc.includes('initSmartRefreshListener'));
    assert.ok(lifecycleSrc.includes('initSmartRefreshListener();'));
}

async function verifyTableSignalBehavior({
    tag,
    subscribeFn,
    unregisterFn,
    stateKey,
    registerApi,
    unregisterApi,
    forwardsPayload = true,
    testDeferredUnregister = false,
}) {
    const fakeWindow = {};
    fakeWindow.parent = fakeWindow;
    let callbacks = null;
    let stateModule = null;
    let successfulApi = null;

    await withGlobals({ window: fakeWindow }, async () => {
        try {
            callbacks = await importFresh('modules/phone-core/callbacks.js', tag);
            stateModule = await importModule('modules/phone-core/state.js');
            callbacks[unregisterFn]();
            stateModule.resetPhoneCoreState();

            assert.equal(callbacks[subscribeFn](null), null, `${subscribeFn}(null) 必须返回 null`);

            let missingCalls = 0;
            fakeWindow.AutoCardUpdaterAPI = null;
            assert.equal(callbacks[subscribeFn](() => { missingCalls += 1; }), null);
            assert.equal(stateModule.getPhoneCoreState()[stateKey], null);

            let throwingCalls = 0;
            let rejectedNative = null;
            fakeWindow.AutoCardUpdaterAPI = {
                [registerApi](nativeCb) {
                    rejectedNative = nativeCb;
                    throw new Error(`${registerApi} failed`);
                },
            };
            assert.equal(callbacks[subscribeFn](() => { throwingCalls += 1; }), null);
            assert.equal(typeof rejectedNative, 'function');
            assert.equal(stateModule.getPhoneCoreState()[stateKey], null);
            rejectedNative({ phase: 'rejected' });
            assert.equal(throwingCalls, 0);

            let successfulNative = null;
            let unregisteredNative = null;
            let registerCalls = 0;
            let unregisterCalls = 0;
            successfulApi = {
                [registerApi](nativeCb) {
                    registerCalls += 1;
                    successfulNative = nativeCb;
                },
            };
            if (!testDeferredUnregister) {
                successfulApi[unregisterApi] = (nativeCb) => {
                    unregisterCalls += 1;
                    unregisteredNative = nativeCb;
                };
            }
            fakeWindow.AutoCardUpdaterAPI = successfulApi;

            const receivedFirst = [];
            const receivedSecond = [];
            const firstDisposer = callbacks[subscribeFn]((payload) => receivedFirst.push(payload));
            const secondDisposer = callbacks[subscribeFn]((payload) => receivedSecond.push(payload));
            assert.equal(typeof firstDisposer, 'function');
            assert.equal(typeof secondDisposer, 'function');
            assert.equal(registerCalls, 1, '两个 subscriber 必须共享一次底层 native 注册');
            assert.equal(typeof successfulNative, 'function');
            assert.equal(stateModule.getPhoneCoreState()[stateKey], successfulNative);

            const p1 = forwardsPayload ? { phase: 'success' } : undefined;
            successfulNative(p1);
            assert.deepEqual(receivedFirst, [p1]);
            assert.deepEqual(receivedSecond, [p1]);
            assert.equal(missingCalls, 0);
            assert.equal(throwingCalls, 0);

            const p2 = forwardsPayload ? { phase: 'after-first-dispose' } : undefined;
            firstDisposer();
            successfulNative(p2);
            assert.deepEqual(receivedFirst, [p1]);
            assert.deepEqual(receivedSecond, [p1, p2]);

            secondDisposer();
            successfulNative(forwardsPayload ? { phase: 'after-second-dispose' } : undefined);
            assert.deepEqual(receivedFirst, [p1]);
            assert.deepEqual(receivedSecond, [p1, p2]);
            assert.equal(unregisterCalls, 0, 'subscriber disposer 不得提前注销共享 native callback');

            if (testDeferredUnregister) {
                callbacks[unregisterFn]();
                assert.equal(registerCalls, 1, '宿主无 unregister API 时必须保留唯一 native dispatcher');

                let afterResubscribe = 0;
                const thirdDisposer = callbacks[subscribeFn](() => { afterResubscribe += 1; });
                assert.equal(typeof thirdDisposer, 'function');
                assert.equal(registerCalls, 1, '宿主无 unregister API 时再次订阅不得重复 native 注册');
                successfulNative();
                assert.equal(afterResubscribe, 1);
                thirdDisposer();

                successfulApi[unregisterApi] = (nativeCb) => {
                    unregisterCalls += 1;
                    unregisteredNative = nativeCb;
                };
            }

            callbacks[unregisterFn]();
            assert.equal(unregisterCalls, 1);
            assert.equal(unregisteredNative, successfulNative);
            assert.equal(stateModule.getPhoneCoreState()[stateKey], null);
        } finally {
            if (successfulApi && typeof successfulApi[unregisterApi] !== 'function') {
                successfulApi[unregisterApi] = () => {};
            }
            callbacks?.[unregisterFn]();
            stateModule?.resetPhoneCoreState();
        }
    });
}

runSuite('background-services-and-core-callbacks', [
    ['后台派生服务 fake-clock 屏障、回滚、重入、日志异常隔离与竞态', testBackgroundServicesBehavior],
    ['phone-core callbacks 结构化日志与 smart-refresh 接线契约', testCallbacksSourceContract],
    ['subscribeTableUpdate 失败回滚、共享分发与最终清理', () => verifyTableSignalBehavior({
        tag: 'table-update',
        subscribeFn: 'subscribeTableUpdate',
        unregisterFn: 'unregisterTableUpdateListener',
        stateKey: 'registeredTableUpdateCallback',
        registerApi: 'registerTableUpdateCallback',
        unregisterApi: 'unregisterTableUpdateCallback',
        forwardsPayload: true,
    })],
    ['subscribeTableFillStart 共享 dispatcher、无 unregister 复用与延迟清理', () => verifyTableSignalBehavior({
        tag: 'table-fill-start',
        subscribeFn: 'subscribeTableFillStart',
        unregisterFn: 'unregisterTableFillStartListener',
        stateKey: 'registeredTableFillStartCallback',
        registerApi: 'registerTableFillStartCallback',
        unregisterApi: 'unregisterTableFillStartCallback',
        forwardsPayload: false,
        testDeferredUnregister: true,
    })],
]);
