import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { showImageViewerDialog } from '../services/image-viewer-dialog.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { showAlertDialog, showConfirmDialog } from '../ui/confirm-dialog.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { normalizeImagePromptOutputFilterSettings } from '../../image-generation/prompt-output-filter.js';

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function asText(value) {
    return String(value ?? '').trim();
}

function getErrorMessage(result, fallback) {
    return asText(result?.error?.message) || fallback;
}

function filenamePart(value) {
    return asText(value).replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').slice(0, 80) || 'preset';
}

function presetIdOf(preset) {
    return asText(preset?.presetId || preset?.id);
}

function presetNameOf(preset) {
    return asText(preset?.name) || t("未命名预设");
}

function isUsableImageGenerationPreset(preset) {
    return !!presetIdOf(preset)
        && asArray(preset?.entries).some((entry) => (
            entry
            && entry.enabled !== false
            && asText(entry.content)
        ));
}

function getPresetService(ctx) {
    return ctx?.qqV2PresetService
        || ctx?.qqV2Presets
        || ctx?.imageGenerationSettingsService?.qqV2PresetService
        || null;
}

function clonePresetResources(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
        status: asText(source.status) || 'unavailable',
        error: asText(source.error),
        apiPresets: asArray(source.apiPresets).map((preset) => ({ ...preset })),
        imageGenerationPresets: asArray(source.imageGenerationPresets).map((preset) => ({
            ...preset,
            entries: asArray(preset?.entries).map((entry) => ({ ...entry })),
        })),
    };
}

const GENERATED_IMAGE_PATH_PREFIX = 'user/images/yuzi-phone-generated/';

