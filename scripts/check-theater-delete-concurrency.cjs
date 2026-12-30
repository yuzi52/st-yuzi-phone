const fs = require('fs');
const path = require('path');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

const root = path.resolve(__dirname, '..');
const files = {
    deleteService: 'modules/phone-theater/delete-service.js',
    squareScene: 'modules/phone-theater/scenes/square.js',
    forumScene: 'modules/phone-theater/scenes/forum.js',
    liveScene: 'modules/phone-theater/scenes/live.js',
};

function read(relativePath) {
    return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

function assertOrdered(haystack, tokens, label) {
    let cursor = -1;
    for (const token of tokens) {
        const next = haystack.indexOf(token, cursor + 1);
        assert(next !== -1, `${label} 缺少片段：${token}`);
        assert(next > cursor, `${label} 片段顺序错误：${token}`);
        cursor = next;
    }
}

const sources = Object.fromEntries(
    Object.entries(files).map(([key, relativePath]) => [key, read(relativePath)]),
);

const deleteService = sources.deleteService;

assert(
    deleteService.includes("import { deleteTableRowsBatch, getTableData } from '../phone-core/data-api.js';"),
    'delete-service 必须引入 getTableData 与 deleteTableRowsBatch，删除前重读最新数据并执行行级删除',
);
assert(!deleteService.includes('saveTableData'), 'delete-service 禁止恢复整库保存入口 saveTableData');
assert(!deleteService.includes('scene.id ==='), 'delete-service 不能重新引入 sceneId 分支');
assert(!deleteService.includes('resolveForumSidebarIdentity'), 'delete-service 不能硬编码 forum sidebar helper');

const validateBody = extractFunctionBody(
    deleteService,
    'validateSelectedTargets',
    /function\s+validateSelectedTargets\s*\([^)]*\)\s*{/
);
assert(validateBody.includes('parseSelectedTargets(selectedSet)'), '并发校验必须解析 typed delete key');
assert(validateBody.includes('buildDeleteRoleMappings(scene, selectedSet)'), '并发校验必须建立 deleteRole 到 tableRole 的映射');
assert(validateBody.includes('mappings.get(target.role)'), '并发校验必须按 deleteRole 查映射');
assert(validateBody.includes('mappedTableRoles.length !== 1'), 'deleteRole 映射失败或多重匹配时必须拒绝删除');
assert(validateBody.includes('const tableRole = mappedTableRoles[0];'), '并发校验必须显式区分 tableRole');
assert(validateBody.includes('const table = tables[tableRole];'), '并发校验必须用 tableRole 定位当前表');
assert(validateBody.includes('const row = table.rows[target.rowIndex];'), '并发校验必须按最新表的 rowIndex 取当前行');
assert(validateBody.includes('resolveTargetIdentity(scene, target.role, tableRole, table, row, target.rowIndex)'), '并发校验必须用 deleteRole + tableRole 解析当前 identity');
assert(validateBody.includes('hasDeleteTarget([target], target.rowIndex, currentIdentity)'), '并发校验必须复用 rowIndex + identity 精确匹配');
assert(!validateBody.includes('for (const role of sceneRoles)'), '并发校验不能把 delete key role 当成 scene table role');

const mappingsBody = extractFunctionBody(
    deleteService,
    'buildDeleteRoleMappings',
    /function\s+buildDeleteRoleMappings\s*\([^)]*\)\s*{/
);
assert(mappingsBody.includes('getSceneTableRoles(scene)'), 'role 映射必须从 scene table roles 派生');
assert(mappingsBody.includes('getDeleteRoleCandidates(tableRole)'), 'role 映射必须生成 deleteRole 候选');
assert(mappingsBody.includes('buildDeleteTargets(selectedSet, deleteRole)'), 'role 映射必须使用 deleteRole 读取 selected targets');
assert(mappingsBody.includes('mappings.get(deleteRole).push(tableRole)'), 'role 映射必须保留 deleteRole 到 tableRole 的映射关系');

const candidatesBody = extractFunctionBody(
    deleteService,
    'getDeleteRoleCandidates',
    /function\s+getDeleteRoleCandidates\s*\([^)]*\)\s*{/
);
assert(candidatesBody.includes('singularizeRole(normalizedRole)'), 'deleteRole 候选必须支持 tableRole 单数化');
assert(candidatesBody.includes('new Set'), 'deleteRole 候选必须去重，避免同名 role 多重匹配');

const singularBody = extractFunctionBody(
    deleteService,
    'singularizeRole',
    /function\s+singularizeRole\s*\([^)]*\)\s*{/
);
assert(singularBody.includes("text.endsWith('ies')"), 'role 单数化必须支持 entities -> entity');
assert(singularBody.includes("text.endsWith('s')"), 'role 单数化必须支持 posts/threads/rooms -> post/thread/room');

const compositeBody = extractFunctionBody(
    deleteService,
    'resolveCompositeIdentity',
    /function\s+resolveCompositeIdentity\s*\([^)]*\)\s*{/
);
assert(compositeBody.includes("identitySpec.split('|')"), '组合 identity 必须按 | 拆分字段');
assert(compositeBody.includes('getCellByHeader(table, row, header)'), '组合 identity 必须逐字段读取当前行');
assert(compositeBody.includes(".join('|')"), '组合 identity 必须按字段 schema 重新拼接');

const identityBody = extractFunctionBody(
    deleteService,
    'resolveTargetIdentity',
    /function\s+resolveTargetIdentity\s*\([^)]*\)\s*{/
);
assertOrdered(identityBody, [
    'const identitySpec = getIdentitySpec(scene, tableRole);',
    'const compositeIdentity = identitySpec ? resolveCompositeIdentity(table, row, identitySpec) : null;',
    'return resolveRowIdentity(table, row, identityHeader, `${deleteRole}_`, rowIndex);',
], 'resolveTargetIdentity');

assert(sources.squareScene.includes("buildTheaterDeleteKey('post'"), 'square scene 必须继续使用 post deleteRole');
assert(sources.squareScene.includes("primaryTableRole: 'posts'"), 'square scene 表 role 必须仍为 posts');
assert(sources.forumScene.includes("buildTheaterDeleteKey('thread'"), 'forum scene 必须继续使用 thread deleteRole');
assert(!sources.forumScene.includes("buildTheaterDeleteKey('sidebar'"), 'forum scene 不得继续使用 sidebar deleteRole');
assert(sources.forumScene.includes("primaryTableRole: 'threads'"), 'forum scene 主表 role 必须仍为 threads');
assert(!sources.forumScene.includes('sidebar: Object.freeze'), 'forum scene 不得继续保留 sidebar fieldSchema');
assert(sources.liveScene.includes("buildTheaterDeleteKey('room'"), 'live scene 必须继续使用 room deleteRole');
assert(sources.liveScene.includes("primaryTableRole: 'rooms'"), 'live scene 表 role 必须仍为 rooms');

async function checkDeletion() {
    const strict = require('node:assert/strict');
    const { deleteTheaterEntities } = await import('../modules/phone-theater/delete-service.js');
    const { buildTheaterSceneViewModel } = await import('../modules/phone-theater/data.js');
    const writes = [];
    const notifications = [];
    let snapshot = null;
    let failOnRow = 0;
    global.CustomEvent ??= class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
    global.window = {
        AutoCardUpdaterAPI: {
            exportTableAsJson: () => snapshot,
            deleteRow(name, row) { writes.push([name, row]); return row !== failOnRow; },
        },
        dispatchEvent(event) { notifications.push(event.detail.sheetKey); },
    };
    const missing = await deleteTheaterEntities('square', ['post:0:A']);
    strict.equal(missing.ok, false);
    strict.match(missing.message, /无法读取最新数据/);

    for (const [id, name, header] of [
        ['square', '广场表', '帖子唯一标识'], ['forum', '论坛表', '帖子标题'],
        ['live', '直播表', '直播间名'], ['diary', '小日记表', 'row_id'],
    ]) {
        snapshot = { sheet_main: { name, content: [[header, '内容'], ['A', '甲'], ['B', '乙']] } };
        const view = buildTheaterSceneViewModel(snapshot, id);
        const keys = view.scene.collectDeletableKeys(view);
        strict.equal(keys.length, 2, id);
        const [first] = keys.filter(key => key.endsWith(':0:A'));
        strict.ok(first, id + ' 应保留物理行号');
        snapshot.sheet_main.content[2][0] = 'C';
        for (const stale of [keys, [first, 'wrong:1:C'], ['bad-key'], [first, 'post:8:B']]) {
            const rejected = await deleteTheaterEntities(id, stale);
            strict.equal(rejected.ok, false);
            strict.match(rejected.message, /数据已变化/);
        }
        strict.deepEqual(writes, [], '任一选择过期，整批不得落库');
        strict.deepEqual(notifications, []);
        const done = await deleteTheaterEntities(id, [first, first]);
        strict.equal(done.ok, true, id);
        strict.equal(done.deletedCount, 1);
        strict.deepEqual(writes.splice(0), [[name, 1]]);
        strict.deepEqual(notifications.splice(0), ['sheet_main']);
    }

    snapshot = { sheet_posts: { name: '广场表', content: [['帖子ID'], ['A'], ['B'], ['C']] } };
    failOnRow = 2;
    const partial = await deleteTheaterEntities('square', ['post:0:A', 'post:1:B', 'post:2:C']);
    strict.equal(partial.ok, false);
    strict.equal(partial.deletedCount, 1);
    strict.equal(partial.expectedDeletedCount, 3);
    strict.match(partial.message, /1 \/ 3/);
    strict.deepEqual(writes, [['广场表', 3], ['广场表', 2]], '倒序执行，失败即停');
    strict.deepEqual(partial.notDeletedRowsBySheetKey.sheet_posts.notDeletedRowIndexes, [0, 1]);
    strict.deepEqual(notifications, ['sheet_posts']);
}

checkDeletion().then(() => console.log('check-theater-delete-concurrency: ok')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
