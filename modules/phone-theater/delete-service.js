import { deleteTableRowsBatch, getTableData } from '../phone-core/data-api.js';
import { dispatchTableUpdated } from '../phone-core/table-support.js';
import { getTheaterSceneDefinition } from './config.js';
import { buildTheaterTableIndex, getCellByHeader, normalizeText, resolveRowIdentity, splitSemicolonText } from './core/table-index.js';
import { buildDeleteTargets, hasDeleteTarget, parseTheaterDeleteKey } from './core/delete-key.js';

const STALE_DATA_MESSAGE = '删除失败：小剧场数据已变化，请刷新后重试';

function cloneRawData(rawData) {
    if (!rawData || typeof rawData !== 'object') return null;
    try { return JSON.parse(JSON.stringify(rawData)); }
    catch { return null; }
}

const normalizeSelectedKeys = selectedKeys => new Set(
    (Array.isArray(selectedKeys) ? selectedKeys : [selectedKeys]).map(normalizeText).filter(Boolean),
);

function normalizeTheaterRowIndexes(rowIndexes = []) {
    return Array.from(new Set((Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes])
        .map(Number).filter(v => Number.isInteger(v) && v >= 0))).sort((a, b) => a - b);
}

function createDeletionPlanTracker() {
    const planBySheetKey = new Map();
    return {
        addRowIndex(table, rowIndex) {
            const sheetKey = normalizeText(table?.sheetKey);
            if (!sheetKey || !Number.isInteger(rowIndex) || rowIndex < 0) return;
            if (!planBySheetKey.has(sheetKey)) {
                planBySheetKey.set(sheetKey, {
                    sheetKey,
                    tableName: normalizeText(table.tableName || table.name) || sheetKey,
                    rowIndexes: new Set(),
                    role: normalizeText(table.role),
                });
            }
            planBySheetKey.get(sheetKey).rowIndexes.add(rowIndex);
        },
        toPlans() {
            return [...planBySheetKey.values()]
                .map(item => ({ ...item, rowIndexes: [...item.rowIndexes].sort((a, b) => b - a) }))
                .filter(item => item.rowIndexes.length > 0);
        },
    };
}

function filterTableRows(table, shouldDelete, tracker = null) {
    if (!table?.sheetKey || !Array.isArray(table.rows) || typeof shouldDelete !== 'function') return { removed: 0, changed: false };
    let removed = 0;
    table.rows.forEach((row, rowIndex) => {
        if (shouldDelete(row, rowIndex)) {
            removed += 1;
            tracker?.addRowIndex?.(table, rowIndex);
        }
    });
    return { removed, changed: removed > 0 };
}

function normalizeRemovedCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

const getSceneTableRoles = scene => Object.keys(scene?.tableNames || scene?.tables || {}).map(normalizeText).filter(Boolean);

function singularizeRole(role) {
    const text = normalizeText(role);
    if (text.endsWith('ies')) return `${text.slice(0, -3)}y`;
    if (text.endsWith('s')) return text.slice(0, -1);
    return text;
}

function getDeleteRoleCandidates(tableRole) {
    const normalizedRole = normalizeText(tableRole);
    return Array.from(new Set([normalizedRole, singularizeRole(normalizedRole)].filter(Boolean)));
}

function buildDeleteRoleMappings(scene, selectedSet) {
    const mappings = new Map();
    getSceneTableRoles(scene).forEach((tableRole) => {
        getDeleteRoleCandidates(tableRole).forEach((deleteRole) => {
            if (buildDeleteTargets(selectedSet, deleteRole).length <= 0) return;
            if (!mappings.has(deleteRole)) mappings.set(deleteRole, []);
            mappings.get(deleteRole).push(tableRole);
        });
    });
    return mappings;
}

const parseSelectedTargets = selectedSet => [...selectedSet].map(parseTheaterDeleteKey).filter(Boolean);
const getIdentitySpec = (scene, tableRole) => normalizeText(scene?.fieldSchema?.[tableRole]?.identity);

function getIdentityAliases(scene, tableRole) {
    const aliases = scene?.fieldSchema?.[tableRole]?.identityAliases;
    return Array.isArray(aliases) ? aliases.map(normalizeText).filter(Boolean) : [];
}

function resolveCompositeIdentity(table, row, identitySpec) {
    const headers = identitySpec.split('|').map(normalizeText).filter(Boolean);
    return headers.length <= 1 ? null : headers.map(header => normalizeText(getCellByHeader(table, row, header))).join('|');
}

function resolveIdentityByAliases(table, row, aliases) {
    for (const alias of aliases) {
        const value = normalizeText(getCellByHeader(table, row, alias));
        if (value) return value;
    }
    return '';
}

