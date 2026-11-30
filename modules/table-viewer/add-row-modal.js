import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { PHONE_ICONS } from '../phone-home/icons.js';
import { dispatchTableUpdated, refreshTableProjection } from '../phone-core/table-support.js';
import { sleep } from '../phone-core/db-bridge.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';
import { EventManager } from '../utils/event-manager.js';
import { shouldSkipAutoManagedColumn } from '../utils/table-column-metadata.js';
import { createDdlFieldMetadata, findFirstEnumValidationError, getDdlFieldMetadataForIndex } from './ddl-field-metadata.js';
import { resolveViewerRuntime } from './runtime.js';

const logger = Logger.withScope({ scope: 'table-viewer/add-row-modal', feature: 'table-viewer' });

function syncRowsFromSheetSnapshot(rows, rawData, sheetKey) {
    const safeSheetKey = String(sheetKey || '').trim();
    const sheet = rawData && typeof rawData === 'object' && safeSheetKey
        ? rawData[safeSheetKey]
        : null;
    const content = Array.isArray(sheet?.content) ? sheet.content : null;
    if (content) {
        rows.length = 0;
        rows.push(...content.slice(1));
    }
    return {
        sheetKey: safeSheetKey,
        found: !!sheet,
        tableName: String(sheet?.name || ''),
        contentLength: content ? content.length : null,
        rowCount: content ? Math.max(0, content.length - 1) : null,
    };
}

function shouldSkipAddRowField(headers, rawHeaders, idx, shouldHideLeadingPlaceholder) {
    return shouldSkipAutoManagedColumn({
        headers,
        rawHeaders,
        colIndex: idx,
        hideLeadingPlaceholder: shouldHideLeadingPlaceholder,
    });
}

function buildOptimisticRow(headers = [], rawHeaders = [], data = {}) {
    const firstRawHeader = String(rawHeaders[0] ?? '').trim();
    const shouldHideLeadingPlaceholder = firstRawHeader === '';

    return headers.map((header, idx) => {
        if (shouldSkipAddRowField(headers, rawHeaders, idx, shouldHideLeadingPlaceholder)) {
            return '';
        }

        const key = String(header);
        return Object.prototype.hasOwnProperty.call(data, key)
            ? String(data[key] ?? '')
            : '';
    });
}

function isRuntimeDisposed(runtime) {
    return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
}

function isRuntimeActive(runtime) {
    return !isRuntimeDisposed(runtime);
}

function buildAddRowFieldControlHtml(field) {
    const fieldMetadata = field.fieldMetadata;
    if (fieldMetadata?.type === 'enum' && Array.isArray(fieldMetadata.options) && fieldMetadata.options.length > 0) {
        return `
            <select class="phone-modal-field-input" data-field-idx="${escapeHtmlAttr(String(field.rawIdx))}" data-field-control="select">
                <option value="">${t`请选择${escapeHtml(field.header)}`}</option>
                ${fieldMetadata.options.map((option) => `<option value="${escapeHtmlAttr(option)}">${escapeHtml(option)}</option>`).join('')}
            </select>
        `;
    }

    return `<textarea class="phone-modal-field-input" data-field-idx="${escapeHtmlAttr(String(field.rawIdx))}" data-field-control="textarea" placeholder="${t`请输入${escapeHtml(field.header)}`}" rows="1"></textarea>`;
}

function hasMappedDdlFields(ddlFieldMetadata) {
    return !!(
        ddlFieldMetadata?.byRawIndex
        && typeof ddlFieldMetadata.byRawIndex === 'object'
        && Object.keys(ddlFieldMetadata.byRawIndex).length > 0
    );
}

function resolveAddRowDdlFieldMetadata(options = {}) {
    const {
        ddlFieldMetadata,
        getTableData,
        sheetKey = '',
        headers = [],
        rawHeaders = [],
    } = options;

    if (hasMappedDdlFields(ddlFieldMetadata)) {
        return ddlFieldMetadata;
    }

    if (typeof getTableData !== 'function') {
        return ddlFieldMetadata || createDdlFieldMetadata({ headers, rawHeaders });
    }

    let rawData = null;
    try {
        rawData = getTableData();
    } catch (error) {
        logger.warn({
            action: 'add-row.ddl-metadata-fallback.failed',
            message: '新增弹窗读取表格快照以解析 DDL 元数据失败',
            context: { sheetKey: String(sheetKey || '') },
            error,
        });
        return ddlFieldMetadata || createDdlFieldMetadata({ headers, rawHeaders });
    }

    const safeSheetKey = String(sheetKey || '').trim();
    const sheet = rawData && typeof rawData === 'object' && safeSheetKey
        ? rawData[safeSheetKey]
        : null;
    const ddl = String(sheet?.sourceData?.ddl || '');

    if (!ddl.trim()) {
        return ddlFieldMetadata || createDdlFieldMetadata({ headers, rawHeaders });
    }

    return createDdlFieldMetadata({
        ddl,
        headers,
        rawHeaders,
    });
}

