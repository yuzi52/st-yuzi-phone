import { t } from '../i18n/index.js';
import { asText } from '../utils/value-coercion.js';
import { getSheetKeys, getTableDataAsync, importTemplateFromDataViaApi } from '../phone-core/data-api.js';
import { pickJsonFile } from './utils.js';
import { clearFusionResult } from './runtime.js';
import { performFusionMerge, renderFusionCompare } from './compare-merge.js';
import {
    createBuiltinTheaterSourceModel,
    createDatabaseCurrentSourceModel,
    createLocalJsonSourceModel,
    validateFusionTemplate,
} from './source-model.js';

export function reportFusionError(message, error = null, deps = {}) {
    if (error) deps.Logger?.warn?.(`[phone-fusion] ${message}`, error);
    deps.showNotification?.(message, 'error');
}

function createRuntimeAdapter(runtime) {
    if (typeof runtime?.addEventListener === 'function') return runtime;
    const cleanups = [];
    return {
        addEventListener(target, type, handler, options) {
            if (typeof target?.addEventListener !== 'function' || typeof handler !== 'function') return () => {};
            target.addEventListener(type, handler, options);
            const cleanup = () => target.removeEventListener(type, handler, options);
            cleanups.push(cleanup);
            return cleanup;
        },
        registerCleanup(cleanup) {
            if (typeof cleanup === 'function') cleanups.push(cleanup);
            return () => {};
        },
        setTimeout(callback, delay) {
            const id = window.setTimeout(callback, delay);
            cleanups.push(() => window.clearTimeout(id));
            return id;
        },
        disposeFallback() {
            cleanups.splice(0).forEach((cleanup) => {
                try { cleanup(); } catch {}
            });
        },
    };
}

function getTemplateImportSuccessText(importResult, options) {
    const apiMessage = asText(importResult?.message);
    if (apiMessage) return apiMessage;
    const scopeLabel = (importResult?.scope || options.scope) === 'global' ? t('全局') : t('当前聊天');
    const presetName = asText(options.presetName);
    return presetName ? t`模板已导入${scopeLabel}预设：${presetName}` : t`模板已导入${scopeLabel}预设`;
}

export function createFusionInteractionController(deps = {}) {
    const { navigateBack, Logger, showNotification, runtime } = deps;
    const runtimeApi = createRuntimeAdapter(runtime);
    const errorDeps = { Logger, showNotification };
    let sourceA = null;
    let sourceB = null;
    let sourceAName = '';
    let sourceBName = '';

    const tryRenderCompare = container => renderFusionCompare(container, sourceA, sourceB);
    const performMerge = container => performFusionMerge(container, sourceA, sourceB);

    const setSource = (container, slot, source, label) => {
        if (slot === 'A') {
            sourceA = source;
            sourceAName = label;
        } else {
            sourceB = source;
            sourceBName = label;
        }
        clearFusionResult(container);
        const slotKey = slot.toLowerCase();
        const nameEl = container.querySelector(`#phone-fname-${slotKey}`);
        if (nameEl) nameEl.textContent = label;
        container.querySelector(`#phone-source-${slotKey}`)?.classList.add('phone-fusion-imported');
        tryRenderCompare(container);
    };

    const bind = (container) => {
        if (!(container instanceof HTMLElement)) return () => {};

        const bindImport = slot => () => pickJsonFile(
            (obj, name) => setSource(container, slot, createLocalJsonSourceModel(obj, name), name),
            (message, error) => reportFusionError(message, error, errorDeps),
            runtimeApi,
        );

        const onUseCurrentDatabaseB = async () => {
            try {
                const rawData = await getTableDataAsync();
                const sheetCount = getSheetKeys(rawData).length;
                if (!rawData || sheetCount === 0) {
                    reportFusionError(t('当前数据库表格为空，无法作为模板 B 来源'), null, errorDeps);
                    return;
                }
                setSource(
                    container,
                    'B',
                    createDatabaseCurrentSourceModel(rawData, { name: t('当前数据库表格') }),
                    t`当前数据库表格（${sheetCount} 张）`,
                );
            } catch (error) {
                reportFusionError(t('读取当前数据库表格失败'), error, errorDeps);
            }
        };

        const onImportTemplate = async () => {
            const importButton = container.querySelector('#phone-fusion-import-template');
            if (importButton?.disabled) return;
            if (importButton) importButton.disabled = true;
            try {
                const mergeResult = performMerge(container);
                if (!mergeResult || mergeResult.sheetCount === 0) {
                    reportFusionError(t('没有可导入的合并表格，请先选择至少一个有效表格'), null, errorDeps);
                    return;
                }
                const validation = validateFusionTemplate(mergeResult.mergedTemplate, { name: t('合并模板') });
                if (!validation.templateImportable) {
                    reportFusionError(t`合并结果未通过模板导入校验：${validation.invalidReason || t('存在无效表格')}`, null, errorDeps);
                    return;
                }
                const importOptions = {
                    scope: container.querySelector('#phone-fusion-template-scope')?.value === 'global' ? 'global' : 'chat',
                    presetName: asText(container.querySelector('#phone-fusion-template-preset-name')?.value),
                };
                const importResult = await importTemplateFromDataViaApi(mergeResult.mergedTemplate, importOptions);
                if (!importResult.ok) {
                    reportFusionError(t`导入模板失败：${importResult.message || importResult.code || t('数据库 API 未确认成功')}`, importResult.error, errorDeps);
                    return;
                }
                showNotification?.(getTemplateImportSuccessText(importResult, importOptions), 'success');
            } finally {
                if (importButton) importButton.disabled = false;
            }
        };

        const listeners = [
            ['.phone-nav-back', 'click', navigateBack],
            ['#phone-use-builtin-a', 'click', () => setSource(container, 'A', createBuiltinTheaterSourceModel(), t('内置小剧场+纪要表'))],
            ['#phone-use-current-db-b', 'click', onUseCurrentDatabaseB],
            ['#phone-import-a', 'click', bindImport('A')],
            ['#phone-import-b', 'click', bindImport('B')],
            ['#phone-fusion-compare', 'change', () => clearFusionResult(container)],
            ['#phone-fusion-merge', 'click', () => performMerge(container)],
            ['#phone-fusion-import-template', 'click', onImportTemplate],
        ];
        listeners.forEach(([selector, type, handler]) => {
            runtimeApi.addEventListener(container.querySelector(selector), type, handler);
        });

        const cleanup = () => runtimeApi.disposeFallback?.();
        runtimeApi.registerCleanup?.(cleanup);
        return cleanup;
    };

    const reset = () => {
        sourceA = null;
        sourceB = null;
        sourceAName = '';
        sourceBName = '';
    };

    return {
        bind,
        reset,
        tryRenderCompare,
        performMerge,
        getState: () => ({ sourceA, sourceB, sourceAName, sourceBName }),
    };
}