function normalizeGeneratedImagePath(value) {
    const path = String(value ?? '').trim();
    if (!path.startsWith(GENERATED_IMAGE_PATH_PREFIX)) return '';
    if (/[\\?#\u0000-\u001f]/u.test(path)) return '';
    if (/%(?:2e|2f|5c)/iu.test(path)) return '';
    const suffix = path.slice(GENERATED_IMAGE_PATH_PREFIX.length);
    if (!suffix) return '';
    const segments = suffix.split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) return '';
    return path;
}

function hasOwn(value, key) {
    return !!value
        && typeof value === 'object'
        && Object.prototype.hasOwnProperty.call(value, key);
}

function asColumnRef(value) {
    const columnIndex = Number(value?.columnIndex);
    if (!Number.isInteger(columnIndex) || columnIndex < 0) return null;
    return {
        columnIndex,
        headerSnapshot: asText(value?.headerSnapshot),
    };
}

function tableDisplayEnabledBySheetKey(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.entries(value).reduce((result, [rawSheetKey, enabled]) => {
        const sheetKey = asText(rawSheetKey);
        if (!sheetKey || ['__proto__', 'constructor', 'prototype'].includes(sheetKey)) return result;
        if (enabled === false) result[sheetKey] = false;
        return result;
    }, {});
}

function getConfig(viewModel = {}) {
    const config = viewModel?.config && typeof viewModel.config === 'object'
        ? viewModel.config
        : {};
    const promptOutputFilter = normalizeImagePromptOutputFilterSettings(config);
    return {
        enabled: config.enabled === true,
        provider: config.provider === 'baibai' ? 'baibai' : 'chatu8',
        timeoutMs: Number.isFinite(Number(config.timeoutMs)) ? Number(config.timeoutMs) : 300000,
        roleMappings: asArray(config.roleMappings),
        tableDisplayEnabledBySheetKey: tableDisplayEnabledBySheetKey(
            config.tableDisplayEnabledBySheetKey,
        ),
        qqEnabled: config.qqEnabled !== false,
        theaterEnabled: { square: config.theaterEnabled?.square === true, forum: config.theaterEnabled?.forum === true, live: config.theaterEnabled?.live === true },
        promptTranslationEnabled: config.promptTranslationEnabled === true,
        promptTranslationApiPresetId: asText(config.promptTranslationApiPresetId),
        promptTranslationPresetId: asText(config.promptTranslationPresetId),
        promptTranslationExtractTag: promptOutputFilter.extractTag,
        promptTranslationExcludeTags: promptOutputFilter.excludeTags,
    };
}

function cloneConfig(config) {
    const normalized = getConfig({ config });
    try {
        return JSON.parse(JSON.stringify(normalized));
    } catch {
        return {
            ...normalized,
            roleMappings: [...normalized.roleMappings],
        };
    }
}

function getTableDisplaySources(viewModel, config) {
    const seen = new Set();
    return asArray(viewModel?.tableDisplaySources).reduce((sources, source) => {
        const sheetKey = asText(source?.sheetKey);
        const tableName = asText(source?.tableName);
        if (!sheetKey || !tableName || seen.has(sheetKey)) return sources;
        seen.add(sheetKey);
        sources.push({
            sheetKey,
            tableName,
            enabled: source?.enabled !== false && config.tableDisplayEnabledBySheetKey[sheetKey] !== false,
        });
        return sources;
    }, []);
}

function getTable(viewModel, sheetKey) {
    return asArray(viewModel?.tables).find(table => asText(table?.sheetKey) === asText(sheetKey)) || null;
}

function getMappingHeaders(viewModel, mapping) {
    const table = getTable(viewModel, mapping?.sheetKey);
    return asArray(table?.headers)
        .map((header, index) => ({
            columnIndex: Number.isInteger(Number(header?.columnIndex)) ? Number(header.columnIndex) : index,
            rawName: String(header?.rawName ?? ''),
            displayName: asText(header?.displayName) || asText(header?.rawName) || t`列${index + 1}`,
        }))
        .filter(header => header.columnIndex >= 0);
}

function getResolvedMapping(viewModel, mapping, mappingIndex) {
    const mappings = asArray(viewModel?.resolvedMappings);
    const mappingId = asText(mapping?.mappingId);
    if (mappingId) {
        const matched = mappings.find(item => asText(item?.mappingId) === mappingId);
        if (matched) return matched;
    }
    return Number.isInteger(mappingIndex) ? mappings[mappingIndex] || null : null;
}

function isResolvedColumnAvailable(resolvedColumn, savedColumn, header) {
    if (!savedColumn || !header || savedColumn.columnIndex !== header.columnIndex) return false;
    const resolvedMatchesSaved = resolvedColumn
        && Number(resolvedColumn.columnIndex) === savedColumn.columnIndex
        && asText(resolvedColumn.headerSnapshot) === savedColumn.headerSnapshot;
    if (resolvedMatchesSaved) {
        return resolvedColumn.status === 'available'
            && asText(resolvedColumn.currentHeader) === header.rawName;
    }
    return !savedColumn.headerSnapshot || savedColumn.headerSnapshot === header.rawName;
}

function isMappingCurrentlyUnavailable(viewModel, mapping, resolvedMapping) {
    const table = getTable(viewModel, mapping?.sheetKey);
    if (!table || (asText(table.status) && asText(table.status) !== 'available')) return true;
    const headers = getMappingHeaders(viewModel, mapping);
    const nameColumn = asColumnRef(mapping?.nameColumn);
    if (!nameColumn) return true;
    const nameHeader = headers.find(header => header.columnIndex === nameColumn.columnIndex) || null;
    if (!isResolvedColumnAvailable(resolvedMapping?.nameColumn, nameColumn, nameHeader)) return true;
    const resolvedPromptColumns = asArray(resolvedMapping?.promptColumns);
    return asArray(mapping?.promptColumns)
        .map(asColumnRef)
        .filter(Boolean)
        .some((column) => {
            const header = headers.find(item => item.columnIndex === column.columnIndex) || null;
            const resolved = resolvedPromptColumns.find(
                item => Number(item?.columnIndex) === column.columnIndex
                    && asText(item?.headerSnapshot) === column.headerSnapshot,
            );
            return !isResolvedColumnAvailable(resolved, column, header);
        });
}

function buildTableOptions(viewModel, mapping) {
    const selectedSheetKey = asText(mapping?.sheetKey);
    const tables = asArray(viewModel?.tables);
    const hasSelectedTable = tables.some(table => asText(table?.sheetKey) === selectedSheetKey);
    const options = [`<option value="">${t("请选择表格")}</option>`];
    if (selectedSheetKey && !hasSelectedTable) {
        const snapshot = asText(mapping?.tableNameSnapshot) || selectedSheetKey;
        options.push(`<option value="${escapeHtmlAttr(selectedSheetKey)}" selected>${escapeHtml(t`${snapshot}（当前不可用）`)}</option>`);
    }
    tables.forEach((table) => {
        const sheetKey = asText(table?.sheetKey);
        if (!sheetKey) return;
        const tableName = asText(table?.tableName) || sheetKey;
        const unavailable = asText(table?.status) && asText(table.status) !== 'available';
        options.push(`<option value="${escapeHtmlAttr(sheetKey)}" ${sheetKey === selectedSheetKey ? 'selected' : ''}>${escapeHtml(`${tableName}${unavailable ? t("（当前不可用）") : ''}`)}</option>`);
    });
    return options.join('');
}

function buildNameColumnOptions(viewModel, mapping, resolvedMapping) {
    const selected = asColumnRef(mapping?.nameColumn);
    const headers = getMappingHeaders(viewModel, mapping);
    const selectedHeader = selected
        ? headers.find(header => header.columnIndex === selected.columnIndex) || null
        : null;
    const selectedExists = isResolvedColumnAvailable(
        resolvedMapping?.nameColumn,
        selected,
        selectedHeader,
    );
    const options = [`<option value="">${t("请选择名字字段")}</option>`];
    if (selected && !selectedExists) {
        const snapshot = selected.headerSnapshot || t`列${selected.columnIndex + 1}`;
        options.push(`<option value="missing:${selected.columnIndex}" selected disabled>${escapeHtml(t`${snapshot}（当前不可用）`)}</option>`);
    }
    headers.forEach((header) => {
        const isSelected = selectedExists && selected?.columnIndex === header.columnIndex;
        options.push(`<option value="column:${header.columnIndex}" ${isSelected ? 'selected' : ''}>${escapeHtml(header.displayName)}</option>`);
    });
    return options.join('');
}

function buildPromptColumnOptions(viewModel, mapping, mappingIndex, resolvedMapping) {
    const nameColumn = asColumnRef(mapping?.nameColumn);
    const selectedColumns = asArray(mapping?.promptColumns).map(asColumnRef).filter(Boolean);
    const headers = getMappingHeaders(viewModel, mapping);
    const resolvedColumns = asArray(resolvedMapping?.promptColumns);
    const isSelectedColumnAvailable = (selected, header) => {
        const resolved = resolvedColumns.find(
            column => Number(column?.columnIndex) === selected.columnIndex
                && asText(column?.headerSnapshot) === selected.headerSnapshot,
        );
        return isResolvedColumnAvailable(resolved, selected, header);
    };
    const availableHtml = headers
        .filter(header => header.columnIndex !== nameColumn?.columnIndex)
        .map((header) => {
            const checked = selectedColumns.some(
                column => isSelectedColumnAvailable(column, header),
            );
            return `
                <label class="phone-ios-row" for="phone-image-generation-prompt-column-${mappingIndex}-${header.columnIndex}">
                    <span class="phone-ios-row-label">${escapeHtml(header.displayName)}</span>
                    <span class="phone-ios-switch">
                        <input id="phone-image-generation-prompt-column-${mappingIndex}-${header.columnIndex}"
                            type="checkbox" class="phone-image-generation-prompt-column"
                            data-mapping-index="${mappingIndex}" data-column-state="available"
                            data-header-snapshot="${escapeHtmlAttr(header.rawName)}"
                            value="${header.columnIndex}" ${checked ? 'checked' : ''}>
                        <span class="phone-ios-switch-track" aria-hidden="true"></span>
                    </span>
                </label>
            `;
        }).join('');
    const missingHtml = selectedColumns
        .filter((column) => {
            if (column.columnIndex === nameColumn?.columnIndex) return false;
            const header = headers.find(item => item.columnIndex === column.columnIndex) || null;
            return !isSelectedColumnAvailable(column, header);
        })
        .map(column => `
            <label class="phone-ios-row is-disabled" for="phone-image-generation-prompt-column-${mappingIndex}-${column.columnIndex}-missing">
                <span class="phone-ios-row-label">${escapeHtml(t`${column.headerSnapshot || t`列${column.columnIndex + 1}`}（当前不可用）`)}</span>
                <span class="phone-ios-switch">
                    <input id="phone-image-generation-prompt-column-${mappingIndex}-${column.columnIndex}-missing"
                        type="checkbox" class="phone-image-generation-prompt-column"
                        data-mapping-index="${mappingIndex}" data-column-state="missing"
                        data-header-snapshot="${escapeHtmlAttr(column.headerSnapshot)}"
                        value="${column.columnIndex}" checked disabled>
                    <span class="phone-ios-switch-track" aria-hidden="true"></span>
                </span>
            </label>
        `).join('');
    return availableHtml || missingHtml
        ? `${availableHtml}${missingHtml}`
        : `<div class="phone-empty-msg">${t("请先选择有表头的表格和名字字段")}</div>`;
}

function buildMappingCardHtml(viewModel, mapping, index, total) {
    const mappingId = asText(mapping?.mappingId) || `mapping-${index + 1}`;
    const resolvedMapping = getResolvedMapping(viewModel, mapping, index);
    const unavailable = isMappingCurrentlyUnavailable(viewModel, mapping, resolvedMapping);
    const tableSelectId = `phone-image-generation-table-${index}`;
    const nameSelectId = `phone-image-generation-name-column-${index}`;
    return `
        <article class="phone-ios-group phone-image-generation-mapping-card"
            data-image-generation-mapping-id="${escapeHtmlAttr(mappingId)}" data-mapping-index="${index}">
            <div class="phone-ios-row phone-image-generation-mapping-head">
                <span class="phone-ios-row-label">${t`映射 ${index + 1}${unavailable ? t(" · 当前不可用") : ''}`}</span>
                <div class="phone-ios-row-actions">
                    <button type="button" class="phone-ios-mini-btn phone-image-generation-mapping-up"
                        data-mapping-index="${index}" ${index === 0 ? 'disabled' : ''}>${t`上移`}</button>
                    <button type="button" class="phone-ios-mini-btn phone-image-generation-mapping-down"
                        data-mapping-index="${index}" ${index === total - 1 ? 'disabled' : ''}>${t`下移`}</button>
                    <button type="button" class="phone-ios-mini-btn is-danger phone-image-generation-mapping-delete"
                        data-mapping-index="${index}">${t`删除`}</button>
                </div>
            </div>
            ${buildImageGenerationSelectRow({
                label: t`人物资料表`,
                selectId: tableSelectId,
                optionsHtml: buildTableOptions(viewModel, mapping),
                selectedLabel: getSelectedTableLabel(viewModel, mapping),
                className: 'phone-image-generation-table-row',
                selectClass: 'phone-image-generation-table',
                selectData: `data-mapping-index="${index}"`,
            })}
            ${buildImageGenerationSelectRow({
                label: t`名字匹配字段`,
                selectId: nameSelectId,
                optionsHtml: buildNameColumnOptions(viewModel, mapping, resolvedMapping),
                selectedLabel: getSelectedNameColumnLabel(viewModel, mapping, resolvedMapping),
                disabled: !getTable(viewModel, mapping?.sheetKey),
                className: 'phone-image-generation-name-column-row',
                selectClass: 'phone-image-generation-name-column',
                selectData: `data-mapping-index="${index}"`,
            })}
            <div class="phone-ios-row is-block phone-image-generation-prompt-columns-row">
                <span class="phone-ios-field-label">${t`写入提示词的字段`}</span>
                <div class="phone-image-generation-prompt-columns">
                    ${buildPromptColumnOptions(viewModel, mapping, index, resolvedMapping)}
                </div>
            </div>
        </article>
    `;
}

function buildTestImagePreviewHtml(imagePath) {
    const normalizedPath = normalizeGeneratedImagePath(imagePath);
    if (!normalizedPath) return '';
    return `
        <button
            id="phone-image-generation-test-preview-button"
            type="button"
            class="phone-image-generation-test-preview-button"
            aria-label="${t`点击放大查看测试生成图片`}"
            title="${t`点击放大查看`}"
        >
            <img
                class="phone-image-generation-test-preview-image"
                src="${escapeHtmlAttr(normalizedPath)}"
                alt="${t`测试生成图片`}"
            >
        </button>
    `;
}

function buildImageGenerationPresetOptions(presets, selectedPresetId) {
    const selectedId = asText(selectedPresetId);
    const list = asArray(presets);
    const selectedPreset = list.find((preset) => presetIdOf(preset) === selectedId) || null;
    const staleOption = selectedId && !selectedPreset
        ? `<option value="${escapeHtmlAttr(selectedId)}" selected disabled>${t`当前预设不可用`}</option>`
        : '';
    return [
        `<option value="" ${selectedId ? '' : 'selected'}>${t`请选择生图预设`}</option>`,
        staleOption,
        ...list.map((preset) => {
            const presetId = presetIdOf(preset);
            if (!presetId) return '';
            const empty = !isUsableImageGenerationPreset(preset);
            const suffix = empty ? t("（空预设）") : '';
            return `<option value="${escapeHtmlAttr(presetId)}" ${presetId === selectedId ? 'selected' : ''}>${escapeHtml(`${presetNameOf(preset)}${suffix}`)}</option>`;
        }),
    ].join('');
}

function buildApiPresetOptions(presets, selectedPresetId) {
    const selectedId = asText(selectedPresetId);
    const list = asArray(presets);
    const selectedPreset = list.find((preset) => presetIdOf(preset) === selectedId) || null;
    const staleOption = selectedId && !selectedPreset
        ? `<option value="${escapeHtmlAttr(selectedId)}" selected disabled>${t`当前转换 API 预设不可用`}</option>`
        : '';
    return [
        `<option value="" ${selectedId ? '' : 'selected'}>${t`请选择转换 API 预设`}</option>`,
        staleOption,
        ...list.map((preset) => {
            const presetId = presetIdOf(preset);
            if (!presetId) return '';
            const suffix = preset?.readOnly === true ? t("（只读）") : '';
            return `<option value="${escapeHtmlAttr(presetId)}" ${presetId === selectedId ? 'selected' : ''}>${escapeHtml(`${presetNameOf(preset)}${suffix}`)}</option>`;
        }),
    ].join('');
}

function buildPromptPreviewRowHtml({ id, label, value, placeholder = '', extraClass = '' }) {
    const resolvedValue = String(value ?? '');
    const className = `phone-image-generation-prompt-preview-row${extraClass ? ` ${escapeHtmlAttr(extraClass)}` : ''}`;
    return `
        <div class="phone-ios-row is-block ${className}" ${resolvedValue ? '' : 'data-empty="true"'}>
            <span class="phone-ios-field-label phone-image-generation-prompt-preview-label">${escapeHtml(label)}</span>
            <div id="${escapeHtmlAttr(id)}" class="phone-ios-field phone-prompt-preview-content">${escapeHtml(resolvedValue || placeholder)}</div>
        </div>
    `;
}

function buildImageGenerationGroupHtml({ title, desc = '', bodyHtml = '', extraClass = '' }) {
    return `
        <h2 class="phone-ios-group-header">${escapeHtml(title)}</h2>
        <section class="phone-ios-group${extraClass ? ` ${escapeHtmlAttr(extraClass)}` : ''}">
            ${bodyHtml}
        </section>
        ${desc ? `<p class="phone-ios-group-footer">${escapeHtml(desc)}</p>` : ''}
    `;
}

function buildImageGenerationSelectRow({
    label,
    selectId,
    optionsHtml,
    selectedLabel,
    disabled = false,
    className = '',
    selectClass = '',
    selectData = '',
}) {
    return `
        <button type="button" class="phone-ios-row is-tappable${className ? ` ${escapeHtmlAttr(className)}` : ''}"
            data-settings-select="${escapeHtmlAttr(selectId)}"
            ${disabled ? 'disabled' : ''}>
            <span class="phone-ios-row-label">${escapeHtml(label)}</span>
            <span class="phone-ios-row-value">
                <span class="phone-ios-row-value-text">${escapeHtml(selectedLabel || t("请选择"))}</span>
                <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
            </span>
        </button>
        <select id="${escapeHtmlAttr(selectId)}" class="${escapeHtmlAttr(selectClass)}"
            ${selectData} hidden ${disabled ? 'disabled' : ''}>${optionsHtml}</select>
    `;
}

function getSelectedTableLabel(viewModel, mapping) {
    const sheetKey = asText(mapping?.sheetKey);
    if (!sheetKey) return t("请选择表格");
    const table = getTable(viewModel, sheetKey);
    if (table) return asText(table.tableName) || sheetKey;
    return `${asText(mapping?.tableNameSnapshot) || sheetKey}${t("（当前不可用）")}`;
}

function getSelectedNameColumnLabel(viewModel, mapping, resolvedMapping) {
    const selected = asColumnRef(mapping?.nameColumn);
    if (!selected) return t("请选择名字字段");
    const header = getMappingHeaders(viewModel, mapping)
        .find(item => item.columnIndex === selected.columnIndex);
    if (isResolvedColumnAvailable(resolvedMapping?.nameColumn, selected, header)) {
        return header?.displayName || selected.headerSnapshot || t`列${selected.columnIndex + 1}`;
    }
    return `${selected.headerSnapshot || t`列${selected.columnIndex + 1}`}${t("（当前不可用）")}`;
}

function getTestInput(viewModel = {}) {
    const testInput = viewModel?.testInput && typeof viewModel.testInput === 'object'
        ? viewModel.testInput
        : {};
    return {
        names: String(testInput.names ?? ''),
        description: String(testInput.description ?? ''),
        finalPrompt: String(testInput.finalPrompt ?? viewModel?.finalPrompt ?? ''),
        aiOutput: String(
            testInput.aiOutput
            ?? testInput.translatedPrompt
            ?? testInput.translationOutput
            ?? viewModel?.aiOutput
            ?? viewModel?.translatedPrompt
            ?? '',
        ),
        imagePath: normalizeGeneratedImagePath(
            testInput.imagePath ?? viewModel?.testImagePath,
        ),
        statusText: String(testInput.statusText ?? ''),
        generating: testInput.generating === true,
    };
}

export function buildImageGenerationPageHtml(viewModel = {}) {
    const config = getConfig(viewModel);
    const testInput = getTestInput(viewModel);
    const mappings = config.roleMappings;
    const tableDisplaySources = getTableDisplaySources(viewModel, config);
    const sharedResources = clonePresetResources(viewModel.sharedResources);
    const presetServiceAvailable = viewModel.presetServiceAvailable === true;
    const presetBusy = viewModel.presetBusy === true;
    const imageGenerationPresets = sharedResources.imageGenerationPresets;
    const apiPresets = sharedResources.apiPresets;
    const selectedImagePreset = imageGenerationPresets.find(
        (preset) => presetIdOf(preset) === config.promptTranslationPresetId,
    ) || null;
    const hasUsableImagePreset = imageGenerationPresets.some(isUsableImageGenerationPreset);
    const canUseTranslation = presetServiceAvailable && hasUsableImagePreset && !presetBusy;
    const resourceStatus = sharedResources.status === 'ready'
        ? (hasUsableImagePreset ? '' : t("尚未导入有效的生图预设"))
        : sharedResources.error || (presetServiceAvailable ? t("生图预设读取中或暂不可用") : t("生图预设接口尚未接入"));
    const switchRow = ({ id, label, checked, className = '', data = '' }) => `
        <label class="phone-ios-row${className ? ` ${escapeHtmlAttr(className)}` : ''}" for="${escapeHtmlAttr(id)}">
            <span class="phone-ios-row-label">${escapeHtml(label)}</span>
            <span class="phone-ios-switch">
                <input id="${escapeHtmlAttr(id)}" type="checkbox" ${checked ? 'checked' : ''} ${data}>
                <span class="phone-ios-switch-track" aria-hidden="true"></span>
            </span>
        </label>
    `;
    const selectedApiPreset = apiPresets.find(
        (preset) => presetIdOf(preset) === config.promptTranslationApiPresetId,
    ) || null;
    const selectedImagePresetLabel = selectedImagePreset
        ? `${presetNameOf(selectedImagePreset)}${selectedImagePreset.readOnly === true ? t("（只读）") : ''}`
        : config.promptTranslationPresetId ? t("当前预设不可用") : t("请选择生图预设");
    const selectedApiPresetLabel = selectedApiPreset
        ? `${presetNameOf(selectedApiPreset)}${selectedApiPreset.readOnly === true ? t("（只读）") : ''}`
        : config.promptTranslationApiPresetId ? t("当前转换 API 预设不可用") : t("请选择转换 API 预设");
    const engineSection = buildImageGenerationGroupHtml({
        title: t("生图接口"),
        desc: t("接口配置跟随对应插件；最多选择一个，都不勾选则关闭生图。图片保存到：user/images/yuzi-phone-generated/"),
        bodyHtml: [
            switchRow({ id: 'phone-image-generation-enabled', label: t`智慧姬`, checked: config.enabled && config.provider === 'chatu8' }),
            switchRow({ id: 'phone-image-generation-baibai-enabled', label: t`柏宝绘`, checked: config.enabled && config.provider === 'baibai' }),
        ].join(''),
    });
    const builtinSourceControls = Object.entries({ square: '广场', forum: '论坛', live: '直播' })
        .map(([id, label]) => switchRow({
            id: `phone-image-generation-${id}-enabled`,
            label: t`${label}生图按钮`,
            checked: config.theaterEnabled[id],
            className: 'phone-image-generation-theater-row',
            data: `class="phone-image-generation-theater-enabled" data-scene-id="${escapeHtmlAttr(id)}"`,
        }))
        .join('');
    const builtinSection = buildImageGenerationGroupHtml({
        title: t("生图按钮显示位置"),
        desc: t("表格按钮默认关闭；取消勾选不隐藏已生成图片。"),
        bodyHtml: [
            switchRow({ id: 'phone-image-generation-qq-enabled', label: t`QQ 生图按钮`, checked: config.qqEnabled }),
            builtinSourceControls,
        ].join(''),
    });
    const tableDisplaySection = tableDisplaySources.length
        ? buildImageGenerationGroupHtml({
            title: t("表格美化生图"),
            desc: t("控制各表格的生图按钮是否显示。"),
            bodyHtml: tableDisplaySources.map((source) => switchRow({
                id: `phone-image-generation-table-${source.sheetKey}`,
                label: source.tableName,
                checked: source.enabled,
                className: 'phone-image-generation-table-display-row',
                data: `class="phone-image-generation-table-display-enabled" data-sheet-key="${escapeHtmlAttr(source.sheetKey)}"`,
            })).join(''),
        })
        : '';
    const translationSection = buildImageGenerationGroupHtml({
        title: t("中文提示词转换"),
        desc: t("使用所选 API 和生图预设转换提示词，再交给所选生图接口。"),
        extraClass: 'phone-image-generation-translation-section',
        bodyHtml: `
            ${switchRow({
                id: 'phone-image-generation-prompt-translation-enabled',
                label: t`启用中文 → Tag 转换`,
                checked: config.promptTranslationEnabled,
                className: 'phone-image-generation-translation-toggle',
                data: `${canUseTranslation && !!selectedImagePreset && isUsableImageGenerationPreset(selectedImagePreset) ? '' : 'disabled'}`,
            })}
            ${buildImageGenerationSelectRow({
                label: t`生图预设`,
                selectId: 'phone-image-generation-preset-select',
                optionsHtml: buildImageGenerationPresetOptions(imageGenerationPresets, config.promptTranslationPresetId),
                selectedLabel: selectedImagePresetLabel,
                disabled: !presetServiceAvailable || presetBusy,
            })}
            ${buildImageGenerationSelectRow({
                label: t`转换 API 预设`,
                selectId: 'phone-image-generation-api-preset-select',
                optionsHtml: buildApiPresetOptions(apiPresets, config.promptTranslationApiPresetId),
                selectedLabel: selectedApiPresetLabel,
                disabled: !presetServiceAvailable || presetBusy,
            })}
            <label class="phone-ios-row phone-image-generation-input-row" for="phone-image-generation-prompt-translation-extract-tag">
                <span class="phone-ios-row-label">${t`标签提取`}</span>
                <input id="phone-image-generation-prompt-translation-extract-tag" class="phone-ios-inline-input"
                    value="${escapeHtmlAttr(config.promptTranslationExtractTag)}"
                    placeholder="${t`例如：content`}"
                    title="${t`输入要提取的标签名，可不带尖括号。留空则保留 AI 全部输出。`}">
            </label>
            <label class="phone-ios-row phone-image-generation-input-row" for="phone-image-generation-prompt-translation-exclude-tags">
                <span class="phone-ios-row-label">${t`标签排除`}</span>
                <input id="phone-image-generation-prompt-translation-exclude-tags" class="phone-ios-inline-input"
                    value="${escapeHtmlAttr(config.promptTranslationExcludeTags.join('、'))}"
                    placeholder="${t`例如：analysis、meta`}"
                    title="${t`多个标签可用顿号、逗号、分号或空格分隔，可不带尖括号。`}">
            </label>
            <div class="phone-ios-row is-block phone-image-generation-status-row">
                <p class="phone-image-generation-preset-status${resourceStatus ? '' : ' is-empty'}">
                    ${escapeHtml(resourceStatus || t("已选择生图预设后，转换接口才会参与生图请求。"))}
                </p>
            </div>
            <div class="phone-ios-row phone-image-generation-actions-row">
                <div class="phone-ios-row-actions phone-image-generation-preset-actions">
                    <button type="button" class="phone-ios-mini-btn"
                        id="phone-image-generation-preset-import-btn"
                        ${presetServiceAvailable && !presetBusy ? '' : 'disabled'}>${t`导入生图预设`}</button>
                    <button type="button" class="phone-ios-mini-btn"
                        id="phone-image-generation-preset-export-btn"
                        ${selectedImagePreset && presetServiceAvailable && !presetBusy ? '' : 'disabled'}>${t`导出当前`}</button>
                    <button type="button" class="phone-ios-mini-btn is-danger"
                        id="phone-image-generation-preset-delete-btn"
                        ${selectedImagePreset && presetServiceAvailable && !presetBusy ? '' : 'disabled'}>${t`删除当前`}</button>
                    <input type="file" id="phone-image-generation-preset-import-file"
                        accept="application/json,.json" hidden
                        ${presetServiceAvailable && !presetBusy ? '' : 'disabled'}>
                </div>
            </div>
        `,
    });
    const testSection = buildImageGenerationGroupHtml({
        title: t("测试生图"),
        desc: t("多个人名用分号分隔（; 或；）。"),
        bodyHtml: `
            <label class="phone-ios-row phone-image-generation-input-row" for="phone-image-generation-test-names">
                <span class="phone-ios-row-label">${t`人物名字`}</span>
                <input id="phone-image-generation-test-names" class="phone-ios-inline-input"
                    value="${escapeHtmlAttr(testInput.names)}" placeholder="${t`例如：星野铃；木下`}">
            </label>
            <div class="phone-ios-row is-block">
                <label class="phone-ios-field-label" for="phone-image-generation-test-description">${t`图片描述`}</label>
                <textarea id="phone-image-generation-test-description" class="phone-ios-field"
                    rows="4" placeholder="${t`输入图片里发生的事情`}">${escapeHtml(testInput.description)}</textarea>
            </div>
            ${buildPromptPreviewRowHtml({
                id: 'phone-image-generation-prompt-preview',
                label: t("中文提示词"),
                value: testInput.finalPrompt,
                placeholder: t("输入人名或描述后预览。"),
            })}
            ${testInput.aiOutput
                ? buildPromptPreviewRowHtml({
                    id: 'phone-image-generation-ai-output',
                    label: t("AI 输出"),
                    value: testInput.aiOutput,
                    extraClass: 'phone-image-generation-ai-output-row',
                })
                : ''}
            <div class="phone-ios-row phone-image-generation-test-action-row">
                <button type="button" class="phone-ios-mini-btn phone-image-generation-test-generate"
                    id="phone-image-generation-test-generate" ${testInput.generating ? 'disabled' : ''}>${testInput.generating ? t("生成中…") : t("生成并保存测试图")}</button>
                <span id="phone-image-generation-test-status" class="phone-image-generation-test-status">${escapeHtml(testInput.statusText)}</span>
            </div>
            <div id="phone-image-generation-test-preview" class="phone-ios-row is-block phone-image-generation-test-preview"
                ${testInput.imagePath ? '' : 'hidden'}>
                ${buildTestImagePreviewHtml(testInput.imagePath)}
            </div>
        `,
    });
    const mappingsSection = buildImageGenerationGroupHtml({
        title: t("角色资料映射"),
        desc: t("按映射顺序匹配，命中即停；字段按表格列顺序拼接。"),
        bodyHtml: `
            <button type="button" class="phone-ios-row is-action" id="phone-image-generation-add-mapping">${t("添加映射")}</button>
            <div id="phone-image-generation-mappings" class="phone-image-generation-mapping-list">
                ${mappings.length
                    ? mappings.map((mapping, index) => buildMappingCardHtml(viewModel, mapping, index, mappings.length)).join('')
                    : `<div class="phone-ios-row phone-ios-row-empty">${t("未配置映射，也可用人名和描述生图。")}</div>`}
            </div>
            <button type="button" class="phone-ios-row is-action is-danger" id="phone-image-generation-clear-mappings"
                ${mappings.length ? '' : 'disabled'}>${t`清空映射`}</button>
        `,
    });
    const requestSection = buildImageGenerationGroupHtml({
        title: t("请求设置"),
        desc: t("智慧姬超时仅停止等待；柏宝绘超时会请求取消。"),
        bodyHtml: `
            <div class="phone-ios-row">
                <span class="phone-ios-row-label">${t`等待超时（秒）`}</span>
                <div class="phone-ios-stepper" data-settings-stepper="phone-image-generation-timeout" data-step="30" data-unit="">
                    <button type="button" class="phone-ios-stepper-btn" data-direction="-1" aria-label="${t`减少等待超时`}">−</button>
                    <output class="phone-ios-stepper-value">${escapeHtml(Math.round(config.timeoutMs / 1000))}</output>
                    <button type="button" class="phone-ios-stepper-btn" data-direction="1" aria-label="${t`增加等待超时`}">+</button>
                </div>
                <input id="phone-image-generation-timeout" type="number" min="30" max="1800" step="30"
                    value="${escapeHtmlAttr(Math.round(config.timeoutMs / 1000))}" hidden>
            </div>
        `,
    });
    return buildSettingsPageFrame({
        title: t("生图设置"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page phone-image-generation-page',
        bodyHtml: `${engineSection}${builtinSection}${tableDisplaySection}${translationSection}${testSection}${mappingsSection}${requestSection}`,
    });
}

function createMappingId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    return `mapping-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getPromptFromViewModel(viewModel = {}) {
    return String(
        viewModel?.testInput?.finalPrompt
        ?? viewModel?.finalPrompt
        ?? viewModel?.prompt
        ?? '',
    );
}

function getAiOutputFromViewModel(viewModel = {}) {
    return String(
        viewModel?.testInput?.aiOutput
        ?? viewModel?.testInput?.translatedPrompt
        ?? viewModel?.testInput?.translationOutput
        ?? viewModel?.aiOutput
        ?? viewModel?.translatedPrompt
        ?? viewModel?.translationOutput
        ?? '',
    );
}

function getAiOutputFromResult(result = {}) {
    return String(
        result?.aiOutput
        ?? result?.translatedPrompt
        ?? result?.translationOutput
        ?? result?.promptTranslationOutput
        ?? result?.translatedTagPrompt
        ?? result?.tagPrompt
        ?? result?.promptTranslation?.content
        ?? '',
    );
}

function getGeneratedImagePath(result = {}) {
    return normalizeGeneratedImagePath(
        result?.path
        ?? result?.imagePath
        ?? result?.asset?.path
        ?? '',
    );
}

function clampTimeoutMs(seconds) {
    const parsed = Number(seconds);
    const safeSeconds = Number.isFinite(parsed) ? Math.min(1800, Math.max(30, parsed)) : 300;
    return Math.round(safeSeconds * 1000);
}

function findHeader(viewModel, sheetKey, columnIndex) {
    const table = getTable(viewModel, sheetKey);
    return getMappingHeaders({ tables: table ? [table] : [] }, { sheetKey })
        .find(header => header.columnIndex === Number(columnIndex)) || null;
}

function parseColumnSelection(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return { columnIndex: -1, state: 'unselected' };
    const tagged = /^(column|missing):(\d+)$/u.exec(raw);
    if (tagged) {
        return {
            columnIndex: Number(tagged[2]),
            state: tagged[1] === 'missing' ? 'missing' : 'available',
        };
    }
    const columnIndex = Number(raw);
    return {
        columnIndex: Number.isInteger(columnIndex) && columnIndex >= 0 ? columnIndex : -1,
        state: 'available',
    };
}

function readMappingConfig(card, viewModel, fallbackMapping = {}) {
    const mappingIndex = Number(card?.dataset?.mappingIndex);
    const fallback = Number.isInteger(mappingIndex)
        ? getConfig(viewModel).roleMappings[mappingIndex] || fallbackMapping
        : fallbackMapping;
    const tableSelect = card?.querySelector?.('.phone-image-generation-table');
    const nameSelect = card?.querySelector?.('.phone-image-generation-name-column');
    const sheetKey = asText(tableSelect?.value ?? fallback?.sheetKey);
    const table = getTable(viewModel, sheetKey);
    const nameSelection = parseColumnSelection(nameSelect?.value);
    const nameColumnIndex = nameSelection.columnIndex;
    const nameHeader = Number.isInteger(nameColumnIndex)
        ? findHeader(viewModel, sheetKey, nameColumnIndex)
        : null;
    const nameColumn = Number.isInteger(nameColumnIndex)
        ? {
            columnIndex: nameColumnIndex,
            headerSnapshot: nameSelection.state === 'missing'
                ? asText(fallback?.nameColumn?.headerSnapshot)
                : nameHeader?.rawName
                    || nameHeader?.displayName
                    || asText(fallback?.nameColumn?.headerSnapshot),
        }
        : null;
    const promptColumnByIndex = new Map();
    Array.from(card?.querySelectorAll?.('.phone-image-generation-prompt-column') || [])
        .filter(input => input?.checked === true)
        .forEach((input) => {
            const columnIndex = Number(input?.value);
            if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex === nameColumn?.columnIndex) return;
            const header = findHeader(viewModel, sheetKey, columnIndex);
            const fallbackColumn = asArray(fallback?.promptColumns)
                .find(column => Number(column?.columnIndex) === columnIndex);
            const isMissing = input?.dataset?.columnState === 'missing' || input?.disabled === true;
            const nextColumn = {
                columnIndex,
                headerSnapshot: isMissing
                    ? asText(input?.dataset?.headerSnapshot) || asText(fallbackColumn?.headerSnapshot)
                    : header?.rawName
                        || header?.displayName
                        || asText(input?.dataset?.headerSnapshot)
                        || asText(fallbackColumn?.headerSnapshot),
            };
            if (!promptColumnByIndex.has(columnIndex) || !isMissing) {
                promptColumnByIndex.set(columnIndex, nextColumn);
            }
        });
    const promptColumns = [...promptColumnByIndex.values()]
        .sort((left, right) => left.columnIndex - right.columnIndex);
    return {
        mappingId: asText(card?.dataset?.imageGenerationMappingId) || asText(fallback?.mappingId) || createMappingId(),
        sheetKey,
        tableNameSnapshot: asText(table?.tableName) || asText(fallback?.tableNameSnapshot),
        nameColumn,
        promptColumns,
    };
}

function createImageGenerationPageSession(ctx) {
    const service = ctx?.imageGenerationSettingsService;
    if (!service
        || typeof service.loadViewModel !== 'function'
        || typeof service.saveConfig !== 'function'
        || typeof service.testGenerate !== 'function') {
        throw new TypeError(t("imageGenerationSettingsService 必须提供 loadViewModel/saveConfig/testGenerate"));
    }
    const state = {
        active: false,
        requestVersion: 0,
        saveVersion: 0,
        committedSaveVersion: 0,
        failedSaveVersion: 0,
        committedConfig: {
            enabled: false,
            timeoutMs: 300000,
            roleMappings: [],
            tableDisplayEnabledBySheetKey: {},
            promptTranslationEnabled: false,
            promptTranslationApiPresetId: '',
            promptTranslationPresetId: '',
        },
        viewModel: {
            config: {
                enabled: false,
                timeoutMs: 300000,
                roleMappings: [],
                tableDisplayEnabledBySheetKey: {},
                promptTranslationEnabled: false,
                promptTranslationApiPresetId: '',
                promptTranslationPresetId: '',
                promptTranslationExtractTag: '',
                promptTranslationExcludeTags: [],
            },
            tables: [],
        },
        testInput: {
            names: '',
            description: '',
            finalPrompt: '',
            aiOutput: '',
            imagePath: '',
            statusText: '',
            generating: false,
        },
        sharedResources: {
            status: 'unavailable',
            error: '',
            apiPresets: [],
            imageGenerationPresets: [],
        },
        presetServiceAvailable: false,
        presetBusy: false,
        resourceRequestVersion: 0,
        cleanups: [],
        contentPresetIndexCleanup: null,
    };
    const isActive = () => state.active && ctx?.pageRuntime?.isDisposed?.() !== true;
    const clearBindings = () => {
        state.cleanups.splice(0).forEach((cleanup) => {
            try {
                cleanup?.();
            } catch {
                // 页面销毁时继续清理剩余监听器。
            }
        });
    };
    const clearContentPresetIndexSubscription = () => {
        const cleanup = state.contentPresetIndexCleanup;
        state.contentPresetIndexCleanup = null;
        try {
            cleanup?.();
        } catch {
            // 订阅清理失败不妨碍设置页销毁。
        }
    };
    const addListener = (target, type, listener, options) => {
        if (!target || typeof listener !== 'function') return;
        const cleanup = ctx?.pageRuntime?.addEventListener?.(target, type, listener, options);
        if (typeof cleanup === 'function') {
            state.cleanups.push(cleanup);
            return;
        }
        target.addEventListener?.(type, listener, options);
        state.cleanups.push(() => target.removeEventListener?.(type, listener, options));
    };
    const presetService = getPresetService(ctx);
    const notify = (message, isError = false) => {
        ctx.showToast?.(ctx.container, message, isError, ctx.pageRuntime);
    };
    const repaintKeepScroll = () => {
        if (!isActive()) return;
        if (typeof ctx.rerenderImageGenerationKeepScroll === 'function') {
            ctx.rerenderImageGenerationKeepScroll();
            return;
        }
        paint();
    };
    const selectedImagePreset = (config = getConfig(state.viewModel)) => (
        asArray(state.sharedResources.imageGenerationPresets).find(
            (preset) => presetIdOf(preset) === asText(config.promptTranslationPresetId),
        ) || null
    );
    const selectedImagePresetIsUsable = (config = getConfig(state.viewModel)) => (
        isUsableImageGenerationPreset(selectedImagePreset(config))
    );
    const clearInvalidTranslationSelection = async ({ notifyUser = false } = {}) => {
        const config = getConfig(state.viewModel);
        if (!config.promptTranslationEnabled || selectedImagePresetIsUsable(config)) return false;
        const saved = await saveConfig({
            ...config,
            promptTranslationEnabled: false,
        }, {
            rerender: false,
            refreshPreviewAfter: false,
        });
        if (saved && notifyUser) notify(t("当前没有有效的生图预设，已自动关闭中文转换。"), true);
        return saved;
    };
    const applySharedResources = async (source, { autoDisable = true } = {}) => {
        state.sharedResources = clonePresetResources(source);
        if (autoDisable && state.sharedResources.status === 'ready') {
            await clearInvalidTranslationSelection({ notifyUser: false });
        }
        return state.sharedResources.status === 'ready';
    };
    const loadSharedResources = async ({ autoDisable = true, source } = {}) => {
        const resourceRequestVersion = ++state.resourceRequestVersion;
        if (source !== undefined) {
            state.presetServiceAvailable = Boolean(presetService);
            return applySharedResources(source, { autoDisable });
        }
        if (!presetService || typeof presetService.readSharedResources !== 'function') {
            state.presetServiceAvailable = false;
            state.sharedResources = {
                status: 'unavailable',
                error: t("生图预设接口尚未接入"),
                apiPresets: [],
                imageGenerationPresets: [],
            };
            return false;
        }

        state.presetServiceAvailable = true;
        try {
            const result = await presetService.readSharedResources();
            if (!isActive() || resourceRequestVersion !== state.resourceRequestVersion) return false;
            if (result?.ok === false) {
                state.sharedResources = {
                    status: asText(result.status) || 'failed',
                    error: getErrorMessage(result, t("生图预设读取失败")),
                    apiPresets: [],
                    imageGenerationPresets: [],
                };
                return false;
            }
            return applySharedResources({
                status: 'ready',
                apiPresets: result?.apiPresets,
                imageGenerationPresets: result?.imageGenerationPresets,
            }, { autoDisable });
        } catch (error) {
            if (!isActive() || resourceRequestVersion !== state.resourceRequestVersion) return false;
            state.sharedResources = {
                status: 'failed',
                error: error?.message || t("生图预设读取失败"),
                apiPresets: [],
                imageGenerationPresets: [],
            };
            return false;
        }
    };
    const getTestInputFromDom = () => ({
        names: String(ctx.container.querySelector('#phone-image-generation-test-names')?.value ?? state.testInput.names),
        description: String(ctx.container.querySelector('#phone-image-generation-test-description')?.value ?? state.testInput.description),
    });
    const readConfigFromDom = () => {
        const current = getConfig(state.viewModel);
        const cards = Array.from(ctx.container.querySelectorAll('.phone-image-generation-mapping-card') || []);
        const tableDisplayEnabled = { ...current.tableDisplayEnabledBySheetKey };
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-table-display-enabled') || [])
            .forEach((checkbox) => {
                const sheetKey = asText(checkbox?.dataset?.sheetKey);
                if (!sheetKey) return;
                if (checkbox.checked === true) {
                    delete tableDisplayEnabled[sheetKey];
                } else {
                    tableDisplayEnabled[sheetKey] = false;
                }
            });
        const translationToggle = ctx.container.querySelector('#phone-image-generation-prompt-translation-enabled');
        const imagePresetSelect = ctx.container.querySelector('#phone-image-generation-preset-select');
        const apiPresetSelect = ctx.container.querySelector('#phone-image-generation-api-preset-select');
        const extractTagInput = ctx.container.querySelector(
            '#phone-image-generation-prompt-translation-extract-tag',
        );
        const excludeTagsInput = ctx.container.querySelector(
            '#phone-image-generation-prompt-translation-exclude-tags',
        );
        const smartGirlEnabled = ctx.container.querySelector('#phone-image-generation-enabled')?.checked === true;
        const baiBaiEnabled = ctx.container.querySelector('#phone-image-generation-baibai-enabled')?.checked === true;
        return {
            enabled: smartGirlEnabled || baiBaiEnabled,
            provider: baiBaiEnabled ? 'baibai' : smartGirlEnabled ? 'chatu8' : current.provider,
            qqEnabled: ctx.container.querySelector('#phone-image-generation-qq-enabled')?.checked ?? current.qqEnabled,
            theaterEnabled: Object.fromEntries(['square','forum','live'].map(id => [id, ctx.container.querySelector('[data-scene-id="' + id + '"]')?.checked ?? current.theaterEnabled[id]])),
            timeoutMs: clampTimeoutMs(ctx.container.querySelector('#phone-image-generation-timeout')?.value),
            roleMappings: cards.length > 0
                ? cards.map((card, index) => readMappingConfig(card, state.viewModel, current.roleMappings[index]))
                : current.roleMappings,
            tableDisplayEnabledBySheetKey: tableDisplayEnabled,
            promptTranslationEnabled: translationToggle
                ? translationToggle.checked === true
                : current.promptTranslationEnabled,
            promptTranslationApiPresetId: apiPresetSelect
                ? asText(apiPresetSelect.value)
                : current.promptTranslationApiPresetId,
            promptTranslationPresetId: imagePresetSelect
                ? asText(imagePresetSelect.value)
                : current.promptTranslationPresetId,
            promptTranslationExtractTag: extractTagInput
                ? asText(extractTagInput.value)
                : current.promptTranslationExtractTag,
            promptTranslationExcludeTags: excludeTagsInput
                ? String(excludeTagsInput.value ?? '')
                : current.promptTranslationExcludeTags,
        };
    };
    const setPromptPreview = (prompt) => {
        state.testInput.finalPrompt = String(prompt ?? '');
        const target = ctx.container.querySelector('#phone-image-generation-prompt-preview');
        if (target) {
            const hasPrompt = Boolean(state.testInput.finalPrompt);
            target.textContent = hasPrompt
                ? state.testInput.finalPrompt
                : t("输入人名或描述后预览。");
            target.closest('.phone-image-generation-prompt-preview-row')?.toggleAttribute('data-empty', !hasPrompt);
        }
    };
    const setAiOutput = (output) => {
        state.testInput.aiOutput = String(output ?? '');
        const existing = ctx.container.querySelector('#phone-image-generation-ai-output');
        if (existing) {
            const row = existing.closest('.phone-image-generation-prompt-preview-row');
            if (row) row.remove();
        }
        if (!state.testInput.aiOutput) return;
        const previewAnchor = ctx.container.querySelector('#phone-image-generation-prompt-preview');
        const previewRow = previewAnchor?.closest('.phone-image-generation-prompt-preview-row');
        if (!previewRow) return;
        const row = document.createElement('div');
        row.className = 'phone-ios-row is-block phone-image-generation-prompt-preview-row phone-image-generation-ai-output-row';
        const label = document.createElement('span');
        label.className = 'phone-ios-field-label phone-image-generation-prompt-preview-label';
        label.textContent = t("AI 输出");
        const value = document.createElement('div');
        value.id = 'phone-image-generation-ai-output';
        value.className = 'phone-ios-field phone-prompt-preview-content';
        value.textContent = state.testInput.aiOutput;
        row.append(label, value);
        previewRow.insertAdjacentElement('afterend', row);
    };
    const setTestStatus = ({ generating = false, statusText = '', imagePath } = {}) => {
        state.testInput.generating = generating;
        state.testInput.statusText = String(statusText ?? '');
        if (imagePath !== undefined) {
            state.testInput.imagePath = normalizeGeneratedImagePath(imagePath);
        }
        const button = ctx.container.querySelector('#phone-image-generation-test-generate');
        if (button) {
            button.disabled = generating;
            button.textContent = generating ? t("生成中…") : t("生成并保存测试图");
        }
        const status = ctx.container.querySelector('#phone-image-generation-test-status');
        if (status) status.textContent = state.testInput.statusText;
        const preview = ctx.container.querySelector('#phone-image-generation-test-preview');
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
            const next = await service.loadViewModel({
                config: readConfigFromDom(),
                testInput,
            });
            if (!isActive() || requestVersion !== state.requestVersion) return;
            if (next && typeof next === 'object') {
                state.viewModel = {
                    ...state.viewModel,
                    ...next,
                    config: next.config || state.viewModel.config,
                    tables: hasOwn(next, 'tables') ? asArray(next.tables) : state.viewModel.tables,
                    resolvedMappings: hasOwn(next, 'resolvedMappings')
                        ? asArray(next.resolvedMappings)
                        : state.viewModel.resolvedMappings,
                };
            }
            if (hasOwn(next, 'sharedResources')) {
                await loadSharedResources({
                    source: next.sharedResources,
                    autoDisable: false,
                });
            }
            setPromptPreview(getPromptFromViewModel(next));
            setAiOutput(getAiOutputFromViewModel(next));
        } catch (error) {
            if (!isActive() || requestVersion !== state.requestVersion) return;
            setPromptPreview('');
            setAiOutput('');
            ctx.showToast?.(ctx.container, error?.message || t("提示词预览失败"), true);
        }
    };
    const restoreCommittedConfig = ({ notify = true } = {}) => {
        state.viewModel = {
            ...state.viewModel,
            config: cloneConfig(state.committedConfig),
        };
        if (notify) {
            ctx.showToast?.(ctx.container, t("生图设置保存失败"), true);
        }
        if (typeof ctx.rerenderImageGenerationKeepScroll === 'function') {
            ctx.rerenderImageGenerationKeepScroll();
        } else {
            paint();
        }
    };
    const saveConfig = async (nextConfig, { rerender = false, refreshPreviewAfter = true } = {}) => {
        state.requestVersion += 1;
        const saveVersion = ++state.saveVersion;
        try {
            const saved = await service.saveConfig(nextConfig);
            if (!isActive()) return false;
            if (saved?.ok !== true) {
                if (saveVersion === state.saveVersion) {
                    state.failedSaveVersion = saveVersion;
                    restoreCommittedConfig();
                }
                return false;
            }
            if (saveVersion > state.committedSaveVersion) {
                state.committedSaveVersion = saveVersion;
                state.committedConfig = cloneConfig(saved.config || nextConfig);
            }
            if (saveVersion !== state.saveVersion) {
                if (state.failedSaveVersion === state.saveVersion) {
                    restoreCommittedConfig({ notify: false });
                }
                return true;
            }
            state.failedSaveVersion = 0;
            state.viewModel = {
                ...state.viewModel,
                ...(saved && typeof saved === 'object' ? saved : {}),
                config: cloneConfig(state.committedConfig),
                tables: hasOwn(saved, 'tables') ? asArray(saved.tables) : state.viewModel.tables,
                resolvedMappings: hasOwn(saved, 'resolvedMappings')
                    ? asArray(saved.resolvedMappings)
                    : state.viewModel.resolvedMappings,
            };
            if (rerender) {
                ctx.rerenderImageGenerationKeepScroll?.();
            } else if (refreshPreviewAfter) {
                void refreshPreview();
            }
            return true;
        } catch (error) {
            if (isActive()) {
                restoreCommittedConfig();
            }
            return false;
        }
    };
    const load = async () => {
        const requestVersion = ++state.requestVersion;
        try {
            const loaded = await service.loadViewModel();
            if (!isActive() || requestVersion !== state.requestVersion) return;
            state.viewModel = loaded && typeof loaded === 'object'
                ? loaded
                : state.viewModel;
            state.committedConfig = cloneConfig(state.viewModel.config);
            const loadedTest = getTestInput(loaded);
            state.testInput = {
                ...state.testInput,
                ...loadedTest,
                names: loadedTest.names || state.testInput.names,
                description: loadedTest.description || state.testInput.description,
            };
            if (hasOwn(loaded, 'sharedResources')) {
                await loadSharedResources({
                    source: loaded.sharedResources,
                    autoDisable: true,
                });
            } else {
                await loadSharedResources({ autoDisable: true });
            }
            if (!isActive()) return;
            paint();
        } catch (error) {
            if (!isActive() || requestVersion !== state.requestVersion) return;
            ctx.showToast?.(ctx.container, error?.message || t("生图设置读取失败"), true);
            paint();
        }
    };
    const runTestGeneration = async () => {
        const testInput = getTestInputFromDom();
        const config = readConfigFromDom();
        state.testInput = { ...state.testInput, ...testInput };
        setAiOutput('');
        setTestStatus({
            generating: true,
            statusText: config.provider === 'baibai' ? t("正在请求柏宝绘…") : t("正在请求智慧姬…"),
        });
        try {
            const result = await service.testGenerate({
                ...testInput,
                prompt: state.testInput.finalPrompt,
                config,
                timeoutMs: config.timeoutMs,
            });
            if (!isActive()) return;
            if (result?.prompt !== undefined) setPromptPreview(result.prompt);
            setAiOutput(getAiOutputFromResult(result));
            if (result?.ok === false) {
                throw new Error(result?.error?.message || result?.message || t("图片生成失败"));
            }
            const imagePath = getGeneratedImagePath(result);
            if (!imagePath) throw new Error(t("生图接口没有返回可显示的图片"));
            setTestStatus({
                generating: false,
                statusText: t("测试图片已生成并保存"),
                imagePath,
            });
        } catch (error) {
            if (!isActive()) return;
            setTestStatus({ generating: false, statusText: t("测试生成失败") });
            ctx.showToast?.(ctx.container, error?.message || t("测试生成失败"), true);
        }
    };
    const importImageGenerationPresetFile = async (file) => {
        if (!file) return;
        if (!presetService || typeof presetService.importImageGenerationPresets !== 'function') {
            showAlertDialog(
                ctx.container,
                t("无法导入生图预设"),
                t("当前设置页还没有接入生图预设导入接口。"),
                t("知道了"),
                ctx.pageRuntime,
            );
            return;
        }

        state.presetBusy = true;
        repaintKeepScroll();
        try {
            const source = JSON.parse(await file.text());
            const result = await presetService.importImageGenerationPresets({ source });
            if (result?.ok !== true) {
                throw new Error(getErrorMessage(result, t("生图预设导入失败")));
            }

            const imported = asArray(result.imageGenerationPresets);
            await loadSharedResources({ autoDisable: false });
            const importedPresetId = presetIdOf(imported[0]);
            const current = getConfig(state.viewModel);
            const nextConfig = {
                ...current,
                ...(importedPresetId ? { promptTranslationPresetId: importedPresetId } : {}),
            };
            if (nextConfig.promptTranslationEnabled && !selectedImagePresetIsUsable(nextConfig)) {
                nextConfig.promptTranslationEnabled = false;
            }
            if (importedPresetId) {
                await saveConfig(nextConfig, {
                    rerender: false,
                    refreshPreviewAfter: false,
                });
            }
            notify(imported.length
                ? t`已导入 ${imported.length} 个生图预设，并自动选中「${presetNameOf(imported[0])}」。`
                : t("生图预设文件已导入，但没有可选择的预设。"));
        } catch (error) {
            notify(error?.message || t("生图预设导入失败"), true);
        } finally {
            state.presetBusy = false;
            repaintKeepScroll();
        }
    };
    const exportCurrentImageGenerationPreset = async () => {
        const config = getConfig(state.viewModel);
        const preset = selectedImagePreset(config);
        const presetId = presetIdOf(preset);
        if (!presetId) {
            notify(t("请先选择要导出的生图预设。"), true);
            return;
        }
        if (!presetService || typeof presetService.exportImageGenerationPreset !== 'function') {
            showAlertDialog(
                ctx.container,
                t("无法导出生图预设"),
                t("当前设置页还没有接入生图预设导出接口。"),
                t("知道了"),
                ctx.pageRuntime,
            );
            return;
        }

        state.presetBusy = true;
        repaintKeepScroll();
        try {
            const result = await presetService.exportImageGenerationPreset({
                imageGenerationPresetId: presetId,
            });
            if (result?.ok !== true || !result.source || typeof result.source !== 'object') {
                throw new Error(getErrorMessage(result, t("生图预设导出失败")));
            }
            const filename = `yuzi-image-generation-${filenamePart(presetNameOf(preset))}.json`;
            downloadTextFile(filename, JSON.stringify(result.source, null, 2), 'application/json');
            notify(t`已导出生图预设「${presetNameOf(preset)}」。`);
        } catch (error) {
            notify(error?.message || t("生图预设导出失败"), true);
        } finally {
            state.presetBusy = false;
            repaintKeepScroll();
        }
    };
    const deleteCurrentImageGenerationPreset = async () => {
        const config = getConfig(state.viewModel);
        const preset = selectedImagePreset(config);
        const presetId = presetIdOf(preset);
        if (!presetId) {
            notify(t("请先选择要删除的生图预设。"), true);
            return;
        }
        if (!presetService || typeof presetService.deleteImageGenerationPreset !== 'function') {
            showAlertDialog(
                ctx.container,
                t("无法删除生图预设"),
                t("当前设置页还没有接入生图预设删除接口。"),
                t("知道了"),
                ctx.pageRuntime,
            );
            return;
        }

        state.presetBusy = true;
        repaintKeepScroll();
        try {
            const result = await presetService.deleteImageGenerationPreset({
                imageGenerationPresetId: presetId,
            });
            if (result?.ok !== true || result?.deleted !== true) {
                throw new Error(getErrorMessage(result, t("生图预设删除失败")));
            }
            await saveConfig({
                ...config,
                promptTranslationEnabled: false,
                promptTranslationPresetId: '',
            }, {
                rerender: false,
                refreshPreviewAfter: false,
            });
            await loadSharedResources({ autoDisable: true });
            notify(t`已删除生图预设「${presetNameOf(preset)}」。`);
        } catch (error) {
            notify(error?.message || t("生图预设删除失败"), true);
        } finally {
            state.presetBusy = false;
            repaintKeepScroll();
        }
    };
    const bind = () => {
        clearBindings();
        state.cleanups.push(bindSettingsGroupedControls(ctx.container, ctx.pageRuntime));
        addListener(ctx.container.querySelector('.phone-nav-back'), 'click', () => {
            ctx.state.mode = 'home';
            ctx.render();
        });
        const providerCheckboxes = [
            ctx.container.querySelector('#phone-image-generation-enabled'),
            ctx.container.querySelector('#phone-image-generation-baibai-enabled'),
        ].filter(Boolean);
        providerCheckboxes.forEach((checkbox) => {
            addListener(checkbox, 'change', () => {
                if (checkbox.checked) {
                    providerCheckboxes.forEach((other) => { other.checked = other === checkbox; });
                }
                void saveConfig(readConfigFromDom(), { refreshPreviewAfter: false });
            });
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-table-display-enabled') || [])
            .forEach((checkbox) => {
                addListener(checkbox, 'change', () => {
                    void saveConfig(readConfigFromDom(), { refreshPreviewAfter: false });
                });
            });
        Array.from(ctx.container.querySelectorAll('#phone-image-generation-qq-enabled, .phone-image-generation-theater-enabled') || []).forEach(checkbox => {
            addListener(checkbox, 'change', () => { void saveConfig(readConfigFromDom(), { refreshPreviewAfter: false }); });
        });
        addListener(ctx.container.querySelector('#phone-image-generation-prompt-translation-enabled'), 'change', () => {
            const config = readConfigFromDom();
            if (config.promptTranslationEnabled && !selectedImagePresetIsUsable(config)) {
                config.promptTranslationEnabled = false;
                notify(t("当前没有有效的生图预设，已自动关闭中文转换。"), true);
            }
            void saveConfig(config, {
                rerender: true,
                refreshPreviewAfter: false,
            });
        });
        addListener(ctx.container.querySelector('#phone-image-generation-preset-select'), 'change', () => {
            const config = readConfigFromDom();
            if (config.promptTranslationEnabled && !selectedImagePresetIsUsable(config)) {
                config.promptTranslationEnabled = false;
                notify(t("所选生图预设为空，已自动关闭中文转换。"), true);
            }
            void saveConfig(config, {
                rerender: true,
                refreshPreviewAfter: false,
            });
        });
        addListener(ctx.container.querySelector('#phone-image-generation-api-preset-select'), 'change', () => {
            void saveConfig(readConfigFromDom(), {
                rerender: true,
                refreshPreviewAfter: false,
            });
        });
        addListener(
            ctx.container.querySelector('#phone-image-generation-prompt-translation-extract-tag'),
            'change',
            () => {
                void saveConfig(readConfigFromDom(), {
                    rerender: true,
                    refreshPreviewAfter: false,
                });
            },
        );
        addListener(
            ctx.container.querySelector('#phone-image-generation-prompt-translation-exclude-tags'),
            'change',
            () => {
                void saveConfig(readConfigFromDom(), {
                    rerender: true,
                    refreshPreviewAfter: false,
                });
            },
        );
        const presetImportInput = ctx.container.querySelector('#phone-image-generation-preset-import-file');
        addListener(ctx.container.querySelector('#phone-image-generation-preset-import-btn'), 'click', () => {
            presetImportInput?.click();
        });
        addListener(presetImportInput, 'change', () => {
            const file = presetImportInput?.files?.[0];
            if (presetImportInput) presetImportInput.value = '';
            if (file) void importImageGenerationPresetFile(file);
        });
        addListener(ctx.container.querySelector('#phone-image-generation-preset-export-btn'), 'click', () => {
            void exportCurrentImageGenerationPreset();
        });
        addListener(ctx.container.querySelector('#phone-image-generation-preset-delete-btn'), 'click', () => {
            const preset = selectedImagePreset();
            const name = presetNameOf(preset);
            showConfirmDialog(
                ctx.container,
                t("删除生图预设"),
                t`确定删除「${name}」吗？删除后无法恢复。`,
                () => { void deleteCurrentImageGenerationPreset(); },
                t("删除"),
                t("取消"),
                ctx.pageRuntime,
            );
        });
        const namesInput = ctx.container.querySelector('#phone-image-generation-test-names');
        const descriptionInput = ctx.container.querySelector('#phone-image-generation-test-description');
        addListener(namesInput, 'input', () => { void refreshPreview(); });
        addListener(descriptionInput, 'input', () => { void refreshPreview(); });
        addListener(ctx.container.querySelector('#phone-image-generation-test-generate'), 'click', () => {
            void runTestGeneration();
        });
        const testPreview = ctx.container.querySelector('#phone-image-generation-test-preview');
        addListener(testPreview, 'click', (event) => {
            const previewButton = event.target?.closest?.('#phone-image-generation-test-preview-button');
            if (!previewButton) return;
            if (typeof testPreview?.contains === 'function' && !testPreview.contains(previewButton)) return;
            const imagePath = normalizeGeneratedImagePath(state.testInput.imagePath);
            if (!imagePath) return;
            event.preventDefault?.();
            showImageViewerDialog({
                imagePath,
                altText: t("测试生成图片"),
                runtime: ctx.pageRuntime,
                frameless: true,
            });
        });
        addListener(ctx.container.querySelector('#phone-image-generation-timeout'), 'change', () => {
            void saveConfig(readConfigFromDom(), { refreshPreviewAfter: false });
        });
        addListener(ctx.container.querySelector('#phone-image-generation-add-mapping'), 'click', () => {
            const config = readConfigFromDom();
            void saveConfig({
                ...config,
                roleMappings: [
                    ...config.roleMappings,
                    {
                        mappingId: createMappingId(),
                        sheetKey: '',
                        tableNameSnapshot: '',
                        nameColumn: null,
                        promptColumns: [],
                    },
                ],
            }, { rerender: true, refreshPreviewAfter: false });
        });
        addListener(ctx.container.querySelector('#phone-image-generation-clear-mappings'), 'click', () => {
            const config = readConfigFromDom();
            if (!config.roleMappings.length) return;
            showConfirmDialog(
                ctx.container,
                t("清空映射？"),
                t("将删除全部角色资料映射，删除后无法恢复。"),
                () => {
                    void saveConfig({ ...config, roleMappings: [] }, { rerender: true, refreshPreviewAfter: false });
                },
                t("清空"),
                t("取消"),
                ctx.pageRuntime,
            );
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-table') || []).forEach((select) => {
            addListener(select, 'change', () => {
                const config = readConfigFromDom();
                const index = Number(select?.dataset?.mappingIndex);
                if (!Number.isInteger(index) || !config.roleMappings[index]) return;
                const previous = getConfig(state.viewModel).roleMappings[index] || {};
                const apply = () => {
                    config.roleMappings[index] = {
                        ...config.roleMappings[index],
                        nameColumn: null,
                        promptColumns: [],
                    };
                    void saveConfig(config, { rerender: true, refreshPreviewAfter: false });
                };
                if (!previous.nameColumn && !asArray(previous.promptColumns).length) {
                    apply();
                    return;
                }
                showConfirmDialog(
                    ctx.container,
                    t("切换人物资料表？"),
                    t("切换后会清空已选的名字字段与提示词字段。"),
                    apply,
                    t("切换"),
                    t("取消"),
                    ctx.pageRuntime,
                    { onCancel: repaintKeepScroll },
                );
            });
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-name-column') || []).forEach((select) => {
            addListener(select, 'change', () => {
                const config = readConfigFromDom();
                void saveConfig(config, { rerender: true, refreshPreviewAfter: false });
            });
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-prompt-column') || []).forEach((checkbox) => {
            addListener(checkbox, 'change', () => {
                void saveConfig(readConfigFromDom());
            });
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-mapping-up') || []).forEach((button) => {
            addListener(button, 'click', () => {
                const config = readConfigFromDom();
                const index = Number(button?.dataset?.mappingIndex);
                if (!Number.isInteger(index) || index <= 0 || index >= config.roleMappings.length) return;
                [config.roleMappings[index - 1], config.roleMappings[index]] = [
                    config.roleMappings[index],
                    config.roleMappings[index - 1],
                ];
                void saveConfig(config, { rerender: true, refreshPreviewAfter: false });
            });
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-mapping-down') || []).forEach((button) => {
            addListener(button, 'click', () => {
                const config = readConfigFromDom();
                const index = Number(button?.dataset?.mappingIndex);
                if (!Number.isInteger(index) || index < 0 || index >= config.roleMappings.length - 1) return;
                [config.roleMappings[index], config.roleMappings[index + 1]] = [
                    config.roleMappings[index + 1],
                    config.roleMappings[index],
                ];
                void saveConfig(config, { rerender: true, refreshPreviewAfter: false });
            });
        });
        Array.from(ctx.container.querySelectorAll('.phone-image-generation-mapping-delete') || []).forEach((button) => {
            addListener(button, 'click', () => {
                const config = readConfigFromDom();
                const index = Number(button?.dataset?.mappingIndex);
                if (!Number.isInteger(index) || index < 0 || index >= config.roleMappings.length) return;
                showConfirmDialog(
                    ctx.container,
                    t`删除映射 ${index + 1}？`,
                    t("删除后无法恢复。"),
                    () => {
                        config.roleMappings.splice(index, 1);
                        void saveConfig(config, { rerender: true, refreshPreviewAfter: false });
                    },
                    t("删除"),
                    t("取消"),
                    ctx.pageRuntime,
                );
            });
        });
    };
    const paint = () => {
        if (!isActive()) return;
        ctx.container.innerHTML = buildImageGenerationPageHtml({
            ...state.viewModel,
            config: getConfig(state.viewModel),
            testInput: state.testInput,
            sharedResources: state.sharedResources,
            presetServiceAvailable: state.presetServiceAvailable,
            presetBusy: state.presetBusy,
        });
        bind();
    };
    return {
        activate() {
            state.active = true;
            clearContentPresetIndexSubscription();
            const cleanup = ctx?.subscribeContentPresetIndex?.(() => {
                if (isActive()) void load();
            });
            if (typeof cleanup === 'function') state.contentPresetIndexCleanup = cleanup;
            void load();
        },
        update() {
            paint();
        },
        dispose() {
            state.active = false;
            state.requestVersion += 1;
            clearContentPresetIndexSubscription();
            clearBindings();
        },
    };
}

export function createImageGenerationPage(ctx) {
    const session = createImageGenerationPageSession(ctx);
    return {
        mount() {
            session.activate();
        },
        update() {
            session.update();
        },
        dispose() {
            session.dispose();
        },
    };
}

export function renderImageGenerationPage(ctx) {
    return createImageGenerationPage(ctx).mount();
}
