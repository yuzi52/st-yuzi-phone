import { t } from '../i18n/index.js';
import {
    CONTENT_PRESET_BINDING_INDEX, CONTENT_PRESET_DB_NAME, CONTENT_PRESET_DB_VERSION, CONTENT_PRESET_STORES,
} from './constants.js';
import { isTrustedContentPresetMetadataRecord, isTrustedContentPresetRecord } from './format.js';
import { hasPageCapability, hasPopupCapability } from './matcher.js';
import { normalizePackagePath } from './paths.js';
import { clearContentPresetModuleCache, invalidateContentPresetModuleCache } from './script-runtime.js';
import { getTheaterSceneDefinition } from '../phone-theater/config.js';

let dbPromise = null;
let dbFactory = null;
const S = CONTENT_PRESET_STORES;
const BINDING_STORES = [S.activeByTable, S.popupByTable, S.appBindings, S.bottomByTable];
const MAX_CACHED_RECORDS = 4;
const recordCache = new Map();
let catalogCache = null;
let cacheEpoch = 0;
const text = value => String(value ?? '').trim();
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const hasStore = (db, name) => !db?.objectStoreNames || db.objectStoreNames.contains(name);

function stripFiles(record) {
    const next = { ...record };
    delete next.files;
    return next;
}

function assembleRecord(meta, fileRow) {
    if (!meta || typeof meta !== 'object') return null;
    if (hasOwn(meta, 'files')) return meta;
    if (!fileRow || !fileRow.files || typeof fileRow.files !== 'object') return null;
    return { ...meta, files: fileRow.files };
}

const isTrustedStoredMetadata = record => isTrustedContentPresetMetadataRecord(record);

export function clearContentPresetRepositoryCache() {
    recordCache.clear();
    catalogCache = null;
    cacheEpoch += 1;
}

function syncDefaultDbFactory(factory = globalThis.indexedDB) {
    if (factory === globalThis.indexedDB && factory !== dbFactory) {
        dbPromise = null;
        dbFactory = factory;
        clearContentPresetRepositoryCache();
    }
}

function cacheTrustedRecord(record) {
    const id = text(record?.id);
    if (!id) return;
    recordCache.delete(id);
    recordCache.set(id, record);
    while (recordCache.size > MAX_CACHED_RECORDS) {
        const oldestKey = recordCache.keys().next().value;
        recordCache.delete(oldestKey);
    }
}

function getCachedRecord(id) {
    const key = text(id);
    if (!key || !recordCache.has(key)) return null;
    const record = recordCache.get(key);
    recordCache.delete(key);
    recordCache.set(key, record);
    return record;
}

function toCatalogSummary(r) {
    return Object.freeze({
        id: r.id,
        name: r.name,
        version: r.version,
        author: r.author,
        format: r.format,
        formatVersion: r.formatVersion,
        apiVersion: r.apiVersion,
        items: r.items,
        ...(Array.isArray(r.displays) ? { displays: r.displays } : {}),
        ...(r.qq !== undefined ? { qq: r.qq } : {}),
        issues: r.issues || [],
        importedAt: r.importedAt,
    });
}

function populateCatalogCache(records) {
    const next = new Map();
    for (const record of records) {
        const id = text(record?.id);
        if (id) next.set(id, toCatalogSummary(record));
    }
    catalogCache = next;
    return [...next.values()];
}

function ensureBindingStore(db, tx, name) {
    const store = db.objectStoreNames.contains(name) ? tx.objectStore(name) : db.createObjectStore(name, { keyPath: 'sheetKey' });
    if (!store.indexNames.contains(CONTENT_PRESET_BINDING_INDEX)) store.createIndex(CONTENT_PRESET_BINDING_INDEX, 'presetId', { unique: false });
    return store;
}

