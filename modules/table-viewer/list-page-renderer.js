import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { createGenericTemplateStylePayload } from './generic-style-payload.js';
import {
    isBuiltinGenericList, buildGenericListPageHtml, buildGenericListNavHtml,
    buildGenericListToolbarHtml, buildGenericListToolbarActionsHtml,
    buildGenericListToolbarInfoHtml, buildGenericListContentHtml,
    buildGenericListRowHtml, buildGenericListBottomBarHtml,
} from './list-page-template.js';
import { bindGenericListPageController } from './list-page-controller.js';
import { showGenericAddRowModal } from './add-row-modal.js';
import { showInlineToast, bindWheelBridge } from './shared-ui.js';
import { normalizeCellDisplayValue, createListRowReader } from './row-view-model.js';
import { getReviewRowIdColumn } from '../utils/table-column-metadata.js';
import { getUpdatedRowsForSheet } from '../table-update-review/store.js';
import { buildTableNavigationControlState } from '../table-navigation/controls.js';

const logger = Logger.withScope({ scope: 'table-viewer/list-page-renderer', feature: 'table-viewer' });

function visitVisibleRows(options, searchQueryOverride, visit, { selectableOnly = false, candidates } = {}) {
    const { state, rows = [], headers = [], rawHeaders = [], sheetKey = '', readRow } = options;
    const searchQuery = normalizeCellDisplayValue((searchQueryOverride === undefined ? state.listSearchQuery : searchQueryOverride) || '');
    const searchQueryLower = searchQuery.toLowerCase();
    const lockRows = new Set((state.lockState?.rows || []).filter(Number.isInteger));
    const onlyShowReviewUpdates = !!state.onlyShowReviewUpdates;
    const review = !selectableOnly || onlyShowReviewUpdates ? getUpdatedRowsForSheet(sheetKey, { includeChanges: false }) : null;
    const idColumn = review && (review.rowIds.size || review.rowIndexes.size) ? getReviewRowIdColumn(headers, rawHeaders) : null;

    let reviewUpdatedRowCount = 0;
    const inspect = (row, rowIndex) => {
        const rowLocked = lockRows.has(rowIndex);
        if (selectableOnly && rowLocked) return;
        const reviewRowId = idColumn?.readId(row);
        const reviewUpdated = reviewRowId ? review.rowIds.has(reviewRowId) : review?.rowIndexes.has(rowIndex);
        if (reviewUpdated) reviewUpdatedRowCount += 1;
        if (onlyShowReviewUpdates && !reviewUpdated) return;
        // 勾选只需确认可见性。没有搜索词时无须生成标题、摘要或行签名。
        const vm = !selectableOnly || searchQueryLower ? readRow(row, rowIndex, rowLocked) : null;
        if (searchQueryLower && !vm.searchText.includes(searchQueryLower)) return;
        visit(rowIndex, vm);
    };
    if (candidates) {
        for (const index of candidates) {
            if (Number.isInteger(index) && index >= 0 && index < rows.length && index in rows) inspect(rows[index], index);
        }
    } else rows.forEach(inspect);
    return { searchQuery, onlyShowReviewUpdates, reviewUpdatedRowCount };
}

