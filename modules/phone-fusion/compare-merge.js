import { t } from '../i18n/index.js';
import { isRecord } from '../utils/value-coercion.js';
import {
    buildFusionCompareHtml,
    buildFusionCompareRowHtml,
    buildFusionEmptyResultHtml,
    buildFusionSuccessResultHtml,
} from './templates.js';
import { createLocalJsonSourceModel } from './source-model.js';
import {
    FUSION_CONFLICT_STRATEGIES,
    buildMergedFusionTemplate,
    buildFusionSelectionModel,
    getFusionConflictGroupKey,
} from './merge-model.js';
import { clearFusionResult, setFusionDownloadUrl } from './runtime.js';

function createLegacyCompatibleSourceModel(rawTemplate, fallbackName) {
    const source = createLocalJsonSourceModel(rawTemplate, fallbackName);
    if (source.hasValidSheets) return source;
    const sheets = Object.keys(rawTemplate || {})
        .filter(key => key.startsWith('sheet_') && isRecord(rawTemplate[key]))
        .map(key => ({
            key,
            name: rawTemplate[key].name || key,
            valid: true,
            sheet: rawTemplate[key],
        }));
    return { ...source, sheets, hasValidSheets: sheets.length > 0, sourceUsable: sheets.length > 0 };
}

function createSourceEntries(sourceA, sourceB) {
    return [
        ['A', sourceA, t('模板 A')],
        ['B', sourceB, t('模板 B')],
    ]
        .filter(([, source]) => Boolean(source))
        .map(([origin, source, fallbackName]) => ({
            origin,
            source: isRecord(source) && Array.isArray(source.sheets)
                ? source
                : createLegacyCompatibleSourceModel(source, fallbackName),
        }));
}

const getSourceLabel = item => (item.origin === 'A' ? t('模板 A') : t('模板 B'));

function buildConflictRows(selectionModel) {
    const groups = new Map();
    selectionModel.forEach((item) => {
        const groupKey = getFusionConflictGroupKey(item);
        const group = groups.get(groupKey) ?? [];
        group.push(item);
        groups.set(groupKey, group);
    });

    return Array.from(groups.values()).map((group) => {
        const selectedItem = group.find(item => item.selected) ?? group[0];
        const conflict = group.some(item => item.conflictType);
        const header = selectedItem?.sheet?.content?.[0];
        return buildFusionCompareRowHtml({
            id: selectedItem.id,
            key: selectedItem.originSheetKey,
            name: selectedItem.outputName,
            cols: Array.isArray(header) ? header.length : 0,
            source: getSourceLabel(selectedItem),
            sourceClass: conflict
                ? 'phone-source-conflict'
                : (selectedItem.origin === 'A' ? 'phone-source-a' : 'phone-source-b'),
            conflict,
            selected: selectedItem.selected,
            sourceOptions: conflict
                ? group.map(item => ({
                    id: item.id,
                    label: `${getSourceLabel(item)}：${item.outputName}`,
                    selected: item.id === selectedItem.id,
                }))
                : [],
        });
    }).join('');
}

function collectSelectionOverrides(container, baseSelectionModel) {
    const overrides = {};
    container.querySelectorAll('.phone-fusion-table-row').forEach((row) => {
        const checked = row.querySelector('.phone-fusion-check')?.checked !== false;
        const sourceSelect = row.querySelector('.phone-fusion-source-select');
        if (sourceSelect) {
            const options = Array.from(sourceSelect.options ?? []);
            if (options.length === 0 && row.dataset.key) {
                const preferredOrigin = sourceSelect.value || 'A';
                ['A', 'B'].forEach((origin) => {
                    overrides[`${origin}:${row.dataset.key}`] = {
                        selected: checked && origin === preferredOrigin,
                        conflictStrategy: FUSION_CONFLICT_STRATEGIES.REPLACE,
                    };
                });
                return;
            }
            options.forEach((option) => {
                overrides[option.value] = {
                    selected: checked && option.value === sourceSelect.value,
                    conflictStrategy: FUSION_CONFLICT_STRATEGIES.REPLACE,
                };
            });
            return;
        }
        if (row.dataset.id) overrides[row.dataset.id] = { selected: checked };
    });

    baseSelectionModel.forEach((item) => {
        if (!overrides[item.id] && !item.selected) overrides[item.id] = { selected: false };
    });
    return overrides;
}

function renderMergedDownload(container, mergedTemplate) {
    const sheetCount = Object.keys(mergedTemplate).filter(key => key.startsWith('sheet_')).length;
    const resultEl = container.querySelector('#phone-fusion-result');
    if (!(resultEl instanceof HTMLElement)) return sheetCount;

    clearFusionResult(container);
    if (sheetCount === 0) {
        resultEl.innerHTML = buildFusionEmptyResultHtml();
        return sheetCount;
    }

    const blob = new Blob([JSON.stringify(mergedTemplate, null, 2)], { type: 'application/json' });
    const nextUrl = URL.createObjectURL(blob);
    setFusionDownloadUrl(nextUrl);
    resultEl.innerHTML = buildFusionSuccessResultHtml(nextUrl, sheetCount);
    return sheetCount;
}

export function renderFusionCompare(container, sourceA, sourceB) {
    const compareEl = container.querySelector('#phone-fusion-compare');
    const actionsEl = container.querySelector('#phone-fusion-actions');
    if (!compareEl || !actionsEl) return;
    if (!sourceA || !sourceB) {
        compareEl.innerHTML = '';
        actionsEl.style.display = 'none';
        clearFusionResult(container);
        return;
    }
    compareEl.innerHTML = buildFusionCompareHtml(
        buildConflictRows(buildFusionSelectionModel(createSourceEntries(sourceA, sourceB))),
    );
    actionsEl.style.display = 'flex';
}

export function performFusionMerge(container, sourceA, sourceB) {
    const baseSelectionModel = buildFusionSelectionModel(createSourceEntries(sourceA, sourceB));
    const overrides = collectSelectionOverrides(container, baseSelectionModel);
    const mergedTemplate = buildMergedFusionTemplate(
        baseSelectionModel.map(item => ({ ...item, ...overrides[item.id] })),
    );
    return { mergedTemplate, sheetCount: renderMergedDownload(container, mergedTemplate) };
}
