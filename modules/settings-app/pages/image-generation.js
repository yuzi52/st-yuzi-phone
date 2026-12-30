import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { showImageViewerDialog } from '../services/image-viewer-dialog.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { showAlertDialog, showConfirmDialog } from '../ui/confirm-dialog.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import {
    iosActionRow, iosEmptyRow, iosGroup, iosInputRow, iosMiniBtn,
    iosOptionsHtml, iosSelectRow, iosStepperRow, iosSwitchRow, iosTextareaRow,
} from '../ui/ios-builders.js';
import {
    asArray, asObject, asRawText, asText, bindHiddenFilePicker, cloneJson,
    createCleanupBag, createUniqueId, filenamePart, getErrorMessage, hasOwn,
} from '../ui/page-helpers.js';
import { normalizeImagePromptOutputFilterSettings } from '../../image-generation/prompt-output-filter.js';

const GENERATED_IMAGE_PATH_PREFIX = 'user/images/yuzi-phone-generated/';
const THEATER_SCENES = Object.freeze([['square', '广场'], ['forum', '论坛'], ['live', '直播']]);
const DEFAULT_CONFIG = Object.freeze({
    enabled: false, provider: 'chatu8', timeoutMs: 300000, roleMappings: [], tableDisplayEnabledBySheetKey: {},
    qqEnabled: true, theaterEnabled: { square: false, forum: false, live: false },
    promptTranslationEnabled: false, promptTranslationApiPresetId: '', promptTranslationPresetId: '',
    promptTranslationExtractTag: '', promptTranslationExcludeTags: [],
});

const presetIdOf = p => asText(p?.presetId || p?.id);
const presetNameOf = p => asText(p?.name) || t('未命名预设');
const isUsableImageGenerationPreset = p => !!presetIdOf(p) && asArray(p?.entries).some(e => e && e.enabled !== false && asText(e.content));
const getPresetService = ctx => ctx?.qqV2PresetService || ctx?.qqV2Presets || ctx?.imageGenerationSettingsService?.qqV2PresetService || null;

const clonePresetResources = (value) => {
    const src = asObject(value);
    return {
        status: asText(src.status) || 'unavailable',
        error: asText(src.error),
        apiPresets: asArray(src.apiPresets).map(p => ({ ...p })),
        imageGenerationPresets: asArray(src.imageGenerationPresets).map(p => ({ ...p, entries: asArray(p?.entries).map(e => ({ ...e })) })),
    };
};

