function normalizeHeaderText(value) {
    return String(value ?? '').trim();
}

// 审核允许行号出现在任意列。沿用历史表在多列同名时的优先级，勿用于判定可编辑列。
export function getReviewRowIdColumn(headers = [], rawHeaders = []) {
    const source = Array.isArray(rawHeaders) && rawHeaders.length ? rawHeaders : headers;
    const names = Array.isArray(source) ? source.map(normalizeHeaderText) : [];
    const index = ['row_id', 'ROW_ID', '行号'].map(name => names.indexOf(name)).find(i => i >= 0)
        ?? names.findIndex(name => name?.toLowerCase() === 'row_id');
    return {
        header: names[index] || '',
        readId: row => index < 0 ? '' : normalizeHeaderText(row?.[index]),
    };
}

function normalizeHeaderLookupKey(value) {
    return normalizeHeaderText(value)
        .toLowerCase()
        .replace(/[\s_-]+/g, '');
}

const AUTO_MANAGED_ROW_ID_HEADER_KEYS = new Set([
    'rowid',
    '行号',
]);

function isAutoManagedRowIdHeader(header) {
    const text = normalizeHeaderText(header);
    if (!text) return false;
    return AUTO_MANAGED_ROW_ID_HEADER_KEYS.has(normalizeHeaderLookupKey(text));
}

export function isAutoManagedRowIdColumn(headers = [], rawHeaders = [], colIndex = -1) {
    const index = Number(colIndex);
    if (!Number.isInteger(index) || index !== 0) return false;

    return isAutoManagedRowIdHeader(rawHeaders?.[index]) || isAutoManagedRowIdHeader(headers?.[index]);
}

export function shouldHideLeadingPlaceholderColumn(rawHeaders = [], row = []) {
    const firstRawHeader = normalizeHeaderText(rawHeaders?.[0]);
    const firstRawValue = Array.isArray(row) ? normalizeHeaderText(row[0]) : '';
    return firstRawHeader === '' && firstRawValue === '';
}

export function shouldSkipAutoManagedColumn(options = {}) {
    const {
        headers = [],
        rawHeaders = [],
        colIndex = -1,
        row = [],
        hideLeadingPlaceholder = false,
    } = options;
    const index = Number(colIndex);
    if (!Number.isInteger(index) || index < 0) return false;

    if (hideLeadingPlaceholder && index === 0) {
        const rawHeader = normalizeHeaderText(rawHeaders?.[index]);
        const rawValue = Array.isArray(row) ? normalizeHeaderText(row[index]) : '';
        if (rawHeader === '' && rawValue === '') return true;
    }

    return isAutoManagedRowIdColumn(headers, rawHeaders, index);
}

function hasLeadingHiddenSystemColumn(headers = [], rawHeaders = [], row = []) {
    return shouldHideLeadingPlaceholderColumn(rawHeaders, row)
        || isAutoManagedRowIdColumn(headers, rawHeaders, 0);
}

export function toVisibleDataColumnIndex(rawColIndex, headers = [], rawHeaders = [], row = []) {
    const index = Number(rawColIndex);
    if (!Number.isInteger(index) || index < 0) return -1;
    return hasLeadingHiddenSystemColumn(headers, rawHeaders, row) ? index - 1 : index;
}
