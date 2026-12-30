import { CONTENT_PRESET_DISPLAY_KINDS } from './constants.js';

export const normalizeMatchText = value => String(value ?? '').normalize('NFKC').trim();
export const normalizeFieldList = fields => Object.freeze((Array.isArray(fields) ? fields : []).map(normalizeMatchText).filter(Boolean));

export function matchesPresetItem(item, table) {
    const target = item?.target && typeof item.target === 'object' ? item.target : {};
    const expectedName = normalizeMatchText(target.tableName);
    if (!expectedName || expectedName !== normalizeMatchText(table?.tableName)) return false;
    const actualFields = new Set(normalizeFieldList(table?.headers));
    return normalizeFieldList(target.fields).every(field => actualFields.has(field));
}

export const hasPageCapability = item => !!item?.activatable && !!item?.entry?.mount;
export const hasDisplayCapability = display => !!display?.activatable
    && CONTENT_PRESET_DISPLAY_KINDS.includes(display?.kind)
    && !!display?.entry?.mount
    && Array.isArray(display?.targets)
    && display.targets.length > 0;
export const hasPopupCapability = hasDisplayCapability;

const displayCandidate = display => Object.freeze({ displayId: display.id, itemId: display.id, display, item: display });

function listMatching(presets, valuesOf, capability, toCandidate) {
    const matches = [];
    for (const preset of Array.isArray(presets) ? presets : []) {
        for (const value of Array.isArray(valuesOf(preset)) ? valuesOf(preset) : []) {
            if (!capability(value)) continue;
            const candidate = toCandidate(value, preset);
            if (candidate) matches.push(Object.freeze(candidate));
        }
    }
    return Object.freeze(matches);
}

export const listMatchingPageItems = (presets, table) => listMatching(
    presets, p => p?.items, hasPageCapability,
    (item, preset) => (matchesPresetItem(item, table) ? { presetId: preset.id, itemId: item.id, preset, item } : null),
);

export const matchesDisplayTarget = (display, table) => (Array.isArray(display?.targets) ? display.targets : [])
    .some(target => matchesPresetItem({ target }, table));

export const matchesDisplay = (display, tables) => {
    const list = Array.isArray(tables) ? tables : [];
    return Array.isArray(display?.targets) && display.targets.length > 0
        && display.targets.every(target => list.filter(table => matchesPresetItem({ target }, table)).length === 1);
};

export function listMatchingDisplays(presets, tables) {
    const matches = [];
    for (const preset of Array.isArray(presets) ? presets : []) {
        const displays = (Array.isArray(preset?.displays) ? preset.displays : [])
            .filter(d => hasDisplayCapability(d) && matchesDisplay(d, tables))
            .map(displayCandidate);
        if (displays.length) matches.push(Object.freeze({ presetId: preset.id, preset, displays: Object.freeze(displays) }));
    }
    return Object.freeze(matches);
}

export const listMatchingPopupDisplays = (presets, table) => listMatching(
    presets, p => p?.displays, hasDisplayCapability,
    (display, preset) => (display.targets.length === 1 && matchesDisplayTarget(display, table) ? { presetId: preset.id, ...displayCandidate(display) } : null),
);

export const listMatchingPopupItems = listMatchingPopupDisplays;
export const listMatchingItems = listMatchingPageItems;
