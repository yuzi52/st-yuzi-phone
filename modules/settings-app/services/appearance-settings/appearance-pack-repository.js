import { t } from '../../../i18n/index.js';
import { estimateBase64Bytes } from '../media-upload.js';
import { validateAppearanceResourcePack } from './resource-pack-service.js';
import { asArray, asText, createUniqueId } from '../../ui/page-helpers.js';

export const DB_NAME = 'yuzi-phone-appearance-packs';
export const DB_VERSION = 1;
export const STORE_PACKS = 'appearancePacks';
export const MAX_PACK_COUNT = 20;
export const MAX_SINGLE_PACK_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_PACK_BYTES = 100 * 1024 * 1024;

let dbPromise = null;
let saveQueue = Promise.resolve();

const createResult = (success, message, extra = {}) => ({ success, message, ...extra });

function classifyIdbError(error) {
    const name = String(error?.name || '').toLowerCase();
    const message = String(error?.message || error || '');
    if (name.includes('quota') || /quota/i.test(message)) return 'quota';
    if (['security', 'notallowed', 'blocked', 'notfound', 'invalidstate'].some(k => name.includes(k))) return 'access';
    return 'unknown';
}

function openDb() {
    if (dbPromise) return dbPromise;
    let nextPromise;
    nextPromise = new Promise((resolve, reject) => {
        let request;
        try { request = indexedDB.open(DB_NAME, DB_VERSION); }
        catch (error) { reject(error); return; }
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new DOMException(t("外观包仓库数据库升级被阻塞"), 'BlockedError'));
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_PACKS)) {
                db.createObjectStore(STORE_PACKS, { keyPath: 'id' });
            }
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); if (dbPromise === nextPromise) dbPromise = null; };
            resolve(db);
        };
    });
    nextPromise.catch(() => { if (dbPromise === nextPromise) dbPromise = null; });
    dbPromise = nextPromise;
    return dbPromise;
}

function withPackStore(mode, handler) {
    return openDb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_PACKS, mode);
        let result, settled = false;
        const rejectOnce = (error) => { if (!settled) { settled = true; reject(error || tx.error || new Error(t("外观包仓库事务失败"))); } };
        try {
            const op = handler(tx.objectStore(STORE_PACKS));
            if (op && typeof op === 'object' && 'onsuccess' in op && 'onerror' in op && 'result' in op) {
                op.addEventListener('success', () => { result = op.result; }, { once: true });
                op.addEventListener('error', () => rejectOnce(op.error || tx.error), { once: true });
            } else result = op;
        } catch (error) { rejectOnce(error); return; }
        tx.oncomplete = () => { if (!settled) { settled = true; resolve(result); } };
        tx.onerror = () => rejectOnce(tx.error);
        tx.onabort = () => rejectOnce(tx.error);
    }));
}

function enqueueRepositoryWrite(operation) {
    const next = saveQueue.then(operation, operation);
    saveQueue = next.catch(() => {});
    return next;
}

const readAllPacks = () => withPackStore('readonly', store => store.getAll());
const estimatePackBytes = pack => [...asArray(pack?.wallpapers), ...asArray(pack?.icons), ...asArray(pack?.iconPool)]
    .reduce((sum, r) => sum + ((Number.isFinite(Number(r?.bytes)) && Number(r.bytes) > 0) ? Math.round(Number(r.bytes)) : estimateBase64Bytes(r?.dataUrl || '')), 0);

function createEntryMeta(entry) {
    return {
        id: entry.id, name: entry.name, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
        sourceFileName: entry.sourceFileName, format: entry.format, schemaVersion: entry.schemaVersion,
        wallpaperCount: entry.wallpaperCount, iconCount: entry.iconCount, totalBytes: entry.totalBytes,
        previewWallpaperDataUrl: entry.previewWallpaperDataUrl || '',
    };
}

function createEntryFromPack(pack, options = {}, existing = null) {
    const now = Date.now();
    const fallbackName = options.name || existing?.name || t("未命名美化包");
    return {
        id: asText(options.id || existing?.id, 160) || createUniqueId('appearance_pack').slice(0, 160),
        name: asText(pack?.packMeta?.name || pack?.name || fallbackName, 120) || fallbackName,
        createdAt: Number.isFinite(Number(existing?.createdAt)) ? Number(existing.createdAt) : now,
        updatedAt: now,
        sourceFileName: asText(options.sourceFileName || existing?.sourceFileName || '', 180),
        format: asText(pack.format, 80),
        schemaVersion: Number(pack.schemaVersion || 0),
        wallpaperCount: asArray(pack.wallpapers).length,
        iconCount: asArray(pack.icons).length + asArray(pack.iconPool).length,
        totalBytes: estimatePackBytes(pack),
        previewWallpaperDataUrl: '',
        pack,
    };
}

