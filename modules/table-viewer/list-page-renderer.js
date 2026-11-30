import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { createGenericTemplateStylePayload } from './generic-style-payload.js';
import {
    buildGenericListPageHtml,
    buildGenericListNavHtml,
    buildGenericListToolbarHtml,
    buildGenericListToolbarActionsHtml,
    buildGenericListToolbarInfoHtml,
    buildGenericListContentHtml,
    buildGenericListRowHtml,
    buildGenericListBottomBarHtml,
} from './list-page-template.js';
import { bindGenericListPageController } from './list-page-controller.js';
import { showGenericAddRowModal } from './add-row-modal.js';
import { showInlineToast, bindWheelBridge } from './shared-ui.js';
import {
    normalizeCellDisplayValue,
    buildGenericRowViewModel,
} from './row-view-model.js';
import { getUpdatedRowsForSheet } from '../table-update-review/store.js';
import { buildTableNavigationControlState } from '../table-navigation/controls.js';

const logger = Logger.withScope({ scope: 'table-viewer/list-page-renderer', feature: 'table-viewer' });

const GENERIC_LIST_ROOT_SELECTOR = '.phone-generic-root';
const GENERIC_NAV_REGION_SELECTOR = '[data-generic-list-region="nav"]';
const GENERIC_TOOLBAR_REGION_SELECTOR = '[data-generic-list-region="toolbar"]';
const GENERIC_TOOLBAR_ACTIONS_REGION_SELECTOR = '[data-generic-toolbar-region="actions"]';
const GENERIC_TOOLBAR_INFO_REGION_SELECTOR = '[data-generic-toolbar-region="info"]';
const GENERIC_CONTENT_REGION_SELECTOR = '[data-generic-list-region="content"]';
const GENERIC_BOTTOM_BAR_REGION_SELECTOR = '[data-generic-list-region="bottom-bar"]';
const REVIEW_ROW_ID_HEADERS = new Set(['row_id', 'ROW_ID', '行号']);

function resolveReviewRowIdColumnIndex(headers = [], rawHeaders = []) {
    for (let index = 0; index < Math.max(headers.length, rawHeaders.length); index++) {
        const candidates = [rawHeaders[index], headers[index]];
        const hasRowIdHeader = candidates.some((candidate) => {
            const text = String(candidate || '').trim();
            return REVIEW_ROW_ID_HEADERS.has(text) || text.toLowerCase() === 'row_id';
        });
        if (!hasRowIdHeader) continue;
        return index;
    }

    return -1;
}

function buildRowProjection(options = {}) {
    const {
        row,
        rowIndex,
        headers,
        rawHeaders,
        rowLocked,
        fieldBindings,
        rowProjectionCache,
    } = options;
    const rowDataSignature = Array.isArray(row)
        ? row.map((value) => normalizeCellDisplayValue(value)).join('\u001f')
        : normalizeCellDisplayValue(row);
    const cacheVersion = `${rowIndex}\u001d${rowDataSignature}`;
    const cacheKey = rowLocked ? 'locked' : 'unlocked';
    let cacheEntry = Array.isArray(row) && rowProjectionCache instanceof WeakMap
        ? rowProjectionCache.get(row)
        : null;

    if (!cacheEntry || cacheEntry.version !== cacheVersion) {
        cacheEntry = {
            version: cacheVersion,
            locked: null,
            unlocked: null,
        };
        if (Array.isArray(row) && rowProjectionCache instanceof WeakMap) {
            rowProjectionCache.set(row, cacheEntry);
        }
    }

    if (!cacheEntry[cacheKey]) {
        cacheEntry[cacheKey] = buildGenericRowViewModel(
            row,
            rowIndex,
            headers,
            rawHeaders,
            rowLocked,
            fieldBindings,
        );
    }

    return cacheEntry[cacheKey];
}

