import { normalizeQQPreset } from './qq-contract.js';
import { t } from '../i18n/index.js';
import { isTrustedContentPresetRecord } from './format.js';
import { normalizeDisplayMetadata, normalizePageItemHostCapabilities } from './display-contract.js';
import { normalizeFileTable, normalizePackagePath } from './paths.js';

const text = value => String(value ?? '').trim();
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const generatedId = prefix => `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
const issue = (code, message, itemId = '') => Object.freeze({ code, message, itemId });
const normalizeAssets = source => Object.freeze(Array.isArray(source?.assets) ? source.assets.map(text).filter(Boolean) : []);

function requireEntry(source, files, owner) {
    const mount = text(source?.mount);
    if (!mount) throw new Error(t`${owner} 缺少 entry.mount`);
    const entry = { mount: normalizePackagePath(mount) };
    if (!files[entry.mount]) throw new Error(t`${owner} 的 entry 入口文件不存在：${entry.mount}`);
    for (const kind of ['html', 'css']) {
        const rawPath = text(source?.[kind]);
        if (!rawPath) continue;
        const path = normalizePackagePath(rawPath);
        if (!files[path]) throw new Error(t`${owner} 的 entry.${kind} 文件不存在：${path}`);
        entry[kind] = path;
    }
    return Object.freeze(entry);
}

function rejectLegacyScriptMode(source, message) {
    if (hasOwn(source, 'scriptMode') || hasOwn(source?.entry, 'scriptMode') || hasOwn(source?.entry, 'js')) throw new Error(message);
}

export function normalizeContentPresetBundle(bundle) {
    const sourceManifest = bundle.manifest || {};
    const files = Object.fromEntries(Object.entries(normalizeFileTable(bundle.files)).map(([path, v]) => [
        path,
        Object.freeze({ path, mimeType: text(v?.mimeType) || 'application/octet-stream', encoding: v?.encoding === 'base64' ? 'base64' : 'text', content: String(v?.content ?? '') }),
    ]));
    const presetId = text(sourceManifest.id) || generatedId('preset');
    const issues = text(sourceManifest.id) ? [] : [issue('generated_preset_id', 'manifest.id 缺失，已生成稳定内部 ID')];
    const isV3 = bundle.formatVersion === 3 && bundle.apiVersion === 2;

    const itemIds = new Set();
    const items = (Array.isArray(sourceManifest.items) ? sourceManifest.items : []).map((source, index) => {
        rejectLegacyScriptMode(source, t("玉子美化预设不接受 scriptMode 或 entry.js；请使用 ES Module mount(context)"));
        let id = text(source?.id);
        if (!id || itemIds.has(id)) {
            id = generatedId(`item-${index + 1}`);
            issues.push(issue('generated_item_id', 'item ID 缺失或重复，已生成内部 ID', id));
        }
        itemIds.add(id);
        const target = Object.freeze({
            tableName: text(source?.target?.tableName),
            fields: Object.freeze((Array.isArray(source?.target?.fields) ? source.target.fields : []).map(text).filter(Boolean)),
        });
        return Object.freeze({
            id,
            name: text(source?.name) || id,
            target,
            entry: requireEntry(source?.entry, files, `预设项 ${id}`),
            assets: normalizeAssets(source),
            ...(isV3 ? normalizePageItemHostCapabilities({ ...source, target }) : {}),
            issues: Object.freeze([]),
            activatable: true,
        });
    });

    const displayIds = new Set();
    const displays = isV3 ? (Array.isArray(sourceManifest.displays) ? sourceManifest.displays : []).map((source) => {
        rejectLegacyScriptMode(source, t("玉子美化展示不接受 scriptMode 或 entry.js；请使用 ES Module mount(context)"));
        const metadata = normalizeDisplayMetadata(source);
        if (displayIds.has(metadata.id)) throw new Error(t`展示 ID 重复：${metadata.id}`);
        displayIds.add(metadata.id);
        return Object.freeze({
            ...metadata,
            entry: requireEntry(source.entry, files, `展示 ${metadata.id}`),
            assets: normalizeAssets(source),
            issues: Object.freeze([]),
            activatable: true,
        });
    }) : [];

    const qq = isV3 && sourceManifest.qq ? normalizeQQPreset(sourceManifest.qq, files) : undefined;
    const manifest = Object.freeze({
        ...(qq ? { qq } : {}),
        id: presetId, name: sourceManifest.name, version: sourceManifest.version, author: sourceManifest.author,
        items: Array.isArray(sourceManifest.items) ? sourceManifest.items : [],
        ...(isV3 ? { displays: Array.isArray(sourceManifest.displays) ? sourceManifest.displays : [] } : {}),
    });
    const record = Object.freeze({
        ...(qq ? { qq } : {}),
        id: presetId, name: text(sourceManifest.name) || presetId, version: text(sourceManifest.version), author: text(sourceManifest.author),
        format: bundle.format, formatVersion: bundle.formatVersion, apiVersion: bundle.apiVersion, manifest,
        files: Object.freeze(files), items: Object.freeze(items), ...(isV3 ? { displays: Object.freeze(displays) } : {}),
        issues: Object.freeze(issues), importedAt: new Date().toISOString(),
    });
    if (!isTrustedContentPresetRecord(record)) throw new Error(t("玉子美化预设缺少有效的 ES Module mount(context) 导出或能力声明不完整"));
    return record;
}
