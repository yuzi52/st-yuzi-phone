import { t } from '../i18n/index.js';
import { DEFAULT_GENERIC_FIELD_BINDINGS } from '../phone-beautify-templates/defaults/generic-field-bindings.js';
import { shouldSkipAutoManagedColumn } from '../utils/table-column-metadata.js';

export function normalizeCellDisplayValue(value) {
    return value === undefined || value === null ? '' : String(value).replace(/\s+/g, ' ').trim();
}

function truncateText(value, maxLength = 48) {
    const text = normalizeCellDisplayValue(value);
    return !text || text.length <= maxLength ? text : `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

function normalizeBindingCandidates(raw) {
    const source = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw]);
    const seen = new Set();
    return source.map(item => String(item ?? '').trim().slice(0, 80)).filter((text) => {
        if (!text || seen.has(text) || /[<>]/.test(text) || text.toLowerCase().includes('javascript:')) return false;
        seen.add(text);
        return true;
    });
}

export function normalizeGenericFieldBindingsForViewer(rawFieldBindings) {
    const src = rawFieldBindings && typeof rawFieldBindings === 'object' && !Array.isArray(rawFieldBindings) ? rawFieldBindings : {};
    const merged = {};
    for (const key of Object.keys(DEFAULT_GENERIC_FIELD_BINDINGS)) {
        const raw = Object.prototype.hasOwnProperty.call(src, key) ? src[key] : DEFAULT_GENERIC_FIELD_BINDINGS[key];
        const normalized = normalizeBindingCandidates(raw);
        if (normalized.length > 0) merged[key] = normalized;
    }
    return merged;
}

function shouldSkipRowModelColumn(headers = [], rawHeaders = [], idx = -1, row = []) {
    const index = Number(idx);
    if (!Number.isInteger(index) || index < 0) return false;
    const rawHeader = String(rawHeaders[index] ?? headers[index] ?? '').trim();
    const hideLeading = String(rawHeaders[0] ?? '').trim() === '';
    if (hideLeading && index === 0 && rawHeader === '') return true;
    return shouldSkipAutoManagedColumn({ headers, rawHeaders, colIndex: index, row, hideLeadingPlaceholder: hideLeading });
}

function buildGenericHeaderIndexMap(headers = [], rawHeaders = [], row = []) {
    const map = new Map();
    headers.forEach((header, idx) => {
        if (shouldSkipRowModelColumn(headers, rawHeaders, idx, row)) return;
        for (const candidate of [rawHeaders[idx], header]) {
            const key = String(candidate || '').trim();
            if (key && !map.has(key)) map.set(key, idx);
        }
    });
    return map;
}

function getCellByGenericHeaders(row, headerMap, headerNames = []) {
    if (!Array.isArray(row)) return '';
    for (const headerName of headerNames) {
        const idx = headerMap.get(String(headerName || '').trim());
        if (idx === undefined) continue;
        const text = String(row[idx] ?? '').trim();
        if (text !== '') return text;
    }
    return '';
}

function isLikelyMetaField(header, value) {
    return /(状态|时间|日期|编号|id|ID|次数|数量|锁定|创建|更新|删除|排序|索引|标签|分类|type|count|time|date|status|index)/i.test(String(header || ''))
        || /^[\d\s:/_.-]+$/.test(normalizeCellDisplayValue(value));
}

function findFirstFieldByPattern(row, headers, rawHeaders, pattern) {
    if (!Array.isArray(row)) return null;
    for (let idx = 0; idx < row.length; idx += 1) {
        const header = String(rawHeaders[idx] ?? headers[idx] ?? '').trim();
        if (!pattern.test(header) || shouldSkipRowModelColumn(headers, rawHeaders, idx, row)) continue;
        const value = normalizeCellDisplayValue(row[idx]);
        if (value) return { idx, header, value };
    }
    return null;
}

function resolveStatusTone(value, locked = false) {
    if (locked) return 'warning';
    const text = String(value || '').toLowerCase();
    if (/失败|异常|禁用|停用|删除|error|fail|offline|off/.test(text)) return 'danger';
    if (/警告|待处理|待审|草稿|warning|pending|draft|queue/.test(text)) return 'warning';
    if (/启用|成功|完成|正常|online|active|ok|ready/.test(text)) return 'success';
    if (/进行中|同步|processing|info|running/.test(text)) return 'info';
    return 'neutral';
}

function resolveRowEntryTitle(row, headers, rawHeaders, fieldBindings, headerMap) {
    const boundTitle = getCellByGenericHeaders(row, headerMap, fieldBindings.summaryTitle || []);
    if (boundTitle) return boundTitle;

    let best = null;
    row.forEach((value, idx) => {
        const text = normalizeCellDisplayValue(value);
        if (!text || shouldSkipRowModelColumn(headers, rawHeaders, idx, row)) return;
        const header = String(rawHeaders[idx] ?? headers[idx] ?? '').trim();
        let score = idx === 1 ? 6 : 0;
        if (/(标题|名称|name|title|主题|会话|角色|昵称|主角|作者|发帖人|发送者|来源)/i.test(header)) score += 10;
        if (text.length <= 40) score += 2;
        if (!isLikelyMetaField(header, text)) score += 2;
        if (!best || score > best.score) best = { text, score };
    });
    return best?.text || t("未命名");
}

export function getRowEntryTitle(row, headers = [], rawHeaders = [], fieldBindings = {}) {
    return Array.isArray(row)
        ? resolveRowEntryTitle(row, headers, rawHeaders, fieldBindings, buildGenericHeaderIndexMap(headers, rawHeaders, row))
        : t("未命名");
}

export function shouldPreferFullRowField(pair) {
    const rawValue = String(pair?.value ?? '');
    const valueText = normalizeCellDisplayValue(rawValue);
    if (!valueText) return false;
    if (rawValue.split(/\r?\n/).length >= 2 || valueText.length >= 90) return true;
    return valueText.length >= 36
        && /(内容|文案|正文|描述|备注|回复|消息|提示|prompt|comment|summary|说明|简介|body|content|text|纪要|概览|剧情|记录)/i.test(String(pair?.key || ''));
}

// 宿主可原地编辑行。只比较原始值，不在每次搜索时重新整理整行文本。
function sameCells(row, cells) {
    if (row.length !== cells.length) return false;
    for (let i = 0; i < row.length; i++) {
        const value = row[i];
        if (value !== cells[i] || (value !== null && typeof value === 'object')) return false;
    }
    return true;
}

export function createListRowReader({ headers = [], rawHeaders = [] }, fieldBindings) {
    const headerMap = buildGenericHeaderIndexMap(headers, rawHeaders);
    const cache = new WeakMap();
    return (row, rowIndex, rowLocked) => {
        const previous = cache.get(row);
        if (previous?.model.rowIndex === rowIndex && previous.model.rowLocked === rowLocked
            && sameCells(row, previous.cells)) return previous.model;
        const model = buildGenericRowViewModel(row, rowIndex, headers, rawHeaders, rowLocked, fieldBindings, headerMap);
        if (Array.isArray(row)) cache.set(row, { cells: row.slice(), model });
        return model;
    };
}

function buildGenericRowViewModel(row, rowIndex, headers, rawHeaders, rowLocked, fieldBindings, headerMap) {
    const safeRow = Array.isArray(row) ? row : [];
    const title = resolveRowEntryTitle(safeRow, headers, rawHeaders, fieldBindings, headerMap);
    const boundStatus = getCellByGenericHeaders(safeRow, headerMap, fieldBindings.summaryStatus || []);
    const boundTime = getCellByGenericHeaders(safeRow, headerMap, fieldBindings.summaryTime || []);
    const statusField = findFirstFieldByPattern(safeRow, headers, rawHeaders, /(状态|审核|启用|锁定|流程|status|type)/i);
    const timeField = findFirstFieldByPattern(safeRow, headers, rawHeaders, /(时间|日期|更新|修改|创建|发送|发帖|time|date|updated|created)/i);

    let previewText = [
        getCellByGenericHeaders(safeRow, headerMap, fieldBindings.summarySubtitle || []),
        getCellByGenericHeaders(safeRow, headerMap, fieldBindings.summaryPreview || []),
    ].map(normalizeCellDisplayValue).filter(v => v && v !== title).map(v => truncateText(v, 30)).join(' · ');

    let nonEmptyCount = 0;
    const searchParts = [];
    const fallbackPreview = [];
    safeRow.forEach((value, idx) => {
        if (shouldSkipRowModelColumn(headers, rawHeaders, idx, safeRow)) return;
        const header = String(rawHeaders[idx] ?? headers[idx] ?? '').trim();
        const text = normalizeCellDisplayValue(value);
        if (value !== undefined && value !== null && String(value).trim() !== '') nonEmptyCount += 1;
        if (text || header) searchParts.push(`${header} ${text}`.trim());
        if (!previewText && fallbackPreview.length < 2 && text && text !== title
            && idx !== statusField?.idx && idx !== timeField?.idx && !isLikelyMetaField(header, text)) {
            fallbackPreview.push(truncateText(text, 30));
        }
    });
    if (!previewText) previewText = fallbackPreview.join(' · ');

    const rawStatus = boundStatus || statusField?.value || '';
    return {
        rowIndex,
        title,
        nonEmptyCount,
        rowLocked,
        statusText: rowLocked ? t("已锁定") : truncateText(rawStatus, 14),
        statusTone: resolveStatusTone(rawStatus, rowLocked),
        timeText: truncateText(boundTime || timeField?.value || '', 18),
        previewText,
        searchText: searchParts.join(' ').toLowerCase(),
    };
}
