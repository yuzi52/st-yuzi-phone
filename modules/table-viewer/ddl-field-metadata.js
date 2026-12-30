import { t } from '../i18n/index.js';

const CHECK_IN_PATTERN = /CHECK\s*\(\s*([A-Za-z_][\w$]*|"[^"]+"|`[^`]+`|\[[^\]]+\])\s+IN\s*\(/gi;
const toSafeString = value => (value === undefined || value === null ? '' : String(value));
const uniqueNonEmptyStrings = (values = []) => [...new Set(values.map(toSafeString).filter(Boolean))];

function normalizeIdentifier(identifier) {
    const text = toSafeString(identifier).trim();
    if (!text) return '';
    if (text.startsWith('[') && text.endsWith(']')) return text.slice(1, -1).trim();
    const quote = text[0];
    if (text.length >= 2 && (quote === '"' || quote === '`') && text[text.length - 1] === quote) {
        return text.slice(1, -1).replaceAll(`${quote}${quote}`, quote).trim();
    }
    return text;
}

const normalizeLookupKey = value => normalizeIdentifier(value).replace(/[\s_-]+/g, '').toLowerCase();

function scanOutsideSqlString(text, startIndex, onChar) {
    let inString = false;
    for (let i = startIndex; i < text.length; i += 1) {
        const ch = text[i];
        const next = text[i + 1];
        if (inString) {
            if (ch === "'" && next === "'") i += 1;
            else if (ch === "'") inString = false;
            continue;
        }
        if (ch === "'") {
            inString = true;
            continue;
        }
        const hit = onChar(ch, next, i);
        if (hit !== undefined) return hit;
    }
    return -1;
}

function findClosingParen(text, openParenIndex) {
    let depth = 0;
    return scanOutsideSqlString(text, openParenIndex, (ch, _next, i) => {
        if (ch === '(') depth += 1;
        else if (ch === ')' && --depth === 0) return i;
    });
}

function extractLineComment(line) {
    const commentIndex = scanOutsideSqlString(line, 0, (ch, next, i) => (
        ch === '-' && next === '-' ? i : undefined
    ));
    return commentIndex < 0 ? '' : line.slice(commentIndex + 2).trim();
}

function getLineInfoAt(text, offset) {
    const safeOffset = Math.max(0, Math.min(Number(offset) || 0, text.length));
    const lineStart = text.lastIndexOf('\n', safeOffset) + 1;
    const nextBreak = text.indexOf('\n', safeOffset);
    return {
        lineNumber: text.slice(0, lineStart).split(/\r?\n/).length,
        text: text.slice(lineStart, nextBreak >= 0 ? nextBreak : text.length).replace(/\r$/, ''),
    };
}

function parseSqlValueList(listText) {
    const values = [];
    const text = toSafeString(listText);
    let i = 0;
    while (i < text.length) {
        while (i < text.length && /[\s,]/.test(text[i])) i += 1;
        if (i >= text.length) break;
        if (text[i] === "'") {
            i += 1;
            let value = '';
            let closed = false;
            while (i < text.length) {
                if (text[i] === "'" && text[i + 1] === "'") {
                    value += "'";
                    i += 2;
                    continue;
                }
                if (text[i] === "'") {
                    closed = true;
                    i += 1;
                    break;
                }
                value += text[i++];
            }
            if (!closed) return [];
            values.push(value);
            continue;
        }
        const start = i;
        while (i < text.length && text[i] !== ',') i += 1;
        const bare = text.slice(start, i).trim();
        if (bare) values.push(bare);
    }
    return uniqueNonEmptyStrings(values);
}

function parseDdlEnumConstraints(ddl) {
    const text = toSafeString(ddl);
    if (!text.trim()) return [];
    const constraints = [];
    CHECK_IN_PATTERN.lastIndex = 0;
    for (let match = CHECK_IN_PATTERN.exec(text); match; match = CHECK_IN_PATTERN.exec(text)) {
        const columnName = normalizeIdentifier(match[1]);
        const openIdx = CHECK_IN_PATTERN.lastIndex - 1;
        const closeIdx = findClosingParen(text, openIdx);
        if (columnName && closeIdx > openIdx) {
            const options = parseSqlValueList(text.slice(openIdx + 1, closeIdx));
            if (options.length > 0) {
                const lineInfo = getLineInfoAt(text, match.index);
                constraints.push({
                    type: 'enum',
                    source: 'ddl-check-in',
                    columnName,
                    label: extractLineComment(lineInfo.text),
                    options,
                    lineNumber: lineInfo.lineNumber,
                    ddlLine: lineInfo.text.trim(),
                });
            }
            CHECK_IN_PATTERN.lastIndex = closeIdx + 1;
        }
    }
    return constraints;
}

function resolveConstraintRawIndex(constraint, headers = [], rawHeaders = [], usedIndexes = new Set()) {
    const exact = uniqueNonEmptyStrings([constraint.label, constraint.columnName].map(v => toSafeString(v).trim()));
    const normalized = new Set(exact.map(normalizeLookupKey).filter(Boolean));
    const maxLen = Math.max(headers.length, rawHeaders.length);

    for (const matcher of [
        i => exact.includes(toSafeString(headers[i]).trim()) || exact.includes(toSafeString(rawHeaders[i]).trim()),
        i => {
            const hKey = normalizeLookupKey(headers[i]);
            const rKey = normalizeLookupKey(rawHeaders[i]);
            return (hKey && normalized.has(hKey)) || (rKey && normalized.has(rKey));
        },
    ]) {
        for (let i = 0; i < maxLen; i += 1) {
            if (!usedIndexes.has(i) && matcher(i)) return i;
        }
    }
    return -1;
}

function getMetadataLookupKeys(meta) {
    return uniqueNonEmptyStrings([meta.header, meta.rawHeader, meta.label, meta.columnName].map(v => toSafeString(v).trim()));
}

export function createDdlFieldMetadata(options = {}) {
    const ddl = toSafeString(options.ddl);
    const headers = Array.isArray(options.headers) ? options.headers : [];
    const rawHeaders = Array.isArray(options.rawHeaders) ? options.rawHeaders : [];
    const enumConstraints = parseDdlEnumConstraints(ddl);
    const byRawIndex = {};
    const byHeader = {};
    const usedIndexes = new Set();

    for (const constraint of enumConstraints) {
        const rawColIndex = resolveConstraintRawIndex(constraint, headers, rawHeaders, usedIndexes);
        if (!Number.isInteger(rawColIndex) || rawColIndex < 0) continue;
        const header = toSafeString(headers[rawColIndex]).trim();
        const rawHeader = toSafeString(rawHeaders[rawColIndex]).trim();
        const meta = {
            type: 'enum',
            control: 'select',
            source: constraint.source,
            rawColIndex,
            header,
            rawHeader,
            columnName: constraint.columnName,
            label: toSafeString(constraint.label || header || rawHeader || constraint.columnName).trim(),
            options: [...constraint.options],
            lineNumber: constraint.lineNumber,
            ddlLine: constraint.ddlLine,
        };
        byRawIndex[String(rawColIndex)] = meta;
        usedIndexes.add(rawColIndex);
        getMetadataLookupKeys(meta).forEach(key => { byHeader[key] = meta; });
    }

    return { hasDdl: ddl.trim().length > 0, enumConstraints, byRawIndex, byHeader };
}

export function resolveDdlFieldMetadata({ ddlFieldMetadata, sheetKey, headers, rawHeaders, getTableData, onReadError }) {
    const fields = ddlFieldMetadata?.byRawIndex;
    if (fields && typeof fields === 'object' && Object.keys(fields).length > 0) return ddlFieldMetadata;
    const key = toSafeString(sheetKey).trim();
    let rawData;
    if (key && typeof getTableData === 'function') {
        try { rawData = getTableData(); }
        catch (error) { onReadError?.(error); }
    }
    const ddl = String(rawData?.[key]?.sourceData?.ddl || '');
    return !ddl.trim() && ddlFieldMetadata ? ddlFieldMetadata : createDdlFieldMetadata({ ddl, headers, rawHeaders });
}

export function getDdlFieldMetadataForIndex(ddlFieldMetadata, rawColIndex) {
    const idx = Number(rawColIndex);
    if (!ddlFieldMetadata || !Number.isInteger(idx) || idx < 0) return null;
    const meta = ddlFieldMetadata.byRawIndex?.[String(idx)] || null;
    return meta?.type === 'enum' && Array.isArray(meta.options) ? meta : null;
}

export function validateEnumFieldValue(fieldMetadata, value) {
    if (!fieldMetadata || fieldMetadata.type !== 'enum' || !Array.isArray(fieldMetadata.options)) return null;
    const rawValue = toSafeString(value);
    if (rawValue.trim() === '' || fieldMetadata.options.includes(rawValue)) return null;
    const fieldLabel = fieldMetadata.label || fieldMetadata.header || fieldMetadata.rawHeader || fieldMetadata.columnName || t("该字段");
    return {
        field: fieldLabel,
        rawColIndex: fieldMetadata.rawColIndex,
        columnName: fieldMetadata.columnName,
        value: rawValue,
        allowedValues: [...fieldMetadata.options],
        message: t`${fieldLabel} 只能选择：${fieldMetadata.options.join('、')}`,
    };
}

export function findFirstEnumValidationError(options = {}) {
    const ddlFieldMetadata = options.ddlFieldMetadata || options.metadata || null;
    const data = options.data && typeof options.data === 'object' ? options.data : {};
    const valuesByRawIndex = options.valuesByRawIndex && typeof options.valuesByRawIndex === 'object' ? options.valuesByRawIndex : null;
    const fieldIndexes = Array.isArray(options.fieldIndexes)
        ? options.fieldIndexes
        : Object.keys(ddlFieldMetadata?.byRawIndex || {}).map(Number);

    for (const rawIndexValue of fieldIndexes) {
        const rawColIndex = Number(rawIndexValue);
        const fieldMetadata = getDdlFieldMetadataForIndex(ddlFieldMetadata, rawColIndex);
        if (!fieldMetadata) continue;

        const matchedKey = getMetadataLookupKeys(fieldMetadata).find(key => Object.prototype.hasOwnProperty.call(data, key));
        const hasIndexFallback = !matchedKey && valuesByRawIndex && Object.prototype.hasOwnProperty.call(valuesByRawIndex, rawColIndex);
        if (!matchedKey && !hasIndexFallback) continue;

        const value = matchedKey ? data[matchedKey] : valuesByRawIndex[rawColIndex];
        const validationError = validateEnumFieldValue(fieldMetadata, value);
        if (validationError) return { ...validationError, dataKey: matchedKey || String(rawColIndex) };
    }
    return null;
}
