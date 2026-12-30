import { t } from '../i18n/index.js';
import {
    CONTENT_PRESET_DISPLAY_INTEGRATIONS,
    CONTENT_PRESET_DISPLAY_INTERACTIONS,
    CONTENT_PRESET_DISPLAY_KINDS,
} from './constants.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const hasOnlyKeys = (value, allowedKeys) => {
    if (!isObject(value)) return false;
    const allowed = new Set(allowedKeys);
    return Object.keys(value).every(key => allowed.has(key));
};
const exactText = value => typeof value === 'string' && !!value && value === value.trim();
const exactTextList = value => Array.isArray(value) && value.length > 0 && value.every(exactText) && new Set(value).size === value.length;

function normalizeTarget(source) {
    if (!hasOnlyKeys(source, ['tableName', 'fields']) || !exactText(source.tableName) || !exactTextList(source.fields)) {
        throw new Error(t("展示 targets 必须声明唯一的表名和至少一个无重复必需字段"));
    }
    return Object.freeze({ tableName: source.tableName, fields: Object.freeze([...source.fields]) });
}

export function normalizeContentPresetHostIntegrations(source) {
    if (!hasOnlyKeys(source, CONTENT_PRESET_DISPLAY_INTEGRATIONS) || Object.keys(source).length === 0
        || Object.values(source).some(v => v !== true)) {
        throw new Error(t("展示 integrations 只能显式声明 theme 或 font 为 true"));
    }
    return Object.freeze(Object.fromEntries(Object.keys(source).map(k => [k, true])));
}

function normalizeImageCanvas(source, targets) {
    if (!hasOnlyKeys(source, ['tableName', 'stableIdentityFields', 'canvas', 'promptFields', 'promptSuffix'])
        || !exactText(source.tableName) || !exactText(source.canvas)
        || !exactTextList(source.stableIdentityFields) || !exactTextList(source.promptFields)
        || (source.promptSuffix !== undefined && typeof source.promptSuffix !== 'string')) {
        throw new Error(t("展示 imageGeneration.canvases 必须完整声明归属表、稳定标识字段、画布和提示词字段"));
    }
    const target = targets.find(value => value.tableName === source.tableName);
    if (!target) throw new Error(t`展示生图归属表未声明为 targets：${source.tableName}`);
    const targetFields = new Set(target.fields);
    if (![...source.stableIdentityFields, ...source.promptFields].every(f => targetFields.has(f))) {
        throw new Error(t("展示生图字段必须全部属于归属表的必需字段"));
    }
    return Object.freeze({
        tableName: source.tableName,
        stableIdentityFields: Object.freeze([...source.stableIdentityFields]),
        canvas: source.canvas,
        promptFields: Object.freeze([...source.promptFields]),
        ...(source.promptSuffix !== undefined ? { promptSuffix: source.promptSuffix.trim() } : {}),
    });
}

export function normalizeContentPresetImageGeneration(source, targets) {
    if (!hasOnlyKeys(source, ['canvases']) || !Array.isArray(source.canvases) || !source.canvases.length) {
        throw new Error(t("展示 imageGeneration 必须声明至少一个画布"));
    }
    const canvases = source.canvases.map(canvas => normalizeImageCanvas(canvas, targets));
    if (new Set(canvases.map(c => `${c.tableName}\u001F${c.canvas}`)).size !== canvases.length) {
        throw new Error(t("展示 imageGeneration 不允许同一归属表重复画布名"));
    }
    return Object.freeze({ canvases: Object.freeze(canvases) });
}

export function normalizePageItemHostCapabilities(source) {
    const target = normalizeTarget(source?.target);
    return Object.freeze({
        ...(hasOwn(source, 'integrations') ? { integrations: normalizeContentPresetHostIntegrations(source.integrations) } : {}),
        ...(hasOwn(source, 'imageGeneration') ? { imageGeneration: normalizeContentPresetImageGeneration(source.imageGeneration, [target]) } : {}),
    });
}

const succeeds = fn => { try { fn(); return true; } catch { return false; } };
export const isPageItemHostCapabilities = source => succeeds(() => normalizePageItemHostCapabilities(source));

export function normalizeDisplayMetadata(source) {
    if (!hasOnlyKeys(source, ['id', 'name', 'kind', 'targets', 'entry', 'assets', 'integrations', 'imageGeneration', 'interactions'])
        || !exactText(source.id) || !exactText(source.name)
        || !CONTENT_PRESET_DISPLAY_KINDS.includes(source.kind)
        || !Array.isArray(source.targets) || !source.targets.length) {
        throw new Error(t("展示声明缺少稳定身份、名称、类型或 targets"));
    }
    const targets = source.targets.map(normalizeTarget);
    if (new Set(targets.map(t0 => t0.tableName)).size !== targets.length) throw new Error(t("展示 targets 不允许重复同一物理表"));
    const integrations = hasOwn(source, 'integrations') ? normalizeContentPresetHostIntegrations(source.integrations) : undefined;
    const imageGeneration = hasOwn(source, 'imageGeneration') ? normalizeContentPresetImageGeneration(source.imageGeneration, targets) : undefined;
    if (imageGeneration && source.kind !== 'inline') throw new Error(t("只有 inline 展示可以声明 imageGeneration"));
    let interactions;
    if (hasOwn(source, 'interactions')) {
        if (source.kind !== 'inline') throw new Error(t("只有 inline 展示可以声明 interactions"));
        if (!exactTextList(source.interactions) || source.interactions.some(v => !CONTENT_PRESET_DISPLAY_INTERACTIONS.includes(v))) {
            throw new Error(t("展示 interactions 包含不支持或重复的动作"));
        }
        if (source.interactions.includes('image-generate') && !imageGeneration) throw new Error(t("image-generate 交互需要 imageGeneration 声明"));
        interactions = Object.freeze([...source.interactions]);
    }
    return Object.freeze({
        id: source.id, name: source.name, kind: source.kind, targets: Object.freeze(targets),
        ...(integrations ? { integrations } : {}),
        ...(imageGeneration ? { imageGeneration } : {}),
        ...(interactions ? { interactions } : {}),
    });
}

export const isDisplayMetadata = value => succeeds(() => normalizeDisplayMetadata(value));