async function reconcileInsertedRow(options = {}) {
    const {
        sheetKey = '',
        initialSummary,
        rows = [],
        state,
        getTableData,
        getTableLockState,
        renderKeepScroll,
        expectedMinRowCount = 0,
        viewerRuntime,
    } = options;

    const retryWaits = [120, 260, 480];
    let latestSummary = initialSummary;
    let reachedExpected = Number.isInteger(latestSummary.rowCount) && latestSummary.rowCount >= expectedMinRowCount;
    let recoveryRefreshed = false;

    const syncLatestRows = () => {
        latestSummary = syncRowsFromSheetSnapshot(rows, getTableData(), sheetKey);
        if (latestSummary.rowCount === null) return false;
        if (state) {
            state.syncLockState(getTableLockState(sheetKey));
            renderKeepScroll();
        }
        return latestSummary.rowCount >= expectedMinRowCount;
    };

    for (const waitMs of retryWaits) {
        if (reachedExpected) break;
        await sleep(waitMs);
        if (!isRuntimeActive(viewerRuntime)) {
            return {
                reachedExpected,
                latestSummary,
                aborted: true,
                recoveryRefreshed,
            };
        }

        reachedExpected = syncLatestRows();
    }

    if (!reachedExpected && isRuntimeActive(viewerRuntime)) {
        recoveryRefreshed = await refreshTableProjection();
        if (!isRuntimeActive(viewerRuntime)) {
            return {
                reachedExpected,
                latestSummary,
                aborted: true,
                recoveryRefreshed,
            };
        }

        reachedExpected = syncLatestRows();
    }

    if (isRuntimeActive(viewerRuntime)) {
        dispatchTableUpdated(sheetKey);
    }

    return {
        reachedExpected,
        latestSummary,
        recoveryRefreshed,
    };
}