function buildGenericListPageViewModel(options, searchQueryOverride) {
    const { state, rows = [], genericStylePayload, sheetKey = '', navigationSheetKey = sheetKey, rawData, navigationContext } = options;
    const totalRowCount = rows.length;
    const selectedDeleteRows = state.deleteManageMode ? new Set(state.selectedDeleteRowIndexes) : null;
    const deletingRowIndex = state.deletingRowIndex;
    const deletingAny = deletingRowIndex >= 0 || !!state.deletingSelection;
    const navigationBlocked = !!state.lockManageMode || !!state.deleteManageMode || deletingAny;
    const navigationControlState = buildTableNavigationControlState(rawData, navigationSheetKey, {
        blocked: navigationBlocked, navigationContext,
    });
    const compactList = isBuiltinGenericList(genericStylePayload);
    const emptyBuiltinTable = compactList && totalRowCount === 0;
    const { toolbar = {}, listItem = {}, bottomBar = {} } = genericStylePayload.structureOptions || {};
    const showSearch = !emptyBuiltinTable && toolbar.showSearch !== false;
    const showResultCount = toolbar.showResultCount !== false;
    const showListIndex = listItem.showIndex !== false;
    const showListStatus = listItem.showStatus !== false;
    const showListTime = listItem.showTime !== false;
    const showListArrow = listItem.showArrow !== false;
    const rowDisplayVersion = [
        showListIndex && 'index', showListStatus && 'status', showListTime && 'time', showListArrow && 'arrow',
        state.lockManageMode && 'lock', state.deleteManageMode && 'delete', state.deleteManageMode && deletingAny && 'busy',
    ].filter(Boolean).join(' ');
    const filteredRows = [];
    const selectableDeleteRowIndexes = [];
    let selectedDeleteCount = 0;
    const append = (rowIndex, vm) => {
        const deleteSelected = !vm.rowLocked && selectedDeleteRows?.has(rowIndex) === true;
        // 同一行的显示内容只编码一次，勾选和管理状态单独比较。
        vm.contentVersion ??= JSON.stringify([
            rowIndex, vm.title, vm.previewText, compactList ? null : vm.nonEmptyCount,
            showListStatus ? vm.statusText : '', showListStatus ? vm.statusTone : '', showListTime ? vm.timeText : '',
            vm.rowLocked,
        ]);
        const pending = state.deleteManageMode && rowIndex === deletingRowIndex;
        filteredRows.push({
            ...vm, deleteSelected, rowKey: `row:${rowIndex}`,
            rowVersion: `${rowDisplayVersion}:${deleteSelected ? 1 : 0}${pending ? 1 : 0}:${vm.contentVersion}`,
        });
        if (selectedDeleteRows && !vm.rowLocked) selectableDeleteRowIndexes.push(rowIndex);
        if (deleteSelected) selectedDeleteCount += 1;
    };
    const { searchQuery, onlyShowReviewUpdates, reviewUpdatedRowCount } = visitVisibleRows(options, searchQueryOverride, append);
    if (state.listSortDescending) {
        filteredRows.reverse();
        selectableDeleteRowIndexes.reverse();
    }
    const selectableDeleteCount = selectableDeleteRowIndexes.length;
    let emptyStateTitle = t("没有匹配到相关条目");
    let emptyStateDesc = t`试试缩短关键词，或清空当前搜索“${searchQuery}”。`;
    if (totalRowCount === 0) {
        emptyStateTitle = emptyBuiltinTable ? t("暂无记录") : t("还没有任何条目");
        emptyStateDesc = emptyBuiltinTable ? '' : t("你可以先创建第一条记录，后续会在这里以结构化列表形式展示。");
    } else if (onlyShowReviewUpdates && reviewUpdatedRowCount === 0) {
        emptyStateTitle = t("本楼没有可审核更新");
        emptyStateDesc = t("审核结果中没有命中这张表的新增或修改行。");
    } else if (onlyShowReviewUpdates && searchQuery) {
        emptyStateTitle = t("本楼更新中没有匹配项");
        emptyStateDesc = t`当前只显示本楼更新，且没有更新行匹配“${searchQuery}”。`;
    }

    return {
        genericStylePayload, emptyBuiltinTable, searchQuery, totalRowCount, visibleCount: filteredRows.length,
        filteredRows, showSearch, showResultCount, showListIndex, showListStatus, showListTime, showListArrow,
        showAddAction: bottomBar.showAdd !== false,
        showLockAction: !emptyBuiltinTable && bottomBar.showLock !== false,
        showDeleteAction: !emptyBuiltinTable && bottomBar.showDelete !== false,
        onlyShowReviewUpdates, reviewUpdatedRowCount, deletingAny, deletingRowIndex,
        deletingSelection: !!state.deletingSelection, selectedDeleteCount, selectableDeleteCount,
        selectableDeleteRowIndexes,
        allVisibleDeleteRowsSelected: selectableDeleteCount > 0 && selectedDeleteCount === selectableDeleteCount,
        emptyStateTitle, emptyStateDesc, lockManageMode: state.lockManageMode, deleteManageMode: state.deleteManageMode,
        sortDescending: !!state.listSortDescending, navigationSheetKey, navigationBlocked, navigationControlState,
    };
}

