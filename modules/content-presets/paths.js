import { t } from '../i18n/index.js';

const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i;
const DRIVE_PATTERN = /^[a-z]:/i;

export const stripReferenceSuffix = value => String(value ?? '').split(/[?#]/, 1)[0];

export function normalizePackagePath(value) {
    if (typeof value !== 'string' || value !== value.trim()) throw new Error(t("包路径必须是无首尾空白的字符串"));
    if (!value) throw new Error(t("包路径不能为空"));
    if (/[\\?#\0-\x1f\x7f]/.test(value)) throw new Error(t`包路径包含非法字符：${value}`);
    if (value.startsWith('/') || DRIVE_PATTERN.test(value) || SCHEME_PATTERN.test(value)) throw new Error(t`包路径必须是相对路径：${value}`);
    const segments = value.split('/');
    if (segments.some(s => !s || s === '.' || s === '..')) throw new Error(t`包路径包含无效段：${value}`);
    return segments.join('/');
}

export function normalizeFileTable(files) {
    if (!files || typeof files !== 'object' || Array.isArray(files)) return {};
    const normalized = {};
    for (const [sourcePath, file] of Object.entries(files)) {
        const path = normalizePackagePath(sourcePath);
        if (Object.prototype.hasOwnProperty.call(normalized, path)) throw new Error(t`包路径规范化后重复：${path}`);
        normalized[path] = file;
    }
    return normalized;
}

export function resolvePackageReference(basePath, reference) {
    const ref = stripReferenceSuffix(reference).trim();
    if (!ref || ref.startsWith('#') || SCHEME_PATTERN.test(ref) || ref.startsWith('//')) return null;
    if (ref.startsWith('/') || DRIVE_PATTERN.test(ref) || ref.includes('\\')) throw new Error(t`资源引用越界：${reference}`);
    const base = normalizePackagePath(basePath).split('/');
    base.pop();
    for (const segment of ref.split('/')) {
        if (!segment || segment === '.') continue;
        if (segment === '..') {
            if (!base.length) throw new Error(t`资源引用越界：${reference}`);
            base.pop();
        } else base.push(segment);
    }
    return normalizePackagePath(base.join('/'));
}
