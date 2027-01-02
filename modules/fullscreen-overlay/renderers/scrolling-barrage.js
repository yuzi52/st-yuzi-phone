import {
    FULLSCREEN_OVERLAY_DEFAULTS,
    SCROLLING_BARRAGE_MODEL_ID,
    pickOverlayPaletteColor,
} from '../settings.js';
import {
    FULLSCREEN_SAFE_BOTTOM_PERCENT,
    SAFE_TOP_PERCENT,
    createRendererController,
    normalizeModelRuntimeSettings,
    readViewport,
    setCssVars,
} from './renderer-kit.js';

export const SCROLLING_BARRAGE_RENDERER_ID = SCROLLING_BARRAGE_MODEL_ID;
export const DEFAULT_SCROLLING_BARRAGE_RUNTIME_SETTINGS =
    FULLSCREEN_OVERLAY_DEFAULTS.models[SCROLLING_BARRAGE_MODEL_ID];

const MAX_TRACK_COUNT = 6;
// 轨道只约束入口占用；完整动画记录另设固定上限，避免慢速配置无限堆积 DOM。
const MAX_ACTIVE_BARRAGE_COUNT = MAX_TRACK_COUNT * 3;
const TEXT_ENTRY_BUFFER_EM = 2;

export function normalizeScrollingBarrageRuntimeSettings(value = {}) {
    return normalizeModelRuntimeSettings(SCROLLING_BARRAGE_MODEL_ID, value);
}

function normalizeItems(batch) {
    return (Array.isArray(batch?.items) ? batch.items : [])
        .map(item => (item && typeof item === 'object'
            ? { ...item, text: String(item.text ?? '').trim() }
            : { text: String(item ?? '').trim() }))
        .filter(item => item.text);
}

function estimateTextWidthPx(text, fontSizePx) {
    const fontSize = Math.max(1, Number(fontSizePx) || 1);
    const glyphWidth = Array.from(String(text || '')).reduce((total, ch) => (
        total + (/\s/u.test(ch) ? fontSize * 0.35 : (/[\u0000-\u00ff]/u.test(ch) ? fontSize * 0.62 : fontSize))
    ), 0);
    return Math.max(fontSize, glyphWidth + (fontSize * TEXT_ENTRY_BUFFER_EM));
}

function readElementWidthOnce(element) {
    if (typeof element?.getBoundingClientRect === 'function') {
        try {
            const width = Number(element.getBoundingClientRect()?.width);
            return Number.isFinite(width) && width > 0 ? width : null;
        } catch {
            return null;
        }
    }
    for (const prop of ['offsetWidth', 'scrollWidth']) {
        if (element && prop in element) {
            const width = Number(element[prop]);
            return Number.isFinite(width) && width > 0 ? width : null;
        }
    }
    return null;
}

function calculateTrackReleaseDelayMs(elementWidth, settings, documentRef) {
    const travelDistance = readViewport(documentRef).width + (elementWidth * 1.1);
    return Math.min(settings.durationMs, Math.max(0, settings.durationMs * (elementWidth / travelDistance)));
}

