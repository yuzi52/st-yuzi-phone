import { TABLE_POPUP_MODEL_ID, INLINE_TABLE_POPUP_MODEL_ID } from '../settings.js';
import { normalizeText } from '../../phone-theater/core/table-index.js';
import { getReviewRowIdColumn, shouldSkipAutoManagedColumn } from '../../utils/table-column-metadata.js';

const SOURCE_ID = 'generic-table';

export function resolveTableContext(context) {
    const sheet = context?.sheet;
    const content = Array.isArray(sheet?.content) ? sheet.content : [];
    return {
        sheetKey: normalizeText(context?.sheetKey),
        tableName: normalizeText(context?.tableName || sheet?.name),
        headers: Array.isArray(context?.headers) ? context.headers : (Array.isArray(content[0]) ? content[0] : []),
        rows: Array.isArray(context?.rows) ? context.rows : content.slice(1),
        rowSelection: context?.rowSelection ?? null,
    };
}

export function selectTableRows(table, { defaultAll = false, strictRowId = false } = {}) {
    if (!table.rowSelection || typeof table.rowSelection !== 'object') {
        if (defaultAll) return table.rows.map((row, rowIndex) => ({ row, rowIndex }));
        return table.rows.length > 0 ? [{ row: table.rows[0], rowIndex: 0 }] : [];
    }
    const selectedRowIndexes = new Set(
        (Array.isArray(table.rowSelection.rowIndexes) ? table.rowSelection.rowIndexes : [])
            .map(Number)
            .filter(value => Number.isInteger(value) && value >= 0),
    );
    const selectedRowIds = new Set(
        (Array.isArray(table.rowSelection.rowIds) ? table.rowSelection.rowIds : [])
            .map(normalizeText)
            .filter(Boolean),
    );
    if (selectedRowIndexes.size === 0 && selectedRowIds.size === 0) return [];

    const { readId } = getReviewRowIdColumn(table.headers);
    return table.rows
        .map((row, rowIndex) => ({ row, rowIndex }))
        .filter(({ row, rowIndex }) => {
            const rowId = readId(row);
            const useRowId = strictRowId ? Boolean(rowId) : (selectedRowIds.size > 0 && Boolean(rowId));
            return useRowId ? selectedRowIds.has(rowId) : selectedRowIndexes.has(rowIndex);
        });
}

export function getGenericTableSignature(context) {
    const table = resolveTableContext(context);
    return JSON.stringify([table.headers, table.rows]);
}

export function readGenericTableEvents(context, sourceId = SOURCE_ID) {
    const table = resolveTableContext(context);
    const events = selectTableRows(table).map(({ row, rowIndex }) => Object.freeze({
        sourceId,
        sheetKey: table.sheetKey,
        rowIndex,
        cells: Object.freeze(table.headers
            .map((header, colIndex) => ({ header, colIndex }))
            .filter(({ colIndex }) => !shouldSkipAutoManagedColumn({
                headers: table.headers,
                rawHeaders: table.headers,
                colIndex,
                row,
            }))
            .map(({ header, colIndex }) => Object.freeze({
                label: normalizeText(header) || `字段 ${colIndex + 1}`,
                value: String(row?.[colIndex] ?? ''),
            }))),
    }));
    return Object.freeze(events);
}

export function createGenericTableSourceAdapter() {
    return Object.freeze({
        id: SOURCE_ID,
        modelId: TABLE_POPUP_MODEL_ID,
        modelIds: Object.freeze([TABLE_POPUP_MODEL_ID, INLINE_TABLE_POPUP_MODEL_ID]),
        defaultEnabled: true,
        matches: context => Boolean(resolveTableContext(context).sheetKey),
        getSignature: getGenericTableSignature,
        readEvents: readGenericTableEvents,
    });
}
