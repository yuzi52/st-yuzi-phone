import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { findFirstEnumValidationError } from './ddl-field-metadata.js';
import { resizeDetailTextarea as resizeTextarea } from './detail-edit-field.js';
import { showConfirmDialog } from '../settings-app/ui/confirm-dialog.js';
import { showSettingsActionSheet } from '../settings-app/ui/settings-layer.js';

const logger = Logger.withScope({ scope: 'table-viewer/detail-edit', feature: 'table-viewer' });
const DETAIL_CONTROLLER_CLEANUP_KEY = '__yuziGenericDetailControllerCleanup';

function createDetailControllerRuntime(runtime) {
    const cleanups = [];
    const safeRuntime = runtime && typeof runtime === 'object' ? runtime : null;

    const registerLocalCleanup = (cleanup) => {
        if (typeof cleanup !== 'function') return () => {};
        cleanups.push(cleanup);
        return () => {
            const index = cleanups.indexOf(cleanup);
            if (index >= 0) cleanups.splice(index, 1);
        };
    };

    return {
        addEventListener(target, type, handler, options) {
            if (!target || typeof target.addEventListener !== 'function' || typeof handler !== 'function') {
                return () => {};
            }
            if (safeRuntime?.addEventListener) {
                const cleanup = safeRuntime.addEventListener(target, type, handler, options);
                registerLocalCleanup(cleanup);
                return cleanup;
            }
            target.addEventListener(type, handler, options);
            const cleanup = () => target.removeEventListener(type, handler, options);
            registerLocalCleanup(cleanup);
            return cleanup;
        },
        registerCleanup(cleanup) {
            return registerLocalCleanup(cleanup);
        },
        disposeFallback() {
            cleanups.splice(0).forEach((cleanup) => {
                try { cleanup(); } catch {}
            });
        },
    };
}

