import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { showConfirmDialog } from '../settings-app/ui/confirm-dialog.js';
import { showSettingsActionSheet } from '../settings-app/ui/settings-layer.js';
import { requestTableNavigationSwitch } from '../table-navigation/controls.js';
import { setTableSortDescending } from '../settings/table-sort.js';
import { setSharedOnlyShowReviewUpdates } from './state.js';

const logger = Logger.withScope({ scope: 'table-viewer/list-controller', feature: 'table-viewer' });
const GENERIC_LIST_CONTROLLER_KEY = '__stYuziGenericListController';
const GENERIC_LIST_DELEGATED_BOUND_ATTR = 'genericListDelegatedBound';

function getGenericListControllerContext(container) {
    if (!(container instanceof HTMLElement)) return null;
    const context = container[GENERIC_LIST_CONTROLLER_KEY];
    return context && typeof context === 'object' ? context : null;
}

function setGenericListControllerContext(container, options = {}) {
    if (!(container instanceof HTMLElement)) return null;

    const currentContext = getGenericListControllerContext(container) || {
        delegatedBound: false,
    };
    Object.assign(currentContext, options);
    container[GENERIC_LIST_CONTROLLER_KEY] = currentContext;
    return currentContext;
}

function restoreSearchSelection(container, selectionStart = 0, selectionEnd = selectionStart) {
    if (!(container instanceof HTMLElement)) return;

    const nextInput = /** @type {HTMLInputElement | null} */ (container.querySelector('#phone-generic-list-search'));
    if (!(nextInput instanceof HTMLInputElement)) return;
    if (nextInput.disabled) return;

    if (document.activeElement !== nextInput) {
        nextInput.focus();
    }
    if (nextInput.selectionStart !== selectionStart || nextInput.selectionEnd !== selectionEnd) {
        nextInput.setSelectionRange(selectionStart, selectionEnd);
    }
}

function refreshVisibleList(container) {
    const context = getGenericListControllerContext(container);
    if (!context) return;

    if (typeof context.refreshListRegions === 'function') {
        context.refreshListRegions();
        return;
    }
    if (typeof context.renderKeepScroll === 'function') {
        context.renderKeepScroll();
        return;
    }
    if (typeof context.render === 'function') {
        context.render();
    }
}

function refreshListAfterDataMutation(container) {
    const context = getGenericListControllerContext(container);
    if (!context) return;

    if (typeof context.refreshListAfterDataMutation === 'function') {
        context.refreshListAfterDataMutation();
        return;
    }

    refreshVisibleList(container);
}

function isRuntimeDisposed(runtime) {
    return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
}

function isGenericListContextActive(context) {
    return !!context && !isRuntimeDisposed(context.runtime);
}

function handleListSearch(event) {
    const searchInput = event.target;
    if (!(searchInput instanceof HTMLInputElement) || searchInput.id !== 'phone-generic-list-search') return;

    // 组合输入状态留在当前输入框上；切页换框不会影响下一次搜索。
    if (event.type === 'compositionstart') {
        searchInput.dataset.genericListComposing = '1';
        return;
    }
    const compositionEnded = event.type === 'compositionend';
    if (compositionEnded) {
        delete searchInput.dataset.genericListComposing;
    } else if (event.isComposing || searchInput.dataset.genericListComposing) {
        return;
    }

    const container = event.currentTarget;
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;

    const value = searchInput.value;
    const selectionStart = compositionEnded ? value.length : searchInput.selectionStart ?? value.length;
    const selectionEnd = compositionEnded ? value.length : searchInput.selectionEnd ?? value.length;
    const hadFocus = document.activeElement === searchInput;
    const patch = { listSearchQuery: value };
    if (context.state.deleteManageMode && context.state.selectedDeleteRowIndexes?.length) {
        const selected = normalizeRowIndexes(context.state.selectedDeleteRowIndexes);
        const visible = new Set(getVisibleDeleteRowIndexesFromContext(context, value));
        const remaining = selected.filter(index => visible.has(index));
        if (remaining.length !== selected.length) patch.selectedDeleteRowIndexes = remaining;
    }
    context.state.set(patch);
    if (hadFocus) restoreSearchSelection(container, selectionStart, selectionEnd);
}

