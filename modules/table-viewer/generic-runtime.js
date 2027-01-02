import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import {
    getTableData, getTableLockState, isTableRowLocked, isTableCellLocked,
    toggleTableRowLock, toggleTableCellLock, insertTableRow, updateTableRow,
} from '../phone-core/data-api.js';
import { navigateBack } from '../phone-core/routing.js';
import { getSheetDataByKey, deleteSheetRows } from '../phone-core/table-support.js';
import { createTableViewerState } from './state.js';
import { subscribeTableSort } from '../settings/table-sort.js';
import { createRuntimeScrollPreserver } from '../ui-runtime/scroll-preserver-core.js';
import { createRowDeleteController } from './row-delete-controller.js';
import { createGenericListProjection, renderGenericListPage } from './list-page-renderer.js';
import { renderGenericDetailPage } from './detail-page-renderer.js';
import { createGenericTemplateStylePayload } from './generic-style-payload.js';
import { createDdlFieldMetadata } from './ddl-field-metadata.js';
import { showInlineToast } from './shared-ui.js';
import { consumePendingTableReviewNavigationIntent } from '../table-update-review/navigation-intent.js';
import { resolveReviewIntentTargetRowIndex } from './review-intent-resolver.js';

const logger = Logger.withScope({ scope: 'table-viewer/generic-runtime', feature: 'table-viewer' });
const TABLE_VIEWER_SCROLL_SELECTOR = '.phone-app-body';
const clipText = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

