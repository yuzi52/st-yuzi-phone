export const FULLSCREEN_OVERLAY_SETTING_KEY = 'fullscreenOverlay';
export const SCROLLING_BARRAGE_MODEL_ID = 'scrolling-barrage';
export const TABLE_POPUP_MODEL_ID = 'table-popup';
export const INLINE_TABLE_POPUP_MODEL_ID = 'inline-table-popup';

const DEFAULT_OVERLAY_COLOR = '#FFFFFF';
const MAX_OVERLAY_PALETTE_SIZE = 16;
const OVERLAY_AREA_PERCENTS = Object.freeze([25, 50, 75, 100]);
const TABLE_POPUP_SIZE_PRESETS = Object.freeze(['compact', 'normal', 'large']);
const TABLE_POPUP_PLACEMENT_MODES = Object.freeze(['random', 'center']);
const OVERLAY_HEX_COLOR_PATTERN = /^#[0-9A-F]{6}$/i;

export const FULLSCREEN_OVERLAY_DEFAULTS = Object.freeze({
    enabled: false,
    sourceEnabledBySheetKey: Object.freeze({}),
    sourceOrder: Object.freeze([]),
    sourceModelBySheetKey: Object.freeze({}),
    models: Object.freeze({
        [SCROLLING_BARRAGE_MODEL_ID]: Object.freeze({
            maxConcurrent: 3, areaPercent: 75, intervalMs: 1600, durationMs: 8000,
            fontSizePx: 14, opacity: 0.86, eternalEnabled: false,
            palette: Object.freeze(['#FFFFFF']),
        }),
        [INLINE_TABLE_POPUP_MODEL_ID]: Object.freeze({
            columnCount: 2, sizePreset: 'compact', borderRadiusPx: 20,
            backgroundColor: '#FFFFFF', opacity: 0.94,
        }),
        [TABLE_POPUP_MODEL_ID]: Object.freeze({
            maxConcurrent: 1, placementMode: 'center', areaPercent: 25,
            intervalMs: 200, durationMs: 4000, columnCount: 2,
            sizePreset: 'compact', borderRadiusPx: 20, backgroundColor: '#FFFFFF', opacity: 0.94,
        }),
    }),
});

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function cloneDefaults() {
    const models = FULLSCREEN_OVERLAY_DEFAULTS.models;
    return {
        enabled: FULLSCREEN_OVERLAY_DEFAULTS.enabled,
        sourceEnabledBySheetKey: {},
        sourceOrder: [],
        sourceModelBySheetKey: {},
        models: {
            [INLINE_TABLE_POPUP_MODEL_ID]: { ...models[INLINE_TABLE_POPUP_MODEL_ID] },
            [SCROLLING_BARRAGE_MODEL_ID]: { ...models[SCROLLING_BARRAGE_MODEL_ID], palette: [...models[SCROLLING_BARRAGE_MODEL_ID].palette] },
            [TABLE_POPUP_MODEL_ID]: { ...models[TABLE_POPUP_MODEL_ID] },
        },
    };
}

function normalizeRecordEntries(value, transform) {
    if (!isRecord(value)) return {};
    const out = {};
    for (const [rawKey, rawVal] of Object.entries(value)) {
        const key = String(rawKey).trim();
        if (!key) continue;
        const mapped = transform(rawVal);
        if (mapped !== undefined) out[key] = mapped;
    }
    return out;
}

function normalizeSourceOrder(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const out = [];
    for (const rawKey of value) {
        if (typeof rawKey !== 'string') continue;
        const key = rawKey.trim();
        if (key && !seen.has(key)) {
            seen.add(key);
            out.push(key);
        }
    }
    return out;
}

function clampNumber(value, min, max, fallback, integer = false) {
    if (value === null || value === undefined || typeof value === 'boolean'
        || (typeof value === 'string' && !value.trim())) {
        return fallback;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, integer ? Math.round(parsed) : parsed));
}

const normalizeArea = (value, fallback) => (
    OVERLAY_AREA_PERCENTS.includes(Number(value)) ? Number(value) : fallback
);

function asOverlayHexColor(value) {
    if (typeof value !== 'string') return '';
    const normalized = value.trim().toUpperCase();
    return OVERLAY_HEX_COLOR_PATTERN.test(normalized) ? normalized : '';
}

export function normalizeOverlayHexColor(value, fallback) {
    return asOverlayHexColor(value) || asOverlayHexColor(fallback) || DEFAULT_OVERLAY_COLOR;
}