function openRowDetail(container, rowIndex) {
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;
    if (!Number.isInteger(rowIndex) || rowIndex < 0) {
        logger.warn({
            action: 'row.open.skip',
            message: '打开详情跳过：行索引无效',
            context: { rowIndex },
        });
        return;
    }
    if (context.state.lockManageMode || context.state.deleteManageMode) return;
    context.captureListScroll();
    context.state.enterDetailMode(rowIndex);
    context.render();
}

function handleToggleRowLock(container, el) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.lockManageMode) return;

    const idx = Number(el.getAttribute('data-row-lock'));
    if (Number.isNaN(idx)) {
        logger.warn({
            action: 'row-lock.skip',
            message: '行锁切换跳过：行索引无效',
            context: { rawIndex: el.getAttribute('data-row-lock') },
        });
        return;
    }

    const result = context.toggleTableRowLock(context.sheetKey, idx);
    if (!result.ok) {
        context.showInlineToast(container, t("锁定状态修改失败"));
        return;
    }
    context.state.syncLockState(context.getTableLockState(context.sheetKey));
    context.showInlineToast(container, result.locked ? t("条目已锁定") : t("条目已解锁"));
}

function normalizeRowIndexes(rowIndexes = []) {
    return Array.from(new Set((Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes])
        .map((value) => Number(value))
        .filter(Number.isInteger)
        .filter((value) => value >= 0)))
        .sort((a, b) => a - b);
}

function normalizeDeleteOutcome(result) {
    if (result && typeof result === 'object') {
        const requestedRowIndexes = normalizeRowIndexes(result.requestedRowIndexes || []);
        const deletedRowIndexes = normalizeRowIndexes(result.deletedRowIndexes || []);
        const failedRowIndexes = normalizeRowIndexes(result.failedRowIndexes || []);
        const unattemptedRowIndexes = normalizeRowIndexes(result.unattemptedRowIndexes || []);
        const notDeletedRowIndexes = normalizeRowIndexes(
            result.notDeletedRowIndexes || (failedRowIndexes.length > 0
                ? failedRowIndexes
                : requestedRowIndexes.filter(rowIndex => !deletedRowIndexes.includes(rowIndex)))
        );
        const failedViewRowIndexes = normalizeRowIndexes(result.failedViewRowIndexes || failedRowIndexes);
        const unattemptedViewRowIndexes = normalizeRowIndexes(result.unattemptedViewRowIndexes || unattemptedRowIndexes);
        const notDeletedViewRowIndexes = normalizeRowIndexes(result.notDeletedViewRowIndexes || notDeletedRowIndexes);

        return {
            ok: !!result.ok,
            deleted: !!result.deleted,
            message: String(result.message || ''),
            refreshed: result.refreshed ?? null,
            viewSynced: result.viewSynced ?? null,
            deletedCount: Number(result.deletedCount || 0),
            requestedRowIndexes,
            deletedRowIndexes,
            failedRowIndexes,
            attemptedRowIndexes: normalizeRowIndexes(result.attemptedRowIndexes || []),
            unattemptedRowIndexes,
            notDeletedRowIndexes,
            failedViewRowIndexes,
            unattemptedViewRowIndexes,
            notDeletedViewRowIndexes,
        };
    }

    return {
        ok: !!result,
        deleted: !!result,
        message: result ? t("删除成功") : '',
        refreshed: null,
        viewSynced: null,
        deletedCount: result ? 1 : 0,
        requestedRowIndexes: [],
        deletedRowIndexes: [],
        failedRowIndexes: [],
        attemptedRowIndexes: [],
        unattemptedRowIndexes: [],
        notDeletedRowIndexes: [],
        failedViewRowIndexes: [],
        unattemptedViewRowIndexes: [],
        notDeletedViewRowIndexes: [],
    };
}

function getVisibleDeleteRowIndexesFromContext(context, searchQueryOverride) {
    if (typeof context?.getVisibleDeleteRowIndexes === 'function') {
        return normalizeRowIndexes(context.getVisibleDeleteRowIndexes(searchQueryOverride));
    }
    return [];
}