function resolveTargetIdentity(scene, deleteRole, tableRole, table, row, rowIndex) {
    const identitySpec = getIdentitySpec(scene, tableRole);
    const compositeIdentity = identitySpec ? resolveCompositeIdentity(table, row, identitySpec) : null;
    if (compositeIdentity !== null) return compositeIdentity;
    const identityHeader = identitySpec && !identitySpec.includes('|') ? identitySpec : '';
    const identityAliases = getIdentityAliases(scene, tableRole);
    const aliasIdentity = resolveIdentityByAliases(table, row, identityAliases.length > 0 ? identityAliases : [identityHeader]);
    if (aliasIdentity) return aliasIdentity;
    return resolveRowIdentity(table, row, identityHeader, `${deleteRole}_`, rowIndex);
}

function validateSelectedTargets(scene, tables, selectedSet) {
    if (getSceneTableRoles(scene).length <= 0) return { ok: false, message: '删除失败：小剧场缺少表配置' };
    const parsedTargets = parseSelectedTargets(selectedSet);
    if (parsedTargets.length !== selectedSet.size || parsedTargets.length <= 0) return { ok: false, message: STALE_DATA_MESSAGE };

    const mappings = buildDeleteRoleMappings(scene, selectedSet);
    for (const target of parsedTargets) {
        const mappedTableRoles = mappings.get(target.role) || [];
        if (mappedTableRoles.length !== 1) return { ok: false, message: STALE_DATA_MESSAGE };
        const tableRole = mappedTableRoles[0];
        const table = tables[tableRole];
        if (!table || !Array.isArray(table.rows)) return { ok: false, message: STALE_DATA_MESSAGE };
        const row = table.rows[target.rowIndex];
        if (!Array.isArray(row)) return { ok: false, message: STALE_DATA_MESSAGE };
        const currentIdentity = resolveTargetIdentity(scene, target.role, tableRole, table, row, target.rowIndex);
        if (!hasDeleteTarget([target], target.rowIndex, currentIdentity)) return { ok: false, message: STALE_DATA_MESSAGE };
    }
    return { ok: true };
}

function buildDeleteContext(rawData, index, scene, tables, selectedSet, tracker) {
    return Object.freeze({
        rawData, index, scene, tables, selectedSet,
        filterTableRows: (table, shouldDelete) => filterTableRows(table, shouldDelete, tracker),
        buildDeleteTargets,
        hasDeleteTarget,
        helpers: Object.freeze({ getCellByHeader, normalizeText, parseTheaterDeleteKey, resolveRowIdentity, splitSemicolonText }),
    });
}

function mapNotDeletedEntries(items, { attempted, getIndexes, getReason, reason }) {
    return (Array.isArray(items) ? items : []).map((item) => {
        const notDeletedRowIndexes = normalizeTheaterRowIndexes(getIndexes(item));
        if (notDeletedRowIndexes.length <= 0) return null;
        return {
            sheetKey: normalizeText(item?.sheetKey),
            tableName: normalizeText(item?.tableName),
            role: normalizeText(item?.role),
            attempted,
            reason: getReason ? getReason(item) : reason,
            notDeletedRowIndexes,
        };
    }).filter(Boolean);
}

const collectTheaterNotDeletedPlans = (results = []) => mapNotDeletedEntries(results, {
    attempted: true,
    getIndexes: r => r?.notDeletedRowIndexes || r?.failedRowIndexes || [],
    getReason: r => String(r?.code || 'delete_failed').trim() || 'delete_failed',
});

const collectUnattemptedTheaterNotDeletedPlans = (plans = []) => mapNotDeletedEntries(plans, {
    attempted: false,
    getIndexes: p => p?.rowIndexes || [],
    reason: 'unattempted_after_previous_failure',
});

function buildTheaterNotDeletedRowsBySheetKey(notDeletedPlans = []) {
    return Object.fromEntries((Array.isArray(notDeletedPlans) ? notDeletedPlans : [])
        .map(plan => [plan.sheetKey, {
            tableName: plan.tableName,
            role: plan.role,
            attempted: plan.attempted !== false,
            reason: String(plan.reason || '').trim(),
            notDeletedRowIndexes: normalizeTheaterRowIndexes(plan.notDeletedRowIndexes),
        }])
        .filter(([sheetKey, detail]) => sheetKey && detail.notDeletedRowIndexes.length > 0));
}

