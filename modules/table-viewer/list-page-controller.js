import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { showConfirmDialog } from '../settings-app/ui/confirm-dialog.js';
import { showSettingsActionSheet } from '../settings-app/ui/settings-layer.js';
import { requestTableNavigationSwitch } from '../table-navigation/controls.js';
import { setTableSortDescending } from '../settings/table-sort.js';
import { normalizeRowIndexList, setSharedOnlyShowReviewUpdates } from './state.js';

const logger = Logger.withScope({ scope: 'table-viewer/list-controller', feature: 'table-viewer' });
const GENERIC_LIST_CONTROLLER_KEY = '__stYuziGenericListController';
const GENERIC_LIST_DELEGATED_BOUND_ATTR = 'genericListDelegatedBound';
const normalizeRowIndexes = (rowIndexes = []) => normalizeRowIndexList(rowIndexes);

function getGenericListControllerContext(container) {
    if (!(container instanceof HTMLElement)) return null;
    const context = container[GENERIC_LIST_CONTROLLER_KEY];
    return context && typeof context === 'object' ? context : null;
}

function setGenericListControllerContext(container, options = {}) {
    if (!(container instanceof HTMLElement)) return null;
    const previous = getGenericListControllerContext(container);
    const next = { delegatedBound: previous?.delegatedBound === true, ...options };
    container[GENERIC_LIST_CONTROLLER_KEY] = next;
    return next;
}

function restoreSearchSelection(container, selectionStart = 0, selectionEnd = selectionStart) {
    if (!(container instanceof HTMLElement)) return;
    const nextInput = /** @type {HTMLInputElement | null} */ (container.querySelector('#phone-generic-list-search'));
    if (!(nextInput instanceof HTMLInputElement) || nextInput.disabled) return;
    if (document.activeElement !== nextInput) nextInput.focus();
    if (nextInput.selectionStart !== selectionStart || nextInput.selectionEnd !== selectionEnd) {
        nextInput.setSelectionRange(selectionStart, selectionEnd);
    }
}

function refreshListAfterDataMutation(container) {
    const context = getGenericListControllerContext(container);
    if (!context) return;
    const refresh = context.refreshListAfterDataMutation || context.refreshListRegions || context.renderKeepScroll || context.render;
    if (typeof refresh === 'function') refresh();
}

function isRuntimeDisposed(runtime) {
    return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
}

function isGenericListContextActive(context) {
    return !!context && !isRuntimeDisposed(context.runtime);
}

const isDeletingBusy = state => Boolean(state.deletingSelection || state.deletingRowIndex >= 0);

function selectableDeleteRows(context, candidates, query) {
    const visible = context.getVisibleDeleteRowIndexes?.(query, candidates) || [];
    if (!candidates) return normalizeRowIndexes(visible);
    // 确认弹窗打开后数据可能已变化，最终范围仅限用户确认过的行。
    const allowed = new Set(visible);
    return candidates.filter(index => allowed.has(index));
}

function syncDeleteSelectionToVisibleRows(context) {
    if (!context?.state?.deleteManageMode) return [];
    const current = normalizeRowIndexes(context.state.selectedDeleteRowIndexes);
    if (!current.length) return [];
    const next = selectableDeleteRows(context, current);
    if (next.length !== current.length) context.state.setSelectedDeleteRowIndexes(next);
    return next;
}

function handleListSearch(event) {
    const searchInput = event.target;
    if (!(searchInput instanceof HTMLInputElement) || searchInput.id !== 'phone-generic-list-search') return;
    if (event.type === 'compositionstart') {
        searchInput.dataset.genericListComposing = '1';
        return;
    }
    const compositionEnded = event.type === 'compositionend';
    if (compositionEnded) delete searchInput.dataset.genericListComposing;
    else if (event.isComposing || searchInput.dataset.genericListComposing) return;

    const container = event.currentTarget;
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;

    const { value } = searchInput;
    const selectionStart = compositionEnded ? value.length : searchInput.selectionStart ?? value.length;
    const selectionEnd = compositionEnded ? value.length : searchInput.selectionEnd ?? value.length;
    const hadFocus = document.activeElement === searchInput;
    const patch = { listSearchQuery: value };
    if (context.state.deleteManageMode && context.state.selectedDeleteRowIndexes?.length) {
        const selected = normalizeRowIndexes(context.state.selectedDeleteRowIndexes);
        const remaining = selectableDeleteRows(context, selected, value);
        if (remaining.length !== selected.length) patch.selectedDeleteRowIndexes = remaining;
    }
    context.state.set(patch);
    if (hadFocus) restoreSearchSelection(container, selectionStart, selectionEnd);
}

