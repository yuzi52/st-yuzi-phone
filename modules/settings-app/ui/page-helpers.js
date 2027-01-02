import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { asArray, asNumber, asObject, asText, isRecord } from '../../utils/value-coercion.js';
import { showConfirmDialog } from './confirm-dialog.js';
import { showSettingsSheet } from './settings-layer.js';

export const PHONE_CONTAINER_ID = 'yuzi-phone-standalone';

export { asArray, asNumber, asObject, asText };
export const isPlainObject = isRecord;
export const asRawText = value => String(value ?? '');
export const hasOwn = (value, key) => !!value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key);

export function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); }
    catch { return value; }
}

export function clampInt(value, fallback, min = 0, max = 99999) {
    const n = asNumber(value, Number.NaN);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : fallback;
}

export function clampInputInt(input, fallback, min = 0, max = 99999) {
    const value = clampInt(input?.value, fallback, min, max);
    if (input) input.value = String(value);
    return value;
}

export const filenamePart = (value, fallback = 'preset') => asText(value).replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').slice(0, 80) || fallback;

export const getErrorMessage = (result, fallback = '') => (
    asText(result?.error?.message)
    || asText(typeof result?.error === 'string' ? result.error : '')
    || asText(result?.message)
    || fallback
);

export function formatBytes(bytes, spaced = false) {
    const size = Math.max(0, Number(bytes) || 0);
    const sep = spaced ? ' ' : '';
    if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)}${sep}MB`;
    if (size >= 1024) return `${Math.round(size / 1024)}${sep}KB`;
    return `${Math.round(size)}${sep}B`;
}

export function createUniqueId(prefix, usedIds = null) {
    const safePrefix = asText(prefix) || 'item';
    let candidate = '';
    try { candidate = `${safePrefix}_${globalThis.crypto?.randomUUID?.() || ''}`.replace(/_$/u, ''); }
    catch { candidate = ''; }
    if (!candidate) candidate = `${safePrefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    if (!usedIds) return candidate;
    let index = 1;
    const original = candidate;
    while (usedIds.has(candidate)) { candidate = `${original}_${index++}`; }
    return candidate;
}

export function createCleanupBag({ runtime = null, logger = null, label = 'cleanup' } = {}) {
    const tasks = [];
    const add = (cleanup) => {
        if (typeof cleanup === 'function') tasks.push(cleanup);
        return cleanup;
    };
    const bind = (target, type, listener, options) => {
        if (!target || typeof listener !== 'function') return () => {};
        const viaRuntime = runtime?.addEventListener?.(target, type, listener, options);
        if (typeof viaRuntime === 'function') { tasks.push(viaRuntime); return viaRuntime; }
        if (typeof target.addEventListener !== 'function') return () => {};
        target.addEventListener(type, listener, options);
        const off = () => target.removeEventListener(type, listener, options);
        tasks.push(off);
        return off;
    };
    const dispose = () => {
        tasks.splice(0).reverse().forEach((task) => {
            try { task(); }
            catch (error) { logger?.warn?.(`${label} 执行失败`, error); }
        });
    };
    return { add, bind, dispose };
}

export function createPageBinder(pageRuntime) {
    const runtime = pageRuntime && typeof pageRuntime === 'object' ? pageRuntime : null;
    const bind = (target, type, listener, options) => (
        runtime?.addEventListener ? runtime.addEventListener(target, type, listener, options) : () => {}
    );
    return { runtime, bind };
}

export function bindHiddenFilePicker(container, bind, buttonSelector, inputSelector, onFile) {
    const btn = container?.querySelector?.(buttonSelector);
    const input = container?.querySelector?.(inputSelector);
    if (!btn || !input) return;
    bind(btn, 'click', () => { input.value = ''; input.click(); });
    bind(input, 'change', () => {
        const file = input.files?.[0] || null;
        input.value = '';
        if (file) onFile(file);
    });
}