async function executeTheaterDeletionPlans(scene, plans = []) {
    const primaryRole = normalizeText(scene?.primaryTableRole);
    const orderedPlans = [...plans].sort((a, b) => {
        const aPrimary = normalizeText(a.role) === primaryRole;
        const bPrimary = normalizeText(b.role) === primaryRole;
        return aPrimary !== bPrimary ? (aPrimary ? 1 : -1) : String(a.tableName || a.sheetKey).localeCompare(String(b.tableName || b.sheetKey));
    });
    const results = [];
    let deletedCount = 0;

    for (let planIndex = 0; planIndex < orderedPlans.length; planIndex += 1) {
        const plan = orderedPlans[planIndex];
        const result = await deleteTableRowsBatch(plan.tableName, plan.rowIndexes);
        results.push({ ...result, sheetKey: plan.sheetKey, tableName: plan.tableName, role: plan.role });
        deletedCount += Number(result.deletedCount || 0);
        if (!result.ok) {
            const notDeletedPlans = [
                ...collectTheaterNotDeletedPlans(results),
                ...collectUnattemptedTheaterNotDeletedPlans(orderedPlans.slice(planIndex + 1)),
            ];
            return {
                ok: false,
                code: result.code || 'partial_failed',
                message: result.message || '小剧场删除失败：数据库未确认删除目标行',
                deletedCount,
                results,
                notDeletedPlans,
                notDeletedRowsBySheetKey: buildTheaterNotDeletedRowsBySheetKey(notDeletedPlans),
            };
        }
    }
    return { ok: true, code: 'ok', message: '小剧场行级删除成功', deletedCount, results };
}

export async function deleteTheaterEntities(sceneId, selectedKeys = []) {
    const fail = message => ({ ok: false, message, deletedCount: 0 });
    const selectedSet = normalizeSelectedKeys(selectedKeys);
    if (selectedSet.size <= 0) return fail('请先选择要删除的内容');

    const scene = getTheaterSceneDefinition(sceneId);
    if (!scene) return fail('未知小剧场场景');
    if (typeof scene.deleteEntities !== 'function') return fail('删除失败：小剧场缺少删除处理器');

    const readOnlyRawData = cloneRawData(getTableData());
    if (!readOnlyRawData) return fail('删除失败：无法读取最新数据，请刷新后重试');

    const index = buildTheaterTableIndex(readOnlyRawData);
    const tables = {};
    Object.entries(scene.tableNames || scene.tables || {}).forEach(([role, tableName]) => {
        const table = index.tableByName.get(normalizeText(tableName)) || null;
        if (table) table.role = role;
        tables[role] = table;
    });
    if (!index.tableByName.get(normalizeText(scene.primaryTableName))) return fail(STALE_DATA_MESSAGE);

    const validation = validateSelectedTargets(scene, tables, selectedSet);
    if (!validation.ok) return fail(validation.message || STALE_DATA_MESSAGE);

    const affectedSheetKeys = (scene.childTableNames || [])
        .map(name => index.tableByName.get(normalizeText(name))?.sheetKey || '')
        .filter(Boolean);
    const tracker = createDeletionPlanTracker();
    const deletion = scene.deleteEntities(buildDeleteContext(readOnlyRawData, index, scene, tables, selectedSet, tracker)) || { removed: 0 };
    const removedCount = normalizeRemovedCount(deletion.removed);
    const deletionPlans = tracker.toPlans();
    if (removedCount <= 0 || deletionPlans.length <= 0) return fail('未找到可删除的数据');

    const execution = await executeTheaterDeletionPlans(scene, deletionPlans);
    const refreshed = execution.results.length > 0
        && execution.results.every((result) => result.refreshed !== false);
    const notifiedSheetKeys = Array.from(new Set([
        ...(deletion.affectedSheetKeys || []),
        ...affectedSheetKeys,
        ...deletionPlans.map(plan => plan.sheetKey),
    ].filter(Boolean)));
    notifiedSheetKeys.forEach(sheetKey => dispatchTableUpdated(sheetKey));

    const summary = {
        deletedCount: execution.deletedCount,
        expectedDeletedCount: removedCount,
        refreshed,
        affectedSheetKeys: notifiedSheetKeys,
        results: execution.results,
    };
    if (!execution.ok) {
        return {
            ok: false,
            message: `${execution.message || '删除失败'}；已删除 ${execution.deletedCount} / ${removedCount} 条相关数据，请刷新后核对`,
            ...summary,
            notDeletedPlans: execution.notDeletedPlans || [],
            notDeletedRowsBySheetKey: execution.notDeletedRowsBySheetKey || {},
        };
    }
    return {
        ok: true,
        message: refreshed ? `已删除 ${execution.deletedCount} 条相关数据` : `已删除 ${execution.deletedCount} 条相关数据，但刷新投影失败`,
        ...summary,
    };
}