function openRowDetail(container, rowIndex) {
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;
    if (!Number.isInteger(rowIndex) || rowIndex < 0) {
        logger.warn({ action: 'row.open.skip', message: '打开详情跳过：行索引无效', context: { rowIndex } });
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
        logger.warn({ action: 'row-lock.skip', message: '行锁切换跳过：行索引无效', context: { rawIndex: el.getAttribute('data-row-lock') } });
        return;
    }
    const result = context.toggleTableRowLock(context.sheetKey, idx);
    if (!result.ok) return context.showInlineToast(container, t("锁定状态修改失败"));
    context.state.syncLockState(context.getTableLockState(context.sheetKey));
    context.showInlineToast(container, result.locked ? t("条目已锁定") : t("条目已解锁"));
}

function normalizeDeleteOutcome(result) {
    if (!result || typeof result !== 'object') {
        return {
            ok: !!result, deleted: !!result, message: result ? t("删除成功") : '',
            refreshed: null, viewSynced: null, deletedCount: result ? 1 : 0,
            requestedRowIndexes: [], deletedRowIndexes: [], failedRowIndexes: [],
            attemptedRowIndexes: [], unattemptedRowIndexes: [], notDeletedRowIndexes: [],
            failedViewRowIndexes: [], unattemptedViewRowIndexes: [], notDeletedViewRowIndexes: [],
            pendingStatePatch: null,
        };
    }
    const requestedRowIndexes = normalizeRowIndexes(result.requestedRowIndexes || []);
    const deletedRowIndexes = normalizeRowIndexes(result.deletedRowIndexes || []);
    const failedRowIndexes = normalizeRowIndexes(result.failedRowIndexes || []);
    const unattemptedRowIndexes = normalizeRowIndexes(result.unattemptedRowIndexes || []);
    const notDeletedRowIndexes = normalizeRowIndexes(
        result.notDeletedRowIndexes || (failedRowIndexes.length > 0
            ? failedRowIndexes
            : requestedRowIndexes.filter(rowIndex => !deletedRowIndexes.includes(rowIndex))),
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
        pendingStatePatch: result.pendingStatePatch && typeof result.pendingStatePatch === 'object'
            ? { ...result.pendingStatePatch }
            : null,
    };
}

function handleToggleDeleteSelection(container, el) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.deleteManageMode || isDeletingBusy(context.state)) return;
    const idx = Number(el.getAttribute('data-row-delete'));
    if (!Number.isInteger(idx) || idx < 0) {
        logger.warn({
            action: 'row-delete-selection.skip',
            message: '删除选择跳过：行索引无效',
            context: { sheetKey: String(context.sheetKey || ''), rawIndex: el.getAttribute('data-row-delete') },
        });
        return;
    }
    const selectable = selectableDeleteRows(context, [idx]).length > 0;
    if (!selectable || context.isTableRowLocked(context.sheetKey, idx)) {
        context.showInlineToast(container, selectable ? t("删除失败：条目已锁定") : t("该条目当前不可删除"), true);
        syncDeleteSelectionToVisibleRows(context);
        return;
    }
    const selected = new Set(normalizeRowIndexes(context.state.selectedDeleteRowIndexes || []));
    if (selected.has(idx)) selected.delete(idx);
    else selected.add(idx);
    context.state.setSelectedDeleteRowIndexes([...selected]);
}

function handleSelectAllDeleteRows(container) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.deleteManageMode || isDeletingBusy(context.state)) return;
    const visibleRows = selectableDeleteRows(context);
    if (visibleRows.length === 0) {
        context.showInlineToast(container, t("当前没有可选择的条目"), true);
        return context.state.clearDeleteSelection();
    }
    const selected = new Set(normalizeRowIndexes(context.state.selectedDeleteRowIndexes || []));
    context.state.setSelectedDeleteRowIndexes(visibleRows.every(i => selected.has(i)) ? [] : visibleRows);
}

function areRowIndexListsEqual(a = [], b = []) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

function resolvePostDeleteSelection(context, deleteOutcome, currentSelected) {
    const { state } = context;
    const pendingPatch = deleteOutcome.pendingStatePatch;
    if (pendingPatch && Object.prototype.hasOwnProperty.call(pendingPatch, 'selectedDeleteRowIndexes')) {
        const candidates = normalizeRowIndexes(pendingPatch.selectedDeleteRowIndexes);
        return state.deleteManageMode && candidates.length > 0
            ? selectableDeleteRows(context, candidates)
            : [];
    }
    return state.deleteManageMode && currentSelected.length > 0
        ? selectableDeleteRows(context, currentSelected)
        : currentSelected;
}

