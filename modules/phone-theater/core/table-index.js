import { getSheetKeys } from '../../phone-core/data-api.js';

export const normalizeText = value => String(value ?? '').trim();

export function buildTheaterTableIndex(rawData, options = {}) {
    const includeRows = options.includeRows !== false;
    const { rowTableNames } = options;
    const tableByName = new Map();
    const tableBySheetKey = new Map();
    const sheetKeys = options.sheetKeys || getSheetKeys(rawData);

    for (const sheetKey of sheetKeys) {
        const sheet = rawData?.[sheetKey];
        const tableName = normalizeText(sheet?.name || sheetKey);
        const content = Array.isArray(sheet?.content) ? sheet.content : [];
        if (!tableName || content.length <= 0) continue;
        const readContent = includeRows && (!rowTableNames || rowTableNames.has(tableName));
        const headers = readContent && Array.isArray(content[0])
            ? content[0].map((h, i) => normalizeText(h) || `列${i + 1}`) : [];
        const rows = readContent ? content.slice(1).map(row => (Array.isArray(row) ? [...row] : [])) : [];
        const table = {
            sheetKey, tableName, sheet, headers, rows,
            rowCount: Math.max(0, content.length - 1),
            orderNo: Number.isFinite(sheet?.orderNo) ? Number(sheet.orderNo) : Number.POSITIVE_INFINITY,
        };
        if (!tableByName.has(tableName)) tableByName.set(tableName, table);
        tableBySheetKey.set(sheetKey, table);
    }
    return { sheetKeys, tableByName, tableBySheetKey };
}

export function getCellByHeader(table, row, headerName, fallback = '') {
    if (!table || !Array.isArray(row)) return fallback;
    const target = normalizeText(headerName);
    const index = (Array.isArray(table.headers) ? table.headers : []).findIndex(h => normalizeText(h) === target);
    if (index < 0) return fallback;
    const value = row[index];
    return value === undefined || value === null ? fallback : value;
}

export function splitSemicolonText(value) {
    const text = normalizeText(value);
    return text ? text.replace(/；/g, ';').split(';').map(normalizeText).filter(Boolean) : [];
}

export function resolveRowIdentity(table, row, headerName, fallbackPrefix, rowIndex) {
    const fallback = `${fallbackPrefix}${rowIndex + 1}`;
    return normalizeText(getCellByHeader(table, row, headerName, fallback)) || fallback;
}

export const mapTheaterRows = (table, mapper) => (
    table && Array.isArray(table.rows) ? table.rows.map((row, rowIndex) => mapper(row, rowIndex)).filter(Boolean) : []
);
