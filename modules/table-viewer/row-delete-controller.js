import { t } from '../i18n/index.js';
import { getTableLockState, remapTableLockStateAfterRowsDelete } from '../phone-core/data-api.js';

function normalizeRowIndexes(rowIndexes = []) {
    return Array.from(new Set((Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes])
        .map((value) => Number(value))
        .filter(Number.isInteger)
        .filter((value) => value >= 0)))
        .sort((a, b) => b - a);
}

function remapRemainingRowIndexes(rowIndexes = [], deletedRowIndexes = []) {
    if (!rowIndexes.length) return [];
    const deletedSorted = normalizeRowIndexes(deletedRowIndexes).sort((a, b) => a - b);
    let deletedBefore = deletedSorted.length;
    return normalizeRowIndexes(rowIndexes)
        .map((rowIndex) => {
            while (deletedBefore > 0 && deletedSorted[deletedBefore - 1] >= rowIndex) deletedBefore--;
            return rowIndex - deletedBefore;
        })
        .filter((rowIndex) => rowIndex >= 0)
        .sort((a, b) => a - b);
}

function isRuntimeDisposed(runtime) {
    return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
}

function isRuntimeActive(runtime) {
    return !isRuntimeDisposed(runtime);
}

function createDeleteOutcome({
    ok = false,
    deleted = false,
    message = '',
    refreshed = null,
    viewSynced = null,
    deletedCount = 0,
    requestedRowIndexes = [],
    deletedRowIndexes = [],
    failedRowIndexes = [],
    attemptedRowIndexes = [],
    unattemptedRowIndexes = [],
    notDeletedRowIndexes = [],
    failedViewRowIndexes = [],
    unattemptedViewRowIndexes = [],
    notDeletedViewRowIndexes = [],
} = {}) {
    return {
        ok,
        deleted,
        message,
        refreshed,
        viewSynced,
        deletedCount,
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
}

function createDeletePreflightFailureOutcome(message, requestedRowIndexes = []) {
    return createDeleteOutcome({
        message,
        requestedRowIndexes,
        failedRowIndexes: [],
        unattemptedRowIndexes: requestedRowIndexes,
        notDeletedRowIndexes: requestedRowIndexes,
        failedViewRowIndexes: [],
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

    const deleteRowsFromList = async (rowIndexes = []) => {
        const requestedRowIndexes = normalizeRowIndexes(rowIndexes);
        if (requestedRowIndexes.length === 0) {
            const message = t("未选择可删除的条目");
            showInlineToast(container, message, true);
            return createDeleteOutcome({ message });
        }

        const latestSheet = getSheetDataByKey(sheetKey);
        if (!latestSheet?.rows || !Array.isArray(latestSheet.rows)) {
            const message = t("删除失败：表格不存在");
            showInlineToast(container, message, true);
            return createDeletePreflightFailureOutcome(message, requestedRowIndexes);
        }

        const invalidRowIndexes = requestedRowIndexes.filter((rowIndex) => !Array.isArray(latestSheet.rows[rowIndex]));
        if (invalidRowIndexes.length > 0) {
            const message = t("删除失败：行不存在");
            showInlineToast(container, message, true);
            return createDeletePreflightFailureOutcome(message, requestedRowIndexes);
        }

        const lockStateBeforeDelete = getTableLockState(sheetKey);
        const lockedRows = new Set(lockStateBeforeDelete.rows);
        const lockedRowIndexes = requestedRowIndexes.filter((rowIndex) => lockedRows.has(rowIndex));
        if (lockedRowIndexes.length > 0) {
            const message = lockedRowIndexes.length === 1 ? t("删除失败：条目已锁定") : t`删除失败：${lockedRowIndexes.length} 条已锁定`;
            showInlineToast(container, message, true);
            return createDeletePreflightFailureOutcome(message, requestedRowIndexes);
        }

        const liveTableName = String(latestSheet.tableName || '').trim();
        if (!liveTableName) {
            const message = t("删除失败：缺少表格名称");
            showInlineToast(container, message, true);
            return createDeletePreflightFailureOutcome(message, requestedRowIndexes);
        }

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

        if (!result.ok && !hasDeletion) {
            const message = result.message || t("删除失败");
            if (isViewerActive()) {
                syncRowsFromSheet();
                showInlineToast(container, message, true);
            }
            return createDeleteOutcome({
                message,
                refreshed: result.refreshed ?? null,
                deletedCount: result.deletedCount || 0,
                requestedRowIndexes,
                deletedRowIndexes,
                failedRowIndexes,
                attemptedRowIndexes,
                unattemptedRowIndexes,
                notDeletedRowIndexes,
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
                refreshed: result.refreshed ?? null,
                viewSynced: null,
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
            });
        }

        const synced = syncRowsFromSheet();
        const message = result.message || (deletedRowIndexes.length > 1 ? t`已删除 ${deletedRowIndexes.length} 条记录` : t("删除成功"));

        if (!synced) {
            return createDeleteOutcome({
                ok: !!result.ok || hasDeletion,
                deleted: hasDeletion,
                message: t`${message}，但当前视图未同步到最新表格`,
                refreshed: result.refreshed ?? null,
                viewSynced: false,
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
            });
        }

        if (rows.length === 0) {
            state.batchUpdate({
                rowIndex: -1,
                selectedDeleteRowIndexes: [],
            });
        } else if (notDeletedViewRowIndexes.length > 0) {
            state.setSelectedDeleteRowIndexes(notDeletedViewRowIndexes);
        } else {
            state.clearDeleteSelection();
        }

        return createDeleteOutcome({
            ok: !!result.ok,
            deleted: hasDeletion,
            message,
            refreshed: result.refreshed ?? null,
            viewSynced: true,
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
        });
    };

    return {
        deleteRowsFromList,
    };
}
