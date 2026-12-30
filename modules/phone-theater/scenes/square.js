import { mount as mountBuiltin } from '../builtin/square.js';
import { buildTheaterDeleteKey } from '../core/delete-key.js';
import { getCellByHeader, mapTheaterRows, normalizeText, splitSemicolonText } from '../core/table-index.js';

const SQUARE_TABLES = Object.freeze({ posts: '广场表' });
const SQUARE_POST_ID_HEADERS = Object.freeze(['帖子ID', '帖子唯一标识']);
function resolveSquarePostId(table, row, rowIndex) {
    for (const headerName of SQUARE_POST_ID_HEADERS) {
        const value = normalizeText(getCellByHeader(table, row, headerName));
        if (value) return value;
    }
    return `post_${rowIndex + 1}`;
}

const normalizeOptional = value => {
    const text = normalizeText(value);
    return !text || text.toLowerCase() === 'none' ? '' : text;
};

function parseSquareComments(value) {
    const text = normalizeOptional(value);
    if (!text) return [];
    return splitSemicolonText(text).map((segment) => {
        const raw = normalizeText(segment);
        if (!raw) return null;
        const idx = raw.search(/[:：]/);
        return idx < 0
            ? { author: '网友', content: raw, raw }
            : { author: normalizeText(raw.slice(0, idx)) || '网友', content: normalizeText(raw.slice(idx + 1)) || '（空评论）', raw };
    }).filter(Boolean);
}

function buildViewModel(resolved) {
    const table = resolved.tables.posts;
    const cell = (row, header, fallback = '') => normalizeText(getCellByHeader(table, row, header, fallback));
    const posts = mapTheaterRows(table, (row, rowIndex) => {
        const postId = resolveSquarePostId(table, row, rowIndex);
        return {
            id: postId,
            deleteKey: buildTheaterDeleteKey('post', rowIndex, postId),
            rowIndex,
            author: cell(row, '发帖账号名', '匿名') || '匿名',
            tag: cell(row, '账号标签'),
            title: cell(row, '帖子标题'),
            body: cell(row, '帖子正文'),
            topic: cell(row, '话题/附加信息'),
            imageDescription: normalizeOptional(getCellByHeader(table, row, '图片描述')),
            videoDescription: normalizeOptional(getCellByHeader(table, row, '视频描述')),
            interaction: cell(row, '互动数据'),
            time: cell(row, '时间文本'),
            comments: parseSquareComments(getCellByHeader(table, row, '评论串')),
        };
    });
    posts.reverse();
    return { posts };
}

function collectDeletableKeys(viewModel) {
    return (viewModel?.content?.posts || []).map(post => post?.deleteKey).filter(Boolean);
}

function deleteEntities({ tables, selectedSet, filterTableRows, buildDeleteTargets, hasDeleteTarget }) {
    const targets = buildDeleteTargets(selectedSet, 'post');
    return { removed: filterTableRows(tables.posts, (row, rowIndex) => hasDeleteTarget(targets, rowIndex, resolveSquarePostId(tables.posts, row, rowIndex))).removed };
}

export const squareScene = Object.freeze({
    id: 'square',
    mountBuiltin,
    appKey: '__theater_square',
    name: '广场',
    iconText: '广',
    iconColors: ['#FF7A59', '#FF3D7F'],
    orderNo: 1,
    title: '广场',
    subtitle: '社交动态流',
    emptyText: '暂无广场动态',
    styleScope: 'square',
    primaryTableRole: 'posts',
    tables: SQUARE_TABLES,
    editableTables: Object.freeze([Object.freeze({ role: 'posts', label: '编辑广场表', description: '进入原始广场表格列表' })]),
    fieldSchema: Object.freeze({ posts: Object.freeze({ identity: '帖子ID', identityAliases: SQUARE_POST_ID_HEADERS }) }),
    contract: Object.freeze({
        styleFile: 'styles/phone-theater/builtin/square.css',
        requiredClasses: ['yuzi-theater-square-post', 'yuzi-theater-square-content', 'yuzi-theater-square-media', 'yuzi-theater-square-post-head'],
    }),
    buildViewModel,
    collectDeletableKeys,
    deleteEntities,
});