export function openContentPresetRepository(factory = globalThis.indexedDB) {
    syncDefaultDbFactory(factory);
    if (factory === globalThis.indexedDB && dbPromise) return dbPromise;
    const promise = new Promise((resolve, reject) => {
        let settled = false;
        const fail = (error) => { if (!settled) { settled = true; reject(error); } };
        let request;
        try {
            if (!factory?.open) throw new Error(t("IndexedDB 不可用"));
            request = factory.open(CONTENT_PRESET_DB_NAME, CONTENT_PRESET_DB_VERSION);
        } catch (error) { return fail(error); }
        request.onerror = () => fail(request.error || new Error(t("打开玉子美化数据库失败")));
        request.onblocked = () => fail(new DOMException(t("玉子美化数据库升级被阻塞"), 'BlockedError'));
        request.onupgradeneeded = () => {
            const db = request.result;
            const tx = request.transaction;
            const hadPresets = db.objectStoreNames.contains(S.presets);
            if (!hadPresets) db.createObjectStore(S.presets, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(S.presetFiles)) db.createObjectStore(S.presetFiles, { keyPath: 'id' });
            BINDING_STORES.forEach(name => ensureBindingStore(db, tx, name));
            if (hadPresets) {
                const presetsStore = tx.objectStore(S.presets);
                const filesStore = tx.objectStore(S.presetFiles);
                const migrateReq = presetsStore.getAll();
                migrateReq.onsuccess = () => {
                    const rows = Array.isArray(migrateReq.result) ? migrateReq.result : [];
                    for (const record of rows) {
                        if (record && typeof record === 'object' && record.id
                            && hasOwn(record, 'files') && record.files && typeof record.files === 'object' && !Array.isArray(record.files)) {
                            filesStore.put({ id: record.id, files: record.files });
                            presetsStore.put(stripFiles(record));
                        }
                    }
                };
            }
        };
        request.onsuccess = () => {
            const db = request.result;
            if (settled) { db.close(); return; }
            settled = true;
            db.onversionchange = () => {
                db.close();
                if (dbPromise === promise) dbPromise = null;
                clearContentPresetRepositoryCache();
                clearContentPresetModuleCache();
            };
            resolve(db);
        };
    });
    if (factory === globalThis.indexedDB) {
        dbPromise = promise;
        promise.catch(() => { if (dbPromise === promise) dbPromise = null; });
    }
    return promise;
}

function runTransaction(db, stores, mode, operation) {
    return new Promise((resolve, reject) => {
        let tx;
        try { tx = db.transaction(stores, mode); } catch (error) { return reject(error); }
        let settled = false;
        let txDone = false;
        let opDone = false;
        let opValue;
        const fail = (error) => { if (!settled) { settled = true; reject(error || tx.error || new Error(t("玉子美化数据库事务失败"))); } };
        const abortAndFail = (error) => {
            if (settled) return;
            try { tx.abort(); } catch {}
            fail(error);
        };
        const finish = () => { if (!settled && txDone && opDone) { settled = true; resolve(opValue); } };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error || new DOMException(t("事务已中止"), 'AbortError'));
        tx.oncomplete = () => { txDone = true; finish(); };
        let result;
        try { result = operation(tx); } catch (error) { return abortAndFail(error); }
        Promise.resolve(result).then((value) => { opValue = value; opDone = true; finish(); }, abortAndFail);
    });
}

const withTx = (stores, mode, op) => openContentPresetRepository().then(db => runTransaction(db, stores, mode, op));
const requestResult = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error(t("IndexedDB 请求失败")));
});

function toBinding(sheetKey, presetId, targetId, targetKey) {
    const value = text(targetId);
    const record = { sheetKey: text(sheetKey), presetId: text(presetId), [targetKey]: value, ...(targetKey === 'displayId' ? { itemId: value } : {}) };
    if (!record.sheetKey || !record.presetId || !record[targetKey]) throw new Error(t`绑定缺少 sheetKey、presetId 或 ${targetKey}`);
    return record;
}

function toPopupSourceBinding(sheetKey, presetId) {
    const record = { sheetKey: text(sheetKey), presetId: text(presetId) };
    if (!record.sheetKey || !record.presetId) throw new Error(t("绑定缺少 sheetKey 或 presetId"));
    return record;
}

