import { t } from '../i18n/index.js';
import { isRecord } from '../utils/value-coercion.js';

export function extractSheets(template) {
    if (!isRecord(template)) return [];
    return Object.keys(template)
        .filter(key => key.startsWith('sheet_'))
        .map(key => ({
            key,
            name: template[key]?.name || key,
            cols: Array.isArray(template[key]?.content?.[0]) ? template[key].content[0].length : 0,
        }))
        .sort((a, b) => (template[a.key]?.orderNo ?? Infinity) - (template[b.key]?.orderNo ?? Infinity));
}

export function pickJsonFile(callback, onError, runtime = null) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.style.display = 'none';
    document.body.appendChild(input);

    const addListener = runtime?.addEventListener
        ? (...args) => runtime.addEventListener(...args)
        : (target, type, handler, options) => {
            target.addEventListener(type, handler, options);
            return () => target.removeEventListener(type, handler, options);
        };
    const setManagedTimeout = runtime?.setTimeout
        ? (...args) => runtime.setTimeout(...args)
        : (...args) => window.setTimeout(...args);

    const cleanupInput = () => {
        if (input.parentNode) input.remove();
    };
    runtime?.registerCleanup?.(cleanupInput);

    addListener(window, 'focus', () => {
        setManagedTimeout(() => {
            if (!input.files?.length) cleanupInput();
        }, 300);
    }, { once: true });

    addListener(input, 'change', () => {
        const file = input.files?.[0];
        if (!file) {
            cleanupInput();
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            try {
                callback(JSON.parse(typeof reader.result === 'string' ? reader.result : ''), file.name);
            } catch (error) {
                onError?.(t`模板文件解析失败：${file.name}`, error);
            } finally {
                cleanupInput();
            }
        };
        reader.onerror = () => {
            onError?.(t`模板文件读取失败：${file.name}`, reader.error || null);
            cleanupInput();
        };
        reader.readAsText(file);
    }, { once: true });

    input.click();
}