function collectRelevantDdlLines(ddl = '', fieldNames = []) {
    const safeNames = [...new Set((Array.isArray(fieldNames) ? fieldNames : []).map(n => String(n || '').trim()).filter(Boolean))];
    return String(ddl || '').split(/\r?\n/)
        .map((line, i) => ({ lineNumber: i + 1, text: clipText(String(line || '').trim(), 180) }))
        .filter(({ text }) => text && (/CHECK\s*\(/i.test(text) || safeNames.some(n => text.includes(`-- ${n}`) || text.includes(n))))
        .slice(0, 12);
}

function buildSheetMutationDiagnostics(rawData, fallbackSheet, sheetKey, tableName, payload = {}, extra = {}) {
    const safeSheetKey = String(sheetKey || '').trim();
    const sheet = (rawData && typeof rawData === 'object' && safeSheetKey ? rawData[safeSheetKey] : null) || fallbackSheet || null;
    const content = Array.isArray(sheet?.content) ? sheet.content : null;
    const ddl = String((sheet && typeof sheet.sourceData === 'object' ? sheet.sourceData?.ddl : '') || '');
    const safePayload = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const payloadKeys = Object.keys(safePayload);

    return {
        sheetKey: safeSheetKey,
        tableName: String(sheet?.name || tableName || '').trim(),
        sheetFound: !!sheet,
        contentLength: content ? content.length : null,
        rowCount: content ? Math.max(0, content.length - 1) : null,
        payloadKeys,
        payloadPreview: Object.fromEntries(Object.entries(safePayload).slice(0, 8).map(([k, v]) => [String(k), clipText(String(v ?? ''), 120)])),
        ddl: { exists: ddl.trim().length > 0, length: ddl.length, relevantLines: collectRelevantDdlLines(ddl, payloadKeys) },
        ...extra,
    };
}

export function createGenericTableViewerRuntime(container, context, hooks = {}) {
    if (!(container instanceof HTMLElement)) return null;

    const { sheet, sheetKey, navigationContext, navigationSheetKey = sheetKey, tableName, headers, rawHeaders, rows, genericMatch } = context;
    const viewerRuntime = hooks.viewerRuntime;
    const renderListPage = hooks.renderListPage || renderGenericListPage;
    const renderDetailPage = hooks.renderDetailPage || renderGenericDetailPage;
    const addRowModalId = String(viewerRuntime?.addRowModalId || hooks.addRowModalId || 'phone-add-row-modal');
    const ddlFieldMetadata = createDdlFieldMetadata({
        ddl: sheet?.sourceData?.ddl || '',
        headers,
        rawHeaders,
    });
    const state = createTableViewerState(sheetKey);
    viewerRuntime?.registerCleanup?.(subscribeTableSort(sheetKey, descending => state.set('listSortDescending', descending)));
    const listProjection = createGenericListProjection({
        state, rows, headers, rawHeaders, sheetKey, navigationSheetKey, navigationContext, genericMatch,
    });
    let detailStylePayload;
    let enteredReviewDetail = false;
    const reviewNavigationIntent = consumePendingTableReviewNavigationIntent(sheetKey, hooks.reviewNavigationAttemptId);
    if (reviewNavigationIntent) {
        const { rowIndex } = resolveReviewIntentTargetRowIndex(reviewNavigationIntent, { rows, headers, rawHeaders });
        if (rowIndex >= 0) {
            state.enterDetailMode(rowIndex);
            enteredReviewDetail = true;
        }
    }
    if ((hooks.forceListMode === true || hooks.initialMode === 'list') && !enteredReviewDetail) state.returnToListMode();

    const scrollPreserver = createRuntimeScrollPreserver(container, state, TABLE_VIEWER_SCROLL_SELECTOR, viewerRuntime);
    let activeListRefreshHandler = null;
    let isDispatchingListStateRefresh = false;
    let pendingFullListRefresh = false;
    let pendingListRefreshFrameId = null;
    const pendingListRefreshKeys = new Set();
    const LIST_STATE_REFRESH_KEYS = new Set([
        'listSearchQuery', 'listSortDescending', 'lockManageMode', 'deleteManageMode',
        'lockState', 'deletingRowIndex', 'selectedDeleteRowIndexes', 'deletingSelection', 'onlyShowReviewUpdates',
    ]);

    const setListRefreshHandler = (handler) => {
        activeListRefreshHandler = typeof handler === 'function' ? handler : null;
    };

    const runSubscribedListRefresh = (changedKeys = []) => {
        if (state.mode !== 'list' || isDispatchingListStateRefresh || typeof activeListRefreshHandler !== 'function') return;
        isDispatchingListStateRefresh = true;
        try {
            activeListRefreshHandler(Array.isArray(changedKeys) ? changedKeys : []);
        } finally {
            isDispatchingListStateRefresh = false;
        }
    };

    const dispatchSubscribedListRefresh = (changedKeys = []) => {
        const safeChangedKeys = Array.isArray(changedKeys) ? changedKeys : [];
        if (safeChangedKeys.includes('listSearchQuery') && typeof viewerRuntime?.requestAnimationFrame === 'function') {
            safeChangedKeys.forEach(key => pendingListRefreshKeys.add(key));
            if (pendingListRefreshFrameId !== null) return;
            pendingListRefreshFrameId = viewerRuntime.requestAnimationFrame(() => {
                pendingListRefreshFrameId = null;
                const merged = [...pendingListRefreshKeys];
                pendingListRefreshKeys.clear();
                runSubscribedListRefresh(merged);
            });
            return;
        }
        if (pendingListRefreshFrameId !== null) {
            viewerRuntime?.cancelAnimationFrame?.(pendingListRefreshFrameId);
            pendingListRefreshFrameId = null;
        }
        const merged = [...pendingListRefreshKeys, ...safeChangedKeys];
        pendingListRefreshKeys.clear();
        runSubscribedListRefresh(merged);
    };

    state.subscribe((changedKeys = []) => {
        if (state.mode !== 'list') return;
        if (pendingFullListRefresh) {
            pendingFullListRefresh = false;
            return;
        }
        if (Array.isArray(changedKeys) && changedKeys.some(key => LIST_STATE_REFRESH_KEYS.has(key))) {
            dispatchSubscribedListRefresh(changedKeys);
        }
    });

    const syncRowsFromSheet = () => {
        const latestSheet = getSheetDataByKey(sheetKey);
        if (!latestSheet?.rows || !Array.isArray(latestSheet.rows)) {
            logger.warn({
                action: 'rows.sync.failed',
                message: '通用表 rows 同步失败：最新 sheet 无有效 rows',
                context: { sheetKey: String(sheetKey || ''), tableName: String(tableName || ''), latestFound: !!latestSheet },
            });
            return false;
        }
        rows.length = 0;
        rows.push(...latestSheet.rows.map(row => (Array.isArray(row) ? [...row] : row)));
        listProjection.invalidate();
        return true;
    };

    const hasDirtyDetailDraft = () => {
        const draftValues = state?.draftValues;
        return state?.mode === 'detail' && state?.editMode === true
            && draftValues && typeof draftValues === 'object' && !Array.isArray(draftValues)
            && Object.keys(draftValues).length > 0;
    };

    const getLiveTableName = () => String(getSheetDataByKey(sheetKey)?.tableName || tableName || sheetKey || '').trim();
    const buildMutationDiagnostics = (payload = {}, extra = {}) => buildSheetMutationDiagnostics(
        getTableData(), sheet, sheetKey, tableName, payload, extra,
    );

    const { deleteRowsFromList: runDeleteRowsFromList } = createRowDeleteController({
        sheetKey,
        rows,
        state,
        container,
        getSheetDataByKey,
        syncRowsFromSheet,
        deleteSheetRows,
        showInlineToast,
        viewerRuntime,
    });
    const deleteRowsFromList = async (rowIndexes = [], options = {}) => {
        const outcome = await runDeleteRowsFromList(rowIndexes, { deferSelectionSync: true, ...options });
        if (outcome?.deleted && state.mode === 'list') {
            pendingFullListRefresh = true;
        }
        return outcome;
    };

    const captureListScroll = () => { if (state.mode === 'list') scrollPreserver.captureScroll('listScrollTop'); };
    const restoreListScroll = () => { if (state.mode === 'list') scrollPreserver.restoreScroll('listScrollTop'); };
    const captureDetailScroll = () => { if (state.mode === 'detail') scrollPreserver.captureScroll('detailScrollTop'); };
    const restoreDetailScroll = () => { if (state.mode === 'detail') scrollPreserver.restoreScroll('detailScrollTop'); };

    const render = () => {
        pendingFullListRefresh = false;
        setListRefreshHandler(null);
        if (state.mode === 'detail' && state.rowIndex >= 0) {
            detailStylePayload ??= createGenericTemplateStylePayload(genericMatch, 'detail');
            renderDetailPage({
                container, state, sheetKey, headers, rawHeaders, rows, genericMatch,
                genericStylePayload: detailStylePayload, rowOrder: listProjection.getRowOrder(), ddlFieldMetadata,
                render, restoreListScroll, captureDetailScroll, restoreDetailScroll, renderKeepScroll,
                getTableLockState, isTableRowLocked, isTableCellLocked, toggleTableCellLock,
                getLiveTableName, updateTableRow, buildMutationDiagnostics, viewerRuntime, syncRowsFromSheet,
            });
            return;
        }
        renderListPage({
            container, state, sheetKey, navigationSheetKey, tableName, headers, rawHeaders, rows,
            listProjection, ddlFieldMetadata, addRowModalId, render, renderKeepScroll,
            refreshListAfterDataMutation, captureListScroll, navigateBack, deleteRowsFromList,
            toggleTableRowLock, getTableLockState, isTableRowLocked, insertTableRow, getTableData,
            buildMutationDiagnostics, setListRefreshHandler, viewerRuntime,
            setSuppressExternalTableUpdate: next => viewerRuntime?.setSuppressExternalTableUpdate(next),
        });
    };

    const renderKeepScroll = scrollPreserver.createRerenderWithScroll('listScrollTop', render);
    const refreshListAfterDataMutation = () => {
        pendingFullListRefresh = false;
        if (pendingListRefreshFrameId !== null) {
            viewerRuntime?.cancelAnimationFrame?.(pendingListRefreshFrameId);
            pendingListRefreshFrameId = null;
        }
        pendingListRefreshKeys.clear();
        if (state.mode === 'list' && typeof activeListRefreshHandler === 'function') runSubscribedListRefresh([]);
        else renderKeepScroll();
    };

    const handleTableUpdate = (event) => {
        if (hasDirtyDetailDraft()) {
            const draftValues = state?.draftValues && typeof state.draftValues === 'object' ? state.draftValues : {};
            state.setPendingExternalTableUpdate({
                reason: 'dirty_detail_draft',
                sheetKey: String(sheetKey || ''),
                tableName: String(getLiveTableName() || ''),
                rowIndex: Number(state.rowIndex),
                draftKeys: Object.keys(draftValues),
                eventType: String(event?.type || 'yuzi-phone-table-updated'),
                receivedAt: Date.now(),
            });
            showInlineToast(container, t("表格已有外部更新，当前草稿保存或退出编辑后再刷新"), true);
            return;
        }
        if (!syncRowsFromSheet()) return;
        const canRefreshListInPlace = state.mode === 'list' && typeof activeListRefreshHandler === 'function';
        if (canRefreshListInPlace) {
            pendingFullListRefresh = true;
            state.batchUpdate({
                selectedDeleteRowIndexes: [],
                deletingSelection: false,
                pendingExternalTableUpdate: null,
            });
            refreshListAfterDataMutation();
            return;
        }
        state.batchUpdate({
            lockState: getTableLockState(sheetKey),
            selectedDeleteRowIndexes: [],
            deletingSelection: false,
            pendingExternalTableUpdate: null,
        });
        refreshListAfterDataMutation();
    };

    const bind = () => viewerRuntime?.bindExternalTableUpdate?.(handleTableUpdate);
    const start = () => { bind(); render(); return true; };

    return {
        state, viewerRuntime, render, bind, start, handleTableUpdate,
        refreshListAfterDataMutation, renderKeepScroll,
        captureListScroll, restoreListScroll, captureDetailScroll, restoreDetailScroll,
    };
}
