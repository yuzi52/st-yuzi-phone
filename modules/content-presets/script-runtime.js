import { t } from '../i18n/index.js';

const MAX_CACHED_MODULES = 8;
const moduleCache = new Map();
const defaultImportModule = url => import(url);
const noopDispose = () => {};

const abortError = () => new DOMException(t('玉子美化模块加载已取消'), 'AbortError');

function awaitDeadline(promise, { signal, timeoutMs = 10000, onLateResolve } = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        let settled = false;
        let timer = null;
        const finish = (cb, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener?.('abort', onAbort);
            cb(value);
        };
        const onAbort = () => finish(reject, abortError());
        signal?.addEventListener?.('abort', onAbort, { once: true });
        timer = setTimeout(() => finish(reject, new Error(t('玉子美化模块接入超时'))), timeoutMs);
        Promise.resolve(promise).then((value) => {
            if (settled) { try { onLateResolve?.(value); } catch {} return; }
            finish(resolve, value);
        }, error => finish(reject, error));
    });
}

function validateModuleNamespace(ns, options) {
    if (options.requireMount !== false && typeof ns?.mount !== 'function') {
        throw new Error(t('玉子美化模块缺少 mount(context) 导出'));
    }
    if (ns?.mount !== undefined && typeof ns.mount !== 'function') {
        throw new Error('mount 必须是函数');
    }
    if (options.requireMount === false && ns?.parse !== undefined && typeof ns.parse !== 'function') {
        throw new Error('parse 必须是函数');
    }
}

function setCachedModule(cacheKey, entry) {
    moduleCache.delete(cacheKey);
    while (moduleCache.size >= MAX_CACHED_MODULES) {
        const oldestKey = moduleCache.keys().next().value;
        if (oldestKey === undefined) break;
        moduleCache.delete(oldestKey);
    }
    moduleCache.set(cacheKey, entry);
}

function getOrCreateCachedModuleEntry(cacheKey, { source, mimeType, importModule }) {
    const existing = moduleCache.get(cacheKey);
    if (
        existing
        && existing.source === source
        && existing.mimeType === mimeType
        && existing.importModule === importModule
    ) {
        moduleCache.delete(cacheKey);
        moduleCache.set(cacheKey, existing);
        return existing;
    }

    const entry = { source, mimeType, importModule, promise: null };
    setCachedModule(cacheKey, entry);
    const evictIfCurrent = () => {
        if (moduleCache.get(cacheKey) === entry) moduleCache.delete(cacheKey);
    };
    entry.promise = (async () => {
        let url = '';
        try {
            url = URL.createObjectURL(new Blob([source], { type: mimeType }));
            return await importModule(url);
        } catch (error) {
            evictIfCurrent();
            throw error;
        } finally {
            if (url) URL.revokeObjectURL(url);
        }
    })();
    entry.promise.catch(evictIfCurrent);
    return entry;
}

export function invalidateContentPresetModuleCache(presetId) {
    const normalizedId = String(presetId ?? '').trim();
    if (!normalizedId) return;
    const prefix = `${normalizedId}\0`;
    for (const key of Array.from(moduleCache.keys())) {
        if (key === normalizedId || key.startsWith(prefix)) moduleCache.delete(key);
    }
}

export function clearContentPresetModuleCache() {
    moduleCache.clear();
}

export async function importContentPresetModule(options = {}) {
    if (options.signal?.aborted) throw abortError();

    const source = String(options.source || '');
    const mimeType = options.mimeType || 'text/javascript';
    const importModule = options.importModule || defaultImportModule;
    const cacheKey = typeof options.cacheKey === 'string' ? options.cacheKey.trim() : '';
    const hasCustomBlobRuntime = Boolean(options.BlobCtor || options.createObjectURL || options.revokeObjectURL);

    if (cacheKey && !hasCustomBlobRuntime) {
        const entry = getOrCreateCachedModuleEntry(cacheKey, { source, mimeType, importModule });
        const ns = await awaitDeadline(entry.promise, options);
        try {
            validateModuleNamespace(ns, options);
        } catch (error) {
            const keepForParseOnly = options.requireMount !== false && ns?.mount === undefined && typeof ns?.parse === 'function';
            if (!keepForParseOnly && moduleCache.get(cacheKey) === entry) {
                moduleCache.delete(cacheKey);
            }
            throw error;
        }
        return Object.freeze({ mount: ns?.mount, parse: ns?.parse, disposeModuleUrl: noopDispose });
    }

    const createObjectURL = options.createObjectURL || URL.createObjectURL;
    const revokeObjectURL = options.revokeObjectURL || URL.revokeObjectURL;
    const BlobCtor = options.BlobCtor || Blob;
    let url = '';
    try {
        url = createObjectURL(new BlobCtor([source], { type: mimeType }));
        const ns = await awaitDeadline(importModule(url), options);
        validateModuleNamespace(ns, options);
        let released = false;
        return Object.freeze({ mount: ns?.mount, parse: ns?.parse, disposeModuleUrl() { if (!released) { released = true; revokeObjectURL(url); } } });
    } catch (error) {
        if (url) revokeObjectURL(url);
        throw error;
    }
}

export async function invokeContentPresetMount(options = {}) {
    const outcome = await awaitDeadline(Promise.resolve().then(() => options.mount?.(options.context)), {
        ...options,
        onLateResolve: value => { if (typeof value === 'function') options.onLateDisposer?.(value); },
    });
    return typeof outcome === 'function' ? outcome : null;
}
