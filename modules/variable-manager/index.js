import { t } from '../i18n/index.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { navigateBack } from '../phone-core/routing.js';
import { getPhoneCoreState } from '../phone-core/state.js';
import { escapeHtml } from '../utils/dom-escape.js';
import { getTextIcon } from '../phone-home/icons.js';
import { getFreshSillyTavernContext } from '../integration/context-bridge.js';
import { resolveStableChatId } from '../integration/chat-identity.js';
import { getFloorVariablesAsync, getLastMessageId, isMvuAvailable } from './variable-api.js';
import { flattenToGroups, renderGroupsHtml } from './flat-view.js';
import { buildVariableManagerPageHtml } from './templates.js';
import { bindVariableManagerInteractions } from './interactions.js';
import { captureVariableViewState, restoreVariableViewState, revealAddedVariable } from './view-state.js';

const PAGE_INSTANCE_KEY = '__yuziVariableManagerPageInstance';
const PAGE_CONNECT_WAIT_FRAMES = 30;

function normalizeRenderToken(value) {
    const token = Number(value);
    return Number.isFinite(token) ? token : null;
}

function getFloorScopeKey(messageId) {
    const context = getFreshSillyTavernContext();
    return JSON.stringify([resolveStableChatId({ getContext: () => context }), context?.chat?.[messageId]?.swipe_id]);
}

function createVariableManagerPageInstance(container, options = {}) {
    const runtime = createRuntimeScope('variable-manager-page');
    const renderToken = normalizeRenderToken(options.renderToken);
    const state = { currentMessageId: -1, loadSequence: 0, addTarget: null };
    let disposed = false;

    const isRouteTokenActive = () => renderToken === null || getPhoneCoreState().routeRenderToken === renderToken;

    const isPendingRouteActive = () => {
        if (disposed) return false;
        if (typeof runtime.isDisposed === 'function' && runtime.isDisposed()) return false;
        if (!(container instanceof HTMLElement)) return false;
        return isRouteTokenActive();
    };

    const isActive = (expectedMessageId = null) => {
        if (disposed) return false;
        if (typeof runtime.isDisposed === 'function' && runtime.isDisposed()) return false;
        if (!(container instanceof HTMLElement) || !container.isConnected) return false;
        if (!isRouteTokenActive()) return false;
        if (expectedMessageId !== null && state.currentMessageId !== expectedMessageId) return false;
        return true;
    };

    const lifecycle = Object.freeze({ renderToken, runtime, isActive });

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        runtime.dispose();
        if (container[PAGE_INSTANCE_KEY] === instance) delete container[PAGE_INSTANCE_KEY];
    };

    const setAddTarget = (target) => {
        state.addTarget = target;
        const button = container.querySelector('.vm-add-btn');
        if (button) button.disabled = !target;
    };

    const renderContent = (result, preserveView, scopeKey, addedPath) => {
        const { messageId } = result;
        if (!isActive(messageId)) return;
        updateFloorLabel(container, messageId);
        updateMvuBadge(container, result.isMvu);
        const viewState = preserveView ? captureVariableViewState(container) : null;
        renderVariableContent(container, result);
        restoreVariableViewState(container, viewState);
        if (addedPath) revealAddedVariable(container, addedPath);
        syncBottomBarInset(container);
        setAddTarget(['ready', 'empty'].includes(result.status) ? {
            messageId,
            scopeKey,
            data: result.data,
            source: result.meta?.source,
            isCurrent: () => isActive(messageId) && getLastMessageId() === messageId && getFloorScopeKey(messageId) === scopeKey,
        } : null);
    };

    const loadAndRenderContent = async ({ showLoading = false } = {}) => {
        if (!isPendingRouteActive()) return;
        const loadId = state.loadSequence + 1;
        state.loadSequence = loadId;
        const expectedMessageId = getLastMessageId();
        const scopeKey = getFloorScopeKey(expectedMessageId);
        const preserveView = state.currentMessageId === expectedMessageId
            && (!state.addTarget || state.addTarget.scopeKey === scopeKey)
            && container.querySelector('.vm-content .vm-group') !== null;
        state.currentMessageId = expectedMessageId;
        setAddTarget(null);
        const isMvu = isMvuAvailable();

        if (showLoading && !preserveView) {
            renderVariableStatus(container, 'loading', expectedMessageId, t("正在读取当前楼层变量…"));
        }

        await waitForContainerConnection(container, runtime, () => isPendingRouteActive());
        if (!isActive(expectedMessageId) || state.loadSequence !== loadId) return;

        updateFloorLabel(container, expectedMessageId);
        updateMvuBadge(container, isMvu);

        const result = await getFloorVariablesAsync(expectedMessageId);
        if (!isActive(expectedMessageId) || state.loadSequence !== loadId) return;
        if (getFloorScopeKey(expectedMessageId) !== scopeKey) return;
        renderContent(result, preserveView, scopeKey);
    };

    const refreshView = (added) => {
        if (added) {
            if (!isActive(added.result.messageId)) return;
            state.loadSequence += 1;
            renderContent(added.result, true, getFloorScopeKey(added.result.messageId), added.path);
            return;
        }
        void loadAndRenderContent({ showLoading: true });
    };

    const mount = () => {
        if (disposed) return;
        state.currentMessageId = getLastMessageId();
        const isMvu = isMvuAvailable();

        container.innerHTML = buildVariableManagerPageHtml(state.currentMessageId, isMvu);
        renderVariableStatus(container, 'loading', state.currentMessageId, t("正在读取当前楼层变量…"));
        bindBottomBarInsetSync(container, runtime);

        bindVariableManagerInteractions(container, {
            runtime,
            lifecycle,
            navigateBack: () => navigateBack(),
            refreshView,
            getMessageId: () => state.currentMessageId,
            getAddTarget: () => state.addTarget,
        });

        observePageDisconnectionAfterMount(container, runtime, dispose);
        void loadAndRenderContent({ showLoading: false });
    };

    const instance = { mount, refreshView, dispose, runtime, lifecycle, state };
    return instance;
}