const createStatsFromEntries = (entries) => ({
    count: asArray(entries).length,
    totalBytes: asArray(entries).reduce((sum, e) => sum + Math.max(0, Number(e?.totalBytes) || 0), 0),
    maxPackCount: MAX_PACK_COUNT,
    maxSinglePackBytes: MAX_SINGLE_PACK_BYTES,
    maxTotalPackBytes: MAX_TOTAL_PACK_BYTES,
});

const createRepositoryErrorResult = (message, error, extra = {}) => createResult(false, message, {
    errorType: classifyIdbError(error),
    errorMessage: error?.message || String(error || ''),
    ...extra,
});

export async function listAppearancePacks() {
    try {
        const entries = await readAllPacks();
        const packs = entries
            .map(createEntryMeta)
            .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
        return createResult(true, t("外观包仓库列表已读取"), {
            packs,
            stats: createStatsFromEntries(entries),
        });
    } catch (error) {
        return createRepositoryErrorResult(t("读取外观包仓库失败"), error, { packs: [], stats: createStatsFromEntries([]) });
    }
}

export async function getAppearancePack(id) {
    const safeId = asText(id, 160);
    if (!safeId) return createResult(false, t("读取失败：外观包 ID 为空"), { pack: null, meta: null });
    try {
        const entry = await withPackStore('readonly', store => store.get(safeId));
        if (!entry) return createResult(false, t("读取失败：外观包不存在"), { pack: null, meta: null });
        return createResult(true, t("外观包已读取"), { pack: entry.pack, meta: createEntryMeta(entry) });
    } catch (error) {
        return createRepositoryErrorResult(t("读取外观包失败"), error, { pack: null, meta: null });
    }
}

export async function saveAppearancePack(packInput, options = {}) {
    const validation = validateAppearanceResourcePack(packInput);
    if (!validation.success || !validation.pack) {
        return createResult(false, validation.message || t("保存失败：外观包无效"), {
            errors: validation.errors || [], warnings: validation.warnings || [], meta: null,
        });
    }
    return enqueueRepositoryWrite(async () => {
        try {
            const entries = await readAllPacks();
            const requestedId = asText(options.id, 160);
            const existing = requestedId ? entries.find(e => e.id === requestedId) || null : null;
            const entry = createEntryFromPack(validation.pack, options, existing);
            const replacedBytes = existing ? Math.max(0, Number(existing.totalBytes) || 0) : 0;
            const stats = createStatsFromEntries(entries);

            if (!existing && stats.count >= MAX_PACK_COUNT) {
                return createResult(false, t`保存失败：仓库最多保存 ${MAX_PACK_COUNT} 个美化包`, { errorType: 'capacity', meta: null, stats });
            }
            if (entry.totalBytes > MAX_SINGLE_PACK_BYTES) {
                return createResult(false, t`保存失败：单个美化包不能超过 ${Math.round(MAX_SINGLE_PACK_BYTES / 1024 / 1024)}MB`, { errorType: 'capacity', meta: null, stats });
            }
            if (stats.totalBytes - replacedBytes + entry.totalBytes > MAX_TOTAL_PACK_BYTES) {
                return createResult(false, t`保存失败：美化包仓库总容量不能超过 ${Math.round(MAX_TOTAL_PACK_BYTES / 1024 / 1024)}MB`, { errorType: 'capacity', meta: null, stats });
            }
            await withPackStore('readwrite', store => store.put(entry));
            const nextEntries = await readAllPacks();
            return createResult(true, t("美化包已保存到仓库，当前外观未自动应用"), {
                meta: createEntryMeta(entry),
                stats: createStatsFromEntries(nextEntries),
            });
        } catch (error) {
            return createRepositoryErrorResult(t("保存外观包失败"), error, { meta: null });
        }
    });
}

export async function deleteAppearancePack(id) {
    const safeId = asText(id, 160);
    if (!safeId) return createResult(false, t("删除失败：外观包 ID 为空"), { deletedId: '' });
    try {
        if (!await withPackStore('readonly', store => store.get(safeId))) {
            return createResult(false, t("删除失败：外观包不存在"), { deletedId: safeId });
        }
        await withPackStore('readwrite', store => store.delete(safeId));
        return createResult(true, t("美化包已从仓库删除"), { deletedId: safeId, stats: createStatsFromEntries(await readAllPacks()) });
    } catch (error) {
        return createRepositoryErrorResult(t("删除外观包失败"), error, { deletedId: safeId });
    }
}

export async function getAppearancePackRepositoryStats() {
    try {
        return createResult(true, t("外观包仓库容量统计已读取"), { stats: createStatsFromEntries(await readAllPacks()) });
    } catch (error) {
        return createRepositoryErrorResult(t("读取外观包仓库容量统计失败"), error, { stats: createStatsFromEntries([]) });
    }
}
