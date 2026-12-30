import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { PHONE_ICONS } from '../phone-home/icons.js';
import { dispatchTableUpdated, refreshTableProjection } from '../phone-core/table-support.js';
import { sleep } from '../phone-core/db-bridge.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { shouldSkipAutoManagedColumn } from '../utils/table-column-metadata.js';
import { findFirstEnumValidationError, getDdlFieldMetadataForIndex, resolveDdlFieldMetadata } from './ddl-field-metadata.js';
import { resolveViewerRuntime } from './runtime.js';

const logger = Logger.withScope({ scope: 'table-viewer/add-row-modal', feature: 'table-viewer' });

function syncRowsFromSheetSnapshot(rows, rawData, sheetKey) {
    const safeSheetKey = String(sheetKey || '').trim();
    const sheet = rawData && typeof rawData === 'object' && safeSheetKey ? rawData[safeSheetKey] : null;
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

const shouldSkipAddRowField = (headers, rawHeaders, idx, hideLeadingPlaceholder) => shouldSkipAutoManagedColumn({
    headers, rawHeaders, colIndex: idx, hideLeadingPlaceholder,
});

function buildOptimisticRow(headers = [], rawHeaders = [], data = {}) {
    const hideLeading = String(rawHeaders[0] ?? '').trim() === '';
    return headers.map((header, idx) => (
        shouldSkipAddRowField(headers, rawHeaders, idx, hideLeading)
            ? ''
            : (Object.prototype.hasOwnProperty.call(data, String(header)) ? String(data[String(header)] ?? '') : '')
    ));
}

function isRuntimeDisposed(runtime) {
    return !!(runtime && typeof runtime.isDisposed === 'function' && runtime.isDisposed());
}

const isRuntimeActive = runtime => !isRuntimeDisposed(runtime);

function buildAddRowFieldControlHtml(field) {
    const meta = field.fieldMetadata;
    const idxAttr = escapeHtmlAttr(String(field.rawIdx));
    if (meta?.type === 'enum' && Array.isArray(meta.options) && meta.options.length > 0) {
        return `<select class="phone-modal-field-input" data-field-idx="${idxAttr}" data-field-control="select">
            <option value="">${t("请选择")}</option>
            ${meta.options.map(option => `<option value="${escapeHtmlAttr(option)}">${escapeHtml(option)}</option>`).join('')}
        </select>`;
    }
    return `<textarea class="phone-modal-field-input" data-field-idx="${idxAttr}" data-field-control="textarea" rows="1"></textarea>`;
}

async function reconcileInsertedRow({
    sheetKey = '', initialSummary, rows = [], getTableData, refreshAfterDataMutation, expectedMinRowCount = 0, viewerRuntime,
} = {}) {
    const retryWaits = [120, 260, 480];
    let latestSummary = initialSummary;
    let reachedExpected = Number.isInteger(latestSummary.rowCount) && latestSummary.rowCount >= expectedMinRowCount;
    let recoveryRefreshed = false;

    const syncLatestRows = () => {
        latestSummary = syncRowsFromSheetSnapshot(rows, getTableData(), sheetKey);
        if (latestSummary.rowCount === null) return false;
        refreshAfterDataMutation();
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
            return { reachedExpected, latestSummary, aborted: true, recoveryRefreshed };
        }
        reachedExpected = syncLatestRows();
    }

    if (isRuntimeActive(viewerRuntime)) dispatchTableUpdated(sheetKey);
    return { reachedExpected, latestSummary, recoveryRefreshed };
}

