import { t } from '../i18n/index.js';
import { getCurrentRoute, getRouteHistory, navigateTo, navigateToReplacingHistoryTop } from '../phone-core/routing.js';
import { showConfirmDialog } from '../settings-app/ui/confirm-dialog.js';
import { showToast } from '../settings-app/ui/toast.js';
import { requestTableNavigationSwitch } from '../table-navigation/controls.js';
import { deleteTheaterEntities } from './delete-service.js';

const normalizeText = value => String(value ?? '').trim();

function ensureDeleteState(options) {
    const state = options?.state && typeof options.state === 'object' ? options.state : {};
    if (!(state.selectedKeys instanceof Set)) {
        state.selectedKeys = new Set(Array.isArray(state.selectedKeys) ? state.selectedKeys.map(normalizeText).filter(Boolean) : []);
    }
    state.deleteManageMode = !!state.deleteManageMode;
    state.deleting = !!state.deleting;
    return state;
}

function isTheaterInteractionActive(container, options = {}) {
    if (!(container instanceof HTMLElement) || !container.isConnected) return false;
    return typeof options.lifecycle?.isActive === 'function' ? options.lifecycle.isActive() : true;
}

function requestRenderIfActive(container, options) {
    if (!isTheaterInteractionActive(container, options)) return false;
    if (typeof options?.render === 'function') options.render();
    return true;
}

function showToastIfActive(container, options, message, isError = false) {
    if (!isTheaterInteractionActive(container, options)) return false;
    showToast(container, message, isError);
    return true;
}

function collectCurrentDeleteKeys(container) {
    const keys = new Set();
    container.querySelectorAll('[data-theater-delete-key]').forEach((node) => {
        if (node instanceof HTMLElement && normalizeText(node.dataset.theaterDeleteKey)) {
            keys.add(normalizeText(node.dataset.theaterDeleteKey));
        }
    });
    return keys;
}

function setDeleteMode(container, options, enabled) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    if (state.deleting) return;
    state.deleteManageMode = !!enabled;
    if (!state.deleteManageMode) state.selectedKeys.clear();
    else {
        const currentKeys = collectCurrentDeleteKeys(container);
        state.selectedKeys = new Set([...state.selectedKeys].filter(key => currentKeys.has(key)));
    }
    requestRenderIfActive(container, options);
}

function selectAllCurrent(container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    if (!state.deleteManageMode || state.deleting) return;
    state.selectedKeys = collectCurrentDeleteKeys(container);
    requestRenderIfActive(container, options);
}

function clearSelection(container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    if (!state.deleteManageMode || state.deleting) return;
    state.selectedKeys.clear();
    requestRenderIfActive(container, options);
}

function toggleSelection(actionNode, container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    if (!state.deleteManageMode || state.deleting) return;
    const key = normalizeText(actionNode.dataset.theaterDeleteKey);
    if (!key || !collectCurrentDeleteKeys(container).has(key)) return;
    if (state.selectedKeys.has(key)) state.selectedKeys.delete(key);
    else state.selectedKeys.add(key);
    requestRenderIfActive(container, options);
}

async function executeConfirmedDelete(container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    const sceneId = normalizeText(options?.sceneId || options?.scene?.id);
    const selectedKeys = [...state.selectedKeys].map(normalizeText).filter(Boolean);
    if (state.deleting) return;
    if (!sceneId) return showToastIfActive(container, options, t("删除失败：缺少小剧场场景标识"), true);
    if (selectedKeys.length <= 0) return showToastIfActive(container, options, t("请先选择要删除的内容"), true);

    state.deleting = true;
    requestRenderIfActive(container, options);
    try {
        const result = await deleteTheaterEntities(sceneId, selectedKeys);
        if (!isTheaterInteractionActive(container, options)) return;
        state.deleting = false;
        if (result?.ok) {
            state.deleteManageMode = false;
            state.selectedKeys.clear();
            requestRenderIfActive(container, options);
            showToastIfActive(container, options, result.message || t("删除完成"), result.refreshed === false);
            return;
        }
        requestRenderIfActive(container, options);
        showToastIfActive(container, options, result?.message || t("删除失败"), true);
    } catch (error) {
        console.error('[YuziPhone] Theater delete failed:', error);
        if (!isTheaterInteractionActive(container, options)) return;
        state.deleting = false;
        requestRenderIfActive(container, options);
        showToastIfActive(container, options, t("删除失败：执行过程中发生异常"), true);
    }
}

