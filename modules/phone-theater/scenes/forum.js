import { mount as mountBuiltin } from '../builtin/forum.js';
import { buildTheaterDeleteKey } from '../core/delete-key.js';
import { getCellByHeader, mapTheaterRows, normalizeText, resolveRowIdentity, splitSemicolonText } from '../core/table-index.js';

const FORUM_TABLES = Object.freeze({ threads: '论坛表' });

function parseForumReplies(value) {
    const text = normalizeText(value);
    if (!text || text.toLowerCase() === 'none') return [];
    return splitSemicolonText(text).map((segment) => {
        const raw = normalizeText(segment);
        if (!raw) return null;
        const idx = raw.search(/[:：]/);
        return idx < 0
            ? { author: '网友', content: raw, raw }
            : { author: normalizeText(raw.slice(0, idx)) || '网友', content: normalizeText(raw.slice(idx + 1)) || '（空回应）', raw };
    }).filter(Boolean);
}

function buildViewModel(resolved) {
    const table = resolved.tables.threads;
    const cell = (row, header, fallback = '') => normalizeText(getCellByHeader(table, row, header, fallback));
    const threads = mapTheaterRows(table, (row, rowIndex) => {
        const title = resolveRowIdentity(table, row, '帖子标题', '帖子 ', rowIndex);
        return {
            deleteKey: buildTheaterDeleteKey('thread', rowIndex, title),
            rowIndex,
            board: cell(row, '分区/版面名'),
            author: cell(row, '发帖账号名', '匿名') || '匿名',
            tag: cell(row, '账号标签'),
            title,
            body: cell(row, '帖子正文'),
            meta: cell(row, '附加信息'),
            interaction: cell(row, '热度/回应数据'),
            time: cell(row, '时间文本'),
            replies: parseForumReplies(getCellByHeader(table, row, '评论串')),
        };
    });
    threads.reverse();
    return { threads };
}

function collectDeletableKeys(viewModel) {
    return (viewModel?.content?.threads || []).map(thread => thread?.deleteKey).filter(Boolean);
}

function deleteEntities({ tables, selectedSet, filterTableRows, buildDeleteTargets, hasDeleteTarget }) {
    const targets = buildDeleteTargets(selectedSet, 'thread');
    return { removed: filterTableRows(tables.threads, (row, rowIndex) => hasDeleteTarget(targets, rowIndex, resolveRowIdentity(tables.threads, row, '帖子标题', '帖子 ', rowIndex))).removed };
}

export const forumScene = Object.freeze({
    id: 'forum',
    mountBuiltin,
    appKey: '__theater_forum',
    name: '论坛',
    iconText: '坛',
    iconColors: ['#5AC8FA', '#007AFF'],
    orderNo: 2,
    title: '论坛',
    subtitle: '帖子讨论页',
    emptyText: '暂无论坛帖子',
    styleScope: 'forum',
    primaryTableRole: 'threads',
    tables: FORUM_TABLES,
    editableTables: Object.freeze([Object.freeze({ role: 'threads', label: '编辑论坛表', description: '进入原始论坛表格列表' })]),
    fieldSchema: Object.freeze({ threads: Object.freeze({ identity: '帖子标题' }) }),
    contract: Object.freeze({
        styleFile: 'styles/phone-theater/builtin/forum.css',
        requiredClasses: ['yuzi-theater-forum-feed', 'yuzi-theater-forum-top', 'yuzi-theater-forum-tabs', 'yuzi-theater-forum-categories'],
    }),
    buildViewModel,
    collectDeletableKeys,
    deleteEntities,
});
