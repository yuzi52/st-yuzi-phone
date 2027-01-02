import { normalizeQQMetadata, normalizeQQPreset } from './qq-contract.js';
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

const WHITESPACE_RE = /\s+/y;
const HORIZONTAL_WS_RE = /[^\S\r\n\u2028\u2029]+/y;
const LINE_END_RE = /[\r\n\u2028\u2029]/g;
const CODE_TOKEN_RE = /['"`/\r\n\u2028\u2029]/g;

function isLineTerminatorCode(code) {
    return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

function skipString(source, start, quote) {
    let i = start;
    const len = source.length;
    while (i < len) {
        const nextQuote = source.indexOf(quote, i);
        if (nextQuote < 0) return len;
        let slashes = 0;
        let k = nextQuote - 1;
        while (k >= start && source.charCodeAt(k) === 92) {
            slashes += 1;
            k -= 1;
        }
        if ((slashes & 1) === 0) return nextQuote + 1;
        i = nextQuote + 1;
    }
    return len;
}

function skipLineComment(source, start) {
    LINE_END_RE.lastIndex = start;
    return LINE_END_RE.test(source) ? LINE_END_RE.lastIndex : source.length;
}

function hasLineTerminatorBetween(source, start, end) {
    for (let i = start; i < end; i += 1) {
        if (isLineTerminatorCode(source.charCodeAt(i))) return true;
    }
    return false;
}

function skipTrivia(source, start) {
    let i = start;
    const len = source.length;
    while (i < len) {
        WHITESPACE_RE.lastIndex = i;
        if (WHITESPACE_RE.test(source)) {
            i = WHITESPACE_RE.lastIndex;
            continue;
        }
        if (source.charCodeAt(i) === 47) {
            const next = source.charCodeAt(i + 1);
            if (next === 47) {
                i = skipLineComment(source, i + 2);
                continue;
            }
            if (next === 42) {
                const end = source.indexOf('*/', i + 2);
                i = end < 0 ? len : end + 2;
                continue;
            }
        }
        break;
    }
    return i;
}

function matchMountExportAt(source, pos) {
    let i = pos + 6;
    let next = skipTrivia(source, i);
    if (next === i) return false;
    i = next;
    if (source.startsWith('async', i)) {
        next = skipTrivia(source, i + 5);
        if (next === i + 5) return false;
        i = next;
    }
    if (!source.startsWith('function', i)) return false;
    next = skipTrivia(source, i + 8);
    if (next === i + 8) return false;
    i = next;
    if (!source.startsWith('mount', i)) return false;
    i = skipTrivia(source, i + 5);
    if (source.charCodeAt(i) !== 40) return false;
    i = skipTrivia(source, i + 1);
    if (!source.startsWith('context', i)) return false;
    i = skipTrivia(source, i + 7);
    return source.charCodeAt(i) === 41;
}

function hasMountExportSource(source) {
    const len = source.length;
    let i = 0;
    let atLineStart = true;

    while (i < len) {
        if (atLineStart) {
            HORIZONTAL_WS_RE.lastIndex = i;
            if (HORIZONTAL_WS_RE.test(source)) {
                i = HORIZONTAL_WS_RE.lastIndex;
                if (i >= len) return false;
            }
            const code = source.charCodeAt(i);
            if (isLineTerminatorCode(code)) {
                i += 1;
                continue;
            }
            if (code === 47) {
                const next = source.charCodeAt(i + 1);
                if (next === 47) {
                    i = skipLineComment(source, i + 2);
                    continue;
                }
                if (next === 42) {
                    const end = source.indexOf('*/', i + 2);
                    if (end < 0) return false;
                    i = end + 2;
                    continue;
                }
                atLineStart = false;
                i += 1;
                continue;
            }
            if (code === 39 || code === 34 || code === 96) {
                i = skipString(source, i + 1, source[i]);
                atLineStart = false;
                continue;
            }
            if (code === 101 && source.startsWith('export', i)) {
                if (matchMountExportAt(source, i)) return true;
                atLineStart = false;
                i += 6;
                continue;
            }
            atLineStart = false;
            i += 1;
            continue;
        }

        CODE_TOKEN_RE.lastIndex = i;
        if (!CODE_TOKEN_RE.test(source)) return false;
        i = CODE_TOKEN_RE.lastIndex - 1;
        const code = source.charCodeAt(i);
        if (isLineTerminatorCode(code)) {
            atLineStart = true;
            i += 1;
        } else if (code === 39 || code === 34 || code === 96) {
            i = skipString(source, i + 1, source[i]);
        } else if (code === 47) {
            const next = source.charCodeAt(i + 1);
            if (next === 47) {
                i = skipLineComment(source, i + 2);
                atLineStart = true;
            } else if (next === 42) {
                const end = source.indexOf('*/', i + 2);
                if (end < 0) return false;
                if (hasLineTerminatorBetween(source, i + 2, end)) atLineStart = true;
                i = end + 2;
            } else {
                i += 1;
            }
        }
    }
    return false;
}

const isFilePayload = (file, keys) => hasOnlyKeys(file, keys) && !!text(file.mimeType)
    && (file.encoding === 'text' || file.encoding === 'base64') && typeof file.content === 'string';
const isRawFile = file => isFilePayload(file, ['mimeType', 'encoding', 'content']);
const isTrustedFile = file => isFilePayload(file, ['path', 'mimeType', 'encoding', 'content']) && isNormalizedPackagePath(file.path);
const isTarget = target => hasOnlyKeys(target, ['tableName', 'fields']) && Array.isArray(target.fields);
const isEntry = entry => hasOnlyKeys(entry, ['html', 'css', 'mount']) && typeof entry.mount === 'string';

const hasMountExport = file => !!file && file.encoding === 'text'
    && /^(?:text|application)\/javascript$/i.test(text(file.mimeType))
    && hasMountExportSource(String(file.content ?? ''));

const isRawItem = (item, v3) => hasOnlyKeys(item, v3
    ? ['id', 'name', 'target', 'entry', 'assets', 'integrations', 'imageGeneration']
    : ['id', 'name', 'target', 'entry', 'assets'])
    && isTarget(item.target) && isEntry(item.entry) && (item.assets === undefined || Array.isArray(item.assets))
    && (!v3 || isPageItemHostCapabilities(item));

const isRawManifest = (m, v3) => hasOnlyKeys(m, v3 ? ['id', 'name', 'version', 'author', 'items', 'displays', 'qq'] : ['id', 'name', 'version', 'author', 'items'])
    && Array.isArray(m.items) && m.items.every(i => isRawItem(i, v3))
    && (!v3 || (Array.isArray(m.displays) && m.displays.every(d => isDisplayMetadata(d) && isEntry(d.entry) && (d.assets === undefined || Array.isArray(d.assets)))));

const V2_METADATA_KEYS = ['id', 'name', 'version', 'author', 'format', 'formatVersion', 'apiVersion', 'manifest', 'items', 'issues', 'importedAt'];
const V3_METADATA_KEYS = [...V2_METADATA_KEYS, 'displays', 'qq'];
const V2_RECORD_KEYS = [...V2_METADATA_KEYS, 'files'];
const V3_RECORD_KEYS = [...V3_METADATA_KEYS, 'files'];

function hasTrustedQQ(qq, manifestQQ, files) {
    try {
        const left = files ? normalizeQQPreset(qq, files) : normalizeQQMetadata(qq);
        const right = files ? normalizeQQPreset(manifestQQ, files) : normalizeQQMetadata(manifestQQ);
        return JSON.stringify(left) === JSON.stringify(right);
    } catch {
        return false;
    }
}

function hasCachedMountExport(mountPath, files, checkedMounts) {
    if (checkedMounts.has(mountPath)) return checkedMounts.get(mountPath);
    const ok = hasMountExport(files[mountPath]);
    checkedMounts.set(mountPath, ok);
    return ok;
}

function trustedEntry(entry, files, checkedMounts) {
    const checkTextFile = (key, mime) => !hasOwn(entry, key) || (
        isNormalizedPackagePath(entry[key])
        && (!files || (
            isTrustedFile(files[entry[key]])
            && files[entry[key]].encoding === 'text'
            && text(files[entry[key]].mimeType).toLowerCase() === mime
        ))
    );
    return isEntry(entry) && isNormalizedPackagePath(entry.mount)
        && (!files || hasCachedMountExport(entry.mount, files, checkedMounts))
        && checkTextFile('html', 'text/html') && checkTextFile('css', 'text/css');
}

function trustedCommon(obj, files, ids, checkedMounts) {
    if (!text(obj.id) || ids.has(obj.id) || !trustedEntry(obj.entry, files, checkedMounts)
        || !Array.isArray(obj.assets) || !Array.isArray(obj.issues) || !obj.issues.every(isIssue)
        || typeof obj.activatable !== 'boolean') return false;
    ids.add(obj.id);
    return obj.assets.every(p => isNormalizedPackagePath(p) && (!files || isTrustedFile(files[p])));
}

function trustedItem(item, files, ids, v3, checkedMounts) {
    const keys = v3 ? ['id', 'name', 'target', 'entry', 'assets', 'integrations', 'imageGeneration', 'issues', 'activatable']
        : ['id', 'name', 'target', 'entry', 'assets', 'issues', 'activatable'];
    const targetOk = isTarget(item.target) && text(item.target.tableName)
        && item.target.fields.every(f => typeof f === 'string' && f === f.trim() && !!f);
    return hasOnlyKeys(item, keys) && targetOk && (!v3 || isPageItemHostCapabilities(item)) && trustedCommon(item, files, ids, checkedMounts);
}

function trustedDisplay(display, files, ids, checkedMounts) {
    const keys = ['id', 'name', 'kind', 'targets', 'entry', 'assets', 'integrations', 'imageGeneration', 'interactions', 'issues', 'activatable'];
    const meta = { id: display?.id, name: display?.name, kind: display?.kind, targets: display?.targets, entry: display?.entry, assets: display?.assets };
    for (const opt of ['integrations', 'imageGeneration', 'interactions']) if (hasOwn(display, opt)) meta[opt] = display[opt];
    return hasOnlyKeys(display, keys) && isDisplayMetadata(meta) && trustedCommon(display, files, ids, checkedMounts);
}

export function isContentPresetBundle(value) {
    return hasOnlyKeys(value, ['format', 'formatVersion', 'apiVersion', 'manifest', 'files'])
        && value.format === CONTENT_PRESET_FORMAT && isSupportedVersion(value)
        && isRawManifest(value.manifest, isV3(value)) && isObject(value.files)
        && Object.entries(value.files).every(([path, file]) => isNormalizedPackagePath(path) && isRawFile(file));
}

function validatePresetRecord(value, requireFiles) {
    const v3 = isV3(value);
    const keys = v3
        ? (requireFiles ? V3_RECORD_KEYS : V3_METADATA_KEYS)
        : (requireFiles ? V2_RECORD_KEYS : V2_METADATA_KEYS);
    if (!hasOnlyKeys(value, keys) || value.format !== CONTENT_PRESET_FORMAT || !isSupportedVersion(value)
        || !text(value.id) || !isRawManifest(value.manifest, v3) || !Array.isArray(value.items)
        || !Array.isArray(value.issues) || !value.issues.every(isIssue) || typeof value.importedAt !== 'string') return false;
    const files = requireFiles ? value.files : null;
    if (requireFiles && (!isObject(files) || !Object.entries(files).every(([p, f]) => isNormalizedPackagePath(p) && f.path === p && isTrustedFile(f)))) {
        return false;
    }
    if ((value.qq !== undefined || value.manifest.qq !== undefined) && !hasTrustedQQ(value.qq, value.manifest.qq, files)) return false;
    const checkedMounts = files ? new Map() : null;
    const itemIds = new Set();
    if (!value.items.every(item => trustedItem(item, files, itemIds, v3, checkedMounts))) return false;
    if (!v3) return true;
    const displayIds = new Set();
    return Array.isArray(value.displays) && value.displays.every(d => trustedDisplay(d, files, displayIds, checkedMounts));
}

export function isTrustedContentPresetRecord(value) {
    return validatePresetRecord(value, true);
}

export function isTrustedContentPresetMetadataRecord(value) {
    if (hasOwn(value, 'files')) return isTrustedContentPresetRecord(value);
    return validatePresetRecord(value, false);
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
