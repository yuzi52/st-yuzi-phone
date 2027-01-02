import { t } from '../i18n/index.js';
import { listPhysicalPresetTables } from './snapshot.js';
import { hasDisplayCapability, hasPageCapability, matchesPresetItem, normalizeMatchText } from './matcher.js';

const text = value => String(value ?? '').trim();
const asBindings = value => (value instanceof Map ? value : new Map(Object.entries(value || {})));
const fieldList = value => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
const canvasesOf = value => (Array.isArray(value?.imageGeneration?.canvases) ? value.imageGeneration.canvases : []);

function readonlyMap(entries) {
    const result = new Map(entries);
    const rejectMutation = () => { throw new TypeError(t("内容预设生图使用方目录是只读的")); };
    for (const name of ['set', 'delete', 'clear']) {
        Object.defineProperty(result, name, { configurable: false, enumerable: false, value: rejectMutation, writable: false });
    }
    return Object.freeze(result);
}

function validCanvasForTarget(source, target) {
    const canvas = source && typeof source === 'object' ? source : {};
    const ids = fieldList(canvas.stableIdentityFields);
    const prompts = fieldList(canvas.promptFields);
    const targetFields = new Set(fieldList(target?.fields).map(normalizeMatchText));
    return !!text(canvas.tableName) && !!text(canvas.canvas) && ids.length > 0 && prompts.length > 0
        && normalizeMatchText(canvas.tableName) === normalizeMatchText(target?.tableName)
        && [...ids, ...prompts].every(f => targetFields.has(normalizeMatchText(f)));
}

const frozenCanvas = source => Object.freeze({
    tableName: text(source.tableName),
    stableIdentityFields: Object.freeze(fieldList(source.stableIdentityFields)),
    canvas: text(source.canvas),
    promptFields: Object.freeze(fieldList(source.promptFields)),
});

function resolveDisplayTargets(display, tables) {
    if (!hasDisplayCapability(display)) return null;
    const resolved = [];
    const seen = new Set();
    for (const target of display.targets) {
        const matches = tables.filter(entry => matchesPresetItem({ target }, entry.table));
        if (matches.length !== 1 || seen.has(matches[0].sheetKey)) return null;
        seen.add(matches[0].sheetKey);
        resolved.push(Object.freeze({ target, sheetKey: matches[0].sheetKey }));
    }
    return Object.freeze(resolved);
}

export function buildActiveContentPresetImageGenerationDirectory(
    rawData, records = [], pageByTable = new Map(), popupByTable = new Map(), bottomByTable = new Map(),
) {
    const pages = asBindings(pageByTable);
    const popups = asBindings(popupByTable);
    const bottoms = asBindings(bottomByTable);
    const tables = pages.size > 0 || popups.size > 0 || bottoms.size > 0 ? listPhysicalPresetTables(rawData) : [];
    const tableBySheetKey = new Map(tables.map(entry => [entry.sheetKey, entry]));
    const recordsById = new Map();
    for (const r of Array.isArray(records) ? records : []) {
        const id = text(r?.id);
        if (id && !recordsById.has(id)) recordsById.set(id, r);
    }

    const bySheetKey = new Map();
    const seenBySheetKey = new Map();
    const addRegistration = (sheetKey, source, canvas) => {
        const identity = [
            source.presetId, source.itemId ? 'item' : 'display', source.itemId || source.displayId,
            canvas.tableName, canvas.canvas, ...canvas.stableIdentityFields, ...canvas.promptFields,
        ].map(normalizeMatchText).join('\u001F');
        const seen = seenBySheetKey.get(sheetKey) || new Set();
        if (seen.has(identity)) return;
        seen.add(identity);
        seenBySheetKey.set(sheetKey, seen);
        const list = bySheetKey.get(sheetKey) || [];
        list.push(Object.freeze({ ...source, canvas }));
        bySheetKey.set(sheetKey, list);
    };

    const registerItemBindings = (bindings) => {
        for (const [sheetKey, binding] of bindings) {
            if (binding?.kind === 'builtin') continue;
            const table = tableBySheetKey.get(sheetKey);
            const presetId = text(binding?.presetId);
            const itemId = text(binding?.itemId);
            const item = recordsById.get(presetId)?.items?.find(v => text(v?.id) === itemId);
            if (!table || !hasPageCapability(item) || !matchesPresetItem(item, table.table)) continue;
            for (const c of canvasesOf(item)) {
                if (validCanvasForTarget(c, item.target)) addRegistration(sheetKey, { presetId, itemId }, frozenCanvas(c));
            }
        }
    };
    registerItemBindings(pages);
    registerItemBindings(bottoms);

    for (const [presetId, record] of recordsById) {
        for (const display of Array.isArray(record?.displays) ? record.displays : []) {
            if (display?.kind !== 'inline') continue;
            const targets = resolveDisplayTargets(display, tables);
            if (!targets || !targets.every(({ sheetKey }) => text(popups.get(sheetKey)?.presetId) === presetId)) continue;
            for (const c of canvasesOf(display)) {
                const target = targets.find(({ target: t0 }) => normalizeMatchText(t0.tableName) === normalizeMatchText(c?.tableName));
                if (target && validCanvasForTarget(c, target.target)) {
                    addRegistration(target.sheetKey, { presetId, displayId: text(display.id) }, frozenCanvas(c));
                }
            }
        }
    }

    return Object.freeze({
        bySheetKey: readonlyMap([...bySheetKey.entries()].map(([k, list]) => [k, Object.freeze([...list])])),
    });
}
