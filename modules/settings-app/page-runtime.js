import { createRuntimeScope } from '../runtime-manager.js';

const FORWARDED_FALLBACKS = {
    setTimeout: null,
    clearTimeout: undefined,
    setInterval: null,
    clearInterval: undefined,
    requestAnimationFrame: null,
    cancelAnimationFrame: undefined,
    observeMutation: null,
    observeDisconnection: null,
    isDisposed: true,
};

export function createPageRuntimeManager() {
    let currentPageRuntime = null;

    const disposeCurrentPageRuntime = () => {
        currentPageRuntime?.dispose?.();
        currentPageRuntime = null;
    };

    const createCurrentPageRuntime = (mode = 'home') => {
        currentPageRuntime = createRuntimeScope(`settings-page:${String(mode || 'home')}`);
        return currentPageRuntime;
    };

    const registerPageCleanup = (cleanup) => (
        typeof cleanup === 'function' && typeof currentPageRuntime?.registerCleanup === 'function'
            ? currentPageRuntime.registerCleanup(cleanup)
            : () => {}
    );

    const bindPageEvent = (target, type, listener, options) => (
        typeof currentPageRuntime?.addEventListener === 'function'
            ? currentPageRuntime.addEventListener(target, type, listener, options)
            : () => {}
    );

    const pageRuntime = {
        getCurrentRuntime: () => currentPageRuntime,
        addEventListener: bindPageEvent,
        registerCleanup: registerPageCleanup,
    };

    Object.entries(FORWARDED_FALLBACKS).forEach(([method, fallback]) => {
        pageRuntime[method] = (...args) => (
            typeof currentPageRuntime?.[method] === 'function'
                ? currentPageRuntime[method](...args)
                : fallback
        );
    });

    return {
        pageRuntime,
        createCurrentPageRuntime,
        disposeCurrentPageRuntime,
        registerPageCleanup,
        bindPageEvent,
        getCurrentRuntime: () => currentPageRuntime,
    };
}