function confirmDelete(container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    if (!state.deleteManageMode || state.deleting) return;
    const selectedCount = state.selectedKeys.size;
    if (selectedCount <= 0) {
        showToastIfActive(container, options, t("请先选择要删除的内容"), true);
        return;
    }
    showConfirmDialog(
        container,
        t("确认删除"),
        t`将删除已选 ${selectedCount} 项，并同步清理该场景关联数据。此操作不可撤销。`,
        () => executeConfirmedDelete(container, options),
        t("删除"),
        t("取消"),
    );
}

function getAvailableEditableTables(options = {}) {
    const entries = Array.isArray(options?.viewModel?.editableTables) ? options.viewModel.editableTables : [];
    return entries.filter(entry => entry?.available && normalizeText(entry.sheetKey));
}

function isTableBrowsingRoute(route) {
    const text = normalizeText(route);
    return text.startsWith('table:') || text.startsWith('theater:') || text.startsWith('app:');
}

export function navigateToEditableTable(entry, deps = {}) {
    const sheetKey = normalizeText(entry?.sheetKey);
    if (!sheetKey) return false;
    const route = `table-generic:${sheetKey}`;
    const pushRoute = deps.navigateTo || navigateTo;
    const replaceHistoryTop = deps.navigateToReplacingHistoryTop || navigateToReplacingHistoryTop;
    const currentRoute = (deps.getCurrentRoute || getCurrentRoute)();
    const history = (deps.getRouteHistory || getRouteHistory)();
    const previousBrowsingEntry = history[history.length - 1];
    if (normalizeText(currentRoute).startsWith('table:') && isTableBrowsingRoute(previousBrowsingEntry?.route)) {
        replaceHistoryTop(route);
    } else {
        pushRoute(route);
    }
    return true;
}

export const __test__navigateToEditableTable = (entry, deps = {}) => navigateToEditableTable(entry, deps);

function toggleEditMenu(container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const entries = getAvailableEditableTables(options);
    if (entries.length <= 0) return showToastIfActive(container, options, t("没有可编辑的原始表"), true);
    if (entries.length === 1) return navigateToEditableTable(entries[0]);
    const state = ensureDeleteState(options);
    state.editMenuOpen = !state.editMenuOpen;
    requestRenderIfActive(container, options);
}

function openEditableTable(actionNode, container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const role = normalizeText(actionNode?.dataset?.editRole);
    const entry = getAvailableEditableTables(options).find(item => normalizeText(item.role) === role);
    if (!entry) return showToastIfActive(container, options, t("编辑失败：原始表不可用"), true);
    ensureDeleteState(options).editMenuOpen = false;
    navigateToEditableTable(entry);
}

function switchTheaterTable(direction, container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const state = ensureDeleteState(options);
    const sheetKey = normalizeText(options?.tableNavigation?.currentSheetKey || state.navigationSheetKey);
    if (!sheetKey) return;
    requestTableNavigationSwitch(sheetKey, direction, {
        blocked: state.deleteManageMode || state.deleting,
        isActive: () => isTheaterInteractionActive(container, options),
    });
}

function openDetailDialog(actionNode, container, options) {
    if (!isTheaterInteractionActive(container, options)) return;
    const content = normalizeText(actionNode?.dataset?.detailContent);
    if (!content) return showToastIfActive(container, options, t("暂无可查看的详情"), true);
    showConfirmDialog(
        container,
        normalizeText(actionNode?.dataset?.detailTitle) || t("详情"),
        content,
        () => {},
        t("知道了"),
        t("关闭"),
        options?.lifecycle?.runtime || options?.lifecycle?.phoneRuntime || null,
    );
}