function buildGenericListPageViewModel(options = {}) {
    const {
        state,
        rows = [],
        headers = [],
        rawHeaders = [],
        genericStylePayload,
        sheetKey = '',
        navigationSheetKey = sheetKey,
        rawData,
        navigationContext,
        rowProjectionCache,
        searchQueryOverride,
    } = options;

    const totalRowCount = rows.length;
    const searchQuerySource = typeof searchQueryOverride === 'undefined'
        ? state.listSearchQuery
        : searchQueryOverride;
    const searchQuery = normalizeCellDisplayValue(searchQuerySource || '');
    const searchQueryLower = searchQuery.toLowerCase();
    const lockRows = new Set((state.lockState?.rows || []).filter(Number.isInteger));
    const selectedDeleteRows = state.deleteManageMode
        ? new Set(state.selectedDeleteRowIndexes)
        : null;
    const deletingRowIndex = state.deletingRowIndex;
    const deletingAny = deletingRowIndex >= 0 || !!state.deletingSelection;
    const navigationBlocked = !!state.lockManageMode
        || !!state.deleteManageMode
        || deletingAny;
    const navigationControlState = buildTableNavigationControlState(
        rawData,
        navigationSheetKey,
        {
            blocked: navigationBlocked,
            navigationContext,
        },
    );
    const toolbarOptions = genericStylePayload.structureOptions?.toolbar || {};
    const listItemOptions = genericStylePayload.structureOptions?.listItem || {};
    const bottomBarOptions = genericStylePayload.structureOptions?.bottomBar || {};
    const showSearch = toolbarOptions.showSearch !== false;
    const showResultCount = toolbarOptions.showResultCount !== false;
    const showListIndex = listItemOptions.showIndex !== false;
    const showListStatus = listItemOptions.showStatus !== false;
    const showListTime = listItemOptions.showTime !== false;
    const showListArrow = listItemOptions.showArrow !== false;
    // 首屏、内容回退和局部刷新共用最终行版本；整页相同的显示状态只拼一次。
    const rowDisplayVersion = [
        showListIndex && 'index',
        showListStatus && 'status',
        showListTime && 'time',
        showListArrow && 'arrow',
        state.lockManageMode && 'lock',
        state.deleteManageMode && 'delete',
        state.deleteManageMode && deletingAny && 'busy',
    ].filter(Boolean).join(' ');
    const showAddAction = bottomBarOptions.showAdd !== false;
    const showLockAction = bottomBarOptions.showLock !== false;
    const showDeleteAction = bottomBarOptions.showDelete !== false;
    const onlyShowReviewUpdates = !!state.onlyShowReviewUpdates;
    const reviewRows = getUpdatedRowsForSheet(sheetKey, { includeChanges: false });
    const reviewRowIndexes = reviewRows.rowIndexes instanceof Set ? reviewRows.rowIndexes : new Set();
    const reviewRowIds = reviewRows.rowIds instanceof Set ? reviewRows.rowIds : new Set();
    const reviewRowIdColumnIndex = resolveReviewRowIdColumnIndex(headers, rawHeaders);

    let reviewUpdatedRowCount = 0;
    const rowViewModels = rows.map((row, rowIndex) => {
        const reviewRowId = Array.isArray(row) && reviewRowIdColumnIndex >= 0 && reviewRowIdColumnIndex < row.length
            ? normalizeCellDisplayValue(row[reviewRowIdColumnIndex])
            : '';
        const normalizedReviewRowId = String(reviewRowId || '').trim();
        const reviewUpdated = normalizedReviewRowId
            ? reviewRowIds.has(normalizedReviewRowId)
            : reviewRowIndexes.has(Number(rowIndex));
        if (reviewUpdated) reviewUpdatedRowCount++;
        if (onlyShowReviewUpdates && !reviewUpdated && Array.isArray(row)) return null;
        const rowViewModel = buildRowProjection({
            row,
            rowIndex,
            headers,
            rawHeaders,
            rowLocked: lockRows.has(rowIndex),
            fieldBindings: genericStylePayload.fieldBindings,
            rowProjectionCache,
        });
        if (searchQueryLower && !rowViewModel.searchText.includes(searchQueryLower)) return null;

        const deleteSelected = !rowViewModel.rowLocked && selectedDeleteRows?.has(rowIndex) === true;
        return {
            ...rowViewModel,
            reviewRowId,
            reviewUpdated,
            deleteSelected,
            rowKey: `row:${rowIndex}`,
            // 整行内容只用于刷新投影缓存；按钮按实际展示字段和交互状态复用。
            rowVersion: JSON.stringify([
                rowDisplayVersion,
                rowIndex,
                rowViewModel.title,
                rowViewModel.previewText,
                rowViewModel.nonEmptyCount,
                showListStatus ? rowViewModel.statusText : '',
                showListStatus ? rowViewModel.statusTone : '',
                showListTime ? rowViewModel.timeText : '',
                rowViewModel.rowLocked,
                deleteSelected,
                !!state.deleteManageMode && rowIndex === deletingRowIndex,
            ]),
        };
    });
    const reviewFilteredRows = onlyShowReviewUpdates
        ? rowViewModels.filter((viewModel) => viewModel?.reviewUpdated)
        : rowViewModels;
    // 审核过滤已去掉空项；仅搜索时才需要单独收拢命中行。
    const filteredRows = searchQueryLower && !onlyShowReviewUpdates
        ? rowViewModels.filter(Boolean)
        : reviewFilteredRows;
    const orderedFilteredRows = state.listSortDescending
        ? [...filteredRows].reverse()
        : filteredRows;

    const visibleCount = filteredRows.length;
    const selectableDeleteRowIndexes = [];
    let selectedDeleteCount = 0;
    if (state.deleteManageMode) {
        for (const row of orderedFilteredRows) {
            if (row.rowLocked) continue;
            selectableDeleteRowIndexes.push(row.rowIndex);
            if (row.deleteSelected) selectedDeleteCount++;
        }
    }
    const selectableDeleteCount = selectableDeleteRowIndexes.length;
    const allVisibleDeleteRowsSelected = selectableDeleteCount > 0 && selectedDeleteCount === selectableDeleteCount;
    let emptyStateTitle = t("没有匹配到相关条目");
    let emptyStateDesc = t`试试缩短关键词，或清空当前搜索“${searchQuery}”。`;
    if (totalRowCount === 0) {
        emptyStateTitle = t("还没有任何条目");
        emptyStateDesc = t("你可以先创建第一条记录，后续会在这里以结构化列表形式展示。");
    } else if (onlyShowReviewUpdates && reviewUpdatedRowCount === 0) {
        emptyStateTitle = t("本楼没有可审核更新");
        emptyStateDesc = t("审核结果中没有命中这张表的新增或修改行。");
    } else if (onlyShowReviewUpdates && searchQuery) {
        emptyStateTitle = t("本楼更新中没有匹配项");
        emptyStateDesc = t`当前只显示本楼更新，且没有更新行匹配“${searchQuery}”。`;
    }

    return {
        genericStylePayload,
        searchQuery,
        totalRowCount,
        visibleCount,
        filteredRows: orderedFilteredRows,
        showSearch,
        showResultCount,
        showListIndex,
        showListStatus,
        showListTime,
        showListArrow,
        showAddAction,
        showLockAction,
        showDeleteAction,
        onlyShowReviewUpdates,
        reviewUpdatedRowCount,
        deletingAny,
        deletingRowIndex,
        deletingSelection: !!state.deletingSelection,
        selectedDeleteCount,
        selectableDeleteCount,
        selectableDeleteRowIndexes,
        allVisibleDeleteRowsSelected,
        emptyStateTitle,
        emptyStateDesc,
        lockManageMode: state.lockManageMode,
        deleteManageMode: state.deleteManageMode,
        sortDescending: !!state.listSortDescending,
        navigationSheetKey,
        navigationBlocked,
        navigationControlState,
    };
}

