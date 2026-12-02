import { getPhoneSettings, savePhoneSetting } from '../settings.js';
import {
    BEAUTIFY_ACTIVE_TEMPLATE_ID_SETTING_KEY_GENERIC,
    BEAUTIFY_SOURCE_MODE_BUILTIN,
    BEAUTIFY_SOURCE_MODE_SETTING_KEY_GENERIC,
    BEAUTIFY_SOURCE_MODE_USER,
    PHONE_TEMPLATE_TYPE_GENERIC,
} from './constants.js';
import { normalizeString, sanitizeId } from './core.js';
import { normalizeTemplate, normalizeTemplateType } from './normalize.js';
import { createBeautifyUserTemplateWriteDisabledResult } from './policy.js';
import {
    getCachedAllPhoneBeautifyTemplates,
    getCachedGenericTemplateSelection,
    getCachedBuiltinPhoneBeautifyTemplates,
    getCachedPhoneBeautifyTemplatesByType,
    getCachedPhoneBeautifyTemplateStore,
    invalidatePhoneBeautifyTemplateCache,
} from './cache.js';

const ALLOWED_TEMPLATE_TYPES = new Set([PHONE_TEMPLATE_TYPE_GENERIC]);
const ALLOWED_RENDERER_KEYS = new Set(['generic_table']);

function normalizeBeautifySourceMode(rawMode, fallback = BEAUTIFY_SOURCE_MODE_BUILTIN) {
    const mode = normalizeString(rawMode, 24).toLowerCase();
    if (mode === BEAUTIFY_SOURCE_MODE_BUILTIN || mode === BEAUTIFY_SOURCE_MODE_USER) return mode;
    return fallback === BEAUTIFY_SOURCE_MODE_USER ? BEAUTIFY_SOURCE_MODE_USER : BEAUTIFY_SOURCE_MODE_BUILTIN;
}

function saveBeautifyTemplateSettingAndInvalidate(settingKey, value) {
    savePhoneSetting(settingKey, value);
    invalidatePhoneBeautifyTemplateCache();
}

function getGenericActiveTemplateIdRaw(settings = getPhoneSettings()) {
    return sanitizeId(settings?.[BEAUTIFY_ACTIVE_TEMPLATE_ID_SETTING_KEY_GENERIC], '');
}

function selectActiveGenericTemplate(templates, activeId, withFallback = true) {
    const available = template => template.enabled !== false && template.render?.rendererKey === 'generic_table';
    return templates.find(template => template.id === activeId && available(template))
        ?? (withFallback ? templates.find(template => template.source === 'builtin' && available(template)) : null);
}

function readActiveGenericTemplateId(rawId, withFallback = true) {
    if (!rawId && !withFallback) return '';
    const templates = getPhoneBeautifyTemplatesByType(PHONE_TEMPLATE_TYPE_GENERIC, { enabledOnly: true });
    return selectActiveGenericTemplate(templates, rawId, withFallback)?.id || '';
}

function getEffectiveTemplatesBySourceMode(templates, sourceMode) {
    const safeTemplates = Array.isArray(templates) ? templates : [];
    const mode = normalizeBeautifySourceMode(sourceMode);
    const builtin = safeTemplates.filter(template => template?.source === 'builtin');
    const user = safeTemplates.filter(template => template?.source !== 'builtin');

    if (mode === BEAUTIFY_SOURCE_MODE_USER && user.length > 0) {
        return { templates: user, fallbackApplied: false, mode: BEAUTIFY_SOURCE_MODE_USER };
    }
    if (mode === BEAUTIFY_SOURCE_MODE_USER) {
        return { templates: builtin, fallbackApplied: true, mode: BEAUTIFY_SOURCE_MODE_BUILTIN };
    }
    return { templates: builtin, fallbackApplied: false, mode: BEAUTIFY_SOURCE_MODE_BUILTIN };
}

export function getBeautifyTemplateSourceMode(templateType) {
    if (normalizeTemplateType(templateType, '') !== PHONE_TEMPLATE_TYPE_GENERIC) {
        return BEAUTIFY_SOURCE_MODE_BUILTIN;
    }
    return normalizeBeautifySourceMode(getPhoneSettings()?.[BEAUTIFY_SOURCE_MODE_SETTING_KEY_GENERIC]);
}

export function setBeautifyTemplateSourceMode(templateType, sourceMode) {
    void templateType;
    void sourceMode;
    return createBeautifyUserTemplateWriteDisabledResult();
}

export function getActiveBeautifyTemplateIdByType(templateType, options = {}) {
    if (normalizeTemplateType(templateType, '') !== PHONE_TEMPLATE_TYPE_GENERIC) return '';
    return readActiveGenericTemplateId(getGenericActiveTemplateIdRaw(), options.withFallback !== false);
}

