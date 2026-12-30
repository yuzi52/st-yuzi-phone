import { normalizeFullscreenOverlaySettings } from '../settings.js';

export const SAFE_TOP_PERCENT = 8;
export const FULLSCREEN_SAFE_BOTTOM_PERCENT = 92;

export function normalizeModelRuntimeSettings(modelId, value = {}) {
    const hasEnvelope = Boolean(value && typeof value === 'object' && !Array.isArray(value) && value.models);
    return normalizeFullscreenOverlaySettings({
        models: { [modelId]: hasEnvelope ? value.models[modelId] : value },
    }).models[modelId];
}

export function setCssVars(element, vars) {
    for (const [name, value] of Object.entries(vars)) {
        element.style.setProperty(name, String(value));
    }
}

export function readViewport(documentRef) {
    const view = documentRef?.defaultView || globalThis;
    return {
        width: Math.max(1, Number(view?.visualViewport?.width ?? view?.innerWidth) || 390),
        height: Math.max(1, Number(view?.visualViewport?.height ?? view?.innerHeight) || 844),
    };
}

export function toUnitRandom(random) {
    const value = Number(random());
    return Number.isFinite(value) ? Math.max(0, Math.min(1 - Number.EPSILON, value)) : 0;
}

export function createRendererController(options, factoryName) {
    const { layerRuntime, getSettings } = options;
    if (!layerRuntime || typeof layerRuntime.mount !== 'function') {
        throw new TypeError(`${factoryName} requires layerRuntime`);
    }
    if (typeof getSettings !== 'function') {
        throw new TypeError(`${factoryName} requires getSettings`);
    }

    const setTimeoutFn = options.setTimeoutFn || globalThis.setTimeout;
    const clearTimeoutFn = options.clearTimeoutFn || globalThis.clearTimeout;
    const nowFn = options.nowFn || Date.now;
    const managedTimers = new Set();
    const stateWaiters = new Set();
    let generation = 0;
    let paused = false;
    let disposed = false;

    const getLayer = () => layerRuntime.getElement?.() || layerRuntime.mount();

    const notifyStateChange = () => {
        for (const wake of [...stateWaiters]) {
            stateWaiters.delete(wake);
            wake();
        }
    };

    const createManagedTimer = (callback, delayMs, onCancel = null) => {
        const timer = {
            id: null,
            remainingMs: Math.max(0, Number(delayMs) || 0),
            startedAt: 0,
            settled: false,
            schedule() {
                if (timer.settled || paused || disposed || timer.id !== null) return;
                timer.startedAt = nowFn();
                timer.id = setTimeoutFn(() => {
                    timer.id = null;
                    if (timer.settled) return;
                    timer.settled = true;
                    managedTimers.delete(timer);
                    callback();
                }, timer.remainingMs);
            },
            pause() {
                if (timer.settled || timer.id === null) return;
                clearTimeoutFn(timer.id);
                timer.id = null;
                timer.remainingMs = Math.max(0, timer.remainingMs - Math.max(0, nowFn() - timer.startedAt));
            },
            cancel() {
                if (timer.settled) return;
                timer.settled = true;
                if (timer.id !== null) {
                    clearTimeoutFn(timer.id);
                    timer.id = null;
                }
                managedTimers.delete(timer);
                onCancel?.();
            },
        };
        managedTimers.add(timer);
        timer.schedule();
        return timer;
    };

    const isStale = (playGeneration, signal) => (
        disposed || signal?.aborted || (playGeneration !== undefined && generation !== playGeneration)
    );

    const waitForStateChange = (signal, playGeneration) => new Promise((resolve) => {
        if (isStale(playGeneration, signal)) return resolve(false);
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            stateWaiters.delete(wake);
            signal?.removeEventListener?.('abort', onAbort);
            resolve(result);
        };
        const wake = () => finish(true);
        const onAbort = () => finish(false);
        stateWaiters.add(wake);
        signal?.addEventListener?.('abort', onAbort, { once: true });
    });

    const waitForDelay = (delayMs, signal, playGeneration) => new Promise((resolve) => {
        if (isStale(playGeneration, signal)) return resolve(false);
        let settled = false;
        let timer = null;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener?.('abort', onAbort);
            resolve(result);
        };
        const onAbort = () => {
            timer?.cancel();
            finish(false);
        };
        signal?.addEventListener?.('abort', onAbort, { once: true });
        timer = createManagedTimer(() => finish(!isStale(playGeneration, signal)), delayMs, () => finish(false));
    });

    return {
        getLayer,
        notifyStateChange,
        createManagedTimer,
        waitForStateChange,
        waitForDelay,
        cancelAllTimers() {
            for (const timer of [...managedTimers]) timer.cancel();
        },
        pause() {
            if (disposed || paused) return;
            paused = true;
            getLayer()?.setAttribute?.('data-yuzi-phone-overlay-paused', 'true');
            for (const timer of [...managedTimers]) timer.pause();
        },
        resume() {
            if (disposed || !paused) return;
            paused = false;
            getLayer()?.removeAttribute?.('data-yuzi-phone-overlay-paused');
            for (const timer of [...managedTimers]) timer.schedule();
            notifyStateChange();
        },
        bumpGeneration: () => { generation += 1; return generation; },
        getGeneration: () => generation,
        isPaused: () => paused,
        isDisposed: () => disposed,
        markDisposed: () => { disposed = true; },
        resolvePlayStatus: (playGeneration, signal) => (
            disposed ? 'disposed' : (generation !== playGeneration ? 'cleared' : (signal?.aborted ? 'replaced' : 'completed'))
        ),
    };
}