function syncDeleteSelectionToVisibleRows(context) {
    if (!context?.state?.deleteManageMode) return [];
    const currentSelection = normalizeRowIndexes(context.state.selectedDeleteRowIndexes);
    if (!currentSelection.length) return [];
    const visibleRows = new Set(getVisibleDeleteRowIndexesFromContext(context));
    const nextSelection = currentSelection.filter((rowIndex) => visibleRows.has(rowIndex));
    if (nextSelection.length !== currentSelection.length) {
        context.state.setSelectedDeleteRowIndexes(nextSelection);
    }
    return nextSelection;
}

function handleToggleDeleteSelection(container, el) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.deleteManageMode) return;
    if (context.state.deletingSelection || context.state.deletingRowIndex >= 0) return;

    const idx = Number(el.getAttribute('data-row-delete'));
    if (!Number.isInteger(idx) || idx < 0) {
        logger.warn({
            action: 'row-delete-selection.skip',
            message: '删除选择跳过：行索引无效',
            context: {
                sheetKey: String(context.sheetKey || ''),
                rawIndex: el.getAttribute('data-row-delete'),
            },
        });
        return;
    }

    const visibleRows = new Set(getVisibleDeleteRowIndexesFromContext(context));
    if (!visibleRows.has(idx)) {
        context.showInlineToast(container, t("该条目当前不可删除"), true);
        syncDeleteSelectionToVisibleRows(context);
        return;
    }

    if (context.isTableRowLocked(context.sheetKey, idx)) {
        context.showInlineToast(container, t("删除失败：条目已锁定"), true);
        syncDeleteSelectionToVisibleRows(context);
        return;
    }

    const selectedRows = new Set(normalizeRowIndexes(context.state.selectedDeleteRowIndexes || []));
    if (selectedRows.has(idx)) {
        selectedRows.delete(idx);
    } else {
        selectedRows.add(idx);
    }
    context.state.setSelectedDeleteRowIndexes(Array.from(selectedRows));
}

function handleSelectAllDeleteRows(container) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.deleteManageMode) return;
    if (context.state.deletingSelection || context.state.deletingRowIndex >= 0) return;

    const visibleRows = getVisibleDeleteRowIndexesFromContext(context);
    if (visibleRows.length === 0) {
        context.showInlineToast(container, t("当前没有可选择的条目"), true);
        context.state.clearDeleteSelection();
        return;
    }

    const currentSelectedRows = new Set(normalizeRowIndexes(context.state.selectedDeleteRowIndexes || []));
    const allSelected = visibleRows.every((rowIndex) => currentSelectedRows.has(rowIndex));
    context.state.setSelectedDeleteRowIndexes(allSelected ? [] : visibleRows);
}

function handleClearDeleteSelection(container) {
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;
    if (context.state.deletingSelection) return;
    context.state.clearDeleteSelection();
}