// 详情沿用最后一次实际展示的顺序；删除校验的临时查询不更新它。
export function createGenericListProjection(options) {
    const inputs = { ...options, genericStylePayload: createGenericTemplateStylePayload(options.genericMatch, 'list') };
    const { state } = options;
    const needsRowOrder = () => state.listSearchQuery || state.onlyShowReviewUpdates || state.listSortDescending;
    let rowOrder; // undefined：尚未投影；null：列表实际展示的是原表顺序。

    const read = (searchQueryOverride) => {
        const model = buildGenericListPageViewModel({ ...inputs, searchQueryOverride });
        if (searchQueryOverride === undefined) {
            rowOrder = needsRowOrder() ? model.filteredRows.map(row => row.rowIndex) : null;
        }
        return model;
    };
    return {
        read,
        getRowOrder() {
            if (rowOrder === undefined && needsRowOrder()) read();
            return rowOrder ?? null;
        },
        invalidate() { rowOrder = undefined; },
    };
}

function buildGenericListRegionHtml(tableName, viewModel) {
    let fullPageHtml;
    let navHtml;
    let toolbarHtml;
    let toolbarActionsHtml;
    let toolbarInfoHtml;
    let contentHtml;
    let bottomBarHtml;
    return {
        toolbarSearchState: {
            showSearch: viewModel.showSearch,
            searchQuery: viewModel.searchQuery,
            totalRowCount: viewModel.totalRowCount,
        },
        viewModel,
        getFullPageHtml() {
            fullPageHtml ??= buildGenericListPageHtml({
                tableName,
                ...viewModel,
            });
            return fullPageHtml;
        },
        getNavHtml() {
            navHtml ??= buildGenericListNavHtml({
                tableName,
                ...viewModel,
            });
            return navHtml;
        },
        getToolbarHtml() {
            toolbarHtml ??= buildGenericListToolbarHtml(viewModel);
            return toolbarHtml;
        },
        getToolbarActionsHtml() {
            toolbarActionsHtml ??= buildGenericListToolbarActionsHtml(viewModel);
            return toolbarActionsHtml;
        },
        getToolbarInfoHtml() {
            toolbarInfoHtml ??= buildGenericListToolbarInfoHtml(viewModel);
            return toolbarInfoHtml;
        },
        getContentHtml() {
            contentHtml ??= buildGenericListContentHtml(viewModel);
            return contentHtml;
        },
        getBottomBarHtml() {
            bottomBarHtml ??= buildGenericListBottomBarHtml(viewModel);
            return bottomBarHtml;
        },
    };
}

function createElementFromHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html || '').trim();
    const element = template.content.firstElementChild;
    return element instanceof HTMLElement ? element : null;
}

function patchGenericListRowNodes(list, viewModel) {
    if (!(list instanceof HTMLElement)) return false;

    const existingByKey = new Map();
    Array.from(list.children).forEach((node) => {
        if (!(node instanceof HTMLElement)) return;
        const key = String(node.dataset.rowKey || '').trim();
        if (key) existingByKey.set(key, node);
    });

    const nextKeys = new Set();
    const nextNodes = [];

    for (const rowViewModel of viewModel.filteredRows || []) {
        const rowKey = String(rowViewModel.rowKey || `row:${rowViewModel.rowIndex}`);
        nextKeys.add(rowKey);

        let rowNode = existingByKey.get(rowKey) || null;
        const shouldCreateReplacement = !(rowNode instanceof HTMLElement) || rowNode.dataset.rowVersion !== rowViewModel.rowVersion;

        if (shouldCreateReplacement) {
            const replacement = createElementFromHtml(buildGenericListRowHtml(rowViewModel, viewModel));
            if (!replacement) return false;

            if (rowNode instanceof HTMLElement && rowNode.parentNode === list) {
                rowNode.replaceWith(replacement);
            }
            rowNode = replacement;
            existingByKey.set(rowKey, rowNode);
        }

        nextNodes.push(rowNode);
    }

    for (const [key, node] of existingByKey.entries()) {
        if (!nextKeys.has(key) && node.parentNode === list) {
            node.remove();
        }
    }

    nextNodes.forEach((node, targetIndex) => {
        if (!(node instanceof HTMLElement)) return;
        if (list.children[targetIndex] === node) return;

        const referenceNode = list.children[targetIndex] || null;
        list.insertBefore(node, referenceNode);
    });

    return true;
}

function patchGenericListContentRegion(contentRegion, viewModel, getFallbackHtml) {
    if (!(contentRegion instanceof HTMLElement)) return false;
    const renderFallback = () => {
        contentRegion.innerHTML = getFallbackHtml();
    };
    if (!viewModel || Number(viewModel.visibleCount || 0) <= 0) {
        renderFallback();
        return true;
    }

    const listPanel = contentRegion.querySelector('.phone-generic-list-panel');
    const list = contentRegion.querySelector('.phone-generic-slot-list');
    if (!(listPanel instanceof HTMLElement) || !(list instanceof HTMLElement)) {
        renderFallback();
        return true;
    }

    return patchGenericListRowNodes(list, viewModel);
}

