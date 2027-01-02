import { t } from '../i18n/index.js';
import { getTableLockState, remapTableLockStateAfterRowsDelete } from '../phone-core/data-api.js';
import { normalizeRowIndexList } from './state.js';

const normalizeRowIndexes = (rowIndexes = []) => normalizeRowIndexList(rowIndexes, true);

function remapRemainingRowIndexes(rowIndexes = [], deletedRowIndexes = []) {
    if (!rowIndexes.length) return [];
    const deletedSorted = normalizeRowIndexList(deletedRowIndexes);
    let deletedBefore = deletedSorted.length;
    return normalizeRowIndexes(rowIndexes)
        .map((rowIndex) => {
            while (deletedBefore > 0 && deletedSorted[deletedBefore - 1] >= rowIndex) deletedBefore -= 1;
            return rowIndex - deletedBefore;
        })
        .filter(rowIndex => rowIndex >= 0)
        .sort((a, b) => a - b);
}

function isRuntimeDisposed(runtime) {
    return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
}

const isRuntimeActive = runtime => !isRuntimeDisposed(runtime);

function createDeleteOutcome(fields = {}) {
    return {
        ok: false,
        deleted: false,
        message: '',
        refreshed: null,
        viewSynced: null,
        deletedCount: 0,
        requestedRowIndexes: [],
        deletedRowIndexes: [],
        failedRowIndexes: [],
        attemptedRowIndexes: [],
        unattemptedRowIndexes: [],
        notDeletedRowIndexes: [],
        failedViewRowIndexes: [],
        unattemptedViewRowIndexes: [],
        notDeletedViewRowIndexes: [],
        pendingStatePatch: null,
        ...fields,
    };
}

function createDeletePreflightFailureOutcome(message, requestedRowIndexes = []) {
    return createDeleteOutcome({
        message,
        requestedRowIndexes,
        unattemptedRowIndexes: requestedRowIndexes,
        notDeletedRowIndexes: requestedRowIndexes,
        unattemptedViewRowIndexes: requestedRowIndexes,
        notDeletedViewRowIndexes: requestedRowIndexes,
    });
}