export function confirmDialogAsync(container, title, message, confirmText = t('确认'), cancelText = t('取消'), runtime = null, options = {}) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (value) => { if (!settled) { settled = true; resolve(value); } };
        showConfirmDialog(container, title, message, () => done(true), confirmText, cancelText, runtime, {
            ...options,
            onCancel: () => done(false),
        });
    });
}

export function openNumericInputSheet({
    title, value, min, max, step = 1, inputMode = '', errorText = '',
    validate = null, doneText = t('完成'), runtime = null, onConfirm,
} = {}) {
    const errorId = errorText ? 'phone-settings-numeric-sheet-error' : '';
    const sheet = showSettingsSheet({
        title, doneText, runtime, className: 'phone-settings-page',
        bodyHtml: `<section class="phone-ios-group"><label class="phone-ios-row is-block">
            <span class="phone-ios-field-label">${escapeHtml(title)}</span>
            <input class="phone-ios-field" type="number" min="${escapeHtmlAttr(min)}" max="${escapeHtmlAttr(max)}" step="${escapeHtmlAttr(step)}"${inputMode ? ` inputmode="${escapeHtmlAttr(inputMode)}"` : ''}${errorId ? ` aria-describedby="${errorId}"` : ''} value="${escapeHtmlAttr(value)}" data-settings-numeric-input required>
        </label></section>${errorText ? `<p class="phone-ios-group-footer phone-api-preset-error" id="${errorId}" role="alert" hidden>${escapeHtml(errorText)}</p>` : ''}`,
    });
    if (!sheet) return null;
    const input = sheet.overlay.querySelector('[data-settings-numeric-input]');
    sheet.bind(sheet.overlay.querySelector('.phone-ios-sheet-done'), 'click', (event) => {
        const raw = String(input?.value ?? '').trim();
        const parsed = Number(raw);
        const ok = validate ? validate(raw, parsed, input) : (Number.isFinite(parsed) && parsed >= Number(min) && parsed <= Number(max));
        if (!ok) {
            event.stopImmediatePropagation();
            if (errorId) {
                input?.setAttribute('aria-invalid', 'true');
                const err = sheet.overlay.querySelector(`#${errorId}`);
                if (err) err.hidden = false;
            }
            input?.focus();
            return;
        }
        onConfirm?.(parsed, raw);
    }, true);
    requestAnimationFrame(() => { if (input?.isConnected) input.focus(); });
    return sheet;
}

export function resolvePhoneContainer(root = null, containerId = PHONE_CONTAINER_ID) {
    if (typeof document === 'undefined') return null;
    if (root && typeof root.querySelector === 'function') {
        return root.id === containerId ? root : root.querySelector(`#${containerId}`);
    }
    return document.getElementById(containerId);
}

export function createSimplePageFactory(renderFn) {
    return ctx => ({ mount() { renderFn(ctx); }, update() { renderFn(ctx); }, dispose() {} });
}

export function createObjectUrlPool() {
    const keyed = new Map(), list = [];
    const revoke = (key) => { if (keyed.has(key)) { URL.revokeObjectURL(keyed.get(key)); keyed.delete(key); } };
    return {
        create(blob, key = null) {
            if (key !== null) revoke(key);
            const url = URL.createObjectURL(blob);
            if (key !== null) keyed.set(key, url); else list.push(url);
            return url;
        },
        revoke,
        dispose() {
            list.splice(0).forEach(url => URL.revokeObjectURL(url));
            keyed.forEach(url => URL.revokeObjectURL(url));
            keyed.clear();
        },
    };
}

export function createBusyRunner({ isActive = () => true, onError = null } = {}) {
    let busy = false;
    const run = async (task, opts = {}) => {
        const cfg = typeof opts === 'function' ? { onFinally: opts } : opts;
        if (busy || !(cfg.guard || isActive)()) return undefined;
        busy = true;
        try {
            cfg.onStart?.();
            return await task();
        } catch (error) {
            if (cfg.rethrow) throw error;
            (cfg.onError || onError)?.(error);
            return undefined;
        } finally {
            busy = false;
            cfg.onFinally?.();
        }
    };
    return { get busy() { return busy; }, run };
}
