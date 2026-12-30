import { asArray, asText } from '../utils/value-coercion.js';
import { isIdentityHeader, validateReplacementRules } from './rules.js';

const DDL_CONSTRAINT_RE = /^(?:PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/iu;

function quoteIdentifier(value) {
    return `"${String(value ?? '').replace(/"/gu, '""')}"`;
}

function stripIdentifierQuotes(value) {
    const text = asText(value);
    if (text.length < 2) return text;
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '[' && last === ']') || (['"', '`', "'"].includes(first) && last === first)) {
        return text.slice(1, -1);
    }
    return text;
}

function readLeadingIdentifier(value) {
    let text = String(value ?? '').trimStart();
    while (text.startsWith('--') || text.startsWith('/*')) {
        if (text.startsWith('--')) {
            const newlineIndex = text.indexOf('\n');
            text = newlineIndex < 0 ? '' : text.slice(newlineIndex + 1).trimStart();
        } else {
            const closingIndex = text.indexOf('*/', 2);
            text = closingIndex < 0 ? '' : text.slice(closingIndex + 2).trimStart();
        }
    }
    text = text.trim();
    if (!text || DDL_CONSTRAINT_RE.test(text)) return '';

    if (['"', '`', '[', "'"].includes(text[0])) {
        const closingIndex = text.indexOf(text[0] === '[' ? ']' : text[0], 1);
        return closingIndex > 0 ? stripIdentifierQuotes(text.slice(0, closingIndex + 1)) : '';
    }
    return stripIdentifierQuotes(text.match(/^[^\s,()]+/u)?.[0] || '');
}

function scanSqlTopLevel(text, startIndex, onToken) {
    let depth = 0;
    let quote = '';
    let lineComment = false;
    let blockComment = false;
    for (let index = startIndex; index < text.length; index += 1) {
        const char = text[index];
        const next = text[index + 1];
        if (lineComment) {
            if (char === '\n') lineComment = false;
            continue;
        }
        if (blockComment) {
            if (char === '*' && next === '/') {
                blockComment = false;
                index += 1;
            }
            continue;
        }
        if (quote) {
            if (quote === '[') {
                if (char === ']') quote = '';
            } else if (char === quote) {
                if (next === quote) index += 1;
                else quote = '';
            }
            continue;
        }
        if (char === '-' && next === '-') {
            lineComment = true;
            index += 1;
            continue;
        }
        if (char === '/' && next === '*') {
            blockComment = true;
            index += 1;
            continue;
        }
        if (['"', '`', "'", '['].includes(char)) {
            quote = char;
            continue;
        }
        if (char === '(') depth += 1;
        else if (char === ')') depth -= 1;
        if (onToken(char, index, depth) === true) break;
    }
}

function parseDdlColumnMappings(ddl) {
    const text = String(ddl ?? '');
    const openingIndex = text.indexOf('(');
    if (openingIndex < 0) return [];
    let body = '';
    scanSqlTopLevel(text, openingIndex, (char, index, depth) => {
        if (char === ')' && depth === 0) {
            body = text.slice(openingIndex + 1, index);
            return true;
        }
        return false;
    });
    if (!body) return [];

    const comments = new Map();
    body.split(/\r?\n/u).forEach((line) => {
        const commentIndex = line.indexOf('--');
        if (commentIndex < 0) return;
        const comment = line.slice(commentIndex + 2).trim().replace(/,$/u, '').trim();
        const name = readLeadingIdentifier(line.slice(0, commentIndex));
        if (name && comment) comments.set(name.toLowerCase(), comment);
    });

    const definitions = [];
    let segmentStart = 0;
    scanSqlTopLevel(body, 0, (char, index, depth) => {
        if (char === ',' && depth === 0) {
            definitions.push(body.slice(segmentStart, index));
            segmentStart = index + 1;
        }
        return false;
    });
    const tail = body.slice(segmentStart);
    if (tail.trim()) definitions.push(tail);

    return definitions
        .map(readLeadingIdentifier)
        .filter(Boolean)
        .map(sqlName => ({ sqlName, comment: comments.get(sqlName.toLowerCase()) || '' }));
}

function resolveSqlColumnName(header, ddlMappings) {
    const normalizedHeader = asText(header);
    if (!normalizedHeader) return '';
    const exact = ddlMappings.find(item => item.sqlName === normalizedHeader);
    if (exact) return exact.sqlName;
    const commentMatches = ddlMappings.filter(item => item.comment === normalizedHeader);
    return commentMatches.length === 1 ? commentMatches[0].sqlName : normalizedHeader;
}

export function buildTableReplacementMutation({
    tableName = '',
    headers = [],
    textColumnIndexes = [],
    ddl = '',
    rules = [],
} = {}) {
    const safeTableName = asText(tableName);
    const safeHeaders = asArray(headers);
    const safeRules = asArray(rules);
    if (!safeTableName || safeRules.length === 0 || validateReplacementRules(safeRules).length > 0) return null;

    const ddlMappings = parseDdlColumnMappings(ddl);
    const seenColumns = new Set();
    const columns = asArray(textColumnIndexes)
        .map(Number)
        .filter(index => Number.isInteger(index) && index >= 0)
        .map(index => ({ index, name: resolveSqlColumnName(safeHeaders[index], ddlMappings) }))
        .filter(({ index, name }) => {
            const key = name.toLowerCase();
            if (!name || isIdentityHeader(safeHeaders[index]) || seenColumns.has(key)) return false;
            seenColumns.add(key);
            return true;
        });
    if (columns.length === 0) return null;

    const setParams = [];
    const setFragments = columns.map(({ name }) => {
        const identifier = quoteIdentifier(name);
        let expression = identifier;
        safeRules.forEach((rule) => {
            expression = `REPLACE(${expression}, ?, ?)`;
            setParams.push(String(rule.source ?? ''), String(rule.target ?? ''));
        });
        return `${identifier} = CASE WHEN typeof(${identifier}) = 'text' THEN ${expression} ELSE ${identifier} END`;
    });

    const whereParams = [];
    const whereFragments = columns.flatMap(({ name }) => {
        const identifier = quoteIdentifier(name);
        return safeRules.map((rule) => {
            whereParams.push(String(rule.source ?? ''));
            return `(typeof(${identifier}) = 'text' AND instr(${identifier}, ?) > 0)`;
        });
    });

    return {
        sql: `UPDATE ${quoteIdentifier(safeTableName)} SET ${setFragments.join(', ')} WHERE ${whereFragments.join(' OR ')}`,
        params: [...setParams, ...whereParams],
        columns: columns.map(column => column.name),
    };
}
