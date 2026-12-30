import { normalizeQQPreset } from './qq-contract.js';
import { t } from '../i18n/index.js';
import {
    CONTENT_PRESET_API_VERSION, CONTENT_PRESET_FORMAT, CONTENT_PRESET_FORMAT_VERSION,
    LEGACY_CONTENT_PRESET_API_VERSION, LEGACY_CONTENT_PRESET_FORMAT_VERSION,
} from './constants.js';
import { isDisplayMetadata, isPageItemHostCapabilities } from './display-contract.js';
import { normalizePackagePath } from './paths.js';

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const text = value => (typeof value === 'string' ? value.trim() : '');
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const hasOnlyKeys = (value, allowedKeys) => isObject(value) && Object.keys(value).every(key => allowedKeys.includes(key));
const isV2 = v => v?.formatVersion === LEGACY_CONTENT_PRESET_FORMAT_VERSION && v?.apiVersion === LEGACY_CONTENT_PRESET_API_VERSION;
const isV3 = v => v?.formatVersion === CONTENT_PRESET_FORMAT_VERSION && v?.apiVersion === CONTENT_PRESET_API_VERSION;
const isSupportedVersion = v => isV2(v) || isV3(v);
const isIssue = v => hasOnlyKeys(v, ['code', 'message', 'itemId']) && ['code', 'message', 'itemId'].every(k => typeof v[k] === 'string');
const isNormalizedPackagePath = (v) => {
    if (typeof v !== 'string' || v !== v.trim()) return false;
    try { return normalizePackagePath(v) === v; } catch { return false; }
};

function stripNonCode(source) {
    let result = '';
    let quote = '';
    for (let i = 0; i < source.length;) {
        const ch = source[i];
        const next = source[i + 1];
        if (quote) {
            if (ch === '\\') { result += '  '; i += 2; continue; }
            if (ch === quote) quote = '';
            result += ch === '\n' ? '\n' : ' ';
            i += 1;
        } else if (ch === '/' && next === '/') {
            const end = source.indexOf('\n', i);
            const nextIdx = end < 0 ? source.length : end;
            result += ' '.repeat(nextIdx - i);
            i = nextIdx;
        } else if (ch === '/' && next === '*') {
            const end = source.indexOf('*/', i + 2);
            const nextIdx = end < 0 ? source.length : end + 2;
            result += source.slice(i, nextIdx).replace(/[^\n]/g, ' ');
            i = nextIdx;
        } else {
            if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
            result += ch;
            i += 1;
        }
    }
    return result;
}

const isFilePayload = (file, keys) => hasOnlyKeys(file, keys) && !!text(file.mimeType)
    && (file.encoding === 'text' || file.encoding === 'base64') && typeof file.content === 'string';
const isRawFile = file => isFilePayload(file, ['mimeType', 'encoding', 'content']);
const isTrustedFile = file => isFilePayload(file, ['path', 'mimeType', 'encoding', 'content']) && isNormalizedPackagePath(file.path);
const isTarget = target => hasOnlyKeys(target, ['tableName', 'fields']) && Array.isArray(target.fields);
const isEntry = entry => hasOnlyKeys(entry, ['html', 'css', 'mount']) && typeof entry.mount === 'string';

const hasMountExport = file => !!file && file.encoding === 'text'
    && /^(?:text|application)\/javascript$/i.test(text(file.mimeType))
    && /^\s*export\s+(?:async\s+)?function\s+mount\s*\(\s*context\s*\)/m.test(stripNonCode(String(file.content ?? '')));

const isRawItem = (item, v3) => hasOnlyKeys(item, v3
    ? ['id', 'name', 'target', 'entry', 'assets', 'integrations', 'imageGeneration']
    : ['id', 'name', 'target', 'entry', 'assets'])
    && isTarget(item.target) && isEntry(item.entry) && (item.assets === undefined || Array.isArray(item.assets))
    && (!v3 || isPageItemHostCapabilities(item));

const isRawManifest = (m, v3) => hasOnlyKeys(m, v3 ? ['id', 'name', 'version', 'author', 'items', 'displays', 'qq'] : ['id', 'name', 'version', 'author', 'items'])
    && Array.isArray(m.items) && m.items.every(i => isRawItem(i, v3))
    && (!v3 || (Array.isArray(m.displays) && m.displays.every(d => isDisplayMetadata(d) && isEntry(d.entry) && (d.assets === undefined || Array.isArray(d.assets)))));