async function executeDeleteSelectedRows(container, requestedRowIndexes) {
    const context = getGenericListControllerContext(container);
    if (!context?.state || typeof context.deleteRowsFromList !== 'function' || isDeletingBusy(context.state)) return;

    const rowIndexes = selectableDeleteRows(context, normalizeRowIndexes(requestedRowIndexes));
    if (rowIndexes.length === 0) {
        context.state.clearDeleteSelection();
        return context.showInlineToast(container, t("未选择可删除的条目"), true);
    }

    let deleteOutcome = normalizeDeleteOutcome(false);
    context.state.setDeletingSelection(true);
    context.setSuppressExternalTableUpdate?.(true);

    try {
        deleteOutcome = normalizeDeleteOutcome(await context.deleteRowsFromList(rowIndexes));
        if (deleteOutcome.deleted && isGenericListContextActive(context)) {
            if (getGenericListControllerContext(container) === context) {
                const toastMessage = deleteOutcome.message || t`已删除 ${deleteOutcome.deletedCount || rowIndexes.length} 条记录`;
                const toastIsError = deleteOutcome.refreshed === false
                    || deleteOutcome.viewSynced === false
                    || deleteOutcome.notDeletedViewRowIndexes.length > 0;
                context.showInlineToast(container, toastMessage, toastIsError);
            }
        } else if (!deleteOutcome.deleted && isGenericListContextActive(context)) {
            if (getGenericListControllerContext(container) === context) {
                context.showInlineToast(container, deleteOutcome.message || t("删除失败"), true);
            }
        }
    } catch (err) {
        logger.warn({
            action: 'row.delete-selected.exception',
            message: '列表批量删除异常',
            context: { sheetKey: String(context.sheetKey || ''), rowIndexes, active: isGenericListContextActive(context) },
            error: err,
        });
        if (isGenericListContextActive(context) && getGenericListControllerContext(container) === context) {
            context.showInlineToast(container, t`删除异常: ${err?.message || t("未知错误")}`, true);
        }
    } finally {
        const nextContext = getGenericListControllerContext(container);
        if (nextContext !== context) {
            context.setSuppressExternalTableUpdate?.(false);
            return;
        }
        if (typeof nextContext.setSuppressExternalTableUpdate === 'function') {
            nextContext.setSuppressExternalTableUpdate(false);
        }
        if (!isGenericListContextActive(nextContext)) return;

        const basePatch = {
            deletingSelection: false,
            lockState: nextContext.getTableLockState(nextContext.sheetKey),
        };
        if (deleteOutcome.pendingStatePatch && Object.prototype.hasOwnProperty.call(deleteOutcome.pendingStatePatch, 'rowIndex')) {
            basePatch.rowIndex = deleteOutcome.pendingStatePatch.rowIndex;
        }

        const currentSelected = normalizeRowIndexes(nextContext.state.selectedDeleteRowIndexes);
        let refined = false;
        const computeSelectionPatch = () => {
            refined = true;
            const nextSelected = resolvePostDeleteSelection(nextContext, deleteOutcome, currentSelected);
            return areRowIndexListsEqual(currentSelected, nextSelected)
                ? null
                : { selectedDeleteRowIndexes: nextSelected };
        };
        nextContext.state.batchUpdate(basePatch, computeSelectionPatch);
        if (!refined) {
            const fallbackPatch = computeSelectionPatch();
            if (fallbackPatch) nextContext.state.setSelectedDeleteRowIndexes?.(fallbackPatch.selectedDeleteRowIndexes);
        }
        if (deleteOutcome.deleted) {
            refreshListAfterDataMutation(container);
        }
    }
}

function confirmDeleteSelectedRows(container) {
    const context = getGenericListControllerContext(container);
    if (!context?.state?.deleteManageMode || isDeletingBusy(context.state)) return;
    const selectedRows = syncDeleteSelectionToVisibleRows(context);
    if (selectedRows.length === 0) return context.showInlineToast(container, t("未选择可删除的条目"), true);
    showConfirmDialog(
        container,
        t("批量删除条目"),
        t`确认删除当前选中的 ${selectedRows.length} 条记录吗？此操作无法撤销。`,
        () => executeDeleteSelectedRows(container, selectedRows),
        t("删除"),
        t("取消"),
        context.runtime,
        { overlayClassName: 'phone-generic-delete-confirm' },
    );
}