function isTheaterAction(action) {
    const normalizedAction = normalizeText(action);
    return normalizedAction === 'toggle-theater-edit-menu'
        || normalizedAction === 'toggle-theater-delete-mode'
        || normalizedAction.startsWith('theater-');
}

const THEATER_ACTION_HANDLERS = {
    'theater-table-navigation-previous': (_node, container, options) => switchTheaterTable('previous', container, options),
    'theater-table-navigation-next': (_node, container, options) => switchTheaterTable('next', container, options),
    'toggle-theater-edit-menu': (_node, container, options) => toggleEditMenu(container, options),
    'theater-open-edit-table': openEditableTable,
    'theater-open-detail': openDetailDialog,
    'toggle-theater-delete-mode': (_node, container, options) => setDeleteMode(container, options, !ensureDeleteState(options).deleteManageMode),
    'theater-select-all': (_node, container, options) => selectAllCurrent(container, options),
    'theater-clear-selection': (_node, container, options) => clearSelection(container, options),
    'theater-toggle-select': toggleSelection,
    'theater-confirm-delete': (_node, container, options) => confirmDelete(container, options),
};

function handleDeleteAction(event, container, options) {
    const actionNode = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!(actionNode instanceof HTMLElement)) return false;
    const action = actionNode.dataset.action;
    if (!isTheaterAction(action)) return false;
    event.preventDefault();
    event.stopPropagation();
    const handler = THEATER_ACTION_HANDLERS[action];
    if (!handler) return false;
    handler(actionNode, container, options);
    return true;
}

function createSceneInteractionContext(options = {}) {
    const lifecycle = options.lifecycle;
    const runtime = lifecycle?.runtime || lifecycle?.phoneRuntime || null;
    const delegate = (method, fallback) => (...args) => (
        typeof lifecycle?.[method] === 'function' ? lifecycle[method](...args)
            : (typeof runtime?.[method] === 'function' ? runtime[method](...args) : fallback(...args))
    );

    return Object.freeze({
        scene: options.scene,
        sceneId: options.sceneId,
        state: options.state,
        viewModel: options.viewModel,
        render: options.render,
        lifecycle: options.lifecycle,
        runtime,
        addEventListener: (...args) => {
            return delegate('addEventListener', () => () => {})(...args);
        },
        setTimeout: delegate('setTimeout', (...args) => window.setTimeout(...args)),
        registerCleanup: (...args) => {
            return delegate('registerCleanup', () => () => {})(...args);
        },
        isDisposed: () => (typeof lifecycle?.isDisposed === 'function'
            ? lifecycle.isDisposed()
            : !!(typeof runtime?.isDisposed === 'function' && runtime.isDisposed())),
        isActive: () => !!(typeof lifecycle?.isActive === 'function' ? lifecycle.isActive() : true),
    });
}

export function bindTheaterSceneInteractions(container, options = {}) {
    if (!(container instanceof HTMLElement)) return;
    if (typeof container.__phoneTheaterClickCleanup === 'function') {
        container.__phoneTheaterClickCleanup();
        container.__phoneTheaterClickCleanup = null;
    } else if (typeof container.__phoneTheaterClickHandler === 'function') {
        container.removeEventListener('click', container.__phoneTheaterClickHandler);
    }

    container.__phoneTheaterClickHandler = (event) => {
        if (!options.readOnly) handleDeleteAction(event, container, options);
    };

    const lifecycle = options.lifecycle;
    if (lifecycle?.addEventListener && typeof lifecycle.isDisposed === 'function' && !lifecycle.isDisposed()) {
        container.__phoneTheaterClickCleanup = lifecycle.addEventListener(container, 'click', container.__phoneTheaterClickHandler);
    } else {
        container.addEventListener('click', container.__phoneTheaterClickHandler);
        container.__phoneTheaterClickCleanup = () => {
            container.removeEventListener('click', container.__phoneTheaterClickHandler);
        };
    }

    const binder = options?.scene?.bindInteractions;
    if (typeof binder === 'function') binder(container, createSceneInteractionContext(options));
}