async function executeDeleteSelectedRows(container, requestedRowIndexes) {
    const context = getGenericListControllerContext(container);
    if (!context?.state || typeof context.deleteRowsFromList !== 'function') return;
    if (context.state.deletingSelection || context.state.deletingRowIndex >= 0) return;

    const visibleRows = new Set(getVisibleDeleteRowIndexesFromContext(context));
    const rowIndexes = normalizeRowIndexes(requestedRowIndexes).filter((rowIndex) => visibleRows.has(rowIndex));
    if (rowIndexes.length === 0) {
        context.state.clearDeleteSelection();
        context.showInlineToast(container, t("未选择可删除的条目"), true);
        return;
    }

    context.state.setDeletingSelection(true);
    if (typeof context.setSuppressExternalTableUpdate === 'function') {
        context.setSuppressExternalTableUpdate(true);
    }

    let deleteOutcome = normalizeDeleteOutcome(false);

    try {
        deleteOutcome = normalizeDeleteOutcome(await context.deleteRowsFromList(rowIndexes));
        if (deleteOutcome.deleted && isGenericListContextActive(context)) {
            const toastMessage = deleteOutcome.message || t`已删除 ${deleteOutcome.deletedCount || rowIndexes.length} 条记录`;
            const toastIsError = deleteOutcome.refreshed === false
                || deleteOutcome.viewSynced === false
                || deleteOutcome.notDeletedViewRowIndexes.length > 0;
            context.showInlineToast(container, toastMessage, toastIsError);
        } else if (!deleteOutcome.deleted && isGenericListContextActive(context)) {
            context.showInlineToast(container, deleteOutcome.message || t("删除失败"), true);
        }
    } catch (err) {
        logger.warn({
            action: 'row.delete-selected.exception',
            message: '列表批量删除异常',
            context: {
                sheetKey: String(context.sheetKey || ''),
                rowIndexes,
                active: isGenericListContextActive(context),
            },
            error: err,
        });
        if (isGenericListContextActive(context)) {
            context.showInlineToast(container, t`删除异常: ${err?.message || t("未知错误")}`, true);
        }
    } finally {
        const nextContext = getGenericListControllerContext(container);
        if (!nextContext?.state) return;

        if (typeof nextContext.setSuppressExternalTableUpdate === 'function') {
            nextContext.setSuppressExternalTableUpdate(false);
        }
        if (!isGenericListContextActive(nextContext)) return;

        nextContext.state.batchUpdate({
            deletingSelection: false,
            lockState: nextContext.getTableLockState(nextContext.sheetKey),
        });
        syncDeleteSelectionToVisibleRows(nextContext);
        if (deleteOutcome.deleted) {
            refreshListAfterDataMutation(container);
        }
    }
}

function confirmDeleteSelectedRows(container) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.deleteManageMode) return;
    if (context.state.deletingSelection || context.state.deletingRowIndex >= 0) return;

    const selectedRows = syncDeleteSelectionToVisibleRows(context);
    if (selectedRows.length === 0) {
        context.showInlineToast(container, t("未选择可删除的条目"), true);
        return;
    }

    showConfirmDialog(
        container,
        t("批量删除条目"),
        t`确认删除当前选中的 ${selectedRows.length} 条记录吗？此操作无法撤销。`,
        () => {
            executeDeleteSelectedRows(container, selectedRows);
        },
        t("删除"),
        t("取消"),
        context.runtime,
        { overlayClassName: 'phone-generic-delete-confirm' },
    );
}

function switchTable(container, direction) {
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;

    const blocked = !!context.state.lockManageMode
        || !!context.state.deleteManageMode
        || !!context.state.deletingSelection
        || context.state.deletingRowIndex >= 0;
    requestTableNavigationSwitch(
        context.navigationSheetKey || context.sheetKey,
        direction,
        {
            blocked,
            isActive: () => isGenericListContextActive(context)
                && context.state.mode === 'list'
                && getGenericListControllerContext(container) === context,
        },
    );
}