function switchTable(container, direction) {
    const context = getGenericListControllerContext(container);
    if (!context?.state) return;
    requestTableNavigationSwitch(context.navigationSheetKey || context.sheetKey, direction, {
        blocked: !!context.state.lockManageMode || !!context.state.deleteManageMode || isDeletingBusy(context.state),
        isActive: () => isGenericListContextActive(context) && context.state.mode === 'list' && getGenericListControllerContext(container) === context,
    });
}

const ACTION_HANDLERS = {
    'nav-back': (_container, context) => context.navigateBack(),
    'switch-table-previous': container => switchTable(container, 'previous'),
    'switch-table-next': container => switchTable(container, 'next'),
    'add-row': (_container, context) => context.showAddRowModal(),
    'open-list-management': (_container, context, actionEl) => {
        const { sheetKey } = context;
        const enterMode = (mode) => {
            if (isGenericListContextActive(context) && context.state.mode === 'list' && context.sheetKey === sheetKey) {
                context.state[mode](true);
            }
        };
        showSettingsActionSheet({
            title: t("管理条目"),
            runtime: context.runtime,
            actions: [
                ...(actionEl.dataset.showLock === 'true' ? [{ label: t("锁定管理"), onSelect: () => enterMode('setLockManageMode') }] : []),
                ...(actionEl.dataset.showDelete === 'true' ? [{ label: t("批量删除"), danger: true, onSelect: () => enterMode('setDeleteManageMode') }] : []),
            ],
        });
    },
    'toggle-lock-mode': (_container, context) => context.state.setLockManageMode(!context.state.lockManageMode),
    'toggle-delete-mode': (_container, context) => context.state.setDeleteManageMode(!context.state.deleteManageMode),
    'toggle-sort': (_container, context) => {
        const descending = !context.state.listSortDescending;
        context.state.set('listSortDescending', descending);
        setTableSortDescending(context.sheetKey, descending);
    },
    'toggle-review-updates-only': (_container, context) => {
        const next = !context.state.onlyShowReviewUpdates;
        setSharedOnlyShowReviewUpdates(next);
        context.state.set('onlyShowReviewUpdates', next);
    },
    'clear-search': (container, context) => {
        const input = container.querySelector('#phone-generic-list-search');
        if (input instanceof HTMLInputElement) input.value = '';
        context.state.set('listSearchQuery', '');
        restoreSearchSelection(container, 0, 0);
    },
    'toggle-row-lock': (container, _context, actionEl) => handleToggleRowLock(container, actionEl),
    'toggle-delete-selection': (container, _context, actionEl) => handleToggleDeleteSelection(container, actionEl),
    'select-all-delete-rows': container => handleSelectAllDeleteRows(container),
    'clear-delete-selection': (_container, context) => { if (!context.state.deletingSelection) context.state.clearDeleteSelection(); },
    'delete-selected-rows': container => confirmDeleteSelectedRows(container),
    'open-row': (container, _context, actionEl) => openRowDetail(container, Number(actionEl.dataset.rowIndex)),
};

export function bindGenericListPageController(options = {}) {
    const { container, state, runtime, ...rest } = options;
    if (!(container instanceof HTMLElement) || !state) return;

    const context = setGenericListControllerContext(container, { state, runtime, ...rest });
    if (!context || context.delegatedBound) return;

    const addListener = typeof runtime?.addEventListener === 'function'
        ? (...args) => runtime.addEventListener(...args)
        : (target, type, handler, opts) => {
            target.addEventListener(type, handler, opts);
            return () => target.removeEventListener(type, handler, opts);
        };

    const cleanups = ['compositionstart', 'compositionend', 'input'].map(type => addListener(container, type, handleListSearch));
    cleanups.push(addListener(container, 'click', async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const actionEl = target?.closest('[data-action]');
        if (!(actionEl instanceof HTMLElement) || !container.contains(actionEl)) return;
        const action = String(actionEl.dataset.action || '').trim();
        if (action === 'toggle-row-lock' || action === 'toggle-delete-selection') {
            event.preventDefault();
            event.stopPropagation();
        }
        const ctx = getGenericListControllerContext(container);
        if (ctx?.state) await ACTION_HANDLERS[action]?.(container, ctx, actionEl);
    }));

    context.delegatedBound = true;
    container.dataset[GENERIC_LIST_DELEGATED_BOUND_ATTR] = '1';
    runtime?.registerCleanup?.(() => {
        cleanups.splice(0).forEach((cleanup) => { try { cleanup?.(); } catch {} });
        const current = getGenericListControllerContext(container);
        if (current) current.delegatedBound = false;
        delete container.dataset[GENERIC_LIST_DELEGATED_BOUND_ATTR];
    });
}
