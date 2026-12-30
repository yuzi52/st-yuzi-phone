import { mount as mountBuiltin } from '../builtin/diary.js';
import { buildTheaterDeleteKey } from '../core/delete-key.js';
import { getCellByHeader, mapTheaterRows, normalizeText, resolveRowIdentity } from '../core/table-index.js';

const DIARY_TABLES = Object.freeze({ entries: '小日记表' });
const DIARY_DELETE_ROLE = 'entry';
const DIARY_MAX_ENTRIES = 5;
const POSTSCRIPT_PATTERN = /^\s*(PS|PPS)\s*[：:]/i;
const INLINE_POSTSCRIPT_PATTERN = /(^|\s)(PS|PPS)\s*[：:]/ig;
const SECRET_MARKER = '~~';
const DEFAULT_DISPLAY_DATE = '昨日私语';
const DIARY_FIELD_NAMES = Object.freeze({ rowId: 'row_id', date: '日期', character: '角色', content: '内容' });

const normalizeDiaryText = value => normalizeText(value).replace(/\r\n?/g, '\n');

function parseDiaryInlineTokens(line) {
    const text = String(line ?? '');
    const tokens = [];
    let cursor = 0;
    while (cursor < text.length) {
        const openIndex = text.indexOf(SECRET_MARKER, cursor);
        if (openIndex < 0) {
            tokens.push({ type: 'text', text: text.slice(cursor) });
            break;
        }
        const closeIndex = text.indexOf(SECRET_MARKER, openIndex + SECRET_MARKER.length);
        if (closeIndex < 0) {
            tokens.push({ type: 'text', text: text.slice(cursor) });
            break;
        }
        if (openIndex > cursor) tokens.push({ type: 'text', text: text.slice(cursor, openIndex) });
        tokens.push({
            type: 'secret',
            text: text.slice(openIndex + SECRET_MARKER.length, closeIndex),
        });
        cursor = closeIndex + SECRET_MARKER.length;
    }
    return tokens.filter(token => token.text !== '');
}

const pushPostscript = (list, kind, text) => {
    const safe = normalizeText(text);
    if (safe) list.push({ kind: normalizeText(kind).toUpperCase(), tokens: parseDiaryInlineTokens(safe) });
};

function findInlinePostscriptMarkers(line) {
    const markers = [];
    INLINE_POSTSCRIPT_PATTERN.lastIndex = 0;
    for (let m = INLINE_POSTSCRIPT_PATTERN.exec(line); m; m = INLINE_POSTSCRIPT_PATTERN.exec(line)) {
        markers.push({ kind: m[2].toUpperCase(), start: m.index + (m[1] || '').length, bodyStart: INLINE_POSTSCRIPT_PATTERN.lastIndex });
    }
    return markers;
}

function appendMarkers(postscriptLines, source, markers) {
    markers.forEach((marker, index) => {
        pushPostscript(postscriptLines, marker.kind, source.slice(marker.bodyStart, markers[index + 1]?.start ?? source.length));
    });
}

function parseDiaryPostscriptBody(postscriptLines, initialKind, body) {
    const markers = findInlinePostscriptMarkers(body);
    if (!markers.length) return pushPostscript(postscriptLines, initialKind, body);
    pushPostscript(postscriptLines, initialKind, body.slice(0, markers[0].start));
    appendMarkers(postscriptLines, body, markers);
}

function splitDiaryLineByPostscripts(line, mainLines, postscriptLines) {
    const markers = findInlinePostscriptMarkers(line);
    const mainText = normalizeText(markers.length ? line.slice(0, markers[0].start) : line);
    if (mainText) mainLines.push({ tokens: parseDiaryInlineTokens(mainText) });
    if (markers.length) appendMarkers(postscriptLines, line, markers);
}

function parseDiaryContent(content) {
    const text = normalizeDiaryText(content);
    const mainLines = [];
    const postscriptLines = [];
    if (!text) return { mainLines, postscriptLines };
    for (const rawLine of text.split('\n')) {
        const line = String(rawLine ?? '');
        if (!normalizeText(line)) continue;
        const match = POSTSCRIPT_PATTERN.exec(line);
        if (match) parseDiaryPostscriptBody(postscriptLines, match[1].toUpperCase(), line.slice(match[0].length));
        else splitDiaryLineByPostscripts(line, mainLines, postscriptLines);
    }
    return { mainLines, postscriptLines };
}

function resolveDiaryIdentity(entriesTable, row, rowIndex) {
    return resolveRowIdentity(entriesTable, row, DIARY_FIELD_NAMES.rowId, `${DIARY_DELETE_ROLE}_`, rowIndex);
}

function buildViewModel(resolved) {
    const entriesTable = resolved.tables.entries;
    const entries = mapTheaterRows(entriesTable, (row, rowIndex) => {
        const content = normalizeDiaryText(getCellByHeader(entriesTable, row, DIARY_FIELD_NAMES.content));
        if (!content) return null;
        const identity = resolveDiaryIdentity(entriesTable, row, rowIndex);
        const character = normalizeText(getCellByHeader(entriesTable, row, DIARY_FIELD_NAMES.character)) || '匿名日记主人';
        return {
            rowIndex,
            identity,
            deleteKey: buildTheaterDeleteKey(DIARY_DELETE_ROLE, rowIndex, identity),
            rowId: normalizeText(getCellByHeader(entriesTable, row, DIARY_FIELD_NAMES.rowId)),
            date: normalizeText(getCellByHeader(entriesTable, row, DIARY_FIELD_NAMES.date)),
            character,
            avatarText: [...character][0] || '记',
            content,
            parsedContent: parseDiaryContent(content),
        };
    }).slice(0, DIARY_MAX_ENTRIES);

    return { entries, displayDate: entries.find(e => e.date)?.date || DEFAULT_DISPLAY_DATE, count: entries.length, empty: entries.length <= 0 };
}

function collectDeletableKeys(viewModel) {
    return (viewModel?.content?.entries || []).map(entry => entry?.deleteKey).filter(Boolean);
}

function deleteEntities({ tables, selectedSet, filterTableRows, buildDeleteTargets, hasDeleteTarget }) {
    const targets = buildDeleteTargets(selectedSet, DIARY_DELETE_ROLE);
    return { removed: filterTableRows(tables.entries, (row, rowIndex) => hasDeleteTarget(targets, rowIndex, resolveDiaryIdentity(tables.entries, row, rowIndex))).removed };
}

export const diaryScene = Object.freeze({
    id: 'diary',
    mountBuiltin,
    appKey: '__theater_diary',
    name: '小日记',
    iconText: '记',
    iconColors: ['#D3A45F', '#8F6842'],
    orderNo: 5,
    title: '小日记',
    subtitle: '写给昨日的私人日记',
    emptyText: '暂无小日记内容',
    styleScope: 'diary',
    primaryTableRole: 'entries',
    deletable: true,
    tables: DIARY_TABLES,
    editableTables: Object.freeze([Object.freeze({ role: 'entries', label: '编辑小日记表', description: '进入原始小日记表列表' })]),
    fieldSchema: Object.freeze({ entries: Object.freeze({ identity: 'row_id', date: '日期', character: '角色', content: '内容' }) }),
    contract: Object.freeze({
        styleFile: 'styles/phone-theater/builtin/diary.css',
        requiredClasses: ['yuzi-theater-diary-list', 'yuzi-theater-diary-card', 'yuzi-theater-diary-content', 'yuzi-theater-diary-postscript'],
    }),
    buildViewModel,
    collectDeletableKeys,
    deleteEntities,
});
