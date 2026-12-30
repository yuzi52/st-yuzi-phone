// modules/utils/value-coercion.js
/**
 * 轻量值归一化与类型守卫工具（无 DOM / 宿主依赖）。
 */

export function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

export function asArray(value) {
    return Array.isArray(value) ? value : [];
}

export function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isPlainRecord(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
}

export function asObject(value) {
    return isRecord(value) ? value : {};
}

export function asNumber(value, fallback = 0) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : fallback;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return fallback;
        const number = Number(trimmed);
        return Number.isFinite(number) ? number : fallback;
    }
    return fallback;
}

export function clampInt(value, fallback, min = -Infinity, max = Infinity) {
    const number = asNumber(value, Number.NaN);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
}