const presetMetadata = r => ({ id: r.id, name: r.name, version: r.version, author: r.author, itemCount: r.items.length, issues: r.issues || [], importedAt: r.importedAt });
const readTrustedPresetMetadata = tx => requestResult(tx.objectStore(S.presets).getAll()).then(r => r.filter(isTrustedStoredMetadata));

async function readAssembledPresetRecord(tx, id, includeFilesStore) {
    const [meta, fileRow] = await Promise.all([
        requestResult(tx.objectStore(S.presets).get(id)),
        includeFilesStore ? requestResult(tx.objectStore(S.presetFiles).get(id)) : Promise.resolve(null),
    ]);
    const record = assembleRecord(meta, fileRow);
    return isTrustedContentPresetRecord(record) ? record : null;
}

export const listPresetMetadata = () => withTx([S.presets], 'readonly', tx => readTrustedPresetMetadata(tx).then(r => r.map(presetMetadata)));

export function listPresetRecords() {
    return openContentPresetRepository().then((db) => {
        const includeFilesStore = hasStore(db, S.presetFiles);
        const stores = includeFilesStore ? [S.presets, S.presetFiles] : [S.presets];
        return runTransaction(db, stores, 'readonly', async (tx) => {
            const [metas, fileRows] = await Promise.all([
                requestResult(tx.objectStore(S.presets).getAll()),
                includeFilesStore ? requestResult(tx.objectStore(S.presetFiles).getAll()) : Promise.resolve([]),
            ]);
            const filesById = new Map(fileRows.filter(row => row && typeof row === 'object' && row.id).map(row => [row.id, row]));
            return metas
                .map(meta => assembleRecord(meta, filesById.get(meta?.id)))
                .filter(isTrustedContentPresetRecord);
        });
    });
}

export function listPresetCatalogRecords() {
    syncDefaultDbFactory();
    if (catalogCache !== null) return Promise.resolve([...catalogCache.values()]);
    const epoch = cacheEpoch;
    return withTx([S.presets], 'readonly', readTrustedPresetMetadata).then((records) => {
        if (epoch !== cacheEpoch) return records.map(toCatalogSummary);
        return populateCatalogCache(records);
    });
}

export function getPresetRecord(id) {
    syncDefaultDbFactory();
    const key = text(id);
    const cached = getCachedRecord(key);
    if (cached) return Promise.resolve(cached);
    const epoch = cacheEpoch;
    return openContentPresetRepository().then((db) => {
        const includeFilesStore = hasStore(db, S.presetFiles);
        const stores = includeFilesStore ? [S.presets, S.presetFiles] : [S.presets];
        return runTransaction(db, stores, 'readonly', tx => readAssembledPresetRecord(tx, key, includeFilesStore));
    }).then((record) => {
        if (!record) return null;
        if (epoch === cacheEpoch) cacheTrustedRecord(record);
        return record;
    });
}

export function getPresetExportRecord(id) {
    const key = text(id);
    return openContentPresetRepository().then((db) => {
        const includeFilesStore = hasStore(db, S.presetFiles);
        const stores = includeFilesStore ? [S.presets, S.presetFiles] : [S.presets];
        return runTransaction(db, stores, 'readonly', tx => readAssembledPresetRecord(tx, key, includeFilesStore));
    });
}

function projectBindings(presets, bindings, valuesOf, capability, targetKey, allowBuiltin = false) {
    const validTargets = new Map(presets.map(p => [
        text(p.id),
        new Set((Array.isArray(valuesOf(p)) ? valuesOf(p) : []).filter(capability).map(v => text(v.id)).filter(Boolean)),
    ]));
    return new Map(bindings.map((b) => {
        if (allowBuiltin && b?.kind === 'builtin') return { sheetKey: text(b.sheetKey), kind: 'builtin', sceneId: text(b.sceneId) };
        const targetId = text(b?.[targetKey]);
        return { sheetKey: text(b?.sheetKey), presetId: text(b?.presetId), [targetKey]: targetId, ...(targetKey === 'displayId' ? { itemId: targetId } : {}) };
    }).filter(b => b.sheetKey && (b.kind === 'builtin'
        ? !!getTheaterSceneDefinition(b.sceneId)
        : b.presetId && b[targetKey] && validTargets.get(b.presetId)?.has(b[targetKey])))
        .map(b => [b.sheetKey, b]));
}

