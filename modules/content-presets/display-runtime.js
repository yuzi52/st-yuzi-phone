import { t } from '../i18n/index.js';
import { createAssetRuntime, decodePresetFileText } from './asset-runtime.js';
import { createContentPresetAppearanceBridge } from './host-appearance.js';
import { createContentPresetRuntimeContextController } from './runtime-context.js';
import { importContentPresetModule, invokeContentPresetMount } from './script-runtime.js';

const INLINE_ACTION_MAP = [
    ['expand', 'expand'],
    ['tab', 'tabs'],
    ['appendToComposer', 'append-input'],
    ['generateImage', 'image-generate'],
    ['readImage', 'image-generate'],
    ['saveImage', 'image-generate'],
    ['deleteImage', 'image-generate'],
    ['getImageGenerationState', 'image-generate'],
    ['subscribeImageGeneration', 'image-generate'],
];

function abortError() {
    const error = typeof DOMException === 'function'
        ? new DOMException(t("玉子美化展示挂载已取消"), 'AbortError')
        : new Error(t("玉子美化展示挂载已取消"));
    error.name = 'AbortError';
    return error;
}

function createStyle(root, options) {
    if (typeof options.createStyleElement === 'function') return options.createStyleElement(root);
    const doc = root?.ownerDocument;
    if (typeof doc?.createElement !== 'function') throw new Error(t("展示根节点不支持创建 CSS 节点"));
    return doc.createElement('style');
}

function attachStyle(root, style, options) {
    if (typeof options.attachStyle === 'function') return options.attachStyle(root, style);
    if (typeof root?.prepend === 'function') return root.prepend(style);
    if (typeof root?.appendChild === 'function') return root.appendChild(style);
    throw new Error(t("展示根节点不支持挂载 CSS 节点"));
}

function createInlineActions(display, handlers) {
    if (display?.kind !== 'inline') return Object.freeze({});
    const allowed = new Set(Array.isArray(display.interactions) ? display.interactions : []);
    return Object.freeze(Object.fromEntries(
        INLINE_ACTION_MAP
            .filter(([key, decl]) => allowed.has(decl) && typeof handlers?.[key] === 'function')
            .map(([key]) => [key, (...args) => handlers[key](...args)]),
    ));
}

export function createContentPresetDisplayRuntime(options = {}) {
    const { record, display, root } = options;
    if (!record || !display || !root) throw new Error(t("展示运行时需要 record、display 与 root"));
    if (!['inline', 'popup', 'barrage'].includes(display.kind)) throw new Error(t`不支持的展示类型：${display.kind}`);
    if (!display.entry?.mount) throw new Error(t("展示缺少 ES Module mount 入口"));

    const AbortControllerCtor = options.AbortControllerCtor || globalThis.AbortController;
    if (typeof AbortControllerCtor !== 'function') throw new Error(t("当前环境不支持 AbortController"));
    const controller = new AbortControllerCtor();
    if (options.signal?.aborted) controller.abort();
    const { signal } = controller;

    const runtimeDeps = {
        createAssetRuntime: options.createAssetRuntime || createAssetRuntime,
        createContentPresetRuntimeContextController: options.createContentPresetRuntimeContextController || createContentPresetRuntimeContextController,
        importContentPresetModule: options.importContentPresetModule || importContentPresetModule,
        invokeContentPresetMount: options.invokeContentPresetMount || invokeContentPresetMount,
    };

    let disposed = false;
    let mountPromise = null;
    let assetRuntime = null;
    let moduleRuntime = null;
    let contextController = null;
    let authorDisposer = null;
    let style = null;
    let releaseAppearance = () => {};
    let removeExternalAbort = () => {};

    const setAuthorDisposer = (disposer) => {
        if (typeof disposer !== 'function') return;
        if (disposed) { try { disposer(); } catch {} return; }
        authorDisposer = disposer;
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        if (!signal.aborted) controller.abort();
        removeExternalAbort(); removeExternalAbort = () => {};
        releaseAppearance(); releaseAppearance = () => {};
        contextController?.dispose(); contextController = null;
        const disposer = authorDisposer; authorDisposer = null;
        if (typeof disposer === 'function') { try { disposer(); } catch {} }
        moduleRuntime?.disposeModuleUrl(); moduleRuntime = null;
        assetRuntime?.dispose(); assetRuntime = null;
        if (style) {
            try {
                if (typeof options.detachStyle === 'function') options.detachStyle(root, style);
                else if (typeof style.remove === 'function') style.remove();
                else root?.removeChild?.(style);
            } catch {}
            style = null;
        }
        try {
            if (typeof options.clearRoot === 'function') options.clearRoot(root);
            else if (typeof root?.replaceChildren === 'function') root.replaceChildren();
            else if (root && 'innerHTML' in root) root.innerHTML = '';
        } catch {}
    };

    if (typeof options.signal?.addEventListener === 'function') {
        options.signal.addEventListener('abort', dispose, { once: true });
        removeExternalAbort = () => options.signal.removeEventListener?.('abort', dispose);
    }

    const mount = async () => {
        mountPromise ??= (async () => {
            if (disposed || signal.aborted) throw abortError();
            try {
                assetRuntime = runtimeDeps.createAssetRuntime(record, options.assetRuntimeOptions);
                const html = display.entry.html ? decodePresetFileText(record, display.entry.html, true) : '';
                const css = display.entry.css ? decodePresetFileText(record, display.entry.css, true) : '';
                if ('innerHTML' in root) root.innerHTML = html ? assetRuntime.rewriteHtml(html, display.entry.html) : '';
                else if (html) throw new Error(t("展示根节点不支持写入 HTML"));
                if (css) {
                    style = createStyle(root, options);
                    style.textContent = assetRuntime.rewriteCss(css, display.entry.css);
                    attachStyle(root, style, options);
                }
                releaseAppearance = createContentPresetAppearanceBridge(root, display, options);
                contextController = runtimeDeps.createContentPresetRuntimeContextController({
                    root, signal, initialState: options.initialState || null,
                    actions: createInlineActions(display, options.inlineInteractions),
                    presetAssets: options.presetAssets, resolveAsset: assetRuntime.resolveAsset,
                });
                moduleRuntime = await runtimeDeps.importContentPresetModule({
                    cacheKey: record.id && display.entry?.mount ? `${record.id}\0${display.entry.mount}` : '',
                    ...options.moduleOptions,
                    source: decodePresetFileText(record, display.entry.mount, true),
                    signal,
                });
                if (disposed || signal.aborted) throw abortError();
                const disposer = await runtimeDeps.invokeContentPresetMount({
                    ...options.mountOptions, mount: moduleRuntime.mount, context: contextController.context,
                    signal, onLateDisposer: setAuthorDisposer,
                });
                setAuthorDisposer(disposer);
                if (disposed || signal.aborted) throw abortError();
                return true;
            } catch (error) {
                dispose();
                throw error;
            }
        })();
        return mountPromise;
    };

    return Object.freeze({
        mount,
        update: (nextState, reason = 'table-data') => (!disposed && !signal.aborted && contextController?.publish(nextState, reason)) || false,
        dispose,
        get signal() { return signal; },
        get isDisposed() { return disposed; },
    });
}
