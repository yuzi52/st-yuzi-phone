import { squareScene } from './square.js';
import { forumScene } from './forum.js';
import { liveScene } from './live.js';
import { calendarScene } from './calendar.js';
import { diaryScene } from './diary.js';
import { systemShopScene } from './system-shop.js';

export const THEATER_ROUTE_PREFIX = 'theater:';
const RAW_THEATER_SCENES = Object.freeze([squareScene, forumScene, liveScene, calendarScene, diaryScene, systemShopScene]);
const REQUIRED_HOOKS = ['buildViewModel', 'collectDeletableKeys', 'deleteEntities'];
const normalizeText = value => String(value ?? '').trim();

export function normalizeTheaterSceneId(sceneId) {
    const text = normalizeText(sceneId);
    return text.startsWith(THEATER_ROUTE_PREFIX) ? text.slice(THEATER_ROUTE_PREFIX.length).trim() : text;
}

export function buildTheaterRoute(sceneId) {
    const safeSceneId = normalizeTheaterSceneId(sceneId);
    return safeSceneId ? `${THEATER_ROUTE_PREFIX}${safeSceneId}` : '';
}

export function isTheaterRoute(route) {
    return normalizeText(route).startsWith(THEATER_ROUTE_PREFIX);
}

function assertUnique(map, key, label, sceneId) {
    if (!key) throw new Error(`[YuziPhone] Theater scene "${sceneId || 'unknown'}" missing ${label}`);
    const existing = map.get(key);
    if (existing) throw new Error(`[YuziPhone] Theater scene ${label} collision: "${key}" used by "${existing}" and "${sceneId}"`);
    map.set(key, sceneId);
}

function normalizeEditableTables(sceneId, editableTables, tables) {
    if (!Array.isArray(editableTables)) return Object.freeze([]);
    return Object.freeze(editableTables.map((entry) => {
        const role = normalizeText(entry?.role);
        if (!role) return null;
        if (!Object.prototype.hasOwnProperty.call(tables, role)) {
            throw new Error(`[YuziPhone] Theater scene "${sceneId}" editableTables role "${role}" is not declared in tables`);
        }
        return Object.freeze({
            role,
            label: normalizeText(entry?.label) || normalizeText(tables[role]) || role,
            description: normalizeText(entry?.description),
        });
    }).filter(Boolean));
}

function normalizeSceneDefinition(scene) {
    const id = normalizeTheaterSceneId(scene?.id);
    const appKey = normalizeText(scene?.appKey);
    const route = normalizeText(scene?.route) || buildTheaterRoute(id);
    const tables = Object.freeze({ ...(scene?.tables || {}) });
    const primaryTableRole = normalizeText(scene?.primaryTableRole);
    const primaryTableName = normalizeText(tables[primaryTableRole]);
    const childTableRoles = Object.freeze(Object.keys(tables));
    const childTableNames = Object.freeze(Object.values(tables).map(normalizeText).filter(Boolean));
    const editableTables = normalizeEditableTables(id, scene?.editableTables, tables);

    if (!id) throw new Error('[YuziPhone] Theater scene missing id');
    if (!appKey) throw new Error(`[YuziPhone] Theater scene "${id}" missing appKey`);
    if (!route) throw new Error(`[YuziPhone] Theater scene "${id}" missing route`);
    if (!primaryTableRole) throw new Error(`[YuziPhone] Theater scene "${id}" missing primaryTableRole`);
    if (!primaryTableName) throw new Error(`[YuziPhone] Theater scene "${id}" primary table role "${primaryTableRole}" is not declared in tables`);
    if (childTableNames.length <= 0) throw new Error(`[YuziPhone] Theater scene "${id}" missing tables`);
    if ((typeof scene.mountBuiltin === 'function') === (typeof scene.renderContent === 'function')) {
        throw new Error(`[YuziPhone] Theater scene "${id}" requires exactly one of mountBuiltin or renderContent`);
    }
    for (const hook of REQUIRED_HOOKS) {
        if (typeof scene[hook] !== 'function') throw new Error(`[YuziPhone] Theater scene "${id}" missing ${hook} hook`);
    }

    const name = normalizeText(scene.name) || id;
    return Object.freeze({
        ...scene,
        id, appKey, route, name,
        title: normalizeText(scene.title) || name,
        subtitle: normalizeText(scene.subtitle),
        emptyText: normalizeText(scene.emptyText) || '暂无内容',
        iconText: normalizeText(scene.iconText) || [...name][0] || '剧',
        iconColors: Array.isArray(scene.iconColors) && scene.iconColors.length >= 2
            ? Object.freeze([scene.iconColors[0], scene.iconColors[1]])
            : Object.freeze(['#8E8E93', '#636366']),
        orderNo: Number.isFinite(Number(scene.orderNo)) ? Number(scene.orderNo) : 999,
        styleScope: normalizeText(scene.styleScope) || id,
        primaryTableRole, primaryTableName, tables, tableNames: tables,
        childTableRoles, childTableNames, editableTables,
    });
}

function buildRegistry(rawScenes) {
    const scenes = rawScenes.map(normalizeSceneDefinition);
    const ids = new Map();
    const appKeys = new Map();
    const routes = new Map();
    const tableNames = new Map();
    scenes.forEach((scene) => {
        assertUnique(ids, scene.id, 'id', scene.id);
        assertUnique(appKeys, scene.appKey, 'appKey', scene.id);
        assertUnique(routes, scene.route, 'route', scene.id);
        scene.childTableNames.forEach(name => assertUnique(tableNames, name, 'tableName', scene.id));
    });
    return Object.freeze({
        scenes: Object.freeze([...scenes].sort((a, b) => a.orderNo - b.orderNo)),
        sceneById: new Map(scenes.map(s => [s.id, s])),
        sceneByAppKey: new Map(scenes.map(s => [s.appKey, s])),
        sceneByRoute: new Map(scenes.map(s => [s.route, s])),
        sceneByTableName: new Map(scenes.flatMap(s => s.childTableNames.map(name => [name, s]))),
    });
}

const REGISTRY = buildRegistry(RAW_THEATER_SCENES);

export const THEATER_SCENES = REGISTRY.scenes;
export const THEATER_SCENE_IDS = Object.freeze(Object.fromEntries(THEATER_SCENES.map(s => [s.id, s.id])));
export const THEATER_APP_KEYS = Object.freeze(Object.fromEntries(THEATER_SCENES.map(s => [s.id, s.appKey])));

export const getTheaterSceneDefinition = sceneId => REGISTRY.sceneById.get(normalizeTheaterSceneId(sceneId)) || null;
export const getTheaterSceneDefinitionByAppKey = appKey => REGISTRY.sceneByAppKey.get(normalizeText(appKey)) || null;
export const getTheaterSceneDefinitionByRoute = route => REGISTRY.sceneByRoute.get(normalizeText(route)) || null;
export const getTheaterSceneDefinitionByTableName = tableName => REGISTRY.sceneByTableName.get(normalizeText(tableName)) || null;
export const getTheaterChildTableNames = () => Array.from(REGISTRY.sceneByTableName.keys());
export const getTheaterSceneDefinitions = () => THEATER_SCENES.map(scene => ({
    ...scene,
    iconColors: [...scene.iconColors],
    tables: { ...scene.tables },
    tableNames: { ...scene.tableNames },
    childTableRoles: [...scene.childTableRoles],
    childTableNames: [...scene.childTableNames],
    editableTables: scene.editableTables.map(entry => ({ ...entry })),
}));