function projectPopupBindings(presets, bindings) {
    const displaysByPresetId = new Map(presets
        .map(p => [text(p.id), Object.freeze((p.displays || []).filter(hasPopupCapability))])
        .filter(([id, displays]) => id && displays.length > 0));
    return new Map(bindings.map(b => ({ sheetKey: text(b?.sheetKey), presetId: text(b?.presetId) }))
        .filter(b => b.sheetKey && displaysByPresetId.has(b.presetId))
        .map(b => [b.sheetKey, Object.freeze({ ...b, displays: displaysByPresetId.get(b.presetId) })]));
}

const loadBindings = (storeName, valuesOf, capability, targetKey, allowBuiltin = false) => withTx([S.presets, storeName], 'readonly', tx => (
    Promise.all([readTrustedPresetMetadata(tx), requestResult(tx.objectStore(storeName).getAll())])
        .then(([presets, bindings]) => projectBindings(presets, bindings, valuesOf, capability, targetKey, allowBuiltin))
));

export const loadActiveBindings = () => loadBindings(S.activeByTable, p => p.items, hasPageCapability, 'itemId');
export const loadPageBindings = loadActiveBindings;
export const loadBottomBindings = () => loadBindings(S.bottomByTable, p => p.items, hasPageCapability, 'itemId', true);
export const loadPopupBindings = () => withTx([S.presets, S.popupByTable], 'readonly', tx => (
    Promise.all([readTrustedPresetMetadata(tx), requestResult(tx.objectStore(S.popupByTable).getAll())])
        .then(([presets, bindings]) => projectPopupBindings(presets, bindings))
));

export function loadContentPresetIndex() {
    syncDefaultDbFactory();
    const epoch = cacheEpoch;
    return withTx([S.presets, S.activeByTable, S.popupByTable, S.bottomByTable], 'readonly', tx => (
        Promise.all([
            readTrustedPresetMetadata(tx),
            requestResult(tx.objectStore(S.activeByTable).getAll()),
            requestResult(tx.objectStore(S.popupByTable).getAll()),
            requestResult(tx.objectStore(S.bottomByTable).getAll()),
        ])
    )).then(([presets, pages, popups, bottoms]) => {
        if (epoch === cacheEpoch) populateCatalogCache(presets);
        return {
            metadata: presets.map(presetMetadata),
            pageByTable: projectBindings(presets, pages, p => p.items, hasPageCapability, 'itemId'),
            popupByTable: projectPopupBindings(presets, popups),
            bottomByTable: projectBindings(presets, bottoms, p => p.items, hasPageCapability, 'itemId', true),
        };
    });
}

function putTargetBinding(store, preset, record, valuesOf, capability, targetKey, label) {
    const target = (Array.isArray(valuesOf(preset)) ? valuesOf(preset) : []).find(v => v.id === record[targetKey]);
    if (!capability(target)) throw new Error(t`绑定引用的预设项不提供${label}能力`);
    store.put(record);
    return record;
}

function setBinding(sheetKey, presetId, targetId, storeName, valuesOf, capability, targetKey, label) {
    const record = toBinding(sheetKey, presetId, targetId, targetKey);
    return withTx([S.presets, storeName], 'readwrite', async (tx) => {
        const preset = await requestResult(tx.objectStore(S.presets).get(record.presetId));
        if (!isTrustedStoredMetadata(preset)) throw new Error(t("绑定引用的预设不符合玉子美化 Runtime API 合同"));
        return putTargetBinding(tx.objectStore(storeName), preset, record, valuesOf, capability, targetKey, label);
    });
}