function trustedEntry(entry, files) {
    const checkTextFile = (key, mime) => !hasOwn(entry, key) || (
        isNormalizedPackagePath(entry[key]) && isTrustedFile(files[entry[key]])
        && files[entry[key]].encoding === 'text' && text(files[entry[key]].mimeType).toLowerCase() === mime
    );
    return isEntry(entry) && isNormalizedPackagePath(entry.mount) && hasMountExport(files[entry.mount])
        && checkTextFile('html', 'text/html') && checkTextFile('css', 'text/css');
}

function trustedCommon(obj, files, ids) {
    if (!text(obj.id) || ids.has(obj.id) || !trustedEntry(obj.entry, files)
        || !Array.isArray(obj.assets) || !Array.isArray(obj.issues) || !obj.issues.every(isIssue)
        || typeof obj.activatable !== 'boolean') return false;
    ids.add(obj.id);
    return obj.assets.every(p => isNormalizedPackagePath(p) && isTrustedFile(files[p]));
}

function trustedItem(item, files, ids, v3) {
    const keys = v3 ? ['id', 'name', 'target', 'entry', 'assets', 'integrations', 'imageGeneration', 'issues', 'activatable']
        : ['id', 'name', 'target', 'entry', 'assets', 'issues', 'activatable'];
    const targetOk = isTarget(item.target) && text(item.target.tableName)
        && item.target.fields.every(f => typeof f === 'string' && f === f.trim() && !!f);
    return hasOnlyKeys(item, keys) && targetOk && (!v3 || isPageItemHostCapabilities(item)) && trustedCommon(item, files, ids);
}

function trustedDisplay(display, files, ids) {
    const keys = ['id', 'name', 'kind', 'targets', 'entry', 'assets', 'integrations', 'imageGeneration', 'interactions', 'issues', 'activatable'];
    const meta = { id: display?.id, name: display?.name, kind: display?.kind, targets: display?.targets, entry: display?.entry, assets: display?.assets };
    for (const opt of ['integrations', 'imageGeneration', 'interactions']) if (hasOwn(display, opt)) meta[opt] = display[opt];
    return hasOnlyKeys(display, keys) && isDisplayMetadata(meta) && trustedCommon(display, files, ids);
}

export function isContentPresetBundle(value) {
    return hasOnlyKeys(value, ['format', 'formatVersion', 'apiVersion', 'manifest', 'files'])
        && value.format === CONTENT_PRESET_FORMAT && isSupportedVersion(value)
        && isRawManifest(value.manifest, isV3(value)) && isObject(value.files)
        && Object.entries(value.files).every(([path, file]) => isNormalizedPackagePath(path) && isRawFile(file));
}

export function isTrustedContentPresetRecord(value) {
    const v3 = isV3(value);
    const keys = v3
        ? ['id', 'name', 'version', 'author', 'format', 'formatVersion', 'apiVersion', 'manifest', 'files', 'items', 'displays', 'qq', 'issues', 'importedAt']
        : ['id', 'name', 'version', 'author', 'format', 'formatVersion', 'apiVersion', 'manifest', 'files', 'items', 'issues', 'importedAt'];
    if (!hasOnlyKeys(value, keys) || value.format !== CONTENT_PRESET_FORMAT || !isSupportedVersion(value)
        || !text(value.id) || !isRawManifest(value.manifest, v3) || !Array.isArray(value.items)
        || !Array.isArray(value.issues) || !value.issues.every(isIssue) || typeof value.importedAt !== 'string') return false;
    const { files } = value;
    if (!isObject(files) || !Object.entries(files).every(([p, f]) => isNormalizedPackagePath(p) && f.path === p && isTrustedFile(f))) return false;
    if (value.qq !== undefined || value.manifest.qq !== undefined) {
        try { if (JSON.stringify(normalizeQQPreset(value.qq, files)) !== JSON.stringify(normalizeQQPreset(value.manifest.qq, files))) return false; }
        catch { return false; }
    }
    const itemIds = new Set();
    if (!value.items.every(item => trustedItem(item, files, itemIds, v3))) return false;
    if (!v3) return true;
    const displayIds = new Set();
    return Array.isArray(value.displays) && value.displays.every(d => trustedDisplay(d, files, displayIds));
}

export function parseContentPresetBundle(input) {
    let value = input;
    if (typeof input === 'string') {
        try { value = JSON.parse(input); }
        catch (error) { throw new Error(t`玉子美化预设不是有效 JSON：${error.message}`); }
    }
    if (!isContentPresetBundle(value)) {
        throw new Error(t`不支持的玉子美化预设格式，需要 ${CONTENT_PRESET_FORMAT}@${CONTENT_PRESET_FORMAT_VERSION} apiVersion=${CONTENT_PRESET_API_VERSION}，或旧版 v2/api1 页面预设`);
    }
    return value;
}