export function bindGenericDetailEditController(options = {}) {
    const {
        container,
        state,
        rowLocked,
        rowIndexForLock,
        sheetKey,
        rawHeaders,
        rows,
        ddlFieldMetadata,
        shouldHideLeadingPlaceholder,
        shouldSkipColumn,
        toLockColIndex,
        render,
        restoreListScroll,
        captureDetailScroll,
        restoreDetailScroll,
        renderKeepScroll,
        getTableLockState,
        isTableRowLocked,
        toggleTableCellLock,
        isTableCellLocked,
        getLiveTableName,
        updateTableRow,
        buildMutationDiagnostics,
        syncRowsFromSheet,
        showInlineToast,
        runtime,
    } = options;

    if (!(container instanceof HTMLElement) || !state) return;

    const containerAny = /** @type {any} */ (container);
    if (typeof containerAny[DETAIL_CONTROLLER_CLEANUP_KEY] === 'function') {
        containerAny[DETAIL_CONTROLLER_CLEANUP_KEY]();
    }

    const controllerRuntime = createDetailControllerRuntime(runtime);
    const isViewerActive = () => !(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
    let disposed = false;
    const cleanupController = () => {
        if (disposed) return;
        disposed = true;
        controllerRuntime.disposeFallback?.();
        if (containerAny[DETAIL_CONTROLLER_CLEANUP_KEY] === cleanupController) {
            delete containerAny[DETAIL_CONTROLLER_CLEANUP_KEY];
        }
    };
    containerAny[DETAIL_CONTROLLER_CLEANUP_KEY] = cleanupController;

    container.querySelectorAll('[data-input-col]').forEach((inputNode) => {
        if (inputNode instanceof HTMLTextAreaElement) {
            resizeTextarea(inputNode);
        }
    });

    controllerRuntime.addEventListener(container, 'click', async (event) => {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (!target) return;

        const detailBackEl = target.closest('[data-action="detail-back"]');
        if (detailBackEl instanceof HTMLElement && container.contains(detailBackEl)) {
            requestNavigation(returnToList);
            return;
        }

        if (target.closest('#phone-toggle-edit-mode')) {
            if (state.saving) return;
            handleToggleEditMode();
            return;
        }

        if (target.closest('[data-action="detail-management"]')) {
            showSettingsActionSheet({
                title: t("管理条目"),
                runtime: controllerRuntime,
                actions: [{
                    label: t("字段锁定"),
                    onSelect: () => {
                        if (!disposed && isViewerActive() && !state.saving) handleToggleCellLockManageMode();
                    },
                }],
            });
            return;
        }

        if (target.closest('#phone-cell-lock-mode-btn')) {
            handleToggleCellLockManageMode();
            return;
        }

        const cellLockEl = target.closest('[data-cell-lock]');
        if (cellLockEl instanceof HTMLElement && container.contains(cellLockEl)) {
            event.preventDefault();
            event.stopPropagation();
            handleToggleCellLock(cellLockEl);
            return;
        }

        if (target.closest('#phone-save-row')) {
            await handleSaveRow();
            return;
        }

        const pagerEl = target.closest('[data-pager]');
        if (pagerEl instanceof HTMLElement && container.contains(pagerEl)) {
            event.preventDefault();
            event.stopPropagation();
            handleNavigateSibling(pagerEl);
        }
    });

    controllerRuntime.addEventListener(container, 'input', (event) => {
        const inputEl = event.target instanceof HTMLTextAreaElement ? event.target : null;
        if (!(inputEl instanceof HTMLTextAreaElement)) return;
        if (!inputEl.matches('[data-input-col]')) return;
        recordFieldEdit(inputEl);
        resizeTextarea(inputEl);
    });

    controllerRuntime.addEventListener(container, 'change', (event) => {
        const inputEl = event.target instanceof HTMLSelectElement ? event.target : null;
        if (!(inputEl instanceof HTMLSelectElement)) return;
        if (inputEl.matches('[data-input-col]')) recordFieldEdit(inputEl);
    });

    const unregister = runtime?.registerCleanup?.(cleanupController);
    if (unregister) controllerRuntime.registerCleanup(unregister);

    function recordFieldEdit(inputEl) {
        if (!state.editMode || state.saving) return;
        const col = Number(inputEl.getAttribute('data-input-col'));
        const raw = String(rows[state.rowIndex]?.[col] ?? '');
        const original = inputEl instanceof HTMLTextAreaElement ? raw.replace(/\r\n?/g, '\n') : raw;
        if (inputEl.value === original) state.removeDraftValue(col);
        else state.updateDraftValue(col, inputEl.value);
    }

    function returnToList() {
        state.returnToListMode();
        render?.();
        restoreListScroll?.();
    }

    function requestNavigation(navigate) {
        if (state.saving || state.mode !== 'detail') return;
        const rowIndex = state.rowIndex;
        const leave = () => {
            if (disposed || !isViewerActive() || state.saving || state.mode !== 'detail' || state.rowIndex !== rowIndex) return;
            if (!hasPendingExternalTableUpdate()) return navigate();

            // 编辑期间表可能已重排：放弃草稿后刷新列表，不使用旧的目标行号。
            const synced = syncRowsFromSheet?.();
            returnToList();
            showInlineToast(container, synced ? t("表格已更新，已返回最新列表") : t("外部表更新同步失败，已返回列表"), !synced);
        };
        if (!state.editMode || !Object.keys(state.draftValues).length) return leave();
        showConfirmDialog(container, t("放弃未保存的修改？"), t("离开这条记录会丢失刚才的修改。"),
            leave, t("放弃修改"), t("继续编辑"), controllerRuntime);
    }

    function hasPendingExternalTableUpdate() {
        const pendingUpdate = state.pendingExternalTableUpdate;
        return !!pendingUpdate && typeof pendingUpdate === 'object' && !Array.isArray(pendingUpdate);
    }

    function consumePendingExternalTableUpdateAfterLeavingEdit() {
        const synced = typeof syncRowsFromSheet === 'function' && syncRowsFromSheet();
        if (!synced) {
            state.returnToListMode();
            renderKeepScroll();
            showInlineToast(container, t("外部表更新同步失败，已返回列表"), true);
            return;
        }

        state.syncLockState(getTableLockState(sheetKey));
        state.clearPendingExternalTableUpdate?.();

        const currentRowIndex = Number(state.rowIndex);
        if (!Number.isInteger(currentRowIndex) || currentRowIndex < 0 || !Array.isArray(rows[currentRowIndex])) {
            state.returnToListMode();
            renderKeepScroll();
            showInlineToast(container, t("外部表更新后当前行已不存在，已返回列表"), true);
            return;
        }

        renderKeepScroll();
        showInlineToast(container, t("已同步外部表更新"));
    }

    function handleToggleEditMode() {
        if (rowLocked && !state.editMode) {
            showInlineToast(container, t("当前条目已锁定，无法编辑"));
            return;
        }

        const shouldConsumePendingExternalUpdate = state.editMode && hasPendingExternalTableUpdate();
        state.setEditMode(!state.editMode);
        if (shouldConsumePendingExternalUpdate) {
            consumePendingExternalTableUpdateAfterLeavingEdit();
            return;
        }
        renderKeepScroll();
    }

    function handleToggleCellLockManageMode() {
        const shouldConsumePendingExternalUpdate = !state.cellLockManageMode && state.editMode && hasPendingExternalTableUpdate();
        state.setCellLockManageMode(!state.cellLockManageMode);
        if (shouldConsumePendingExternalUpdate) {
            consumePendingExternalTableUpdateAfterLeavingEdit();
            return;
        }
        renderKeepScroll();
    }

    function handleToggleCellLock(el) {
        const lockColIndex = Number(el.getAttribute('data-cell-lock'));
        const rawColIndex = Number(el.getAttribute('data-cell-raw'));
        if (Number.isNaN(lockColIndex) || lockColIndex < 0) return;

        if (isTableRowLocked(sheetKey, rowIndexForLock)) {
            showInlineToast(container, t("当前条目已锁定，无法切换字段锁"));
            return;
        }

        const result = toggleTableCellLock(sheetKey, rowIndexForLock, lockColIndex);
        if (!result.ok) {
            showInlineToast(container, t("锁定状态修改失败"));
            return;
        }

        state.syncLockState(getTableLockState(sheetKey));
        if (result.locked && state.editMode && Number.isInteger(rawColIndex)) {
            state.removeDraftValue(rawColIndex);
        }
        showInlineToast(container, result.locked ? t("字段已锁定") : t("字段已解锁"));
        renderKeepScroll();
    }

    function handleNavigateSibling(el) {
        if (state.saving || !Array.isArray(rows) || rows.length <= 1) return;

        const targetRowIndex = Number(el.getAttribute('data-target-row-index'));
        if (!Number.isInteger(targetRowIndex) || targetRowIndex < 0 || targetRowIndex >= rows.length) {
            return;
        }

        requestNavigation(() => {
            if (state.cellLockManageMode) state.setCellLockManageMode(false);
            if (state.editMode) state.setEditMode(false);
            captureDetailScroll?.();
            state.set('rowIndex', targetRowIndex);
            render?.();
            restoreDetailScroll?.();
        });
    }

    async function handleSaveRow() {
        if (!state.editMode || state.saving || rowLocked) return;

        const saveRowIndex = Number(state.rowIndex);
        state.setSaving(true);
        renderKeepScroll();
        let suppressExternalTableUpdate = false;
        let deferredToast = null;

        try {
            if (!Number.isInteger(saveRowIndex) || saveRowIndex < 0) {
                showInlineToast(container, t("保存失败：行索引无效"));
                return;
            }

            const dataRowIndex = saveRowIndex + 1;
            const updateData = {};
            const changedDraftEntries = [];
            let saveLockState;

            Object.entries(state.draftValues).forEach(([colKey, draft]) => {
                const rawColIndex = Number(colKey);
                if (Number.isNaN(rawColIndex)) return;

                if (shouldHideLeadingPlaceholder && rawColIndex === 0) return;
                if (typeof shouldSkipColumn === 'function' && shouldSkipColumn(rawColIndex)) return;

                const lockColIndex = toLockColIndex(rawColIndex);
                if (lockColIndex < 0) return;
                // 保存时才取最新锁；同一批草稿字段共用，不沿用渲染时的锁。
                saveLockState ??= getTableLockState(sheetKey);
                if (isTableCellLocked(sheetKey, rowIndexForLock, lockColIndex, saveLockState)) return;

                const header = rawHeaders[rawColIndex];
                if (header !== undefined && header !== null) {
                    updateData[String(header)] = draft;
                    changedDraftEntries.push([rawColIndex, draft]);
                }
            });

            if (changedDraftEntries.length === 0) {
                showInlineToast(container, t("没有需要保存的修改"));
                return;
            }

            if (!Array.isArray(rows) || !Array.isArray(rows[saveRowIndex])) {
                showInlineToast(container, t("保存失败：行索引超出范围"));
                return;
            }

            if (typeof updateTableRow !== 'function') {
                showInlineToast(container, t("保存失败：数据库行级更新接口不可用"));
                return;
            }

            const liveTableName = typeof getLiveTableName === 'function' ? String(getLiveTableName() || '').trim() : '';
            if (!liveTableName) {
                showInlineToast(container, t("保存失败：缺少表格名称"));
                return;
            }

            const enumValidationError = findFirstEnumValidationError({
                ddlFieldMetadata,
                data: updateData,
                valuesByRawIndex: Object.fromEntries(changedDraftEntries.map(([rawColIndex, draft]) => [rawColIndex, draft])),
                fieldIndexes: changedDraftEntries.map(([rawColIndex]) => rawColIndex),
            });
            if (enumValidationError) {
                const validationDiagnostics = typeof buildMutationDiagnostics === 'function'
                    ? buildMutationDiagnostics(updateData, {
                        operation: 'update',
                        validation: 'ddl-enum',
                        rowIndex: saveRowIndex,
                        dataRowIndex,
                        validationError: enumValidationError,
                    })
                    : {
                        sheetKey,
                        tableName: liveTableName,
                        rowIndex: saveRowIndex,
                        dataRowIndex,
                        validation: 'ddl-enum',
                        validationError: enumValidationError,
                    };
                logger.warn({
                    action: 'row.save.validation-failed',
                    message: '通用表详情保存前置校验失败',
                    context: validationDiagnostics,
                });
                showInlineToast(container, enumValidationError.message || t("保存失败：字段值不在允许范围内"));
                return;
            }

            const saveDiagnostics = () => (typeof buildMutationDiagnostics === 'function'
                ? buildMutationDiagnostics(updateData, {
                    operation: 'update',
                    rowIndex: saveRowIndex,
                    dataRowIndex,
                    changedColumns: changedDraftEntries.map(([rawColIndex]) => ({
                        rawColIndex,
                        header: String(rawHeaders[rawColIndex] ?? ''),
                    })),
                })
                : {
                    sheetKey,
                    tableName: liveTableName,
                    rowIndex: saveRowIndex,
                    dataRowIndex,
                    payloadKeys: Object.keys(updateData),
                });

            if (typeof runtime?.setSuppressExternalTableUpdate === 'function') {
                runtime.setSuppressExternalTableUpdate(true);
                suppressExternalTableUpdate = true;
            }

            const result = await updateTableRow(liveTableName, dataRowIndex, updateData);
            if (!isViewerActive()) return;

            if (result?.ok) {
                const refreshedFromSheet = typeof syncRowsFromSheet === 'function' && syncRowsFromSheet();
                state.clearPendingExternalTableUpdate?.();

                if (!refreshedFromSheet || !Array.isArray(rows[saveRowIndex])) {
                    state.returnToListMode();
                    deferredToast = {
                        message: refreshedFromSheet ? t("保存成功，但当前行已不存在，已返回列表") : t("保存成功，但刷新数据失败，已返回列表"),
                        warning: true,
                    };
                    return;
                }

                state.setEditMode(false);
                deferredToast = {
                    message: result.refreshed === false ? t("保存成功，但刷新投影失败") : t("保存成功"),
                    warning: result.refreshed === false,
                };
            } else {
                logger.warn({
                    action: 'row.save.failed',
                    message: '通用表详情保存失败',
                    context: {
                        ...saveDiagnostics(),
                        resultCode: result?.code || '',
                        resultMessage: result?.message || '',
                        persisted: result?.persisted,
                        refreshed: result?.refreshed,
                        repositoryDiagnostics: result?.diagnostics || null,
                    },
                });
                showInlineToast(container, t`保存失败：${result?.message || t("数据库行级更新失败")}`);
            }
        } catch (err) {
            logger.error({
                action: 'row.save',
                message: '详情行保存异常',
                context: { sheetKey, rowIndex: saveRowIndex },
                error: err,
            });
            if (isViewerActive()) {
                showInlineToast(container, t`保存异常: ${err?.message || t("未知错误")}`);
            }
        } finally {
            if (suppressExternalTableUpdate && typeof runtime?.setSuppressExternalTableUpdate === 'function') {
                runtime.setSuppressExternalTableUpdate(false);
            }
            if (isViewerActive()) {
                state.setSaving(false);
                renderKeepScroll();
                if (deferredToast) {
                    showInlineToast(container, deferredToast.message, deferredToast.warning);
                }
            }
        }
    }
}