export function createScrollingBarrageRenderer(options = {}) {
    const ctrl = createRendererController(options, 'createScrollingBarrageRenderer');
    const documentRef = options.documentRef || globalThis.document;
    const random = options.random || Math.random;
    const onError = typeof options.onError === 'function' ? options.onError : () => {};
    const animationTimeoutPaddingMs = Math.max(0, Number(options.animationTimeoutPaddingMs ?? 1000) || 0);

    const activeRecords = new Set();
    const trackOwners = new Map();
    let trackCursor = 0;
    let lastColor = null;
    let loopController = null;
    let loopBatch = null;

    const readRawSettings = () => {
        try { return options.getSettings(); }
        catch (error) { onError(error, { phase: 'read-settings' }); return {}; }
    };

    const readSettings = () => {
        try { return normalizeScrollingBarrageRuntimeSettings(readRawSettings()); }
        catch (error) { onError(error, { phase: 'normalize-settings' }); return normalizeScrollingBarrageRuntimeSettings(); }
    };

    const isLoopEligible = (batch) => {
        const raw = readRawSettings();
        if (raw?.enabled === false || readSettings().eternalEnabled !== true) return false;
        const sheetKey = batch?.sheetKey;
        if (!sheetKey) return true;
        const modelMap = raw?.sourceModelBySheetKey;
        if (modelMap && typeof modelMap === 'object' && !Array.isArray(modelMap)) {
            const configuredModel = typeof modelMap[sheetKey] === 'string' ? modelMap[sheetKey].trim() : '';
            if (configuredModel && configuredModel !== SCROLLING_BARRAGE_MODEL_ID) return false;
        }
        const enabledMap = raw?.sourceEnabledBySheetKey;
        if (!enabledMap || typeof enabledMap !== 'object' || Array.isArray(enabledMap)) return true;
        if (typeof enabledMap[sheetKey] === 'boolean') return enabledMap[sheetKey];
        return batch.defaultEnabled === true;
    };

    const getEnabledTrackSlots = (settings) => {
        const count = Math.min(MAX_TRACK_COUNT, Math.max(1, Number(settings.maxConcurrent) || 1));
        return count === 1
            ? [0]
            : Array.from({ length: count }, (_, i) => Math.round((i * (MAX_TRACK_COUNT - 1)) / (count - 1)));
    };

    const acquireTrack = (trackSlots) => {
        trackCursor %= trackSlots.length;
        for (let offset = 0; offset < trackSlots.length; offset += 1) {
            const slotIndex = (trackCursor + offset) % trackSlots.length;
            const trackSlot = trackSlots[slotIndex];
            if (trackOwners.has(trackSlot)) continue;
            trackCursor = (slotIndex + 1) % trackSlots.length;
            return trackSlot;
        }
        return null;
    };

    const waitForEmissionOpportunity = async (signal, playGeneration) => {
        while (!ctrl.isDisposed() && ctrl.getGeneration() === playGeneration && !signal?.aborted) {
            const settings = readSettings();
            if (!ctrl.isPaused() && activeRecords.size < MAX_ACTIVE_BARRAGE_COUNT
                && getEnabledTrackSlots(settings).some(slot => !trackOwners.has(slot))) {
                return settings;
            }
            if (!await ctrl.waitForStateChange(signal)) return null;
        }
        return null;
    };

    const waitForTrackHandoff = async (record, signal, playGeneration) => {
        while (record && !record.trackReleased && !ctrl.isDisposed() && ctrl.getGeneration() === playGeneration && !signal?.aborted) {
            if (!await ctrl.waitForStateChange(signal)) return false;
        }
        return Boolean(record?.trackReleased);
    };

    const emit = (item, batch, settings) => {
        const layer = ctrl.getLayer();
        if (!layer || typeof documentRef?.createElement !== 'function') return null;
        const track = acquireTrack(getEnabledTrackSlots(settings));
        if (track === null) return null;

        const element = documentRef.createElement('div');
        element.className = 'yuzi-phone-fullscreen-overlay-barrage';
        element.textContent = item.text;
        element.dataset.yuziPhoneOverlaySource = String(batch.sourceId || '');
        const color = pickOverlayPaletteColor(settings.palette, lastColor, random);
        lastColor = color;
        const bottomPercent = settings.areaPercent === 100 ? FULLSCREEN_SAFE_BOTTOM_PERCENT : settings.areaPercent;
        const topPercent = SAFE_TOP_PERCENT + ((bottomPercent - SAFE_TOP_PERCENT) * (track / (MAX_TRACK_COUNT - 1)));
        setCssVars(element, {
            '--yuzi-phone-fullscreen-overlay-duration': `${settings.durationMs}ms`,
            '--yuzi-phone-fullscreen-overlay-font-size': `${settings.fontSizePx}px`,
            '--yuzi-phone-fullscreen-overlay-opacity': settings.opacity,
            '--yuzi-phone-fullscreen-overlay-color': color,
            '--yuzi-phone-fullscreen-overlay-track-top': `${topPercent}%`,
        });

        const record = {
            element,
            track,
            entryTimer: null,
            fallbackTimer: null,
            finished: false,
            trackReleased: false,
            releaseTrack() {
                if (record.trackReleased) return;
                record.trackReleased = true;
                if (trackOwners.get(track) === record) trackOwners.delete(track);
                ctrl.notifyStateChange();
            },
            finish() {
                if (record.finished) return;
                record.finished = true;
                element.removeEventListener?.('animationend', handleAnimationEnd);
                record.entryTimer?.cancel();
                record.fallbackTimer?.cancel();
                element.remove?.();
                activeRecords.delete(record);
                record.releaseTrack();
                ctrl.notifyStateChange();
            },
        };
        const handleAnimationEnd = (event) => {
            if (!event?.target || event.target === element) record.finish();
        };

        element.addEventListener?.('animationend', handleAnimationEnd);
        layer.appendChild(element);
        // 只在 append 后读取一次实际宽度；无测量能力时才退回纯文本估算。
        const elementWidth = readElementWidthOnce(element) ?? estimateTextWidthPx(item.text, settings.fontSizePx);
        activeRecords.add(record);
        trackOwners.set(track, record);
        record.entryTimer = ctrl.createManagedTimer(record.releaseTrack, calculateTrackReleaseDelayMs(elementWidth, settings, documentRef));
        record.fallbackTimer = ctrl.createManagedTimer(record.finish, settings.durationMs + animationTimeoutPaddingMs);
        return record;
    };

    const playBatch = async (batch, signal) => {
        if (ctrl.isDisposed()) return { status: 'disposed', emittedCount: 0, completed: false };
        const items = normalizeItems(batch);
        const playGeneration = ctrl.getGeneration();
        const batchRecords = [];
        let emittedCount = 0;

        for (let index = 0; index < items.length; index += 1) {
            const settings = await waitForEmissionOpportunity(signal, playGeneration);
            if (!settings) break;
            const record = emit(items[index], batch, settings);
            if (!record) break;
            batchRecords.push(record);
            emittedCount += 1;
            if (index < items.length - 1 && !await ctrl.waitForDelay(settings.intervalMs, signal)) break;
        }

        await waitForTrackHandoff(batchRecords[batchRecords.length - 1], signal, playGeneration);
        const status = ctrl.resolvePlayStatus(playGeneration, signal);
        return { status, emittedCount, completed: status === 'completed' && emittedCount === items.length };
    };

    const stopLoop = () => {
        const controller = loopController;
        loopController = null;
        loopBatch = null;
        if (!controller) return false;
        controller.abort('loop-stopped');
        return true;
    };

    const startLoop = (batch) => {
        if (!isLoopEligible(batch)) return false;
        const controller = new AbortController();
        loopController = controller;
        loopBatch = batch;
        void (async () => {
            while (!ctrl.isDisposed() && loopController === controller && !controller.signal.aborted && isLoopEligible(batch)) {
                const result = await playBatch(batch, controller.signal);
                if (!result.completed) return;
            }
        })().catch(error => onError(error, { phase: 'eternal-loop' })).finally(() => {
            if (loopController === controller) {
                loopController = null;
                loopBatch = null;
            }
        });
        return true;
    };

    const clearActive = () => {
        for (const record of [...activeRecords]) record.finish();
    };

    const reset = (markDisposed = false) => {
        if (ctrl.isDisposed()) return;
        stopLoop();
        if (markDisposed) ctrl.markDisposed();
        ctrl.bumpGeneration();
        ctrl.cancelAllTimers();
        clearActive();
        ctrl.notifyStateChange();
        if (markDisposed) lastColor = null;
    };

    return {
        id: SCROLLING_BARRAGE_RENDERER_ID,
        async play(batch, context = {}) {
            stopLoop();
            const result = await playBatch(batch, context.signal);
            if (result.completed && isLoopEligible(batch)) startLoop(batch);
            return { status: result.status, emittedCount: result.emittedCount };
        },
        stopLoop,
        clear: () => reset(false),
        pause: ctrl.pause,
        resume: ctrl.resume,
        refreshSettings() {
            if (ctrl.isDisposed()) return;
            if (loopBatch && !isLoopEligible(loopBatch)) stopLoop();
            ctrl.notifyStateChange();
        },
        dispose: () => reset(true),
        getActiveCount: () => activeRecords.size,
        isPaused: ctrl.isPaused,
        isDisposed: ctrl.isDisposed,
    };
}