export function repairActiveBeautifyTemplateSettings() {
    const rawGenericId = getGenericActiveTemplateIdRaw();
    const genericActiveTemplateId = readActiveGenericTemplateId(rawGenericId);
    const genericUpdated = rawGenericId !== genericActiveTemplateId;

    if (genericUpdated) {
        saveBeautifyTemplateSettingAndInvalidate(
            BEAUTIFY_ACTIVE_TEMPLATE_ID_SETTING_KEY_GENERIC,
            genericActiveTemplateId,
        );
    }

    return { genericUpdated, genericActiveTemplateId };
}

export function setActiveBeautifyTemplateIdByType(templateType, templateId) {
    void templateType;
    void templateId;
    return createBeautifyUserTemplateWriteDisabledResult();
}

export function getBeautifyTemplateSourceModeRuntime(templateType, options = {}) {
    const safeType = normalizeTemplateType(templateType, '');
    if (safeType !== PHONE_TEMPLATE_TYPE_GENERIC) {
        return {
            preferredMode: BEAUTIFY_SOURCE_MODE_BUILTIN,
            effectiveMode: BEAUTIFY_SOURCE_MODE_BUILTIN,
            fallbackApplied: false,
            hasUserTemplates: false,
            templates: [],
        };
    }

    return getGenericTemplateSelection({ enabledOnly: options.enabledOnly === true }).sourceRuntime;
}

export function getGenericTemplateSelection({ sheetKey = '', enabledOnly = true } = {}) {
    const settings = getPhoneSettings();
    const mode = normalizeBeautifySourceMode(settings?.[BEAUTIFY_SOURCE_MODE_SETTING_KEY_GENERIC]);
    const activeId = getGenericActiveTemplateIdRaw(settings);
    const cacheKey = JSON.stringify([enabledOnly, mode, activeId]);
    return getCachedGenericTemplateSelection(settings, { sheetKey, enabledOnly, cacheKey }, templates => {
        const active = selectActiveGenericTemplate(templates, activeId);
        const selected = active
            ? { mode: 'active_template', fallbackApplied: false, templates: [active] }
            : getEffectiveTemplatesBySourceMode(templates, mode);
        return {
            preferredMode: mode,
            effectiveMode: selected.mode,
            fallbackApplied: selected.fallbackApplied,
            hasUserTemplates: templates.some(template => template.source !== 'builtin'),
            templates: selected.templates,
        };
    });
}

export function getBuiltinPhoneBeautifyTemplates() {
    return getCachedBuiltinPhoneBeautifyTemplates();
}

export function getPhoneBeautifyTemplateStore() {
    return getCachedPhoneBeautifyTemplateStore();
}

export function getAllPhoneBeautifyTemplates(options = {}) {
    return getCachedAllPhoneBeautifyTemplates(options);
}

export function getPhoneBeautifyTemplatesByType(templateType, options = {}) {
    return getCachedPhoneBeautifyTemplatesByType(templateType, options);
}

export function validatePhoneBeautifyTemplate(rawTemplate) {
    const errors = [];
    const warnings = [];
    const normalized = normalizeTemplate(rawTemplate, { sourceFallback: 'user' });

    if (!normalized) {
        errors.push('模板不是有效的通用表格模板');
        return { ok: false, errors, warnings, template: null };
    }
    if (!normalized.id) errors.push('模板缺少 id');
    if (!normalized.name) errors.push('模板缺少 name');
    if (!ALLOWED_TEMPLATE_TYPES.has(normalized.templateType)) {
        errors.push(`不支持的 templateType：${normalized.templateType}`);
    }
    if (!ALLOWED_RENDERER_KEYS.has(normalized.render?.rendererKey)) {
        errors.push(`不支持的 rendererKey：${normalized.render?.rendererKey || ''}`);
    }
    if ((normalized.matcher?.requiredHeaders || []).length === 0
        && (normalized.matcher?.tableNameExact || []).length === 0
        && (normalized.matcher?.tableNameIncludes || []).length === 0) {
        warnings.push('模板未配置明显匹配特征，默认模板会作为兜底展示');
    }

    return { ok: errors.length === 0, errors, warnings, template: normalized };
}

export function savePhoneBeautifyUserTemplate(rawTemplate, options = {}) {
    void rawTemplate;
    void options;
    return createBeautifyUserTemplateWriteDisabledResult({ warnings: [], errors: [], template: null });
}

export function deletePhoneBeautifyUserTemplate(templateId) {
    void templateId;
    return createBeautifyUserTemplateWriteDisabledResult();
}
