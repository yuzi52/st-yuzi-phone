import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { getDB } from '../phone-core/db-bridge.js';
import { getReviewRowIdColumn } from '../utils/table-column-metadata.js';

const logger = Logger.withScope({ scope: 'table-update-review/snapshot', feature: 'table-update-review' });
const REVIEW_IDENTITY_HEADERS = ['row_id', 'ROW_ID', '行号', 'id', 'ID'];

function isPlainObject(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
}

function cloneRawValue(value) {
    if (Array.isArray(value)) return Array.from(value, cloneRawValue);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, cloneRawValue(entry)]),
    );
}

export function cloneRawTableSnapshot(rawData) {
    return cloneRawValue(rawData);
}

export function selectChangedRawTableSnapshot(rawData, tables = []) {
    if (!isPlainObject(rawData) || !Array.isArray(tables)) return {};
    const changedSheetKeys = new Set(
        tables
            .map(table => String(table?.sheetKey ?? '').trim())
            .filter(Boolean),
    );
    return Object.fromEntries(
        Object.entries(rawData)
            .filter(([sheetKey]) => changedSheetKeys.has(sheetKey))
            .map(([sheetKey, sheet]) => [sheetKey, cloneRawValue(sheet)]),
    );
}

export function hasRequiredChangedRawTableSnapshot(changedSnapshot, tables = []) {
    if (!isPlainObject(changedSnapshot) || !Array.isArray(tables)) return false;
    return tables.every((table) => {
        const changes = Array.isArray(table?.changes) ? table.changes : [];
        const requiresCurrentSheet = changes.some((change) => (
            change?.type === 'insert' || change?.type === 'update'
        ));
        if (!requiresCurrentSheet) return true;

        const sheetKey = String(table?.sheetKey ?? '').trim();
        if (!sheetKey || !Object.hasOwn(changedSnapshot, sheetKey)) return false;
        const sheet = changedSnapshot[sheetKey];
        return isPlainObject(sheet)
            && Array.isArray(sheet.content)
            && Array.isArray(sheet.content[0]);
    });
}

export function isCompleteRawTableSnapshot(value) {
    if (!isPlainObject(value)) return false;
    const physicalSheets = Object.entries(value)
        .filter(([sheetKey]) => String(sheetKey).startsWith('sheet_'));
    return physicalSheets.length > 0
        && physicalSheets.every(([, sheet]) => (
            isPlainObject(sheet)
            && Array.isArray(sheet.content)
            && Array.isArray(sheet.content[0])
        ));
}

export function getSingleTableUpdatePayload(value) {
    if (!isPlainObject(value) || !Array.isArray(value.content)) return null;
    const sheetKey = [value.sheetKey, value.tableKey, value.key]
        .map(candidate => String(candidate ?? '').trim())
        .find(Boolean);
    if (!sheetKey) return null;
    const {
        sheetKey: _sheetKey,
        tableKey: _tableKey,
        key: _key,
        ...sheet
    } = value;
    return {
        sheetKey,
        sheet: cloneRawValue(sheet),
    };
}

export function mergeTableUpdatePayload(payload, currentRawSnapshot, lastCompleteRawSnapshot, { reuseOwnedBase = false } = {}) {
    if (isCompleteRawTableSnapshot(payload)) {
        return cloneRawTableSnapshot(payload);
    }

    const baseSnapshot = isCompleteRawTableSnapshot(currentRawSnapshot)
        ? currentRawSnapshot
        : (isCompleteRawTableSnapshot(lastCompleteRawSnapshot)
            ? lastCompleteRawSnapshot
            : {});
    // Both service baselines already belong to the review service and are never mutated in place.
    const base = reuseOwnedBase ? baseSnapshot : cloneRawTableSnapshot(baseSnapshot);
    const update = getSingleTableUpdatePayload(payload);
    if (!update) return base;
    const previous = Object.hasOwn(base, update.sheetKey) ? base[update.sheetKey] : null;
    return {
        ...base,
        [update.sheetKey]: { ...(isPlainObject(previous) ? previous : {}), ...update.sheet },
    };
}

function isReviewIdentityHeader(header) {
    const normalized = normalizeText(header).toLowerCase();
    return REVIEW_IDENTITY_HEADERS.some((candidate) => normalizeText(candidate).toLowerCase() === normalized);
}

function normalizeText(value) {
    return String(value ?? '').trim();
}

function normalizeCellValue(value) {
    if (value === undefined || value === null) return '';
    return String(value);
}

function resolveRowTitle(row = [], headers = [], titleMetadata) {
    const titlePatterns = /(标题|名称|姓名|主题|name|title)/i;
    for (let index = 0; index < headers.length; index++) {
        if (!(titleMetadata.titleMatches[index] ??= titlePatterns.test(normalizeText(headers[index])))) continue;
        const text = normalizeText(row[index]);
        if (text) return text;
    }
    for (let index = 0; index < row.length; index++) {
        if ((titleMetadata.identityMatches[index] ??= isReviewIdentityHeader(headers[index]))) continue;
        const cell = row[index];
        const text = normalizeText(cell);
        if (text) return text.slice(0, 48);
    }
    return t("未命名");
}

function normalizeSheet(sheetKey, sheet) {
    const content = Array.isArray(sheet?.content) ? sheet.content : [];
    const headers = Array.isArray(content[0]) ? content[0].map(normalizeText) : [];
    const { header: rowIdHeader, readId } = getReviewRowIdColumn(headers);
    const titleMetadata = { titleMatches: [], identityMatches: [] };
    const rows = content.slice(1).filter(Array.isArray).map((row, rowIndex) => {
        const rowId = readId(row);
        const cells = {};
        headers.forEach((header, colIndex) => {
            const key = header || t`列${colIndex + 1}`;
            cells[key] = normalizeCellValue(row[colIndex]);
        });
        return {
            rowId,
            rowIndex,
            rowKey: rowId || `row-index:${rowIndex}`,
            rowTitle: resolveRowTitle(row, headers, titleMetadata),
            cells,
        };
    });

    return {
        sheetKey,
        tableName: normalizeText(sheet?.name || sheet?.tableName || sheetKey),
        headers,
        rowIdHeader,
        rows,
    };
}

export function normalizeTableSnapshot(rawData) {
    if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return { capturedAt: Date.now(), sheets: [] };
    }
    const sheets = Object.keys(rawData)
        .filter((key) => key.startsWith('sheet_'))
        .map((sheetKey) => normalizeSheet(sheetKey, rawData[sheetKey]))
        .filter((sheet) => sheet.headers.length > 0);
    return { capturedAt: Date.now(), sheets };
}

export function readCurrentTableSnapshot() {
    return normalizeTableSnapshot(readCurrentRawTableSnapshot());
}

export function readCurrentRawTableSnapshot() {
    const api = getDB();
    if (!api || typeof api.exportTableAsJson !== 'function') {
        const error = new Error(t("AutoCardUpdaterAPI.exportTableAsJson 不可用"));
        logger.warn({ action: 'snapshot.read', message: '读取表格快照失败：API 不可用' });
        throw error;
    }
    try {
        return api.exportTableAsJson();
    } catch (error) {
        logger.warn({ action: 'snapshot.read', message: '读取表格快照失败', error });
        throw error;
    }
}
