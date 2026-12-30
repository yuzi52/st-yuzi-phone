import { listPhysicalPresetTables } from './snapshot.js';
import { hasDisplayCapability, matchesPresetItem } from './matcher.js';

export const CONTENT_PRESET_DISPLAY_SOURCE_ID = 'content-preset-display';
const text = value => String(value ?? '').trim();

export function contentPresetDisplayModelId(presetId, displayId) {
    const preset = text(presetId);
    const display = text(displayId);
    return preset && display ? `${CONTENT_PRESET_DISPLAY_SOURCE_ID}:${encodeURIComponent(preset)}:${encodeURIComponent(display)}` : '';
}

function resolveTargetSheetKeys(display, tables) {
    if (!hasDisplayCapability(display)) return null;
    const sheetKeys = [];
    for (const target of display.targets) {
        const matches = tables.filter(entry => matchesPresetItem({ target }, entry.table));
        if (matches.length !== 1) return null;
        sheetKeys.push(matches[0].sheetKey);
    }
    return sheetKeys;
}

export function buildActiveContentPresetDisplayDirectory(rawData, popupByTable = new Map()) {
    const bindings = popupByTable instanceof Map ? popupByTable : new Map(Object.entries(popupByTable || {}));
    const tables = bindings.size > 0 ? listPhysicalPresetTables(rawData) : [];
    const singleBySheetKey = new Map();
    const virtualSources = [];
    const byModelId = new Map();

    for (const [originSheetKey, binding] of bindings) {
        const presetId = text(binding?.presetId);
        if (!presetId) continue;
        for (const display of Array.isArray(binding?.displays) ? binding.displays : []) {
            const modelId = contentPresetDisplayModelId(presetId, display?.id);
            if (!modelId || byModelId.has(modelId)) continue;
            const targetSheetKeys = resolveTargetSheetKeys(display, tables);
            if (!targetSheetKeys || !targetSheetKeys.includes(originSheetKey)) continue;
            if (!targetSheetKeys.every(key => text(bindings.get(key)?.presetId) === presetId)) continue;

            const entry = Object.freeze({
                modelId, presetId, displayId: text(display.id), display, targetSheetKeys: Object.freeze([...targetSheetKeys]),
            });
            byModelId.set(modelId, entry);
            if (targetSheetKeys.length === 1) {
                const list = singleBySheetKey.get(targetSheetKeys[0]) || [];
                list.push(entry);
                singleBySheetKey.set(targetSheetKeys[0], list);
                continue;
            }
            virtualSources.push(Object.freeze({
                sheetKey: modelId,
                tableName: text(display.name) || text(display.id),
                sourceId: CONTENT_PRESET_DISPLAY_SOURCE_ID,
                sourceKind: CONTENT_PRESET_DISPLAY_SOURCE_ID,
                modelId,
                modelIds: Object.freeze([modelId]),
                customDisplay: entry,
                targetSheetKeys: entry.targetSheetKeys,
            }));
        }
    }

    for (const [sheetKey, list] of singleBySheetKey) singleBySheetKey.set(sheetKey, Object.freeze([...list]));
    return Object.freeze({ singleBySheetKey, virtualSources: Object.freeze(virtualSources), byModelId });
}