export function createRowDeleteController(options) {
    const {
        sheetKey,
        rows,
        state,
        container,
        getSheetDataByKey,
        syncRowsFromSheet,
        deleteSheetRows,
        showInlineToast,
        viewerRuntime,
    } = options;

    const isViewerActive = () => isRuntimeActive(viewerRuntime);

    const deleteRowsFromList = async (rowIndexes = [], { deferSelectionSync = false } = {}) => {
        const failPreflight = (message, requested = []) => {
            showInlineToast(container, message, true);
            return requested.length ? createDeletePreflightFailureOutcome(message, requested) : createDeleteOutcome({ message });
        };

        const requestedRowIndexes = normalizeRowIndexes(rowIndexes);
        if (requestedRowIndexes.length === 0) return failPreflight(t("未选择可删除的条目"));

        const latestSheet = getSheetDataByKey(sheetKey);
        if (!latestSheet?.rows || !Array.isArray(latestSheet.rows)) return failPreflight(t("删除失败：表格不存在"), requestedRowIndexes);
        if (requestedRowIndexes.some(i => !Array.isArray(latestSheet.rows[i]))) return failPreflight(t("删除失败：行不存在"), requestedRowIndexes);

        const lockStateBeforeDelete = getTableLockState(sheetKey);
        const lockedRows = new Set(lockStateBeforeDelete.rows);
        const lockedRowIndexes = requestedRowIndexes.filter(i => lockedRows.has(i));
        if (lockedRowIndexes.length > 0) {
            const msg = lockedRowIndexes.length === 1 ? t("删除失败：条目已锁定") : t`删除失败：${lockedRowIndexes.length} 条已锁定`;
            return failPreflight(msg, requestedRowIndexes);
        }

        const liveTableName = String(latestSheet.tableName || '').trim();
        if (!liveTableName) return failPreflight(t("删除失败：缺少表格名称"), requestedRowIndexes);

        const result = await deleteSheetRows(sheetKey, requestedRowIndexes, {
            tableName: liveTableName,
        });
        const deletedRowIndexes = normalizeRowIndexes(result.deletedRowIndexes || []);
        const failedRowIndexes = normalizeRowIndexes(result.failedRowIndexes || []);
        const notDeletedRowIndexes = normalizeRowIndexes(result.notDeletedRowIndexes
            || requestedRowIndexes.filter((rowIndex) => !deletedRowIndexes.includes(rowIndex)));
        const attemptedRowIndexes = normalizeRowIndexes(result.attemptedRowIndexes || [...deletedRowIndexes, ...failedRowIndexes]);
        const unattemptedRowIndexes = normalizeRowIndexes(result.unattemptedRowIndexes || notDeletedRowIndexes.filter((rowIndex) => !failedRowIndexes.includes(rowIndex)));
        const hasDeletion = deletedRowIndexes.length > 0;
        const failedViewRowIndexes = remapRemainingRowIndexes(failedRowIndexes, deletedRowIndexes);
        const unattemptedViewRowIndexes = remapRemainingRowIndexes(unattemptedRowIndexes, deletedRowIndexes);
        const notDeletedViewRowIndexes = remapRemainingRowIndexes(notDeletedRowIndexes, deletedRowIndexes);

        const indexSummary = {
            refreshed: result.refreshed ?? null,
            deletedCount: result.deletedCount || deletedRowIndexes.length,
            requestedRowIndexes,
            deletedRowIndexes,
            failedRowIndexes,
            attemptedRowIndexes,
            unattemptedRowIndexes,
            notDeletedRowIndexes,
            failedViewRowIndexes,
            unattemptedViewRowIndexes,
            notDeletedViewRowIndexes,
        };

        if (!result.ok && !hasDeletion) {
            const message = result.message || t("删除失败");
            if (isViewerActive()) {
                syncRowsFromSheet();
                showInlineToast(container, message, true);
            }
            return createDeleteOutcome({
                ...indexSummary,
                message,
                deletedCount: result.deletedCount || 0,
                failedViewRowIndexes: failedRowIndexes,
                unattemptedViewRowIndexes: unattemptedRowIndexes,
                notDeletedViewRowIndexes: notDeletedRowIndexes,
            });
        }

        if (hasDeletion && isViewerActive()) {
            remapTableLockStateAfterRowsDelete(sheetKey, deletedRowIndexes, { beforeState: lockStateBeforeDelete });
        }
        if (!isViewerActive()) {
            return createDeleteOutcome({
                ok: !!result.ok,
                deleted: hasDeletion,
                message: result.message || (result.ok ? t("删除成功") : t("删除已部分完成")),
                viewSynced: null,
                ...indexSummary,
            });
        }

        const synced = syncRowsFromSheet();
        const message = result.message || (deletedRowIndexes.length > 1 ? t`已删除 ${deletedRowIndexes.length} 条记录` : t("删除成功"));
        if (!synced) {
            return createDeleteOutcome({
                ok: !!result.ok || hasDeletion,
                deleted: hasDeletion,
                message: t`${message}，但当前视图未同步到最新表格`,
                viewSynced: false,
                ...indexSummary,
            });
        }

        const nextSelectionState = rows.length === 0
            ? { rowIndex: -1, selectedDeleteRowIndexes: [] }
            : { selectedDeleteRowIndexes: notDeletedViewRowIndexes.length > 0 ? notDeletedViewRowIndexes : [] };

        if (!deferSelectionSync) {
            if (rows.length === 0) state.batchUpdate(nextSelectionState);
            else if (notDeletedViewRowIndexes.length > 0) state.setSelectedDeleteRowIndexes(notDeletedViewRowIndexes);
            else state.clearDeleteSelection();
        }

        return createDeleteOutcome({
            ok: !!result.ok,
            deleted: hasDeletion,
            message,
            viewSynced: true,
            pendingStatePatch: nextSelectionState,
            ...indexSummary,
        });
    };

    return { deleteRowsFromList };
}
