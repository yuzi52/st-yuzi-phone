import { getSheetKeys } from '../phone-core/data-api.js';
import { getTheaterSceneDefinition, THEATER_SCENE_DEFINITIONS } from './config.js';
import { buildTheaterTableIndex, getCellByHeader, mapTheaterRows, normalizeText, resolveRowIdentity, splitSemicolonText } from './core/table-index.js';
import { buildTheaterDeleteKey, parseTheaterDeleteKey } from './core/delete-key.js';

export {
    buildTheaterTableIndex, getCellByHeader, mapTheaterRows, normalizeText, resolveRowIdentity, splitSemicolonText,
} from './core/table-index.js';
export { buildTheaterDeleteKey, parseTheaterDeleteKey } from './core/delete-key.js';

const SCENE_HELPERS = Object.freeze({
    buildTheaterDeleteKey, getCellByHeader, mapTheaterRows, normalizeText, parseTheaterDeleteKey, resolveRowIdentity, splitSemicolonText,
});

export function resolveTheaterSceneTables(rawData, sceneDefinition, options = {}) {
    const index = options.index || buildTheaterTableIndex(rawData);
    const scene = sceneDefinition || null;
    if (!scene) {
        return { available: false, missingPrimary: true, index, scene: null, tables: {}, primaryTable: null, childSheetKeys: [], rowCount: 0 };
    }
    const tables = Object.fromEntries(
        Object.entries(scene.tableNames || scene.tables || {}).map(([role, name]) => [role, index.tableByName.get(normalizeText(name)) || null]),
    );
    const primaryTableName = normalizeText(scene.primaryTableName || tables[scene.primaryTableRole]?.tableName);
    const primaryTable = primaryTableName ? index.tableByName.get(primaryTableName) || null : null;
    const childSheetKeys = (scene.childTableNames || []).map(name => index.tableByName.get(normalizeText(name))?.sheetKey || '').filter(Boolean);
    const rowCount = Object.values(tables).reduce((sum, table) => sum + (table?.rowCount || 0), 0);
    return { available: !!primaryTable, missingPrimary: !primaryTable, index, scene, tables, primaryTable, childSheetKeys, rowCount };
}

export function buildTheaterSceneCatalog(rawData) {
    const index = buildTheaterTableIndex(rawData, { includeRows: false });
    const availableScenes = [];
    const groupedTheaterSheetKeys = new Set();
    const sceneBySheetKey = new Map();

    for (const scene of THEATER_SCENE_DEFINITIONS) {
        const resolved = resolveTheaterSceneTables(rawData, scene, { index });
        if (!resolved.available) continue;
        const childSheetKeys = Object.freeze([...resolved.childSheetKeys]);
        availableScenes.push(Object.freeze({
            ...resolved.scene, primarySheetKey: resolved.primaryTable?.sheetKey || '', rowCount: resolved.rowCount, childSheetKeys,
        }));
        resolved.childSheetKeys.forEach(sheetKey => groupedTheaterSheetKeys.add(sheetKey));
        Object.values(resolved.tables).forEach((table) => {
            if (!table?.sheetKey) return;
            sceneBySheetKey.set(table.sheetKey, Object.freeze({
                ...scene, sourceTableName: table.tableName, sourceSheetKey: table.sheetKey, rowCount: resolved.rowCount, childSheetKeys,
            }));
        });
    }

    return Object.freeze({ index, availableScenes: Object.freeze(availableScenes), groupedTheaterSheetKeys, sceneBySheetKey });
}

export function resolveTheaterNavigationSheetKey(rawData, viewModel, requestedSheetKey) {
    const { scene, tables = {} } = viewModel || {};
    const sceneSheetKeys = new Set(scene?.childSheetKeys || Object.values(tables).map(t => normalizeText(t?.sheetKey)).filter(Boolean));
    const requested = normalizeText(requestedSheetKey);
    if (requested && sceneSheetKeys.has(requested)) return requested;
    const primarySheetKey = normalizeText(scene?.primarySheetKey || tables[scene?.primaryTableRole]?.sheetKey);
    if (primarySheetKey && sceneSheetKeys.has(primarySheetKey)) return primarySheetKey;
    if (!sceneSheetKeys.size) return '';
    return getSheetKeys(rawData).find(sheetKey => sceneSheetKeys.has(normalizeText(sheetKey))) || '';
}

export function getAvailableTheaterScenes(rawData) {
    return buildTheaterSceneCatalog(rawData).availableScenes;
}

export function getGroupedTheaterSheetKeys(rawData) {
    return buildTheaterSceneCatalog(rawData).groupedTheaterSheetKeys;
}

export function resolveTheaterSceneBySheetKey(rawData, sheetKey) {
    return buildTheaterSceneCatalog(rawData).sceneBySheetKey.get(normalizeText(sheetKey)) || null;
}

function buildEditableTableEntries(scene, tables = {}) {
    return (Array.isArray(scene?.editableTables) ? scene.editableTables : []).map((entry) => {
        const role = normalizeText(entry?.role);
        const table = role ? tables[role] || null : null;
        const tableName = normalizeText(table?.tableName || scene?.tables?.[role]);
        const sheetKey = normalizeText(table?.sheetKey);
        return Object.freeze({
            role,
            label: normalizeText(entry?.label) || tableName || role,
            description: normalizeText(entry?.description),
            tableName,
            sheetKey,
            available: !!sheetKey,
        });
    });
}

export function buildTheaterSceneViewModel(rawData, sceneId, sheetKeys) {
    const scene = getTheaterSceneDefinition(sceneId);
    const index = buildTheaterTableIndex(rawData, {
        sheetKeys,
        rowTableNames: new Set(Object.values(scene?.tableNames || scene?.tables || {}).map(normalizeText)),
    });
    const resolved = resolveTheaterSceneTables(rawData, scene, { index });
    const tables = resolved.tables || {};
    const base = {
        scene,
        title: scene?.title || '小剧场',
        subtitle: scene?.subtitle || '',
        emptyText: scene?.emptyText || '暂无内容',
        editableTables: buildEditableTableEntries(scene, tables),
        tables,
    };
    if (!scene || !resolved.available) {
        return { available: false, ...base, rowCount: 0, childSheetKeys: [], content: {} };
    }
    const helpers = SCENE_HELPERS;
    return {
        available: true,
        ...base,
        rowCount: resolved.rowCount,
        childSheetKeys: [...resolved.childSheetKeys],
        content: scene.buildViewModel(resolved, helpers) || {},
    };
}