function resolveGenericListRegionPatchPlan(changedKeys = []) {
    if (!Array.isArray(changedKeys) || changedKeys.length === 0) {
        return {
            preserveToolbarSearch: true,
            updateNav: true,
            updateToolbarActions: true,
            updateToolbarInfo: true,
            updateContent: true,
            updateBottomBar: true,
        };
    }

    const changedKeySet = new Set(changedKeys);
    const deleteSelectionChanged = changedKeySet.has('selectedDeleteRowIndexes') || changedKeySet.has('deletingSelection');
    return {
        preserveToolbarSearch: true,
        updateNav: changedKeySet.has('deleteManageMode')
            || changedKeySet.has('lockManageMode')
            || changedKeySet.has('deletingRowIndex')
            || changedKeySet.has('listSearchQuery')
            || changedKeySet.has('listSortDescending')
            || changedKeySet.has('onlyShowReviewUpdates')
            || changedKeySet.has('lockState')
            || deleteSelectionChanged,
        updateToolbarActions: changedKeySet.has('listSearchQuery') || changedKeySet.has('listSortDescending') || changedKeySet.has('onlyShowReviewUpdates'),
        updateToolbarInfo: changedKeySet.has('listSearchQuery') || changedKeySet.has('onlyShowReviewUpdates') || changedKeySet.has('lockManageMode') || changedKeySet.has('deleteManageMode') || deleteSelectionChanged,
        updateContent: changedKeySet.has('listSearchQuery')
            || changedKeySet.has('listSortDescending')
            || changedKeySet.has('onlyShowReviewUpdates')
            || changedKeySet.has('lockManageMode')
            || changedKeySet.has('deleteManageMode')
            || changedKeySet.has('lockState')
            || changedKeySet.has('deletingRowIndex')
            || deleteSelectionChanged,
        updateBottomBar: changedKeySet.has('lockManageMode') || changedKeySet.has('deleteManageMode'),
    };
}

function patchGenericListRegions(container, regionHtml, options = {}) {
    const {
        preserveToolbarSearch = false,
        updateNav = true,
        updateToolbarActions = true,
        updateToolbarInfo = true,
        updateContent = true,
        updateBottomBar = true,
    } = options;
    const root = container.querySelector(GENERIC_LIST_ROOT_SELECTOR);
    const navRegion = container.querySelector(GENERIC_NAV_REGION_SELECTOR);
    const toolbarRegion = container.querySelector(GENERIC_TOOLBAR_REGION_SELECTOR);
    const toolbarActionsRegion = container.querySelector(GENERIC_TOOLBAR_ACTIONS_REGION_SELECTOR);
    const toolbarInfoRegion = container.querySelector(GENERIC_TOOLBAR_INFO_REGION_SELECTOR);
    const contentRegion = container.querySelector(GENERIC_CONTENT_REGION_SELECTOR);
    const bottomBarRegion = container.querySelector(GENERIC_BOTTOM_BAR_REGION_SELECTOR);

    if (!(root instanceof HTMLElement)) return false;
    if (!(navRegion instanceof HTMLElement)) return false;
    if (!(toolbarRegion instanceof HTMLElement)) return false;
    if (!(contentRegion instanceof HTMLElement)) return false;
    if (!(bottomBarRegion instanceof HTMLElement)) return false;

    root.classList.toggle('is-generic-delete-mode', !!regionHtml.viewModel?.deleteManageMode);

    if (updateNav) {
        navRegion.outerHTML = regionHtml.getNavHtml();
    }

    if (preserveToolbarSearch) {
        const searchState = regionHtml.toolbarSearchState || {};
        const preserveSearchNode = searchState.showSearch !== false;
        const existingSearchInput = /** @type {HTMLInputElement | null} */ (toolbarRegion.querySelector('#phone-generic-list-search'));

        if (!preserveSearchNode || !(existingSearchInput instanceof HTMLInputElement)) {
            toolbarRegion.innerHTML = regionHtml.getToolbarHtml();
        } else {
            if (!(toolbarActionsRegion instanceof HTMLElement)) return false;
            if (!(toolbarInfoRegion instanceof HTMLElement)) return false;
            const nextSearchValue = String(searchState.searchQuery || '');
            const nextSearchDisabled = Number(searchState.totalRowCount || 0) === 0;
            if (existingSearchInput.value !== nextSearchValue) {
                existingSearchInput.value = nextSearchValue;
            }
            if (existingSearchInput.disabled !== nextSearchDisabled) {
                existingSearchInput.disabled = nextSearchDisabled;
            }
            if (updateToolbarActions) {
                toolbarActionsRegion.innerHTML = regionHtml.getToolbarActionsHtml();
            }
            if (updateToolbarInfo) {
                toolbarInfoRegion.innerHTML = regionHtml.getToolbarInfoHtml();
            }
        }
    } else {
        toolbarRegion.innerHTML = regionHtml.getToolbarHtml();
    }
    if (updateContent) {
        try {
            const contentPatched = patchGenericListContentRegion(
                contentRegion,
                regionHtml.viewModel,
                () => regionHtml.getContentHtml(),
            );
            if (!contentPatched) {
                contentRegion.innerHTML = regionHtml.getContentHtml();
            }
        } catch (error) {
            logger.warn('列表内容局部刷新失败，已回退到全量内容刷新', error);
            contentRegion.innerHTML = regionHtml.getContentHtml();
        }
    }
    if (updateBottomBar) {
        bottomBarRegion.innerHTML = regionHtml.getBottomBarHtml();
    }
    return true;
}

