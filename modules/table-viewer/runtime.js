import { Logger } from '../error-handler.js';
import { acquireCurrentViewingSheet, releaseCurrentViewingSheet, resetDataVersion } from '../phone-core/callbacks.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { registerRoutePageCleanup } from '../phone-core/route-page-lifecycle.js';
import { bindTemplateDraftPreviewForViewer } from './template-runtime.js';

const logger = Logger.withScope({ scope: 'table-viewer/runtime', feature: 'table-viewer' });
const VIEWER_INSTANCE_CLEANUP_KEY = '__yuziViewerCleanup';
const VIEWER_RUNTIME_INSTANCE_KEY = '__yuziViewerRuntime';
const DRAFT_PREVIEW_CLEANUP_KEY = '__yuziDraftPreviewCleanup';

export function resolveViewerRuntime(target) {
    for (let node = target instanceof HTMLElement ? target : null; node instanceof HTMLElement; node = node.parentElement) {
        const runtime = node[VIEWER_RUNTIME_INSTANCE_KEY];
        if (runtime && typeof runtime === 'object') return runtime;
    }
    return null;
}

function runCleanupSafe(fn, action, message, context) {
    if (typeof fn !== 'function') return;
    try { fn(); }
    catch (error) { logger.warn({ action, message, ...(context ? { context } : {}), error }); }
}

export function createViewerRuntime(options = {}) {
    const { container, sheetKey, addRowModalId = 'phone-add-row-modal', rerenderViewer, runtimeDeps = {} } = options;
    if (!(container instanceof HTMLElement)) return null;

    const host = /** @type {any} */ (container);
    runCleanupSafe(host[VIEWER_INSTANCE_CLEANUP_KEY], 'instance.cleanup-previous', '清理旧 viewer 实例失败', { sheetKey });

    const deps = {
        acquireCurrentViewingSheet,
        releaseCurrentViewingSheet,
        resetDataVersion,
        bindTemplateDraftPreviewForViewer,
        getObserverRoot: () => document.body,
        ...runtimeDeps,
    };

    const scope = createRuntimeScope(`table-viewer:${sheetKey || 'unknown'}`);
    let cleanupObserver = null;
    let viewerDisposed = false;
    let suppressExternalTableUpdateDepth = 0;
    let runtimeApi = null;
    let viewingSheetOwner = null;

    const dispose = () => {
        if (viewerDisposed) return;
        viewerDisposed = true;
        scope.dispose();
        cleanupObserver = null;
        runCleanupSafe(host[DRAFT_PREVIEW_CLEANUP_KEY], 'draft-preview.cleanup', '清理模板草稿预览失败');
        if (host[VIEWER_INSTANCE_CLEANUP_KEY] === dispose) delete host[VIEWER_INSTANCE_CLEANUP_KEY];
        if (host[VIEWER_RUNTIME_INSTANCE_KEY] === runtimeApi) delete host[VIEWER_RUNTIME_INSTANCE_KEY];
        if (viewingSheetOwner && typeof deps.releaseCurrentViewingSheet === 'function') {
            deps.releaseCurrentViewingSheet(viewingSheetOwner);
            viewingSheetOwner = null;
        }
    };

    const bindContainerRemovalObserver = () => {
        if (viewerDisposed || cleanupObserver) return cleanupObserver;
        const observerRoot = typeof deps.getObserverRoot === 'function' ? deps.getObserverRoot() : null;
        if (!observerRoot) return null;
        cleanupObserver = scope.observeDisconnection(container, dispose, { observerRoot, childList: true, subtree: true });
        return cleanupObserver;
    };

    const observeContainerRemoval = () => {
        if (cleanupObserver) return cleanupObserver;
        if (container.isConnected) return bindContainerRemovalObserver();
        const waitForInitialConnection = () => {
            if (viewerDisposed || cleanupObserver) return;
            if (container.isConnected) bindContainerRemovalObserver();
            else scope.requestAnimationFrame(waitForInitialConnection);
        };
        scope.requestAnimationFrame(waitForInitialConnection);
        return null;
    };

    const bindDraftPreview = () => {
        if (typeof rerenderViewer !== 'function') return false;
        deps.bindTemplateDraftPreviewForViewer?.(container, sheetKey, rerenderViewer, runtimeApi);
        return true;
    };

    // 路由可能在首次挂载前取消，此时断开观察器还没有启动。
    scope.registerCleanup(registerRoutePageCleanup(container, dispose));
    host[VIEWER_INSTANCE_CLEANUP_KEY] = dispose;
    runtimeApi = {
        addRowModalId: String(addRowModalId || 'phone-add-row-modal'),
        dispose,
        observeContainerRemoval,
        bindExternalTableUpdate(handler) {
            if (typeof handler !== 'function') return;
            scope.addEventListener(window, 'yuzi-phone-table-updated', (event) => {
                if (event?.detail?.sheetKey !== sheetKey || suppressExternalTableUpdateDepth > 0) return;
                handler(event);
            });
        },
        bindDraftPreview,
        startViewerSession() {
            if (typeof deps.acquireCurrentViewingSheet === 'function') viewingSheetOwner = deps.acquireCurrentViewingSheet(sheetKey);
            deps.resetDataVersion?.();
            bindDraftPreview();
            observeContainerRemoval();
            return true;
        },
        addEventListener: (...args) => scope.addEventListener(...args),
        registerCleanup: cleanup => scope.registerCleanup(cleanup),
        observeDisconnection: (...args) => scope.observeDisconnection(...args),
        requestAnimationFrame: cb => scope.requestAnimationFrame(cb),
        cancelAnimationFrame: id => scope.cancelAnimationFrame(id),
        setTimeout: (cb, delay) => scope.setTimeout(cb, delay),
        clearTimeout: id => scope.clearTimeout(id),
        setSuppressExternalTableUpdate(next) {
            if (next) {
                suppressExternalTableUpdateDepth += 1;
                return;
            }
            suppressExternalTableUpdateDepth = Math.max(0, suppressExternalTableUpdateDepth - 1);
        },
        isSuppressingExternalTableUpdate: () => suppressExternalTableUpdateDepth > 0,
        isDisposed: () => viewerDisposed || scope.isDisposed(),
    };
    host[VIEWER_RUNTIME_INSTANCE_KEY] = runtimeApi;
    return runtimeApi;
}