async function handleActionClick(container, actionEl) {
    const context = getGenericListControllerContext(container);
    if (!(container instanceof HTMLElement) || !context?.state) return;
    if (!(actionEl instanceof HTMLElement) || !container.contains(actionEl)) {
        return;
    }

    const action = String(actionEl.dataset.action || '').trim();
    if (!action) return;

    switch (action) {
        case 'nav-back':
            context.navigateBack();
            return;
        case 'switch-table-previous':
            switchTable(container, 'previous');
            return;
        case 'switch-table-next':
            switchTable(container, 'next');
            return;
        case 'add-row':
            context.showAddRowModal();
            return;
        case 'open-list-management': {
            const sheetKey = context.sheetKey;
            const enterMode = (mode) => {
                if (!isGenericListContextActive(context) || context.state.mode !== 'list' || context.sheetKey !== sheetKey) return;
                context.state[mode](true);
            };
            showSettingsActionSheet({
                title: t("管理条目"),
                runtime: context.runtime,
                actions: [
                    ...(actionEl.dataset.showLock === 'true' ? [{ label: t("锁定管理"), onSelect: () => enterMode('setLockManageMode') }] : []),
                    ...(actionEl.dataset.showDelete === 'true' ? [{ label: t("批量删除"), danger: true, onSelect: () => enterMode('setDeleteManageMode') }] : []),
                ],
            });
            return;
        }
        case 'toggle-lock-mode':
            context.state.setLockManageMode(!context.state.lockManageMode);
            return;
        case 'toggle-delete-mode':
            context.state.setDeleteManageMode(!context.state.deleteManageMode);
            return;
        case 'toggle-sort': {
            const descending = !context.state.listSortDescending;
            context.state.set('listSortDescending', descending);
            setTableSortDescending(context.sheetKey, descending);
            return;
        }
        case 'toggle-review-updates-only':
            const nextOnlyShowReviewUpdates = !context.state.onlyShowReviewUpdates;
            setSharedOnlyShowReviewUpdates(nextOnlyShowReviewUpdates);
            context.state.set('onlyShowReviewUpdates', nextOnlyShowReviewUpdates);
            return;
        case 'clear-search': {
            const input = container.querySelector('#phone-generic-list-search');
            if (input instanceof HTMLInputElement) input.value = '';
            context.state.set('listSearchQuery', '');
            restoreSearchSelection(container, 0, 0);
            return;
        }
        case 'toggle-row-lock':
            handleToggleRowLock(container, actionEl);
            return;
        case 'toggle-delete-selection':
            handleToggleDeleteSelection(container, actionEl);
            return;
        case 'select-all-delete-rows':
            handleSelectAllDeleteRows(container);
            return;
        case 'clear-delete-selection':
            handleClearDeleteSelection(container);
            return;
        case 'delete-selected-rows':
            confirmDeleteSelectedRows(container);
            return;
        case 'open-row':
            openRowDetail(container, Number(actionEl.dataset.rowIndex));
            return;
        default:
            return;
    }
}

export function bindGenericListPageController(options = {}) {
    const {
        container,
        state,
        sheetKey,
        navigationSheetKey,
        navigateBack,
        captureListScroll,
        render,
        renderKeepScroll,
        refreshListRegions,
        refreshListAfterDataMutation,
        showAddRowModal,
        deleteRowsFromList,
        getVisibleDeleteRowIndexes,
        toggleTableRowLock,
        getTableLockState,
        isTableRowLocked,
        showInlineToast,
        setSuppressExternalTableUpdate,
        runtime,
    } = options;

    if (!(container instanceof HTMLElement) || !state) return;

    const context = setGenericListControllerContext(container, {
        state,
        sheetKey,
        navigationSheetKey,
        navigateBack,
        captureListScroll,
        render,
        renderKeepScroll,
        refreshListRegions,
        refreshListAfterDataMutation,
        showAddRowModal,
        deleteRowsFromList,
        getVisibleDeleteRowIndexes,
        toggleTableRowLock,
        getTableLockState,
        isTableRowLocked,
        showInlineToast,
        setSuppressExternalTableUpdate,
        runtime,
    });
    if (!context) return;

    if (context.delegatedBound) {
        return;
    }

    const addContainerListener = typeof runtime?.addEventListener === 'function'
        ? (...args) => runtime.addEventListener(...args)
        : (target, type, handler, options) => {
            target.addEventListener(type, handler, options);
            return () => target.removeEventListener(type, handler, options);
        };

    const delegatedCleanupFns = ['compositionstart', 'compositionend', 'input'].map(type =>
        addContainerListener(container, type, handleListSearch));
    delegatedCleanupFns.push(addContainerListener(container, 'click', async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        const actionEl = target.closest('[data-action]');
        if (!(actionEl instanceof HTMLElement) || !container.contains(actionEl)) {
            return;
        }

        const action = String(actionEl.dataset.action || '').trim();
        if (action === 'toggle-row-lock' || action === 'toggle-delete-selection') {
            event.preventDefault();
            event.stopPropagation();
        }

        await handleActionClick(container, actionEl);
    }));

    context.delegatedBound = true;
    container.dataset[GENERIC_LIST_DELEGATED_BOUND_ATTR] = '1';
    runtime?.registerCleanup?.(() => {
        delegatedCleanupFns.splice(0).forEach((cleanup) => {
            try { cleanup?.(); } catch {}
        });
        const currentContext = getGenericListControllerContext(container);
        if (currentContext) {
            currentContext.delegatedBound = false;
        }
        delete container.dataset[GENERIC_LIST_DELEGATED_BOUND_ATTR];
    });
}