function normalizeOverlayPalette(value) {
    if (!Array.isArray(value)) return [DEFAULT_OVERLAY_COLOR];
    const normalized = [];
    for (const rawColor of value) {
        const color = asOverlayHexColor(rawColor);
        if (!color) continue;
        normalized.push(color);
        if (normalized.length >= MAX_OVERLAY_PALETTE_SIZE) break;
    }
    return normalized.length > 0 ? normalized : [DEFAULT_OVERLAY_COLOR];
}

function pickPaletteEntry(palette, randomFn) {
    const value = Number(randomFn());
    const unit = Number.isFinite(value) ? Math.max(0, Math.min(1 - Number.EPSILON, value)) : 0;
    return palette[Math.floor(unit * palette.length)];
}

export function pickOverlayPaletteColor(palette, previousColor, randomFn = Math.random) {
    const normalizedPalette = normalizeOverlayPalette(palette);
    const sample = typeof randomFn === 'function' ? randomFn : Math.random;
    const selected = pickPaletteEntry(normalizedPalette, sample);
    const previous = asOverlayHexColor(previousColor);
    if (!previous || selected !== previous) return selected;
    const alternatives = normalizedPalette.filter(color => color !== previous);
    return alternatives.length > 0 ? pickPaletteEntry(alternatives, sample) : selected;
}

function normalizeScrollingBarrageModel(value) {
    const source = isRecord(value) ? value : {};
    const d = FULLSCREEN_OVERLAY_DEFAULTS.models[SCROLLING_BARRAGE_MODEL_ID];
    return {
        maxConcurrent: clampNumber(source.maxConcurrent, 1, 6, d.maxConcurrent, true),
        areaPercent: normalizeArea(source.areaPercent, d.areaPercent),
        intervalMs: clampNumber(source.intervalMs, 500, 10000, d.intervalMs, true),
        durationMs: clampNumber(source.durationMs, 4000, 20000, d.durationMs, true),
        fontSizePx: clampNumber(source.fontSizePx, 12, 28, d.fontSizePx, true),
        opacity: clampNumber(source.opacity, 0.3, 1, d.opacity),
        eternalEnabled: source.eternalEnabled === true,
        palette: normalizeOverlayPalette(source.palette),
    };
}

function normalizeTablePopupModel(value) {
    const source = isRecord(value) ? value : {};
    const d = FULLSCREEN_OVERLAY_DEFAULTS.models[TABLE_POPUP_MODEL_ID];
    const placementMode = TABLE_POPUP_PLACEMENT_MODES.includes(source.placementMode) ? source.placementMode : d.placementMode;
    return {
        maxConcurrent: placementMode === 'center' ? 1 : clampNumber(source.maxConcurrent, 1, 6, d.maxConcurrent, true),
        placementMode,
        areaPercent: normalizeArea(source.areaPercent, d.areaPercent),
        intervalMs: clampNumber(source.intervalMs, 0, 2000, d.intervalMs, true),
        durationMs: clampNumber(source.durationMs, 1000, 15000, d.durationMs, true),
        columnCount: clampNumber(source.columnCount, 1, 3, d.columnCount, true),
        sizePreset: TABLE_POPUP_SIZE_PRESETS.includes(source.sizePreset) ? source.sizePreset : d.sizePreset,
        borderRadiusPx: clampNumber(source.borderRadiusPx, 8, 32, d.borderRadiusPx, true),
        backgroundColor: normalizeOverlayHexColor(source.backgroundColor, d.backgroundColor),
        opacity: clampNumber(source.opacity, 0.72, 1, d.opacity),
    };
}

export function normalizeFullscreenOverlaySettings(value) {
    if (!isRecord(value)) return cloneDefaults();
    const models = isRecord(value.models) ? value.models : {};
    const { columnCount, sizePreset, borderRadiusPx, backgroundColor, opacity } = normalizeTablePopupModel(
        models[INLINE_TABLE_POPUP_MODEL_ID] ?? models[TABLE_POPUP_MODEL_ID],
    );
    return {
        enabled: value.enabled === true,
        sourceEnabledBySheetKey: normalizeRecordEntries(value.sourceEnabledBySheetKey, v => (typeof v === 'boolean' ? v : undefined)),
        sourceOrder: normalizeSourceOrder(value.sourceOrder),
        sourceModelBySheetKey: normalizeRecordEntries(value.sourceModelBySheetKey, v => (typeof v === 'string' && v.trim() ? v.trim() : undefined)),
        models: {
            [INLINE_TABLE_POPUP_MODEL_ID]: { columnCount, sizePreset, borderRadiusPx, backgroundColor, opacity },
            [SCROLLING_BARRAGE_MODEL_ID]: normalizeScrollingBarrageModel(models[SCROLLING_BARRAGE_MODEL_ID]),
            [TABLE_POPUP_MODEL_ID]: normalizeTablePopupModel(models[TABLE_POPUP_MODEL_ID]),
        },
    };
}