export function renderGenericListPage(options = {}) {
    const {
        container,
        state,
        sheetKey,
        navigationSheetKey = sheetKey,
        tableName = '',
        headers = [],
        rawHeaders = [],
        rows = [],
        listProjection = createGenericListProjection(options),
        ddlFieldMetadata,
        addRowModalId = 'phone-add-row-modal',
        render,
        renderKeepScroll,
        refreshListAfterDataMutation,
        captureListScroll,
        navigateBack,
        deleteRowsFromList,
        toggleTableRowLock,
        getTableLockState,
        isTableRowLocked,
        insertTableRow,
        getTableData,
        buildMutationDiagnostics,
        setListRefreshHandler,
        setSuppressExternalTableUpdate,
        viewerRuntime,
    } = options;

    if (!(container instanceof HTMLElement) || !state) return;
    if (typeof getTableLockState !== 'function') return;

    state.syncLockState(getTableLockState(sheetKey));

    const openAddRowModal = () => {
        showGenericAddRowModal({
            addRowModalId,
            headers,
            rawHeaders,
            tableName,
            sheetKey,
            rows,
            ddlFieldMetadata,
            state,
            container,
            insertTableRow,
            getTableData,
            buildMutationDiagnostics,
            getTableLockState,
            showInlineToast,
            renderKeepScroll,
            refreshListAfterDataMutation,
            viewerRuntime,
        });
    };

    const getVisibleDeleteRowIndexes = (query) => listProjection.read(query).selectableDeleteRowIndexes;

    const refreshListRegions = (changedKeys = []) => {
        state.syncLockState(getTableLockState(sheetKey));
        const nextViewModel = listProjection.read();
        const nextRegionHtml = buildGenericListRegionHtml(tableName, nextViewModel);
        const patchPlan = resolveGenericListRegionPatchPlan(changedKeys);
        const patched = patchGenericListRegions(container, nextRegionHtml, patchPlan);

        if (!patched) {
            container.innerHTML = nextRegionHtml.getFullPageHtml();
        }

        bindWheelBridge(container);

        bindGenericListPageController({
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
            showAddRowModal: openAddRowModal,
            deleteRowsFromList,
            getVisibleDeleteRowIndexes,
            toggleTableRowLock,
            getTableLockState,
            isTableRowLocked,
            showInlineToast,
            setSuppressExternalTableUpdate,
            runtime: viewerRuntime,
        });
    };

    if (typeof setListRefreshHandler === 'function') {
        setListRefreshHandler(refreshListRegions);
    }

    const viewModel = listProjection.read();
    const regionHtml = buildGenericListRegionHtml(tableName, viewModel);
    const canPatchExistingList = !!container.querySelector(GENERIC_LIST_ROOT_SELECTOR);

    if (canPatchExistingList && patchGenericListRegions(container, regionHtml, {
        preserveToolbarSearch: false,
    })) {
        bindWheelBridge(container);
    } else {
        container.innerHTML = regionHtml.getFullPageHtml();
        bindWheelBridge(container);
    }

    bindGenericListPageController({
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
        showAddRowModal: openAddRowModal,
        deleteRowsFromList,
        getVisibleDeleteRowIndexes,
        toggleTableRowLock,
        getTableLockState,
        isTableRowLocked,
        showInlineToast,
        setSuppressExternalTableUpdate,
        runtime: viewerRuntime,
    });
}