export function showGenericAddRowModal(options = {}) {
    const {
        addRowModalId = 'phone-add-row-modal',
        headers = [],
        rawHeaders = [],
        tableName = '',
        sheetKey = '',
        rows = [],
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
        viewerRuntime: providedViewerRuntime,
    } = options;

    const refreshAfterDataMutation = typeof refreshListAfterDataMutation === 'function'
        ? refreshListAfterDataMutation
        : renderKeepScroll;

    if (!(container instanceof HTMLElement) || !state) return;
    if (typeof insertTableRow !== 'function' || typeof getTableData !== 'function' || typeof getTableLockState !== 'function') return;
    if (typeof showInlineToast !== 'function' || typeof refreshAfterDataMutation !== 'function') return;

    const viewerRuntime = providedViewerRuntime && typeof providedViewerRuntime === 'object'
        ? providedViewerRuntime
        : resolveViewerRuntime(container);
    const isViewerActive = () => isRuntimeActive(viewerRuntime);
    const setManagedTimeout = viewerRuntime && typeof viewerRuntime.setTimeout === 'function'
        ? viewerRuntime.setTimeout.bind(viewerRuntime)
        : window.setTimeout.bind(window);
    const clearManagedTimeout = viewerRuntime && typeof viewerRuntime.clearTimeout === 'function'
        ? viewerRuntime.clearTimeout.bind(viewerRuntime)
        : window.clearTimeout.bind(window);

    const candidateMountRoot = container.matches('.phone-app-page')
        ? container
        : (container.querySelector('.phone-app-page') || container.closest('.phone-app-page') || document.body);
    const mountRoot = candidateMountRoot instanceof HTMLElement && candidateMountRoot.isConnected
        ? candidateMountRoot
        : document.body;
    const overlayModeClass = mountRoot === document.body ? 'phone-modal-overlay-fixed' : 'phone-modal-overlay-local';

    if (state.lockManageMode || state.deleteManageMode) {
        state.clearListManageModes();
    }

    const existingModal = document.getElementById(addRowModalId);
    if (existingModal) {
        const existingModalAny = /** @type {any} */ (existingModal);
        if (typeof existingModalAny.__yuziCleanup === 'function') {
            existingModalAny.__yuziCleanup();
        } else {
            existingModal.remove();
        }
    }

    const modal = document.createElement('div');
    const modalAny = /** @type {any} */ (modal);
    modal.id = addRowModalId;
    modal.className = `phone-modal-overlay ${overlayModeClass}`;
    const modalEventManager = new EventManager();
    let focusTimerId = null;
    let closeTimerId = null;
    let modalClosed = false;

    const firstRawHeader = String(rawHeaders[0] ?? '').trim();
    const shouldHideLeadingPlaceholder = firstRawHeader === '';
    const effectiveDdlFieldMetadata = resolveAddRowDdlFieldMetadata({
        ddlFieldMetadata,
        getTableData,
        sheetKey,
        headers,
        rawHeaders,
    });

    const editableFields = [];
    headers.forEach((header, idx) => {
        if (shouldSkipAddRowField(headers, rawHeaders, idx, shouldHideLeadingPlaceholder)) {
            return;
        }
        editableFields.push({
            header,
            rawIdx: idx,
            fieldMetadata: getDdlFieldMetadataForIndex(effectiveDdlFieldMetadata, idx),
        });
    });

    const draftData = {};

    modal.innerHTML = `
        <div class="phone-modal-content">
            <div class="phone-modal-header">
                <span class="phone-modal-title">${t`新增条目`}</span>
                <button type="button" class="phone-modal-close" id="phone-modal-close-btn">${PHONE_ICONS.close || '×'}</button>
            </div>
            <div class="phone-modal-body">
                ${editableFields.map((field) => `
                    <div class="phone-modal-field">
                        <label class="phone-modal-field-label">${escapeHtml(field.header)}</label>
                        ${buildAddRowFieldControlHtml(field)}
                    </div>
                `).join('')}
            </div>
            <div class="phone-modal-footer">
                <button type="button" class="phone-modal-btn phone-modal-btn-cancel" id="phone-modal-cancel-btn">${t`取消`}</button>
                <button type="button" class="phone-modal-btn phone-modal-btn-confirm" id="phone-modal-confirm-btn">${t`确定`}</button>
            </div>
        </div>
    `;

    mountRoot.appendChild(modal);

    const closeModal = () => {
        if (modalClosed) return;
        modalClosed = true;
        modalEventManager.dispose();
        if (focusTimerId !== null) {
            clearManagedTimeout(focusTimerId);
            focusTimerId = null;
        }
        if (closeTimerId !== null) {
            clearManagedTimeout(closeTimerId);
            closeTimerId = null;
        }
        if (modalAny.__yuziCleanup === closeModal) {
            delete modalAny.__yuziCleanup;
        }
        modal.classList.remove('show');
        closeTimerId = setManagedTimeout(() => {
            modal.remove();
            closeTimerId = null;
        }, 200);
    };
    modalAny.__yuziCleanup = closeModal;

    const firstInput = /** @type {HTMLTextAreaElement | HTMLSelectElement | null} */ (modal.querySelector('.phone-modal-field-input'));
    if (firstInput) {
        focusTimerId = setManagedTimeout(() => {
            focusTimerId = null;
            if (modal.isConnected) {
                firstInput.focus();
            }
        }, 100);
    }

    modalEventManager.add(modal.querySelector('#phone-modal-close-btn'), 'click', closeModal);
    modalEventManager.add(modal.querySelector('#phone-modal-cancel-btn'), 'click', closeModal);
    modalEventManager.add(modal, 'click', (e) => {
        if (e.target === modal) closeModal();
    });

    const handleEsc = (e) => {
        if (e.key === 'Escape') {
            closeModal();
        }
    };
    modalEventManager.add(document, 'keydown', handleEsc);

    modal.querySelectorAll('.phone-modal-field-input').forEach((inputNode) => {
        const input = /** @type {HTMLTextAreaElement | HTMLSelectElement} */ (inputNode);
        const syncDraftValue = () => {
            const idx = Number(input.getAttribute('data-field-idx'));
            if (!Number.isNaN(idx)) {
                draftData[idx] = input.value;
            }
        };
        if (input instanceof HTMLTextAreaElement) {
            modalEventManager.add(input, 'input', () => {
                syncDraftValue();
                input.style.height = 'auto';
                input.style.height = Math.min(input.scrollHeight, 120) + 'px';
            });
            return;
        }

        modalEventManager.add(input, 'change', syncDraftValue);
    });

    modalEventManager.add(modal.querySelector('#phone-modal-confirm-btn'), 'click', async () => {
        const confirmBtn = /** @type {HTMLButtonElement | null} */ (modal.querySelector('#phone-modal-confirm-btn'));
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = t("添加中...");
        }

        try {
            const newData = {};
            headers.forEach((header, idx) => {
                if (shouldSkipAddRowField(headers, rawHeaders, idx, shouldHideLeadingPlaceholder)) {
                    return;
                }
                const value = draftData[idx] ?? '';
                newData[String(header)] = value;
            });

            const enumValidationError = findFirstEnumValidationError({
                ddlFieldMetadata: effectiveDdlFieldMetadata,
                data: newData,
                valuesByRawIndex: draftData,
                fieldIndexes: editableFields.map((field) => field.rawIdx),
            });
            if (enumValidationError) {
                const validationDiagnostics = typeof buildMutationDiagnostics === 'function'
                    ? buildMutationDiagnostics(newData, {
                        operation: 'insert',
                        validation: 'ddl-enum',
                        validationError: enumValidationError,
                    })
                    : {
                        sheetKey,
                        tableName,
                        validation: 'ddl-enum',
                        validationError: enumValidationError,
                    };
                logger.warn({
                    action: 'add-row.validation-failed',
                    message: '通用表新增前置校验失败',
                    context: validationDiagnostics,
                });
                showInlineToast(container, enumValidationError.message || t("新增失败：字段值不在允许范围内"));
                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = t("确定");
                }
                return;
            }

            const submissionDiagnostics = () => (typeof buildMutationDiagnostics === 'function'
                ? buildMutationDiagnostics(newData, {
                    operation: 'insert',
                    editableFields: editableFields.map((field) => ({
                        header: String(field.header || ''),
                        rawIdx: field.rawIdx,
                    })),
                })
                : {
                    sheetKey,
                    tableName,
                    payloadKeys: Object.keys(newData),
                });

            const localRowsBefore = rows.length;
            const result = await insertTableRow(tableName, newData);
            if (!isViewerActive()) return;

            if (result.ok) {
                closeModal();

                const expectedMinRowCount = Number.isInteger(result.rowIndex) && result.rowIndex > 0
                    ? result.rowIndex
                    : localRowsBefore + 1;
                // 对账只认数据库返回的行数，不把下面临时展示的行算进去。
                const initialSummary = syncRowsFromSheetSnapshot(rows, getTableData(), sheetKey);

                if (rows.length < expectedMinRowCount) {
                    rows.push(buildOptimisticRow(headers, rawHeaders, newData));
                }

                state.syncLockState(getTableLockState(sheetKey));
                refreshAfterDataMutation();
                const successMessage = result.persisted === false
                    ? t("新增成功，但持久化或刷新未确认，稍后会自动对账")
                    : t("新增成功");
                showInlineToast(container, successMessage, result.persisted === false || result.refreshed === false);

                Promise.resolve(reconcileInsertedRow({
                    sheetKey,
                    initialSummary,
                    rows,
                    state,
                    getTableData,
                    getTableLockState,
                    renderKeepScroll: refreshAfterDataMutation,
                    expectedMinRowCount,
                    viewerRuntime,
                })).catch((reconcileError) => {
                    logger.warn({
                        action: 'add-row.reconcile-error',
                        message: '新增后对账同步失败',
                        context: {
                            tableName,
                            sheetKey,
                            rowIndex: result.rowIndex,
                            expectedMinRowCount,
                        },
                        error: reconcileError,
                    });
                });
            } else {
                logger.warn({
                    action: 'add-row.failed',
                    message: '通用表新增失败',
                    context: {
                        ...submissionDiagnostics(),
                        resultCode: result?.code || '',
                        resultMessage: result?.message || '',
                        rawRowIndex: result?.rawRowIndex,
                        persisted: result?.persisted,
                        refreshed: result?.refreshed,
                        repositoryDiagnostics: result?.diagnostics || null,
                    },
                });
                const failureParts = [];
                if (result?.message) failureParts.push(result.message);
                if (result?.code && result.code !== 'failed') failureParts.push(t`错误码：${result.code}`);
                if (Number.isInteger(result?.rawRowIndex)) failureParts.push(t`insertRow返回：${result.rawRowIndex}`);
                if (result?.persisted === false) failureParts.push(t("写入未确认"));
                if (result?.refreshed === false) failureParts.push(t("刷新未确认"));
                const failureMessage = failureParts.length > 0 ? failureParts.join('；') : t("未知错误");
                showInlineToast(container, t`新增失败: ${failureMessage}`);
                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = t("确定");
                }
            }
        } catch (err) {
            logger.warn({
                action: 'add-row.exception',
                message: '新增条目流程异常',
                context: {
                    tableName,
                    sheetKey,
                },
                error: err,
            });
            if (!isViewerActive()) return;
            showInlineToast(container, t`新增异常: ${err?.message || t("未知错误")}`);
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.textContent = t("确定");
            }
        }
    });

    requestAnimationFrame(() => {
        modal.classList.add('show');
    });
}
