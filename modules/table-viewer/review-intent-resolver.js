import { getReviewRowIdColumn } from '../utils/table-column-metadata.js';

function buildResolvedResult(rowIndex, matchedBy) {
    return {
        rowIndex,
        matchedBy,
        found: rowIndex >= 0,
    };
}

export function resolveReviewIntentTargetRowIndex(intent = {}, context = {}) {
    const changeType = String(intent?.changeType || '').trim();
    if (changeType === 'delete') return buildResolvedResult(-1, 'delete');

    const rows = Array.isArray(context.rows) ? context.rows : [];
    const targetRowId = String(intent?.rowId ?? '').trim();

    if (targetRowId) {
        const { readId } = getReviewRowIdColumn(context.headers, context.rawHeaders);
        const index = rows.findIndex(row => Array.isArray(row) && readId(row) === targetRowId);
        return buildResolvedResult(index, index < 0 ? 'none' : 'rowId');
    }

    const index = Number(intent?.rowIndex);
    return Number.isInteger(index) && index >= 0 && Array.isArray(rows[index])
        ? buildResolvedResult(index, 'rowIndex') : buildResolvedResult(-1, 'none');
}
