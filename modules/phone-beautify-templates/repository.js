import { getPhoneSettings, savePhoneSetting } from '../settings.js';
import {
    BEAUTIFY_ACTIVE_TEMPLATE_ID_SETTING_KEY_GENERIC,
    BEAUTIFY_SOURCE_MODE_BUILTIN,
    BEAUTIFY_SOURCE_MODE_SETTING_KEY_GENERIC,
    BEAUTIFY_SOURCE_MODE_USER,
    PHONE_TEMPLATE_TYPE_GENERIC,
} from './constants.js';
import { normalizeString, sanitizeId } from './core.js';
import { normalizeTemplateType } from './normalize.js';
import { createBeautifyUserTemplateWriteDisabledResult } from './policy.js';
import {
    getCachedAllPhoneBeautifyTemplates,
    getCachedGenericTemplateSelection,
    getCachedBuiltinPhoneBeautifyTemplates,
    getCachedPhoneBeautifyTemplatesByType,
    invalidatePhoneBeautifyTemplateCache,
} from './cache.js';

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

export function getAllPhoneBeautifyTemplates(options = {}) {
    return getCachedAllPhoneBeautifyTemplates(options);
}

export function getPhoneBeautifyTemplatesByType(templateType, options = {}) {
    return getCachedPhoneBeautifyTemplatesByType(templateType, options);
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