export function createGenericListProjection(options) {
    const genericStylePayload = createGenericTemplateStylePayload(options.genericMatch, 'list');
    const inputs = { ...options, genericStylePayload, readRow: createListRowReader(options, genericStylePayload.fieldBindings) };
    const { state } = options;
    const needsRowOrder = () => state.listSearchQuery || state.onlyShowReviewUpdates || state.listSortDescending;
    let rowOrder;

    const read = (searchQueryOverride) => {
        const model = buildGenericListPageViewModel(inputs, searchQueryOverride);
        if (searchQueryOverride === undefined) {
            rowOrder = needsRowOrder() ? model.filteredRows.map(row => row.rowIndex) : null;
        }
        return model;
    };
    return {
        read,
        getVisibleDeleteRowIndexes(query, candidates) {
            const indexes = [];
            if (state.deleteManageMode) {
                visitVisibleRows(inputs, query, index => indexes.push(index), { selectableOnly: true, candidates });
            }
            return indexes;
        },
        getRowOrder() {
            if (rowOrder === undefined && needsRowOrder()) read();
            return rowOrder ?? null;
        },
        invalidate() { rowOrder = undefined; },
    };
}

function buildGenericListRegionHtml(tableName, viewModel) {
    const cache = {};
    const memo = (key, build) => (cache[key] ??= build());
    return {
        toolbarSearchState: {
            showSearch: viewModel.showSearch,
            searchQuery: viewModel.searchQuery,
            totalRowCount: viewModel.totalRowCount,
        },
        viewModel,
        getFullPageHtml: () => memo('full', () => buildGenericListPageHtml({ tableName, ...viewModel })),
        getNavHtml: () => memo('nav', () => buildGenericListNavHtml({ tableName, ...viewModel })),
        getToolbarHtml: () => memo('toolbar', () => buildGenericListToolbarHtml(viewModel)),
        getToolbarActionsHtml: () => memo('actions', () => buildGenericListToolbarActionsHtml(viewModel)),
        getToolbarInfoHtml: () => memo('info', () => buildGenericListToolbarInfoHtml(viewModel)),
        getContentHtml: () => memo('content', () => buildGenericListContentHtml(viewModel)),
        getBottomBarHtml: () => memo('bottomBar', () => buildGenericListBottomBarHtml(viewModel)),
    };
}

function createElementFromHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html || '').trim();
    const el = template.content.firstElementChild;
    return el instanceof HTMLElement ? el : null;
}

function patchGenericListRowNodes(list, viewModel) {
    if (!(list instanceof HTMLElement)) return false;
    const existingByKey = new Map();
    for (const node of Array.from(list.children)) {
        if (node instanceof HTMLElement && node.dataset.rowKey?.trim()) {
            existingByKey.set(node.dataset.rowKey.trim(), node);
        }
    }

    const nextKeys = new Set();
    const nextNodes = [];
    for (const rowVm of viewModel.filteredRows || []) {
        const rowKey = String(rowVm.rowKey || `row:${rowVm.rowIndex}`);
        nextKeys.add(rowKey);
        let rowNode = existingByKey.get(rowKey) || null;
        if (!(rowNode instanceof HTMLElement) || rowNode.dataset.rowVersion !== rowVm.rowVersion) {
            const replacement = createElementFromHtml(buildGenericListRowHtml(rowVm, viewModel));
            if (!replacement) return false;
            if (rowNode instanceof HTMLElement && rowNode.parentNode === list) rowNode.replaceWith(replacement);
            rowNode = replacement;
            existingByKey.set(rowKey, rowNode);
        }
        nextNodes.push(rowNode);
    }

    for (const [key, node] of existingByKey) {
        if (!nextKeys.has(key) && node.parentNode === list) node.remove();
    }
    nextNodes.forEach((node, targetIndex) => {
        if (!(node instanceof HTMLElement) || list.children[targetIndex] === node) return;
        const referenceNode = list.children[targetIndex] || null;
        list.insertBefore(node, referenceNode);
    });
    return true;
}