function clearBinding(sheetKey, storeName) {
    const key = text(sheetKey);
    return key ? withTx([storeName], 'readwrite', tx => { tx.objectStore(storeName).delete(key); return true; }) : Promise.resolve(false);
}

const clearAllBindings = storeName => withTx([storeName], 'readwrite', tx => { tx.objectStore(storeName).clear(); return true; });

export const setPageActiveBinding = (sheetKey, presetId, itemId) => setBinding(sheetKey, presetId, itemId, S.activeByTable, p => p.items, hasPageCapability, 'itemId', '表格美化页面');
export const clearPageActiveBinding = sheetKey => clearBinding(sheetKey, S.activeByTable);
export const clearAllPageActiveBindings = () => clearAllBindings(S.activeByTable);
export const clearPopupActiveBinding = sheetKey => clearBinding(sheetKey, S.popupByTable);
export const clearAllPopupActiveBindings = () => clearAllBindings(S.popupByTable);
export const clearBottomActiveBinding = sheetKey => clearBinding(sheetKey, S.bottomByTable);
export const clearAllBottomActiveBindings = () => clearAllBindings(S.bottomByTable);
export const setActiveBinding = setPageActiveBinding;
export const clearActiveBinding = clearPageActiveBinding;
export const clearAllActiveBindings = clearAllPageActiveBindings;

export function setBottomActiveBinding(sheetKey, binding) {
    if (binding?.kind !== 'builtin') return setBinding(sheetKey, binding?.presetId, binding?.itemId, S.bottomByTable, p => p.items, hasPageCapability, 'itemId', '表格美化页面');
    const record = { sheetKey: text(sheetKey), kind: 'builtin', sceneId: text(binding.sceneId) };
    if (!record.sheetKey || !getTheaterSceneDefinition(record.sceneId)) return Promise.reject(new Error(t("内置美化绑定无效")));
    return withTx([S.bottomByTable], 'readwrite', tx => { tx.objectStore(S.bottomByTable).put(record); return record; });
}

export function setPopupActiveBindings(bindings) {
    const records = [];
    const seen = new Set();
    for (const b of Array.isArray(bindings) ? bindings : []) {
        const record = toPopupSourceBinding(b?.sheetKey, b?.presetId);
        if (seen.has(record.sheetKey)) throw new Error(t("同一原子弹窗应用不能重复绑定同一表"));
        seen.add(record.sheetKey);
        records.push(record);
    }
    if (!records.length) throw new Error(t("弹窗美化原子应用缺少绑定目标"));
    return withTx([S.presets, S.popupByTable], 'readwrite', async (tx) => {
        const presetStore = tx.objectStore(S.presets);
        for (const presetId of new Set(records.map(r => r.presetId))) {
            const preset = await requestResult(presetStore.get(presetId));
            if (!isTrustedStoredMetadata(preset)) throw new Error(t("绑定引用的预设不符合玉子美化 Runtime API 合同"));
            if (!(preset.displays || []).some(hasPopupCapability)) throw new Error(t("绑定引用的预设不提供弹窗美化能力"));
        }
        const bindingStore = tx.objectStore(S.popupByTable);
        records.forEach(record => bindingStore.put(record));
        return Object.freeze(records.map(r => Object.freeze({ ...r })));
    });
}

export const setPopupActiveBinding = (sheetKey, presetId) => setPopupActiveBindings([{ sheetKey, presetId }]).then(r => r[0]);