function normalizeGeneratedImagePath(value) {
    const path = asText(value);
    if (!path.startsWith(GENERATED_IMAGE_PATH_PREFIX) || /[\\?#\u0000-\u001f]/u.test(path) || /%(?:2e|2f|5c)/iu.test(path)) return '';
    const suffix = path.slice(GENERATED_IMAGE_PATH_PREFIX.length);
    return suffix && !suffix.split('/').some(seg => !seg || seg === '.' || seg === '..') ? path : '';
}

function asColumnRef(value) {
    const columnIndex = Number(value?.columnIndex);
    return Number.isInteger(columnIndex) && columnIndex >= 0
        ? { columnIndex, headerSnapshot: asText(value?.headerSnapshot) }
        : null;
}

function normalizeTableDisplayMap(value) {
    const result = {};
    Object.entries(asObject(value)).forEach(([rawKey, enabled]) => {
        const key = asText(rawKey);
        if (key && !['__proto__', 'constructor', 'prototype'].includes(key) && enabled === false) result[key] = false;
    });
    return result;
}

function getConfig(viewModel = {}) {
    const config = asObject(viewModel?.config);
    const filter = normalizeImagePromptOutputFilterSettings(config);
    return {
        enabled: config.enabled === true,
        provider: config.provider === 'baibai' ? 'baibai' : 'chatu8',
        timeoutMs: Number.isFinite(Number(config.timeoutMs)) ? Number(config.timeoutMs) : 300000,
        roleMappings: asArray(config.roleMappings),
        tableDisplayEnabledBySheetKey: normalizeTableDisplayMap(config.tableDisplayEnabledBySheetKey),
        qqEnabled: config.qqEnabled !== false,
        theaterEnabled: Object.fromEntries(THEATER_SCENES.map(([id]) => [id, config.theaterEnabled?.[id] === true])),
        promptTranslationEnabled: config.promptTranslationEnabled === true,
        promptTranslationApiPresetId: asText(config.promptTranslationApiPresetId),
        promptTranslationPresetId: asText(config.promptTranslationPresetId),
        promptTranslationExtractTag: filter.extractTag,
        promptTranslationExcludeTags: filter.excludeTags,
    };
}

const cloneConfig = (config) => {
    const normalized = getConfig({ config });
    return cloneJson(normalized) || { ...normalized, roleMappings: [...normalized.roleMappings] };
};

function getTableDisplaySources(viewModel, config) {
    const seen = new Set();
    return asArray(viewModel?.tableDisplaySources).reduce((sources, source) => {
        const sheetKey = asText(source?.sheetKey), tableName = asText(source?.tableName);
        if (!sheetKey || !tableName || seen.has(sheetKey)) return sources;
        seen.add(sheetKey);
        sources.push({ sheetKey, tableName, enabled: config.tableDisplayEnabledBySheetKey[sheetKey] !== false });
        return sources;
    }, []);
}

const getTable = (viewModel, sheetKey) => asArray(viewModel?.tables).find(tItem => asText(tItem?.sheetKey) === asText(sheetKey)) || null;

function getMappingHeaders(table) {
    return asArray(table?.headers)
        .map((header, index) => ({
            columnIndex: Number.isInteger(Number(header?.columnIndex)) ? Number(header.columnIndex) : index,
            rawName: asRawText(header?.rawName),
            displayName: asText(header?.displayName) || asText(header?.rawName) || t`列${index + 1}`,
        }))
        .filter(header => header.columnIndex >= 0);
}

function getResolvedMapping(viewModel, mapping, mappingIndex) {
    const mappings = asArray(viewModel?.resolvedMappings);
    const mappingId = asText(mapping?.mappingId);
    const matched = mappingId ? mappings.find(item => asText(item?.mappingId) === mappingId) : null;
    return matched || (Number.isInteger(mappingIndex) ? mappings[mappingIndex] || null : null);
}

function isResolvedColumnAvailable(resolvedColumn, savedColumn, header) {
    if (!savedColumn || !header || savedColumn.columnIndex !== header.columnIndex) return false;
    const matchesSaved = resolvedColumn
        && Number(resolvedColumn.columnIndex) === savedColumn.columnIndex
        && asText(resolvedColumn.headerSnapshot) === savedColumn.headerSnapshot;
    return matchesSaved
        ? resolvedColumn.status === 'available' && asText(resolvedColumn.currentHeader) === header.rawName
        : !savedColumn.headerSnapshot || savedColumn.headerSnapshot === header.rawName;
}

const findResolvedCol = (resolvedList, col) => resolvedList.find(
    item => Number(item?.columnIndex) === col.columnIndex && asText(item?.headerSnapshot) === col.headerSnapshot,
);

function isMappingCurrentlyUnavailable(table, headers, mapping, resolvedMapping) {
    const nameColumn = asColumnRef(mapping?.nameColumn);
    if (!table || (asText(table.status) && asText(table.status) !== 'available') || !nameColumn) return true;
    if (!isResolvedColumnAvailable(resolvedMapping?.nameColumn, nameColumn, headers.find(h => h.columnIndex === nameColumn.columnIndex) || null)) return true;
    const resolvedPromptColumns = asArray(resolvedMapping?.promptColumns);
    return asArray(mapping?.promptColumns).map(asColumnRef).filter(Boolean).some(col => (
        !isResolvedColumnAvailable(findResolvedCol(resolvedPromptColumns, col), col, headers.find(h => h.columnIndex === col.columnIndex) || null)
    ));
}

function buildTableOptions(viewModel, mapping) {
    const selectedSheetKey = asText(mapping?.sheetKey);
    const tables = asArray(viewModel?.tables);
    const opts = [{ value: '', label: t('请选择表格'), selected: !selectedSheetKey }];
    if (selectedSheetKey && !tables.some(item => asText(item?.sheetKey) === selectedSheetKey)) {
        opts.push({ value: selectedSheetKey, label: t`${asText(mapping?.tableNameSnapshot) || selectedSheetKey}（当前不可用）`, selected: true });
    }
    tables.forEach((table) => {
        const sheetKey = asText(table?.sheetKey);
        if (!sheetKey) return;
        const unavailable = asText(table?.status) && asText(table.status) !== 'available';
        opts.push({ value: sheetKey, label: `${asText(table?.tableName) || sheetKey}${unavailable ? t('（当前不可用）') : ''}`, selected: sheetKey === selectedSheetKey });
    });
    return iosOptionsHtml(opts);
}

function buildNameColumnOptions(headers, mapping, resolvedMapping) {
    const selected = asColumnRef(mapping?.nameColumn);
    const selectedExists = isResolvedColumnAvailable(resolvedMapping?.nameColumn, selected, selected ? headers.find(h => h.columnIndex === selected.columnIndex) || null : null);
    const opts = [{ value: '', label: t('请选择名字字段'), selected: !selected }];
    if (selected && !selectedExists) {
        opts.push({ value: `missing:${selected.columnIndex}`, label: t`${selected.headerSnapshot || t`列${selected.columnIndex + 1}`}（当前不可用）`, selected: true, disabled: true });
    }
    headers.forEach(h => opts.push({ value: `column:${h.columnIndex}`, label: h.displayName, selected: selectedExists && selected?.columnIndex === h.columnIndex }));
    return iosOptionsHtml(opts);
}

function buildPromptColumnOptions(headers, mapping, mappingIndex, resolvedMapping) {
    const nameColumn = asColumnRef(mapping?.nameColumn);
    const selectedColumns = asArray(mapping?.promptColumns).map(asColumnRef).filter(Boolean);
    const resolvedColumns = asArray(resolvedMapping?.promptColumns);
    const isColAvailable = (selected, header) => isResolvedColumnAvailable(findResolvedCol(resolvedColumns, selected), selected, header);
    const availableHtml = headers.filter(h => h.columnIndex !== nameColumn?.columnIndex).map(h => iosSwitchRow({
        id: `phone-image-generation-prompt-column-${mappingIndex}-${h.columnIndex}`,
        label: h.displayName,
        checked: selectedColumns.some(col => isColAvailable(col, h)),
        inputClass: 'phone-image-generation-prompt-column',
        inputAttrs: `data-mapping-index="${mappingIndex}" data-column-state="available" data-header-snapshot="${escapeHtmlAttr(h.rawName)}" value="${h.columnIndex}"`,
    })).join('');
    const missingHtml = selectedColumns
        .filter(col => col.columnIndex !== nameColumn?.columnIndex && !isColAvailable(col, headers.find(h => h.columnIndex === col.columnIndex) || null))
        .map(col => iosSwitchRow({
            id: `phone-image-generation-prompt-column-${mappingIndex}-${col.columnIndex}-missing`,
            label: t`${col.headerSnapshot || t`列${col.columnIndex + 1}`}（当前不可用）`,
            checked: true,
            disabled: true,
            inputClass: 'phone-image-generation-prompt-column',
            inputAttrs: `data-mapping-index="${mappingIndex}" data-column-state="missing" data-header-snapshot="${escapeHtmlAttr(col.headerSnapshot)}" value="${col.columnIndex}"`,
        })).join('');
    return availableHtml || missingHtml ? `${availableHtml}${missingHtml}` : `<div class="phone-empty-msg">${t('请先选择有表头的表格和名字字段')}</div>`;
}

function buildMappingCardHtml(viewModel, mapping, index, total) {
    const mappingId = asText(mapping?.mappingId) || `mapping-${index + 1}`;
    const resolved = getResolvedMapping(viewModel, mapping, index);
    const sheetKey = asText(mapping?.sheetKey);
    const table = getTable(viewModel, sheetKey);
    const headers = getMappingHeaders(table);
    const tableLabel = !sheetKey ? t('请选择表格') : table ? (asText(table.tableName) || sheetKey) : `${asText(mapping?.tableNameSnapshot) || sheetKey}${t('（当前不可用）')}`;
    const selectedName = asColumnRef(mapping?.nameColumn);
    const nameHeader = selectedName ? headers.find(h => h.columnIndex === selectedName.columnIndex) : null;
    const nameLabel = !selectedName ? t('请选择名字字段')
        : isResolvedColumnAvailable(resolved?.nameColumn, selectedName, nameHeader)
            ? (nameHeader?.displayName || selectedName.headerSnapshot || t`列${selectedName.columnIndex + 1}`)
            : `${selectedName.headerSnapshot || t`列${selectedName.columnIndex + 1}`}${t('（当前不可用）')}`;

    return `<article class="phone-ios-group phone-image-generation-mapping-card" data-image-generation-mapping-id="${escapeHtmlAttr(mappingId)}" data-mapping-index="${index}">
        <div class="phone-ios-row phone-image-generation-mapping-head">
            <span class="phone-ios-row-label">${t`映射 ${index + 1}${isMappingCurrentlyUnavailable(table, headers, mapping, resolved) ? t(' · 当前不可用') : ''}`}</span>
            <div class="phone-ios-row-actions">
                ${iosMiniBtn({ label: t`上移`, className: 'phone-image-generation-mapping-up', disabled: index === 0, attrs: `data-mapping-index="${index}"` })}
                ${iosMiniBtn({ label: t`下移`, className: 'phone-image-generation-mapping-down', disabled: index === total - 1, attrs: `data-mapping-index="${index}"` })}
                ${iosMiniBtn({ label: t`删除`, danger: true, className: 'phone-image-generation-mapping-delete', attrs: `data-mapping-index="${index}"` })}
            </div>
        </div>
        ${iosSelectRow({ label: t`人物资料表`, selectId: `phone-image-generation-table-${index}`, optionsHtml: buildTableOptions(viewModel, mapping), valueText: tableLabel, rowClass: 'phone-image-generation-table-row', selectClass: 'phone-image-generation-table', selectAttrs: `data-mapping-index="${index}"` })}
        ${iosSelectRow({ label: t`名字匹配字段`, selectId: `phone-image-generation-name-column-${index}`, optionsHtml: buildNameColumnOptions(headers, mapping, resolved), valueText: nameLabel, disabled: !table, rowClass: 'phone-image-generation-name-column-row', selectClass: 'phone-image-generation-name-column', selectAttrs: `data-mapping-index="${index}"` })}
        <div class="phone-ios-row is-block phone-image-generation-prompt-columns-row">
            <span class="phone-ios-field-label">${t`写入提示词的字段`}</span>
            <div class="phone-image-generation-prompt-columns">${buildPromptColumnOptions(headers, mapping, index, resolved)}</div>
        </div>
    </article>`;
}

function buildTestImagePreviewHtml(imagePath) {
    const normalizedPath = normalizeGeneratedImagePath(imagePath);
    return normalizedPath
        ? `<button id="phone-image-generation-test-preview-button" type="button" class="phone-image-generation-test-preview-button" aria-label="${t`点击放大查看测试生成图片`}" title="${t`点击放大查看`}"><img class="phone-image-generation-test-preview-image" src="${escapeHtmlAttr(normalizedPath)}" alt="${t`测试生成图片`}"></button>`
        : '';
}

function buildNamedPresetOptions(presets, selectedPresetId, { placeholder, staleLabel, getSuffix }) {
    const selectedId = asText(selectedPresetId), list = asArray(presets);
    const opts = [{ value: '', label: placeholder, selected: !selectedId }];
    if (selectedId && !list.some(p => presetIdOf(p) === selectedId)) {
        opts.push({ value: selectedId, label: staleLabel, selected: true, disabled: true });
    }
    list.forEach((preset) => {
        const id = presetIdOf(preset);
        if (id) opts.push({ value: id, label: `${presetNameOf(preset)}${getSuffix(preset)}`, selected: id === selectedId });
    });
    return iosOptionsHtml(opts);
}

function buildPromptPreviewRowHtml({ id, label, value, placeholder = '', extraClass = '' }) {
    const resolvedValue = asRawText(value);
    const cls = `phone-image-generation-prompt-preview-row${extraClass ? ` ${escapeHtmlAttr(extraClass)}` : ''}`;
    return `<div class="phone-ios-row is-block ${cls}"${resolvedValue ? '' : ' data-empty="true"'}>
        <span class="phone-ios-field-label phone-image-generation-prompt-preview-label">${escapeHtml(label)}</span>
        <div id="${escapeHtmlAttr(id)}" class="phone-ios-field phone-prompt-preview-content">${escapeHtml(resolvedValue || placeholder)}</div>
    </div>`;
}

const getTestInput = (viewModel = {}) => {
    const src = asObject(viewModel?.testInput);
    return {
        names: asRawText(src.names),
        description: asRawText(src.description),
        finalPrompt: asRawText(src.finalPrompt ?? viewModel?.finalPrompt),
        aiOutput: asRawText(src.aiOutput ?? src.translatedPrompt ?? src.translationOutput ?? viewModel?.aiOutput ?? viewModel?.translatedPrompt),
        imagePath: normalizeGeneratedImagePath(src.imagePath ?? viewModel?.testImagePath),
        statusText: asRawText(src.statusText),
        generating: src.generating === true,
    };
};

export function buildImageGenerationPageHtml(viewModel = {}) {
    const config = getConfig(viewModel);
    const testInput = getTestInput(viewModel);
    const mappings = config.roleMappings;
    const tableDisplaySources = getTableDisplaySources(viewModel, config);
    const sharedResources = clonePresetResources(viewModel.sharedResources);
    const presetServiceAvailable = viewModel.presetServiceAvailable === true;
    const presetBusy = viewModel.presetBusy === true;
    const { imageGenerationPresets, apiPresets } = sharedResources;
    const selectedImagePreset = imageGenerationPresets.find(p => presetIdOf(p) === config.promptTranslationPresetId) || null;
    const selectedApiPreset = apiPresets.find(p => presetIdOf(p) === config.promptTranslationApiPresetId) || null;
    const hasUsableImagePreset = imageGenerationPresets.some(isUsableImageGenerationPreset);
    const presetControlsDisabled = !presetServiceAvailable || presetBusy;
    const resourceStatus = sharedResources.status === 'ready'
        ? (hasUsableImagePreset ? '' : t('尚未导入有效的生图预设'))
        : sharedResources.error || (presetServiceAvailable ? t('生图预设读取中或暂不可用') : t('生图预设接口尚未接入'));
    const presetLabel = (preset, id, staleText, emptyText) => (preset ? `${presetNameOf(preset)}${preset.readOnly === true ? t('（只读）') : ''}` : id ? staleText : emptyText);

    const sections = [
        iosGroup({
            header: t('生图接口'),
            footer: t('接口配置跟随对应插件；最多选择一个，都不勾选则关闭生图。图片保存到：user/images/yuzi-phone-generated/'),
            body: iosSwitchRow({ id: 'phone-image-generation-enabled', label: t`智慧姬`, checked: config.enabled && config.provider === 'chatu8' })
                + iosSwitchRow({ id: 'phone-image-generation-baibai-enabled', label: t`柏宝绘`, checked: config.enabled && config.provider === 'baibai' }),
        }),
        iosGroup({
            header: t('生图按钮显示位置'),
            footer: t('表格按钮默认关闭；取消勾选不隐藏已生成图片。'),
            body: iosSwitchRow({ id: 'phone-image-generation-qq-enabled', label: t`QQ 生图按钮`, checked: config.qqEnabled })
                + THEATER_SCENES.map(([id, label]) => iosSwitchRow({
                    id: `phone-image-generation-${id}-enabled`, label: t`${label}生图按钮`, checked: config.theaterEnabled[id],
                    rowClass: 'phone-image-generation-theater-row', inputClass: 'phone-image-generation-theater-enabled', inputAttrs: `data-scene-id="${escapeHtmlAttr(id)}"`,
                })).join(''),
        }),
        tableDisplaySources.length ? iosGroup({
            header: t('表格美化生图'),
            footer: t('控制各表格的生图按钮是否显示。'),
            body: tableDisplaySources.map(s => iosSwitchRow({
                id: `phone-image-generation-table-${s.sheetKey}`, label: s.tableName, checked: s.enabled,
                rowClass: 'phone-image-generation-table-display-row', inputClass: 'phone-image-generation-table-display-enabled', inputAttrs: `data-sheet-key="${escapeHtmlAttr(s.sheetKey)}"`,
            })).join(''),
        }) : '',
        iosGroup({
            header: t('中文提示词转换'),
            footer: t('使用所选 API 和生图预设转换提示词，再交给所选生图接口。'),
            extraClass: 'phone-image-generation-translation-section',
            body: [
                iosSwitchRow({
                    id: 'phone-image-generation-prompt-translation-enabled', label: t`启用中文 → Tag 转换`,
                    checked: config.promptTranslationEnabled, rowClass: 'phone-image-generation-translation-toggle',
                    disabled: !(presetServiceAvailable && hasUsableImagePreset && !presetBusy && !!selectedImagePreset && isUsableImageGenerationPreset(selectedImagePreset)),
                }),
                iosSelectRow({
                    label: t`生图预设`, selectId: 'phone-image-generation-preset-select', selectClass: '', disabled: presetControlsDisabled,
                    optionsHtml: buildNamedPresetOptions(imageGenerationPresets, config.promptTranslationPresetId, { placeholder: t`请选择生图预设`, staleLabel: t`当前预设不可用`, getSuffix: p => (isUsableImageGenerationPreset(p) ? '' : t('（空预设）')) }),
                    valueText: presetLabel(selectedImagePreset, config.promptTranslationPresetId, t('当前预设不可用'), t('请选择生图预设')),
                }),
                iosSelectRow({
                    label: t`转换 API 预设`, selectId: 'phone-image-generation-api-preset-select', selectClass: '', disabled: presetControlsDisabled,
                    optionsHtml: buildNamedPresetOptions(apiPresets, config.promptTranslationApiPresetId, { placeholder: t`请选择转换 API 预设`, staleLabel: t`当前转换 API 预设不可用`, getSuffix: p => (p?.readOnly === true ? t('（只读）') : '') }),
                    valueText: presetLabel(selectedApiPreset, config.promptTranslationApiPresetId, t('当前转换 API 预设不可用'), t('请选择转换 API 预设')),
                }),
                iosInputRow({ id: 'phone-image-generation-prompt-translation-extract-tag', label: t`标签提取`, value: config.promptTranslationExtractTag, placeholder: t`例如：content`, title: t`输入要提取的标签名，可不带尖括号。留空则保留 AI 全部输出。`, rowClass: 'phone-image-generation-input-row', labelClass: 'phone-ios-row-label' }),
                iosInputRow({ id: 'phone-image-generation-prompt-translation-exclude-tags', label: t`标签排除`, value: config.promptTranslationExcludeTags.join('、'), placeholder: t`例如：analysis、meta`, title: t`多个标签可用顿号、逗号、分号或空格分隔，可不带尖括号。`, rowClass: 'phone-image-generation-input-row', labelClass: 'phone-ios-row-label' }),
                `<div class="phone-ios-row is-block phone-image-generation-status-row"><p class="phone-image-generation-preset-status${resourceStatus ? '' : ' is-empty'}">${escapeHtml(resourceStatus || t('已选择生图预设后，转换接口才会参与生图请求。'))}</p></div>`,
                `<div class="phone-ios-row phone-image-generation-actions-row"><div class="phone-ios-row-actions phone-image-generation-preset-actions">
                    ${iosMiniBtn({ id: 'phone-image-generation-preset-import-btn', label: t`导入生图预设`, disabled: presetControlsDisabled })}
                    ${iosMiniBtn({ id: 'phone-image-generation-preset-export-btn', label: t`导出当前`, disabled: !selectedImagePreset || presetControlsDisabled })}
                    ${iosMiniBtn({ id: 'phone-image-generation-preset-delete-btn', label: t`删除当前`, danger: true, disabled: !selectedImagePreset || presetControlsDisabled })}
                    <input type="file" id="phone-image-generation-preset-import-file" accept="application/json,.json" hidden ${presetControlsDisabled ? 'disabled' : ''}>
                </div></div>`,
            ].join(''),
        }),
        iosGroup({
            header: t('测试生图'),
            footer: t('多个人名用分号分隔（; 或；）。'),
            body: [
                iosInputRow({ id: 'phone-image-generation-test-names', label: t`人物名字`, value: testInput.names, placeholder: t`例如：星野铃；木下`, rowClass: 'phone-image-generation-input-row', labelClass: 'phone-ios-row-label' }),
                iosTextareaRow({ id: 'phone-image-generation-test-description', label: t`图片描述`, value: testInput.description, rows: 4, placeholder: t`输入图片里发生的事情` }),
                buildPromptPreviewRowHtml({ id: 'phone-image-generation-prompt-preview', label: t('中文提示词'), value: testInput.finalPrompt, placeholder: t('输入人名或描述后预览。') }),
                testInput.aiOutput ? buildPromptPreviewRowHtml({ id: 'phone-image-generation-ai-output', label: t('AI 输出'), value: testInput.aiOutput, extraClass: 'phone-image-generation-ai-output-row' }) : '',
                `<div class="phone-ios-row phone-image-generation-test-action-row">
                    ${iosMiniBtn({ id: 'phone-image-generation-test-generate', className: 'phone-image-generation-test-generate', label: testInput.generating ? t('生成中…') : t('生成并保存测试图'), disabled: testInput.generating })}
                    <span id="phone-image-generation-test-status" class="phone-image-generation-test-status">${escapeHtml(testInput.statusText)}</span>
                </div>`,
                `<div id="phone-image-generation-test-preview" class="phone-ios-row is-block phone-image-generation-test-preview"${testInput.imagePath ? '' : ' hidden'}>${buildTestImagePreviewHtml(testInput.imagePath)}</div>`,
            ].join(''),
        }),
        iosGroup({
            header: t('角色资料映射'),
            footer: t('按映射顺序匹配，命中即停；字段按表格列顺序拼接。'),
            body: iosActionRow({ id: 'phone-image-generation-add-mapping', label: t('添加映射') })
                + `<div id="phone-image-generation-mappings" class="phone-image-generation-mapping-list">${mappings.length ? mappings.map((m, i) => buildMappingCardHtml(viewModel, m, i, mappings.length)).join('') : iosEmptyRow(t('未配置映射，也可用人名和描述生图。'))}</div>`
                + iosActionRow({ id: 'phone-image-generation-clear-mappings', label: t`清空映射`, danger: true, disabled: !mappings.length }),
        }),
        iosGroup({
            header: t('请求设置'),
            footer: t('智慧姬超时仅停止等待；柏宝绘超时会请求取消。'),
            body: iosStepperRow({ inputId: 'phone-image-generation-timeout', label: t`等待超时（秒）`, value: Math.round(config.timeoutMs / 1000), min: 30, max: 1800, step: 30, inputStep: 30, decLabel: t`减少等待超时`, incLabel: t`增加等待超时` }),
        }),
    ];

    return buildSettingsPageFrame({
        title: t('生图设置'),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page phone-image-generation-page',
        bodyHtml: sections.join(''),
    });
}

const getPromptFromViewModel = (vm = {}) => asRawText(vm?.testInput?.finalPrompt ?? vm?.finalPrompt ?? vm?.prompt);
const getAiOutputFromViewModel = (vm = {}) => asRawText(vm?.testInput?.aiOutput ?? vm?.testInput?.translatedPrompt ?? vm?.testInput?.translationOutput ?? vm?.aiOutput ?? vm?.translatedPrompt ?? vm?.translationOutput);
const getAiOutputFromResult = (res = {}) => asRawText(res?.aiOutput ?? res?.translatedPrompt ?? res?.translationOutput ?? res?.promptTranslationOutput ?? res?.translatedTagPrompt ?? res?.tagPrompt ?? res?.promptTranslation?.content);
const getGeneratedImagePath = (res = {}) => normalizeGeneratedImagePath(res?.path ?? res?.imagePath ?? res?.asset?.path);
const clampTimeoutMs = seconds => Math.round((Number.isFinite(Number(seconds)) ? Math.min(1800, Math.max(30, Number(seconds))) : 300) * 1000);

function parseColumnSelection(value) {
    const raw = asText(value);
    if (!raw) return { columnIndex: -1, state: 'unselected' };
    const tagged = /^(column|missing):(\d+)$/u.exec(raw);
    if (tagged) return { columnIndex: Number(tagged[2]), state: tagged[1] === 'missing' ? 'missing' : 'available' };
    const columnIndex = Number(raw);
    return { columnIndex: Number.isInteger(columnIndex) && columnIndex >= 0 ? columnIndex : -1, state: 'available' };
}

function readMappingConfig(card, viewModel, fallback) {
    const sheetKey = asText(card?.querySelector?.('.phone-image-generation-table')?.value ?? fallback?.sheetKey);
    const table = getTable(viewModel, sheetKey);
    const headers = getMappingHeaders(table);
    const findHeader = columnIndex => headers.find(header => header.columnIndex === columnIndex);
    const nameSel = parseColumnSelection(card?.querySelector?.('.phone-image-generation-name-column')?.value);
    const nameHeader = findHeader(nameSel.columnIndex);
    const nameColumn = Number.isInteger(nameSel.columnIndex) ? {
        columnIndex: nameSel.columnIndex,
        headerSnapshot: nameSel.state === 'missing'
            ? asText(fallback?.nameColumn?.headerSnapshot)
            : nameHeader?.rawName || nameHeader?.displayName || asText(fallback?.nameColumn?.headerSnapshot),
    } : null;
    const promptColumnByIndex = new Map();
    [...(card?.querySelectorAll?.('.phone-image-generation-prompt-column') || [])].filter(i => i?.checked === true).forEach((input) => {
        const columnIndex = Number(input?.value);
        if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex === nameColumn?.columnIndex) return;
        const header = findHeader(columnIndex);
        const fallbackCol = asArray(fallback?.promptColumns).find(c => Number(c?.columnIndex) === columnIndex);
        const isMissing = input?.dataset?.columnState === 'missing' || input?.disabled === true;
        const nextCol = {
            columnIndex,
            headerSnapshot: isMissing
                ? asText(input?.dataset?.headerSnapshot) || asText(fallbackCol?.headerSnapshot)
                : header?.rawName || header?.displayName || asText(input?.dataset?.headerSnapshot) || asText(fallbackCol?.headerSnapshot),
        };
        if (!promptColumnByIndex.has(columnIndex) || !isMissing) promptColumnByIndex.set(columnIndex, nextCol);
    });
    return {
        mappingId: asText(card?.dataset?.imageGenerationMappingId) || asText(fallback?.mappingId) || createUniqueId('mapping'),
        sheetKey,
        tableNameSnapshot: asText(table?.tableName) || asText(fallback?.tableNameSnapshot),
        nameColumn,
        promptColumns: [...promptColumnByIndex.values()].sort((a, b) => a.columnIndex - b.columnIndex),
    };
}

function createImageGenerationPageSession(ctx) {
    const service = ctx?.imageGenerationSettingsService;
    if (!service || typeof service.loadViewModel !== 'function' || typeof service.saveConfig !== 'function' || typeof service.testGenerate !== 'function') {
        throw new TypeError(t('imageGenerationSettingsService 必须提供 loadViewModel/saveConfig/testGenerate'));
    }
    const state = {
        active: false, requestVersion: 0, saveVersion: 0, committedSaveVersion: 0, failedSaveVersion: 0,
        committedConfig: cloneConfig(DEFAULT_CONFIG),
        viewModel: { config: cloneConfig(DEFAULT_CONFIG), tables: [] },
        testInput: { names: '', description: '', finalPrompt: '', aiOutput: '', imagePath: '', statusText: '', generating: false },
        sharedResources: { status: 'unavailable', error: '', apiPresets: [], imageGenerationPresets: [] },
        presetServiceAvailable: false, presetBusy: false, resourceRequestVersion: 0, contentPresetIndexCleanup: null,
    };
    const bag = createCleanupBag({ runtime: ctx?.pageRuntime });
    const presetService = getPresetService(ctx);
    const q = sel => ctx.container.querySelector(sel);
    const qAll = sel => [...(ctx.container.querySelectorAll(sel) || [])];
    const isActive = () => state.active && ctx?.pageRuntime?.isDisposed?.() !== true;
    const notify = (msg, isError = false) => {
        if (isActive()) ctx.showToast?.(ctx.container, msg, isError, ctx.pageRuntime);
    };
    const clearSub = () => { const fn = state.contentPresetIndexCleanup; state.contentPresetIndexCleanup = null; try { fn?.(); } catch {} };
    const repaintKeepScroll = () => { if (isActive()) (typeof ctx.rerenderImageGenerationKeepScroll === 'function' ? ctx.rerenderImageGenerationKeepScroll() : paint()); };
    const selectedImagePreset = (cfg = getConfig(state.viewModel)) => asArray(state.sharedResources.imageGenerationPresets).find(p => presetIdOf(p) === asText(cfg.promptTranslationPresetId)) || null;
    const selectedImagePresetIsUsable = (cfg = getConfig(state.viewModel)) => isUsableImageGenerationPreset(selectedImagePreset(cfg));
    const mergeViewModel = (next, configOverride) => {
        state.viewModel = {
            ...state.viewModel,
            ...(next && typeof next === 'object' ? next : {}),
            config: configOverride || next?.config || state.viewModel.config,
            tables: hasOwn(next, 'tables') ? asArray(next.tables) : state.viewModel.tables,
            resolvedMappings: hasOwn(next, 'resolvedMappings') ? asArray(next.resolvedMappings) : state.viewModel.resolvedMappings,
        };
    };

    const applySharedResources = async (source, { autoDisable = true } = {}) => {
        state.sharedResources = clonePresetResources(source);
        if (autoDisable && state.sharedResources.status === 'ready') {
            const cfg = getConfig(state.viewModel);
            if (cfg.promptTranslationEnabled && !selectedImagePresetIsUsable(cfg)) {
                await saveConfig({ ...cfg, promptTranslationEnabled: false }, { rerender: false, refreshPreviewAfter: false });
            }
        }
        return state.sharedResources.status === 'ready';
    };

    const loadSharedResources = async ({ autoDisable = true, source } = {}) => {
        const version = ++state.resourceRequestVersion;
        if (source !== undefined) { state.presetServiceAvailable = Boolean(presetService); return applySharedResources(source, { autoDisable }); }
        if (!presetService || typeof presetService.readSharedResources !== 'function') {
            state.presetServiceAvailable = false;
            state.sharedResources = { status: 'unavailable', error: t('生图预设接口尚未接入'), apiPresets: [], imageGenerationPresets: [] };
            return false;
        }
        state.presetServiceAvailable = true;
        try {
            const res = await presetService.readSharedResources({ include: ['apiPresets', 'imageGenerationPresets'] });
            if (!isActive() || version !== state.resourceRequestVersion) return false;
            if (res?.ok === false) {
                state.sharedResources = { status: asText(res.status) || 'failed', error: getErrorMessage(res, t('生图预设读取失败')), apiPresets: [], imageGenerationPresets: [] };
                return false;
            }
            return applySharedResources({ status: 'ready', apiPresets: res?.apiPresets, imageGenerationPresets: res?.imageGenerationPresets }, { autoDisable });
        } catch (error) {
            if (!isActive() || version !== state.resourceRequestVersion) return false;
            state.sharedResources = { status: 'failed', error: error?.message || t('生图预设读取失败'), apiPresets: [], imageGenerationPresets: [] };
            return false;
        }
    };

    const getTestInputFromDom = () => ({
        names: asRawText(q('#phone-image-generation-test-names')?.value ?? state.testInput.names),
        description: asRawText(q('#phone-image-generation-test-description')?.value ?? state.testInput.description),
    });

    const readConfigFromDom = () => {
        const current = getConfig(state.viewModel);
        const cards = qAll('.phone-image-generation-mapping-card');
        const tableDisplayEnabled = { ...current.tableDisplayEnabledBySheetKey };
        qAll('.phone-image-generation-table-display-enabled').forEach((cb) => {
            const key = asText(cb?.dataset?.sheetKey);
            if (!key) return;
            if (cb.checked) delete tableDisplayEnabled[key]; else tableDisplayEnabled[key] = false;
        });
        const smartOn = q('#phone-image-generation-enabled')?.checked === true;
        const baiBaiOn = q('#phone-image-generation-baibai-enabled')?.checked === true;
        const val = (sel, fb, raw = false) => { const el = q(sel); return el ? (raw ? asRawText(el.value) : asText(el.value)) : fb; };
        const translationToggle = q('#phone-image-generation-prompt-translation-enabled');
        return {
            enabled: smartOn || baiBaiOn,
            provider: baiBaiOn ? 'baibai' : smartOn ? 'chatu8' : current.provider,
            qqEnabled: q('#phone-image-generation-qq-enabled')?.checked ?? current.qqEnabled,
            theaterEnabled: Object.fromEntries(THEATER_SCENES.map(([id]) => [id, q(`[data-scene-id="${id}"]`)?.checked ?? current.theaterEnabled[id]])),
            timeoutMs: clampTimeoutMs(q('#phone-image-generation-timeout')?.value),
            roleMappings: cards.length ? cards.map((card, i) => readMappingConfig(card, state.viewModel, current.roleMappings[i])) : current.roleMappings,
            tableDisplayEnabledBySheetKey: tableDisplayEnabled,
            promptTranslationEnabled: translationToggle ? translationToggle.checked === true : current.promptTranslationEnabled,
            promptTranslationApiPresetId: val('#phone-image-generation-api-preset-select', current.promptTranslationApiPresetId),
            promptTranslationPresetId: val('#phone-image-generation-preset-select', current.promptTranslationPresetId),
            promptTranslationExtractTag: val('#phone-image-generation-prompt-translation-extract-tag', current.promptTranslationExtractTag),
            promptTranslationExcludeTags: val('#phone-image-generation-prompt-translation-exclude-tags', current.promptTranslationExcludeTags, true),
        };
    };

    const setPromptPreview = (prompt) => {
        state.testInput.finalPrompt = asRawText(prompt);
        const target = q('#phone-image-generation-prompt-preview');
        if (!target) return;
        const hasPrompt = Boolean(state.testInput.finalPrompt);
        target.textContent = hasPrompt ? state.testInput.finalPrompt : t('输入人名或描述后预览。');
        target.closest('.phone-image-generation-prompt-preview-row')?.toggleAttribute('data-empty', !hasPrompt);
    };

    const setAiOutput = (output) => {
        state.testInput.aiOutput = asRawText(output);
        q('#phone-image-generation-ai-output')?.closest('.phone-image-generation-prompt-preview-row')?.remove();
        if (!state.testInput.aiOutput) return;
        const previewRow = q('#phone-image-generation-prompt-preview')?.closest('.phone-image-generation-prompt-preview-row');
        previewRow?.insertAdjacentHTML?.('afterend', buildPromptPreviewRowHtml({
            id: 'phone-image-generation-ai-output', label: t('AI 输出'), value: state.testInput.aiOutput, extraClass: 'phone-image-generation-ai-output-row',
        }));
    };

    const setTestStatus = ({ generating = false, statusText = '', imagePath } = {}) => {
        state.testInput.generating = generating;
        state.testInput.statusText = asRawText(statusText);
        if (imagePath !== undefined) state.testInput.imagePath = normalizeGeneratedImagePath(imagePath);
        const btn = q('#phone-image-generation-test-generate');
        if (btn) { btn.disabled = generating; btn.textContent = generating ? t('生成中…') : t('生成并保存测试图'); }
        const status = q('#phone-image-generation-test-status');
        if (status) status.textContent = state.testInput.statusText;
        const preview = q('#phone-image-generation-test-preview');
        if (preview && imagePath !== undefined) {
            preview.innerHTML = buildTestImagePreviewHtml(state.testInput.imagePath);
            preview.hidden = !state.testInput.imagePath;
        }
    };

    const refreshPreview = async () => {
        const requestVersion = ++state.requestVersion;
        const testInput = getTestInputFromDom();
        state.testInput = { ...state.testInput, ...testInput };
        try {
            const next = await service.loadViewModel({ config: readConfigFromDom(), testInput });
            if (!isActive() || requestVersion !== state.requestVersion) return;
            if (next && typeof next === 'object') mergeViewModel(next, state.viewModel.config);
            setPromptPreview(getPromptFromViewModel(next));
            setAiOutput(getAiOutputFromViewModel(next));
        } catch (error) {
            if (!isActive() || requestVersion !== state.requestVersion) return;
            setPromptPreview('');
            setAiOutput('');
            notify(error?.message || t('提示词预览失败'), true);
        }
    };

    const restoreCommittedConfig = ({ showError = true } = {}) => {
        state.viewModel = { ...state.viewModel, config: cloneConfig(state.committedConfig) };
        if (showError) notify(t('生图设置保存失败'), true);
        repaintKeepScroll();
    };

    const saveConfig = async (nextConfig, { rerender = false, refreshPreviewAfter = true } = {}) => {
        state.requestVersion += 1;
        const saveVersion = ++state.saveVersion;
        let saved;
        try { saved = await service.saveConfig(nextConfig); }
        catch { saved = null; }
        if (!isActive()) return false;
        if (saved?.ok !== true) {
            if (saveVersion === state.saveVersion) { state.failedSaveVersion = saveVersion; restoreCommittedConfig(); }
            return false;
        }
        if (saveVersion > state.committedSaveVersion) {
            state.committedSaveVersion = saveVersion;
            state.committedConfig = cloneConfig(saved.config || nextConfig);
        }
        if (saveVersion !== state.saveVersion) {
            if (state.failedSaveVersion === state.saveVersion) restoreCommittedConfig({ showError: false });
            return true;
        }
        state.failedSaveVersion = 0;
        mergeViewModel(saved, cloneConfig(state.committedConfig));
        if (rerender) ctx.rerenderImageGenerationKeepScroll?.();
        else if (refreshPreviewAfter) void refreshPreview();
        return true;
    };

    const load = async () => {
        const requestVersion = ++state.requestVersion;
        try {
            const loaded = await service.loadViewModel();
            if (!isActive() || requestVersion !== state.requestVersion) return;
            state.viewModel = loaded && typeof loaded === 'object' ? loaded : state.viewModel;
            state.committedConfig = cloneConfig(state.viewModel.config);
            const loadedTest = getTestInput(loaded);
            state.testInput = { ...state.testInput, ...loadedTest, names: loadedTest.names || state.testInput.names, description: loadedTest.description || state.testInput.description };
            await loadSharedResources(hasOwn(loaded, 'sharedResources') ? { source: loaded.sharedResources, autoDisable: true } : { autoDisable: true });
            if (isActive()) paint();
        } catch (error) {
            if (!isActive() || requestVersion !== state.requestVersion) return;
            notify(error?.message || t('生图设置读取失败'), true);
            paint();
        }
    };

    const runTestGeneration = async () => {
        const testInput = getTestInputFromDom(), config = readConfigFromDom();
        state.testInput = { ...state.testInput, ...testInput };
        setAiOutput('');
        setTestStatus({ generating: true, statusText: config.provider === 'baibai' ? t('正在请求柏宝绘…') : t('正在请求智慧姬…') });
        try {
            const result = await service.testGenerate({ ...testInput, prompt: state.testInput.finalPrompt, config, timeoutMs: config.timeoutMs });
            if (!isActive()) return;
            if (result?.prompt !== undefined) setPromptPreview(result.prompt);
            setAiOutput(getAiOutputFromResult(result));
            if (result?.ok === false) throw new Error(result?.error?.message || result?.message || t('图片生成失败'));
            const imagePath = getGeneratedImagePath(result);
            if (!imagePath) throw new Error(t('生图接口没有返回可显示的图片'));
            setTestStatus({ generating: false, statusText: t('测试图片已生成并保存'), imagePath });
        } catch (error) {
            if (!isActive()) return;
            setTestStatus({ generating: false, statusText: t('测试生成失败') });
            notify(error?.message || t('测试生成失败'), true);
        }
    };

    const runPresetAction = async ({ method, unavailableTitle, unavailableMessage, fallbackError, operation }) => {
        if (!presetService || typeof presetService[method] !== 'function') {
            showAlertDialog(ctx.container, unavailableTitle, unavailableMessage, t('知道了'), ctx.pageRuntime);
            return;
        }
        state.presetBusy = true;
        repaintKeepScroll();
        try { await operation(); }
        catch (error) { notify(error?.message || fallbackError, true); }
        finally { state.presetBusy = false; repaintKeepScroll(); }
    };

    const importImageGenerationPresetFile = file => file && runPresetAction({
        method: 'importImageGenerationPresets', unavailableTitle: t('无法导入生图预设'),
        unavailableMessage: t('当前设置页还没有接入生图预设导入接口。'), fallbackError: t('生图预设导入失败'),
        operation: async () => {
            const result = await presetService.importImageGenerationPresets({ source: JSON.parse(await file.text()) });
            if (result?.ok !== true) throw new Error(getErrorMessage(result, t('生图预设导入失败')));
            const imported = asArray(result.imageGenerationPresets);
            await loadSharedResources({ autoDisable: false });
            const importedPresetId = presetIdOf(imported[0]);
            const nextConfig = { ...getConfig(state.viewModel), ...(importedPresetId ? { promptTranslationPresetId: importedPresetId } : {}) };
            if (nextConfig.promptTranslationEnabled && !selectedImagePresetIsUsable(nextConfig)) nextConfig.promptTranslationEnabled = false;
            if (importedPresetId) await saveConfig(nextConfig, { rerender: false, refreshPreviewAfter: false });
            notify(imported.length ? t`已导入 ${imported.length} 个生图预设，并自动选中「${presetNameOf(imported[0])}」。` : t('生图预设文件已导入，但没有可选择的预设。'));
        },
    });

    const exportCurrentImageGenerationPreset = () => {
        const preset = selectedImagePreset(), presetId = presetIdOf(preset);
        if (!presetId) { notify(t('请先选择要导出的生图预设。'), true); return; }
        void runPresetAction({
            method: 'exportImageGenerationPreset', unavailableTitle: t('无法导出生图预设'),
            unavailableMessage: t('当前设置页还没有接入生图预设导出接口。'), fallbackError: t('生图预设导出失败'),
            operation: async () => {
                const res = await presetService.exportImageGenerationPreset({ imageGenerationPresetId: presetId });
                if (res?.ok !== true || !res.source || typeof res.source !== 'object') throw new Error(getErrorMessage(res, t('生图预设导出失败')));
                downloadTextFile(`yuzi-image-generation-${filenamePart(presetNameOf(preset))}.json`, JSON.stringify(res.source, null, 2), 'application/json');
                notify(t`已导出生图预设「${presetNameOf(preset)}」。`);
            },
        });
    };

    const deleteCurrentImageGenerationPreset = () => {
        const cfg = getConfig(state.viewModel), preset = selectedImagePreset(cfg), presetId = presetIdOf(preset);
        if (!presetId) { notify(t('请先选择要删除的生图预设。'), true); return; }
        void runPresetAction({
            method: 'deleteImageGenerationPreset', unavailableTitle: t('无法删除生图预设'),
            unavailableMessage: t('当前设置页还没有接入生图预设删除接口。'), fallbackError: t('生图预设删除失败'),
            operation: async () => {
                const res = await presetService.deleteImageGenerationPreset({ imageGenerationPresetId: presetId });
                if (res?.ok !== true || res?.deleted !== true) throw new Error(getErrorMessage(res, t('生图预设删除失败')));
                await saveConfig({ ...cfg, promptTranslationEnabled: false, promptTranslationPresetId: '' }, { rerender: false, refreshPreviewAfter: false });
                await loadSharedResources({ autoDisable: true });
                notify(t`已删除生图预设「${presetNameOf(preset)}」。`);
            },
        });
    };

    const bind = () => {
        bag.dispose();
        bag.add(bindSettingsGroupedControls(ctx.container, ctx.pageRuntime));
        const bindAll = (sel, type, fn) => qAll(sel).forEach(el => bag.bind(el, type, event => fn(el, event)));
        const saveSilent = () => void saveConfig(readConfigFromDom(), { refreshPreviewAfter: false });
        const saveRerender = () => void saveConfig(readConfigFromDom(), { rerender: true, refreshPreviewAfter: false });

        bag.bind(q('.phone-nav-back'), 'click', () => { ctx.state.mode = 'home'; ctx.render(); });
        const providerCheckboxes = qAll('#phone-image-generation-enabled, #phone-image-generation-baibai-enabled');
        providerCheckboxes.forEach(cb => bag.bind(cb, 'change', () => {
            if (cb.checked) providerCheckboxes.forEach(other => { other.checked = other === cb; });
            saveSilent();
        }));
        bindAll('.phone-image-generation-table-display-enabled, #phone-image-generation-qq-enabled, .phone-image-generation-theater-enabled, #phone-image-generation-timeout', 'change', saveSilent);

        const bindTranslationGuard = (sel, emptyMsg) => bag.bind(q(sel), 'change', () => {
            const cfg = readConfigFromDom();
            if (cfg.promptTranslationEnabled && !selectedImagePresetIsUsable(cfg)) { cfg.promptTranslationEnabled = false; notify(emptyMsg, true); }
            void saveConfig(cfg, { rerender: true, refreshPreviewAfter: false });
        });
        bindTranslationGuard('#phone-image-generation-prompt-translation-enabled', t('当前没有有效的生图预设，已自动关闭中文转换。'));
        bindTranslationGuard('#phone-image-generation-preset-select', t('所选生图预设为空，已自动关闭中文转换。'));
        bindAll('#phone-image-generation-api-preset-select, #phone-image-generation-prompt-translation-extract-tag, #phone-image-generation-prompt-translation-exclude-tags, .phone-image-generation-name-column', 'change', saveRerender);

        bindHiddenFilePicker(ctx.container, bag.bind, '#phone-image-generation-preset-import-btn', '#phone-image-generation-preset-import-file', file => void importImageGenerationPresetFile(file));
        bag.bind(q('#phone-image-generation-preset-export-btn'), 'click', exportCurrentImageGenerationPreset);
        bag.bind(q('#phone-image-generation-preset-delete-btn'), 'click', () => {
            showConfirmDialog(ctx.container, t('删除生图预设'), t`确定删除「${presetNameOf(selectedImagePreset())}」吗？删除后无法恢复。`, deleteCurrentImageGenerationPreset, t('删除'), t('取消'), ctx.pageRuntime);
        });
        bindAll('#phone-image-generation-test-names, #phone-image-generation-test-description', 'input', () => void refreshPreview());
        bag.bind(q('#phone-image-generation-test-generate'), 'click', () => void runTestGeneration());
        const testPreview = q('#phone-image-generation-test-preview');
        bag.bind(testPreview, 'click', (event) => {
            const btn = event.target?.closest?.('#phone-image-generation-test-preview-button');
            const imagePath = normalizeGeneratedImagePath(state.testInput.imagePath);
            if (!btn || (typeof testPreview?.contains === 'function' && !testPreview.contains(btn)) || !imagePath) return;
            event.preventDefault?.();
            showImageViewerDialog({ imagePath, altText: t('测试生成图片'), runtime: ctx.pageRuntime, frameless: true });
        });
        bag.bind(q('#phone-image-generation-add-mapping'), 'click', () => {
            const cfg = readConfigFromDom();
            void saveConfig({ ...cfg, roleMappings: [...cfg.roleMappings, { mappingId: createUniqueId('mapping'), sheetKey: '', tableNameSnapshot: '', nameColumn: null, promptColumns: [] }] }, { rerender: true, refreshPreviewAfter: false });
        });
        bag.bind(q('#phone-image-generation-clear-mappings'), 'click', () => {
            const cfg = readConfigFromDom();
            if (!cfg.roleMappings.length) return;
            showConfirmDialog(ctx.container, t('清空映射？'), t('将删除全部角色资料映射，删除后无法恢复。'), () => void saveConfig({ ...cfg, roleMappings: [] }, { rerender: true, refreshPreviewAfter: false }), t('清空'), t('取消'), ctx.pageRuntime);
        });
        bindAll('.phone-image-generation-table', 'change', (select) => {
            const cfg = readConfigFromDom(), index = Number(select?.dataset?.mappingIndex);
            if (!Number.isInteger(index) || !cfg.roleMappings[index]) return;
            const prev = getConfig(state.viewModel).roleMappings[index] || {};
            const apply = () => { cfg.roleMappings[index] = { ...cfg.roleMappings[index], nameColumn: null, promptColumns: [] }; void saveConfig(cfg, { rerender: true, refreshPreviewAfter: false }); };
            if (!prev.nameColumn && !asArray(prev.promptColumns).length) { apply(); return; }
            showConfirmDialog(ctx.container, t('切换人物资料表？'), t('切换后会清空已选的名字字段与提示词字段。'), apply, t('切换'), t('取消'), ctx.pageRuntime, { onCancel: repaintKeepScroll });
        });
        bindAll('.phone-image-generation-prompt-column', 'change', () => void saveConfig(readConfigFromDom()));
        const moveMapping = (btn, delta) => {
            const cfg = readConfigFromDom(), index = Number(btn?.dataset?.mappingIndex), target = index + delta;
            if (!Number.isInteger(index) || target < 0 || target >= cfg.roleMappings.length) return;
            [cfg.roleMappings[index], cfg.roleMappings[target]] = [cfg.roleMappings[target], cfg.roleMappings[index]];
            void saveConfig(cfg, { rerender: true, refreshPreviewAfter: false });
        };
        bindAll('.phone-image-generation-mapping-up', 'click', btn => moveMapping(btn, -1));
        bindAll('.phone-image-generation-mapping-down', 'click', btn => moveMapping(btn, 1));
        bindAll('.phone-image-generation-mapping-delete', 'click', (btn) => {
            const cfg = readConfigFromDom(), index = Number(btn?.dataset?.mappingIndex);
            if (!Number.isInteger(index) || index < 0 || index >= cfg.roleMappings.length) return;
            showConfirmDialog(ctx.container, t`删除映射 ${index + 1}？`, t('删除后无法恢复。'), () => {
                cfg.roleMappings.splice(index, 1);
                void saveConfig(cfg, { rerender: true, refreshPreviewAfter: false });
            }, t('删除'), t('取消'), ctx.pageRuntime);
        });
    };

    const paint = () => {
        if (!isActive()) return;
        ctx.container.innerHTML = buildImageGenerationPageHtml({
            ...state.viewModel, config: getConfig(state.viewModel), testInput: state.testInput,
            sharedResources: state.sharedResources, presetServiceAvailable: state.presetServiceAvailable, presetBusy: state.presetBusy,
        });
        bind();
    };

    return {
        activate() {
            state.active = true;
            clearSub();
            const cleanup = ctx?.subscribeContentPresetIndex?.(() => { if (isActive()) void load(); });
            if (typeof cleanup === 'function') state.contentPresetIndexCleanup = cleanup;
            void load();
        },
        update() { paint(); },
        dispose() { state.active = false; state.requestVersion += 1; clearSub(); bag.dispose(); },
    };
}

export function createImageGenerationPage(ctx) {
    const session = createImageGenerationPageSession(ctx);
    return { mount() { session.activate(); }, update() { session.update(); }, dispose() { session.dispose(); } };
}

export function renderImageGenerationPage(ctx) {
    return createImageGenerationPage(ctx).mount();
}