function patchGenericListContentRegion(contentRegion, viewModel, getFallbackHtml) {
    if (!(contentRegion instanceof HTMLElement)) return false;
    if (!viewModel || Number(viewModel.visibleCount || 0) <= 0) {
        contentRegion.innerHTML = getFallbackHtml();
        return true;
    }
    const listPanel = contentRegion.querySelector('.phone-generic-list-panel');
    const list = contentRegion.querySelector('.phone-generic-slot-list');
    if (!(listPanel instanceof HTMLElement) || !(list instanceof HTMLElement)) {
        contentRegion.innerHTML = getFallbackHtml();
        return true;
    }
    return patchGenericListRowNodes(list, viewModel);
}

function resolveGenericListRegionPatchPlan(changedKeys, deleteManageMode) {
    if (!Array.isArray(changedKeys) || changedKeys.length === 0) {
        return { preserveToolbarSearch: true, updateNav: true, updateToolbarActions: true, updateToolbarInfo: true, updateContent: true, updateBottomBar: true };
    }
    const changedKeySet = new Set(changedKeys);
    const hasAny = (...keys) => keys.some(k => changedKeySet.has(k));
    const deleteSelectionChanged = hasAny('selectedDeleteRowIndexes', 'deletingSelection');
    return {
        preserveToolbarSearch: true,
        updateNav: hasAny('deleteManageMode', 'lockManageMode', 'deletingRowIndex', 'listSortDescending', 'onlyShowReviewUpdates', 'lockState')
            || (deleteManageMode && changedKeySet.has('listSearchQuery')) || deleteSelectionChanged,
        updateToolbarActions: changedKeySet.has('onlyShowReviewUpdates') || changedKeySet.has('listSortDescending'),
        updateToolbarInfo: hasAny('listSearchQuery', 'onlyShowReviewUpdates', 'lockManageMode', 'deleteManageMode') || deleteSelectionChanged,
        updateContent: hasAny('listSearchQuery', 'listSortDescending', 'onlyShowReviewUpdates', 'lockManageMode', 'deleteManageMode', 'lockState')
            || changedKeySet.has('deletingRowIndex') || deleteSelectionChanged,
        updateBottomBar: hasAny('lockManageMode', 'deleteManageMode'),
    };
}

