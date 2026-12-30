import { t } from '../../../i18n/index.js';
import { normalizeAppIconOriginsSettings } from '../../../settings/schema.js';
import { asArray, asObject, asText } from '../../ui/page-helpers.js';

const cloneState = settings => ({
    appIcons: { ...asObject(settings?.appIcons) },
    appIconOrigins: normalizeAppIconOriginsSettings(settings?.appIconOrigins),
});

export function collectAppearancePackIcons(pack) {
    const used = new Set();
    return [...asArray(pack?.icons), ...asArray(pack?.iconPool)].flatMap((resource, index) => {
        const dataUrl = String(resource?.dataUrl || '');
        if (!dataUrl || used.has(dataUrl)) return [];
        used.add(dataUrl);
        return [{ id: String(resource?.id || `icon_${index + 1}`), name: String(resource?.name || resource?.id || t`图标 ${index + 1}`), dataUrl }];
    });
}

export function buildAppIconAssignment(settings, iconKey, dataUrl, sourcePackId = '') {
    const key = asText(iconKey), sourceId = asText(sourcePackId, 160);
    const next = cloneState(settings);
    if (!key || !dataUrl) return next;
    next.appIcons[key] = dataUrl;
    if (sourceId) next.appIconOrigins[key] = sourceId;
    else delete next.appIconOrigins[key];
    return next;
}

export function buildAppIconRemoval(settings, iconKey) {
    const key = asText(iconKey);
    const next = cloneState(settings);
    if (key) { delete next.appIcons[key]; delete next.appIconOrigins[key]; }
    return next;
}

export function buildPackIconOriginCleanup(settings, sourcePackId) {
    const sourceId = asText(sourcePackId);
    const next = cloneState(settings);
    const removedKeys = [];
    if (!sourceId) return { ...next, removedKeys };
    Object.entries(next.appIconOrigins).forEach(([key, packId]) => {
        if (packId !== sourceId) return;
        delete next.appIcons[key];
        delete next.appIconOrigins[key];
        removedKeys.push(key);
    });
    return { ...next, removedKeys };
}