export function showGenericAddRowModal(options = {}) {
    const {
        addRowModalId = 'phone-add-row-modal', headers = [], rawHeaders = [], tableName = '', sheetKey = '',
        rows = [], ddlFieldMetadata, state, container, insertTableRow, getTableData, buildMutationDiagnostics,
        showInlineToast, renderKeepScroll, refreshListAfterDataMutation, viewerRuntime: providedViewerRuntime,
    } = options;

    const refreshAfterDataMutation = typeof refreshListAfterDataMutation === 'function' ? refreshListAfterDataMutation : renderKeepScroll;
    if (!(container instanceof HTMLElement) || !state || typeof insertTableRow !== 'function'
        || typeof getTableData !== 'function' || typeof showInlineToast !== 'function'
        || typeof refreshAfterDataMutation !== 'function') return;

    const viewerRuntime = providedViewerRuntime && typeof providedViewerRuntime === 'object'
        ? providedViewerRuntime
        : resolveViewerRuntime(container);
    const isViewerActive = () => isRuntimeActive(viewerRuntime);
    const setManagedTimeout = typeof viewerRuntime?.setTimeout === 'function' ? viewerRuntime.setTimeout.bind(viewerRuntime) : window.setTimeout.bind(window);
    if (!isViewerActive()) return;

    const candidateRoot = container.matches('.phone-app-page')
        ? container
        : (container.querySelector('.phone-app-page') || container.closest('.phone-app-page') || document.body);
    const mountRoot = candidateRoot instanceof HTMLElement && candidateRoot.isConnected ? candidateRoot : document.body;
    const overlayModeClass = mountRoot === document.body ? 'phone-modal-overlay-fixed' : 'phone-modal-overlay-local';

    if (state.lockManageMode || state.deleteManageMode) state.clearListManageModes();

    const existingModal = /** @type {any} */ (document.getElementById(addRowModalId));
    if (existingModal) {
        if (typeof existingModal.__yuziCleanup === 'function') existingModal.__yuziCleanup();
        else existingModal.remove();
    }

    const modal = document.createElement('div');
    const modalAny = /** @type {any} */ (modal);
    modal.id = addRowModalId;
    modal.className = `phone-modal-overlay yuzi-table-add-row-modal ${overlayModeClass}`;
    const modalRuntime = createRuntimeScope('table-viewer:add-row');

    const shouldHideLeadingPlaceholder = String(rawHeaders[0] ?? '').trim() === '';
    const effectiveDdlFieldMetadata = resolveDdlFieldMetadata({
        ddlFieldMetadata, sheetKey, headers, rawHeaders, getTableData,
        onReadError: error => logger.warn({
            action: 'add-row.ddl-metadata-fallback.failed',
            message: '新增弹窗读取表格快照以解析 DDL 元数据失败',
            context: { sheetKey: String(sheetKey || '') },
            error,
        }),
    });

    const editableFields = headers.reduce((list, header, idx) => {
        if (!shouldSkipAddRowField(headers, rawHeaders, idx, shouldHideLeadingPlaceholder)) {
            list.push({
                header,
                rawIdx: idx,
                fieldMetadata: getDdlFieldMetadataForIndex(effectiveDdlFieldMetadata, idx),
            });
        }
        return list;
    }, []);
    const draftData = {};

    modal.innerHTML = `
        <div class="phone-modal-content phone-confirm-dialog">
            <div class="phone-modal-header">
                <span class="phone-modal-title">${t`新增条目`}</span>
                <button type="button" class="phone-modal-close" id="phone-modal-close-btn">${PHONE_ICONS.close || '×'}</button>
            </div>
            <div class="phone-modal-body">
                ${editableFields.map(field => `
                    <label class="phone-modal-field">
                        <span class="phone-modal-field-label">${escapeHtml(field.header)}</span>
                        ${buildAddRowFieldControlHtml(field)}
                    </label>
                `).join('')}
            </div>
            <div class="phone-modal-footer">
                <button type="button" class="phone-modal-btn phone-modal-btn-cancel" id="phone-modal-cancel-btn">${t`取消`}</button>
                <button type="button" class="phone-modal-btn phone-modal-btn-confirm" id="phone-modal-confirm-btn">${t`确定`}</button>
            </div>
        </div>
    `;
    mountRoot.appendChild(modal);

    const removeModal = () => {
        modalRuntime.dispose();
        unregister?.();
        delete modalAny.__yuziCleanup;
        modal.remove();
    };
    const unregister = viewerRuntime?.registerCleanup?.(removeModal);
    modalAny.__yuziCleanup = removeModal;
    const closeModal = () => {
        if (modalRuntime.isDisposed()) return;
        modalRuntime.dispose();
        modal.classList.remove('show');
        setManagedTimeout(removeModal, 200);
    };

    const firstInput = /** @type {HTMLTextAreaElement | HTMLSelectElement | null} */ (modal.querySelector('.phone-modal-field-input'));
    if (firstInput) {
        modalRuntime.setTimeout(() => {
            if (modal.isConnected) firstInput.focus();
        }, 100);
    }

    modalRuntime.addEventListener(modal.querySelector('#phone-modal-close-btn'), 'click', closeModal);
    modalRuntime.addEventListener(modal.querySelector('#phone-modal-cancel-btn'), 'click', closeModal);
    modalRuntime.addEventListener(modal, 'click', e => { if (e.target === modal) closeModal(); });
    modalRuntime.addEventListener(document, 'keydown', e => { if (e.key === 'Escape') closeModal(); });

    modal.querySelectorAll('.phone-modal-field-input').forEach((inputNode) => {
        const input = /** @type {HTMLTextAreaElement | HTMLSelectElement} */ (inputNode);
        const syncDraftValue = () => {
            const idx = Number(input.getAttribute('data-field-idx'));
            if (!Number.isNaN(idx)) draftData[idx] = input.value;
        };
        if (input instanceof HTMLTextAreaElement) {
            modalRuntime.addEventListener(input, 'input', () => {
                syncDraftValue();
                input.style.height = 'auto';
                input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
            });
            return;
        }
        modalRuntime.addEventListener(input, 'change', syncDraftValue);
    });

    const resetConfirmBtn = (btn) => {
        if (!btn) return;
        btn.disabled = false;
        btn.textContent = t("确定");
    };

    modalRuntime.addEventListener(modal.querySelector('#phone-modal-confirm-btn'), 'click', async () => {
        const confirmBtn = /** @type {HTMLButtonElement | null} */ (modal.querySelector('#phone-modal-confirm-btn'));
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = t("添加中...");
        }

        try {
            const newData = Object.fromEntries(editableFields.map(field => [String(field.header), draftData[field.rawIdx] ?? '']));
            const enumValidationError = findFirstEnumValidationError({
                ddlFieldMetadata: effectiveDdlFieldMetadata,
                data: newData,
                valuesByRawIndex: draftData,
                fieldIndexes: editableFields.map(field => field.rawIdx),
            });
            if (enumValidationError) {
                const extra = { operation: 'insert', validation: 'ddl-enum', validationError: enumValidationError };
                logger.warn({
                    action: 'add-row.validation-failed',
                    message: '通用表新增前置校验失败',
                    context: typeof buildMutationDiagnostics === 'function' ? buildMutationDiagnostics(newData, extra) : { sheetKey, tableName, ...extra },
                });
                showInlineToast(container, enumValidationError.message || t("新增失败：字段值不在允许范围内"));
                resetConfirmBtn(confirmBtn);
                return;
            }

            const localRowsBefore = rows.length;
            const result = await insertTableRow(tableName, newData);
            if (!isViewerActive()) return;

            if (result.ok) {
                closeModal();
                const expectedMinRowCount = Number.isInteger(result.rowIndex) && result.rowIndex > 0 ? result.rowIndex : localRowsBefore + 1;
                const initialSummary = syncRowsFromSheetSnapshot(rows, getTableData(), sheetKey);
                if (rows.length < expectedMinRowCount) rows.push(buildOptimisticRow(headers, rawHeaders, newData));

                refreshAfterDataMutation();
                showInlineToast(
                    container,
                    result.persisted === false ? t("新增成功，但持久化或刷新未确认，稍后会自动对账") : t("新增成功"),
                    result.persisted === false || result.refreshed === false,
                );

                Promise.resolve(reconcileInsertedRow({
                    sheetKey,
                    initialSummary,
                    rows,
                    getTableData,
                    refreshAfterDataMutation,
                    expectedMinRowCount,
                    viewerRuntime,
                })).catch((reconcileError) => {
                    logger.warn({
                        action: 'add-row.reconcile-error',
                        message: '新增后对账同步失败',
                        context: { tableName, sheetKey, rowIndex: result.rowIndex, expectedMinRowCount },
                        error: reconcileError,
                    });
                });
            } else {
                const diagnostics = typeof buildMutationDiagnostics === 'function'
                    ? buildMutationDiagnostics(newData, {
                        operation: 'insert',
                        editableFields: editableFields.map(f => ({ header: String(f.header || ''), rawIdx: f.rawIdx })),
                    })
                    : { sheetKey, tableName, payloadKeys: Object.keys(newData) };
                logger.warn({
                    action: 'add-row.failed',
                    message: '通用表新增失败',
                    context: {
                        ...diagnostics,
                        resultCode: result?.code || '',
                        resultMessage: result?.message || '',
                        rawRowIndex: result?.rawRowIndex,
                        persisted: result?.persisted,
                        refreshed: result?.refreshed,
                        repositoryDiagnostics: result?.diagnostics || null,
                    },
                });
                const failureParts = [
                    result?.message,
                    result?.code && result.code !== 'failed' ? t`错误码：${result.code}` : '',
                    Number.isInteger(result?.rawRowIndex) ? t`insertRow返回：${result.rawRowIndex}` : '',
                    result?.persisted === false ? t("写入未确认") : '',
                    result?.refreshed === false ? t("刷新未确认") : '',
                ].filter(Boolean);
                showInlineToast(container, t`新增失败: ${failureParts.join('；') || t("未知错误")}`);
                resetConfirmBtn(confirmBtn);
            }
        } catch (err) {
            logger.warn({ action: 'add-row.exception', message: '新增条目流程异常', context: { tableName, sheetKey }, error: err });
            if (!isViewerActive()) return;
            showInlineToast(container, t`新增异常: ${err?.message || t("未知错误")}`);
            resetConfirmBtn(confirmBtn);
        }
    });

    modalRuntime.requestAnimationFrame(() => modal.classList.add('show'));
}
