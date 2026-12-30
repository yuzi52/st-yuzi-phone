import { t } from '../../../i18n/index.js';

export function clampNumber(value, min, max, fallback = min) {
    const num = Number(value);
    return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
}

export function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error(t('图片读取失败')));
        reader.readAsDataURL(file);
    });
}

export function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(t('图片解析失败')));
        img.src = dataUrl;
    });
}

export const normalizeCoverage = value => clampNumber(value, 0.45, 0.95, 0.78);

export function normalizeCropRect(rect, constraints = {}) {
    const minW = clampNumber(constraints.minW, 0.02, 0.95, 0.08);
    const minH = clampNumber(constraints.minH, 0.02, 0.95, 0.08);
    const safeRect = rect && typeof rect === 'object' ? rect : {};
    const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
    const w = clampNumber(num(safeRect.w, 1), minW, 1, Math.max(minW, Math.min(1, num(safeRect.w, 1) || minW)));
    const h = clampNumber(num(safeRect.h, 1), minH, 1, Math.max(minH, Math.min(1, num(safeRect.h, 1) || minH)));
    return {
        x: clampNumber(num(safeRect.x, 0), 0, Math.max(0, 1 - w), 0),
        y: clampNumber(num(safeRect.y, 0), 0, Math.max(0, 1 - h), 0),
        w,
        h,
    };
}

export function estimateBase64Bytes(dataUrl) {
    const text = String(dataUrl || '');
    const idx = text.indexOf(',');
    const b64 = idx >= 0 ? text.slice(idx + 1) : text;
    return b64 ? Math.floor(b64.length * 0.75) : 0;
}

export function estimateIconsStorageBytes(icons) {
    if (!icons || typeof icons !== 'object') return 0;
    return Object.values(icons).reduce((total, value) => total + estimateBase64Bytes(String(value || '')), 0);
}
