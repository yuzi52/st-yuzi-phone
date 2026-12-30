import { t } from '../i18n/index.js';

const abortError = () => new DOMException(t("玉子美化模块加载已取消"), 'AbortError');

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
        timer = setTimeout(() => finish(reject, new Error(t("玉子美化模块接入超时"))), timeoutMs);
        Promise.resolve(promise).then((value) => {
            if (settled) { try { onLateResolve?.(value); } catch {} return; }
            finish(resolve, value);
        }, error => finish(reject, error));
    });
}

export async function importContentPresetModule(options = {}) {
    const createObjectURL = options.createObjectURL || URL.createObjectURL;
    const revokeObjectURL = options.revokeObjectURL || URL.revokeObjectURL;
    const BlobCtor = options.BlobCtor || Blob;
    const importModule = options.importModule || (url => import(url));
    if (options.signal?.aborted) throw abortError();
    let url = '';
    try {
        url = createObjectURL(new BlobCtor([String(options.source || '')], { type: options.mimeType || 'text/javascript' }));
        const ns = await awaitDeadline(importModule(url), options);
        if (options.requireMount !== false && typeof ns?.mount !== 'function') throw new Error(t("玉子美化模块缺少 mount(context) 导出"));
        if (ns.mount !== undefined && typeof ns.mount !== 'function') throw new Error('mount 必须是函数');
        if (options.requireMount === false && ns.parse !== undefined && typeof ns.parse !== 'function') throw new Error('parse 必须是函数');
        let released = false;
        return Object.freeze({ mount: ns.mount, parse: ns.parse, disposeModuleUrl() { if (!released) { released = true; revokeObjectURL(url); } } });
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