function waitForContainerConnection(container, runtime, isStillValid) {
    if (!(container instanceof HTMLElement) || !runtime || typeof isStillValid !== 'function') {
        return Promise.resolve(false);
    }
    if (container.isConnected) return Promise.resolve(true);

    return new Promise((resolve) => {
        let frameCount = 0;
        const waitNextFrame = () => {
            if (!isStillValid()) return resolve(false);
            if (container.isConnected) return resolve(true);
            frameCount += 1;
            if (frameCount >= PAGE_CONNECT_WAIT_FRAMES) return resolve(false);
            runtime.requestAnimationFrame(waitNextFrame);
        };
        runtime.requestAnimationFrame(waitNextFrame);
    });
}

function observePageDisconnectionAfterMount(container, runtime, dispose) {
    if (!(container instanceof HTMLElement) || !runtime || typeof dispose !== 'function') return;
    let cancelled = false;
    runtime.registerCleanup(() => { cancelled = true; });
    const register = () => runtime.observeDisconnection(container, dispose, {
        observerRoot: document.body,
        childList: true,
        subtree: true,
    });
    if (container.isConnected) return register();
    void waitForContainerConnection(container, runtime, () => !cancelled && !runtime.isDisposed?.()).then((connected) => {
        if (cancelled || runtime.isDisposed?.()) return;
        if (connected) register();
        else dispose();
    });
}

export function renderVariableManager(container, options = {}) {
    if (!(container instanceof HTMLElement)) return;
    container[PAGE_INSTANCE_KEY]?.dispose?.();
    const instance = createVariableManagerPageInstance(container, options);
    container[PAGE_INSTANCE_KEY] = instance;
    instance.mount();
}

function renderVariableStatus(container, status, messageId, message) {
    const contentEl = container.querySelector('.vm-content');
    if (!(contentEl instanceof HTMLElement)) return;
    const fallback = messageId < 0
        ? t("当前没有聊天消息")
        : ({
            loading: t("正在读取当前楼层变量…"),
            unavailable: t("未检测到可用的变量接口"),
            error: t("变量读取失败，请刷新重试"),
        }[status] || t("当前楼层没有变量数据"));
    const safeMessage = String(message || '').trim() || fallback;
    const statusClass = status === 'error' ? 'vm-state-error' : `vm-state-${status}`;
    contentEl.innerHTML = `<div class="vm-empty-state vm-state ${statusClass}">${escapeHtml(safeMessage)}</div>`;
}

function renderVariableContent(container, result) {
    const contentEl = container.querySelector('.vm-content');
    if (!(contentEl instanceof HTMLElement)) return;
    const messageId = Number(result?.messageId);
    if (!Number.isFinite(messageId) || messageId < 0) {
        return renderVariableStatus(container, 'unavailable', -1, t("当前没有聊天消息"));
    }
    if (result?.status === 'unavailable') {
        return renderVariableStatus(container, 'unavailable', messageId, t("未检测到 MVU / TavernHelper 变量接口"));
    }
    if (result?.status === 'error') {
        return renderVariableStatus(container, 'error', messageId, t`变量读取失败：${result?.error?.message || t("请刷新重试")}`);
    }
    const data = result?.data;
    if (!data || Object.keys(data).length === 0) {
        return renderVariableStatus(container, 'empty', messageId, t("还没有变量。点右下角的＋添加第一个。"));
    }
    const groups = flattenToGroups(data, { isMvu: result?.isMvu === true });
    contentEl.innerHTML = renderGroupsHtml(groups);
}

function bindBottomBarInsetSync(container, runtime) {
    if (!(container instanceof HTMLElement) || !runtime) return;
    const bar = container.querySelector('.vm-delete-bar');
    if (!bar) return;
    const syncInFrame = () => runtime.requestAnimationFrame(() => syncBottomBarInset(container));
    syncInFrame();
    if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(syncInFrame);
        observer.observe(bar);
        runtime.registerCleanup(() => observer.disconnect());
    }
    runtime.addEventListener(window, 'resize', syncInFrame);
}

function syncBottomBarInset(container) {
    const page = container.querySelector('.vm-page');
    if (!(page instanceof HTMLElement)) return;
    const height = page.querySelector('.vm-delete-bar')?.offsetHeight || 0;
    if (height > 0) page.style.setProperty('--yuzi-variable-manager-bottom-bar-height', `${height}px`);
    else page.style.removeProperty('--yuzi-variable-manager-bottom-bar-height');
}

function updateFloorLabel(container, messageId) {
    const label = container.querySelector('.vm-floor-label');
    if (label) label.textContent = messageId >= 0 ? t`第${messageId}楼` : t("无数据");
}

function updateMvuBadge(container, isMvu) {
    const badge = container.querySelector('.vm-mvu-badge');
    if (isMvu && !badge) {
        const titleEl = container.querySelector('.vm-nav-title');
        if (titleEl) {
            const el = document.createElement('span');
            el.className = 'vm-mvu-badge';
            el.textContent = 'MVU';
            titleEl.appendChild(el);
        }
    } else if (!isMvu && badge) {
        badge.remove();
    }
}

export const VARIABLE_MANAGER_APP = { id: '__variable_manager__', name: '变量', route: 'variable-manager', isSystemApp: true };
export function getVariableManagerIcon() { return getTextIcon(t`变`, '#7C4DFF', '#536DFE'); }