export async function setPresetActiveBindings(presetId, plan) {
    const id = text(presetId);
    const records = {
        pages: plan.pages.map(b => toBinding(b.sheetKey, id, b.itemId, 'itemId')),
        popups: plan.popups.map(b => toPopupSourceBinding(b.sheetKey, id)),
        bottoms: plan.bottoms.map(b => toBinding(b.sheetKey, id, b.itemId, 'itemId')),
        qq: plan.qqKinds.map((kind) => {
            if (!['theme', 'popup'].includes(kind)) throw new Error(t("QQ 应用类型无效"));
            return toPopupSourceBinding(`qq:${kind}`, id);
        }),
    };
    if (!Object.values(records).some(list => list.length)) throw new Error(t("该预设当前没有可应用的美化"));
    return withTx([S.presets, S.activeByTable, S.popupByTable, S.bottomByTable, S.appBindings], 'readwrite', async (tx) => {
        const preset = await requestResult(tx.objectStore(S.presets).get(id));
        if (!isTrustedStoredMetadata(preset)) throw new Error(t("绑定引用的预设不符合玉子美化 Runtime API 合同"));
        if (records.popups.length && !(preset.displays || []).some(hasPopupCapability)) throw new Error(t("绑定引用的预设不提供弹窗美化能力"));
        if (plan.qqKinds.some(kind => !preset.qq?.[kind])) throw new Error(t("预设不提供对应 QQ 美化能力"));
        records.pages.forEach(r => putTargetBinding(tx.objectStore(S.activeByTable), preset, r, v => v.items, hasPageCapability, 'itemId', '表格美化页面'));
        records.bottoms.forEach(r => putTargetBinding(tx.objectStore(S.bottomByTable), preset, r, v => v.items, hasPageCapability, 'itemId', '底部美化'));
        records.popups.forEach(r => tx.objectStore(S.popupByTable).put(r));
        records.qq.forEach(r => tx.objectStore(S.appBindings).put(r));
        return Object.freeze(Object.fromEntries(Object.entries(records).map(([k, list]) => [k, Object.freeze(list.map(r => Object.freeze(r)))])));
    });
}

async function removePresetBindings(tx, presetId, storeName) {
    const store = tx.objectStore(storeName);
    const records = await requestResult(store.index(CONTENT_PRESET_BINDING_INDEX).getAll(text(presetId)));
    const affectedSheetKeys = records.map(r => text(r?.sheetKey)).filter(Boolean);
    affectedSheetKeys.forEach(sheetKey => store.delete(sheetKey));
    return affectedSheetKeys;
}

function removeAllPresetBindings(tx, presetId) {
    return Promise.all([
        removePresetBindings(tx, presetId, CONTENT_PRESET_STORES.activeByTable),
        removePresetBindings(tx, presetId, CONTENT_PRESET_STORES.popupByTable),
        removePresetBindings(tx, presetId, CONTENT_PRESET_STORES.appBindings),
        removePresetBindings(tx, presetId, CONTENT_PRESET_STORES.bottomByTable),
    ]).then(groups => [...new Set(groups.flat())]);
}

export async function replacePresetRecord(record) {
    if (!isTrustedContentPresetRecord(record)) throw new Error(t("预设记录不符合玉子美化 Runtime API 合同"));
    const db = await openContentPresetRepository();
    const result = await runTransaction(
        db,
        [
            CONTENT_PRESET_STORES.presets,
            CONTENT_PRESET_STORES.presetFiles,
            CONTENT_PRESET_STORES.activeByTable,
            CONTENT_PRESET_STORES.popupByTable,
            CONTENT_PRESET_STORES.appBindings,
            CONTENT_PRESET_STORES.bottomByTable,
        ],
        'readwrite',
        async (tx) => {
            tx.objectStore(CONTENT_PRESET_STORES.presets).put(stripFiles(record));
            tx.objectStore(CONTENT_PRESET_STORES.presetFiles).put({ id: record.id, files: record.files });
            return { record, affectedSheetKeys: await removeAllPresetBindings(tx, record.id) };
        },
    );
    cacheEpoch += 1;
    cacheTrustedRecord(record);
    if (catalogCache !== null) catalogCache.set(text(record.id), toCatalogSummary(record));
    invalidateContentPresetModuleCache(text(record.id));
    return result;
}