function patchGenericListRegions(container, regionHtml, {
    preserveToolbarSearch = false, updateNav = true, updateToolbarActions = true,
    updateToolbarInfo = true, updateContent = true, updateBottomBar = true,
} = {}) {
    const root = container.querySelector('.phone-generic-root');
    const navRegion = container.querySelector('[data-generic-list-region="nav"]');
    const toolbarRegion = container.querySelector('[data-generic-list-region="toolbar"]');
    const toolbarActionsRegion = container.querySelector('[data-generic-toolbar-region="actions"]');
    const toolbarInfoRegion = container.querySelector('[data-generic-toolbar-region="info"]');
    const contentRegion = container.querySelector('[data-generic-list-region="content"]');
    const bottomBarRegion = container.querySelector('[data-generic-list-region="bottom-bar"]');
    if (![root, navRegion, toolbarRegion, contentRegion, bottomBarRegion].every(n => n instanceof HTMLElement)) return false;

    root.classList.toggle('is-generic-delete-mode', !!regionHtml.viewModel?.deleteManageMode);
    if (updateNav) navRegion.outerHTML = regionHtml.getNavHtml();

    if (preserveToolbarSearch) {
        const searchState = regionHtml.toolbarSearchState || {};
        const existingSearchInput = /** @type {HTMLInputElement | null} */ (toolbarRegion.querySelector('#phone-generic-list-search'));
        if (searchState.showSearch === false || !(existingSearchInput instanceof HTMLInputElement)) {
            toolbarRegion.innerHTML = regionHtml.getToolbarHtml();
        } else {
            if (!(toolbarActionsRegion instanceof HTMLElement) || !(toolbarInfoRegion instanceof HTMLElement)) return false;
            const nextSearchValue = String(searchState.searchQuery || '');
            const nextSearchDisabled = Number(searchState.totalRowCount || 0) === 0;
            if (existingSearchInput.value !== nextSearchValue) {
                existingSearchInput.value = nextSearchValue;
            }
            if (existingSearchInput.disabled !== nextSearchDisabled) {
                existingSearchInput.disabled = nextSearchDisabled;
            }
            if (updateToolbarActions) toolbarActionsRegion.innerHTML = regionHtml.getToolbarActionsHtml();
            if (updateToolbarInfo) toolbarInfoRegion.innerHTML = regionHtml.getToolbarInfoHtml();
        }
    } else {
        toolbarRegion.innerHTML = regionHtml.getToolbarHtml();
    }

    if (updateContent) {
        try {
            if (!patchGenericListContentRegion(contentRegion, regionHtml.viewModel, () => regionHtml.getContentHtml())) {
                contentRegion.innerHTML = regionHtml.getContentHtml();
            }
        } catch (error) {
            logger.warn('列表内容局部刷新失败，已回退到全量内容刷新', error);
            contentRegion.innerHTML = regionHtml.getContentHtml();
        }
    }
    if (updateBottomBar) bottomBarRegion.innerHTML = regionHtml.getBottomBarHtml();
    return true;
}

export function renderGenericListPage(options = {}) {
    const {
        container, state, sheetKey, navigationSheetKey = sheetKey, tableName = '', headers = [], rawHeaders = [],
        rows = [], listProjection = createGenericListProjection(options), ddlFieldMetadata,
        addRowModalId = 'phone-add-row-modal', render, renderKeepScroll, refreshListAfterDataMutation,
        captureListScroll, navigateBack, deleteRowsFromList, toggleTableRowLock, getTableLockState,
        isTableRowLocked, insertTableRow, getTableData, buildMutationDiagnostics, setListRefreshHandler,
        setSuppressExternalTableUpdate, viewerRuntime,
    } = options;

    if (!(container instanceof HTMLElement) || !state || typeof getTableLockState !== 'function') return;
    state.syncLockState(getTableLockState(sheetKey));

    const openAddRowModal = () => {
        showGenericAddRowModal({
            addRowModalId, headers, rawHeaders, tableName, sheetKey, rows, ddlFieldMetadata, state, container,
            insertTableRow, getTableData, buildMutationDiagnostics, showInlineToast, renderKeepScroll,
            refreshListAfterDataMutation,
            viewerRuntime,
        });
    };

    const renderListRegions = (patchPlan) => {
        const nextRegionHtml = buildGenericListRegionHtml(tableName, listProjection.read());
        if (!patchGenericListRegions(container, nextRegionHtml, patchPlan)) {
            container.innerHTML = nextRegionHtml.getFullPageHtml();
            bindWheelBridge(container);
        }
    };

    const refreshListRegions = (changedKeys = []) => {
        if (!changedKeys.includes('lockState')) state.syncLockState(getTableLockState(sheetKey));
        renderListRegions(resolveGenericListRegionPatchPlan(changedKeys, state.deleteManageMode));
    };

    setListRefreshHandler?.(refreshListRegions);
    renderListRegions({ preserveToolbarSearch: false });

    bindGenericListPageController({
        container, state, sheetKey, navigationSheetKey, navigateBack, captureListScroll, render, renderKeepScroll,
        refreshListRegions, refreshListAfterDataMutation, showAddRowModal: openAddRowModal, deleteRowsFromList,
        getVisibleDeleteRowIndexes: listProjection.getVisibleDeleteRowIndexes,
        toggleTableRowLock, getTableLockState, isTableRowLocked, showInlineToast, setSuppressExternalTableUpdate,
        runtime: viewerRuntime,
    });
}