export async function updatePresetFiles(presetId, patch = {}) {
    const id = text(presetId);
    if (!id) throw new Error(t("预设 ID 不能为空"));
    const removePaths = [...new Set((Array.isArray(patch.removePaths) ? patch.removePaths : []).map(normalizePackagePath))];
    const file = patch.file == null ? null : { ...patch.file, path: normalizePackagePath(patch.file.path) };
    const record = await withTx([S.presets, S.presetFiles], 'readwrite', async (tx) => {
        const presetsStore = tx.objectStore(S.presets);
        const filesStore = tx.objectStore(S.presetFiles);
        const [meta, fileRow] = await Promise.all([
            requestResult(presetsStore.get(id)),
            requestResult(filesStore.get(id)),
        ]);
        const current = assembleRecord(meta, fileRow);
        if (!isTrustedContentPresetRecord(current)) throw new Error(t`预设不存在或记录无效：${id}`);
        const files = { ...current.files };
        removePaths.forEach(p => delete files[p]);
        if (file) files[file.path] = file;
        const nextRecord = { ...current, files };
        if (!isTrustedContentPresetRecord(nextRecord)) throw new Error(t("更新后的预设记录不符合玉子美化 Runtime API 合同"));
        filesStore.put({ id: nextRecord.id, files: nextRecord.files });
        if (hasOwn(meta, 'files')) presetsStore.put(stripFiles(nextRecord));
        return nextRecord;
    });
    cacheEpoch += 1;
    cacheTrustedRecord(record);
    const touchedPaths = new Set([...removePaths, ...(file ? [file.path] : [])]);
    const entryMounts = [...(record.items || []), ...(record.displays || [])].map(e => e?.entry?.mount);
    if (entryMounts.some(mountPath => touchedPaths.has(mountPath))) invalidateContentPresetModuleCache(id);
    return record;
}

export async function deletePresetRecord(presetId) {
    const id = text(presetId);
    if (!id) throw new Error(t("预设 ID 不能为空"));
    const db = await openContentPresetRepository();
    const result = await runTransaction(
        db,
        [
            CONTENT_PRESET_STORES.presets,
            CONTENT_PRESET_STORES.presetFiles,
            CONTENT_PRESET_STORES.activeByTable,
            CONTENT_PRESET_STORES.popupByTable,
            CONTENT_PRESET_STORES.appBindings,
            CONTENT_PRESET_STORES.bottomByTable,
        ],
        'readwrite',
        async (tx) => {
            tx.objectStore(CONTENT_PRESET_STORES.presets).delete(id);
            tx.objectStore(CONTENT_PRESET_STORES.presetFiles).delete(id);
            return { presetId: id, affectedSheetKeys: await removeAllPresetBindings(tx, id) };
        },
    );
    cacheEpoch += 1;
    recordCache.delete(id);
    catalogCache?.delete(id);
    invalidateContentPresetModuleCache(id);
    return result;
}

export async function loadQQBindings() {
    const records = await withTx([S.appBindings], 'readonly', tx => requestResult(tx.objectStore(S.appBindings).getAll()));
    return Object.fromEntries(['theme', 'popup'].map(kind => [kind, records.find(r => r.sheetKey === `qq:${kind}`)?.presetId || '']));
}

export async function setQQBinding(kind, presetId = '') {
    if (!['theme', 'popup'].includes(kind)) throw new Error('QQ 应用类型无效');
    const id = text(presetId);
    const sheetKey = `qq:${kind}`;
    return withTx([S.presets, S.appBindings], 'readwrite', async (tx) => {
        const store = tx.objectStore(S.appBindings);
        if (!id) { store.delete(sheetKey); return; }
        const preset = await requestResult(tx.objectStore(S.presets).get(id));
        if (!isTrustedStoredMetadata(preset) || !preset.qq?.[kind]) throw new Error('预设不提供对应 QQ 美化能力');
        store.put({ sheetKey, presetId: id });
    });
}

export async function getActiveQQPreset(kind) {
    const bindings = await loadQQBindings();
    return bindings[kind] ? getPresetRecord(bindings[kind]) : null;
}
