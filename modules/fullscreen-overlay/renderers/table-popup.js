import { t } from '../../i18n/index.js';
import { createTablePopupCard } from './table-popup-card.js';
import { FULLSCREEN_OVERLAY_DEFAULTS, TABLE_POPUP_MODEL_ID } from '../settings.js';
import {
    FULLSCREEN_SAFE_BOTTOM_PERCENT,
    SAFE_TOP_PERCENT,
    createRendererController,
    normalizeModelRuntimeSettings,
    readViewport,
    setCssVars,
    toUnitRandom,
} from './renderer-kit.js';

export const TABLE_POPUP_RENDERER_ID = TABLE_POPUP_MODEL_ID;
export const DEFAULT_TABLE_POPUP_RUNTIME_SETTINGS = FULLSCREEN_OVERLAY_DEFAULTS.models[TABLE_POPUP_MODEL_ID];

const SAFE_MARGIN_PX = 12;
const POSITION_ATTEMPTS = 8;
const ENTRY_HANDOFF_MS = 180;

export function normalizeTablePopupRuntimeSettings(value = {}) {
    return normalizeModelRuntimeSettings(TABLE_POPUP_MODEL_ID, value);
}

function normalizeItems(batch) {
    return (Array.isArray(batch?.items) ? batch.items : [])
        .map((item) => {
            const source = item && typeof item === 'object' ? item : {};
            return {
                ...source,
                kind: String(source.kind || '').trim(),
                conversationId: String(source.conversationId || '').trim(),
                senderName: String(source.senderName || '').trim(),
                avatarAssetId: String(source.avatarAssetId || '').trim(),
                text: String(source.text || '').trim(),
                cells: (Array.isArray(source.cells) ? source.cells : []).map((cell, index) => ({
                    label: String(cell?.label ?? '').trim() || t`字段 ${index + 1}`,
                    value: String(cell?.value ?? ''),
                })),
            };
        })
        .filter(item => (item.kind === 'message-notification' ? Boolean(item.text) : item.cells.length > 0));
}

function overlaps(left, right) {
    return !(left.right <= right.left || left.left >= right.right || left.bottom <= right.top || left.top >= right.bottom);
}

function releaseSilently(releaseFn) {
    if (!releaseFn) return;
    try { Promise.resolve(releaseFn()).catch(() => {}); } catch {}
}

export function createTablePopupRenderer(options = {}) {
    const ctrl = createRendererController(options, 'createTablePopupRenderer');
    const documentRef = options.documentRef || globalThis.document;
    const random = options.random || Math.random;
    const acquireMediaRender = typeof options.acquireMediaRender === 'function' ? options.acquireMediaRender : null;
    const onNotificationClick = typeof options.onNotificationClick === 'function' ? options.onNotificationClick : null;
    const onError = typeof options.onError === 'function' ? options.onError : () => {};
    const activeRecords = new Set();

    const findPlacement = (width, height, settings, viewport) => {
        const safeWidth = Math.max(1, viewport.width - (SAFE_MARGIN_PX * 2));
        const safeHeight = Math.max(1, viewport.height - (SAFE_MARGIN_PX * 2));
        const fitScale = Math.min(1, safeWidth / width, safeHeight / height);
        const renderedWidth = width * fitScale;
        const renderedHeight = height * fitScale;
        const maxLeft = Math.max(SAFE_MARGIN_PX, viewport.width - renderedWidth - SAFE_MARGIN_PX);
        const safeTop = Math.max(SAFE_MARGIN_PX, viewport.height * (SAFE_TOP_PERCENT / 100));
        const screenMaxTop = Math.max(safeTop, viewport.height - renderedHeight - SAFE_MARGIN_PX);
        const areaBottom = viewport.height * ((settings.areaPercent === 100 ? FULLSCREEN_SAFE_BOTTOM_PERCENT : settings.areaPercent) / 100);
        const fitsArea = renderedHeight <= Math.max(1, areaBottom - safeTop);
        const maxTop = Math.max(safeTop, Math.min(screenMaxTop, areaBottom - (fitsArea ? renderedHeight : SAFE_MARGIN_PX)));

        if (settings.placementMode === 'center') {
            const left = Math.max(SAFE_MARGIN_PX, Math.min(maxLeft, (viewport.width - renderedWidth) / 2));
            const top = settings.areaPercent === 25
                ? SAFE_MARGIN_PX
                : Math.max(safeTop, Math.min(screenMaxTop, safeTop + ((areaBottom - safeTop - renderedHeight) / 2)));
            return { left, top, fitScale, rect: { left, top, right: left + renderedWidth, bottom: top + renderedHeight } };
        }

        for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt += 1) {
            const left = SAFE_MARGIN_PX + ((maxLeft - SAFE_MARGIN_PX) * toUnitRandom(random));
            const top = safeTop + ((maxTop - safeTop) * toUnitRandom(random));
            const rect = { left, top, right: left + renderedWidth, bottom: top + renderedHeight };
            if ([...activeRecords].every(record => !overlaps(rect, record.rect))) {
                return { left, top, fitScale, rect };
            }
        }
        return null;
    };

    const tryEmit = (item, batch, settings, appearance) => {
        if (activeRecords.size >= settings.maxConcurrent) return null;
        const layer = ctrl.getLayer();
        if (!layer) return null;
        const viewport = readViewport(documentRef);
        const card = createTablePopupCard(documentRef, item, settings, viewport);
        const { element } = card;
        appearance?.apply(element, card.avatar);
        layer.appendChild(element);

        const measured = element.getBoundingClientRect?.() || {};
        const width = Math.max(1, Number(measured.width) || Math.min(viewport.width * 0.88, 560));
        const height = Math.max(1, Number(measured.height) || 120);
        const placement = findPlacement(width, height, settings, viewport);
        if (!placement) {
            element.remove();
            return null;
        }

        setCssVars(element, {
            '--yuzi-phone-fullscreen-overlay-popup-left': `${placement.left}px`,
            '--yuzi-phone-fullscreen-overlay-popup-top': `${placement.top}px`,
            '--yuzi-phone-fullscreen-overlay-popup-fit-scale': placement.fitScale,
            '--yuzi-phone-fullscreen-overlay-popup-enter-scale': placement.fitScale * 0.96,
            '--yuzi-phone-fullscreen-overlay-popup-exit-scale': placement.fitScale * 0.98,
        });
        element.setAttribute?.('data-source-id', String(batch?.sourceId || ''));
        element.setAttribute?.('data-sheet-key', String(batch?.sheetKey || ''));

        let onActivate = null;
        let onKeyDown = null;
        const record = {
            element,
            rect: placement.rect,
            timer: null,
            releaseMedia: null,
            finished: false,
            finish() {
                if (record.finished) return;
                record.finished = true;
                record.timer?.cancel();
                appearance?.dispose();
                releaseSilently(record.releaseMedia);
                record.releaseMedia = null;
                if (onActivate) element.removeEventListener?.('click', onActivate);
                if (onKeyDown) element.removeEventListener?.('keydown', onKeyDown);
                onActivate = onKeyDown = null;
                element.removeEventListener?.('animationend', record.finish);
                element.remove();
                activeRecords.delete(record);
                ctrl.notifyStateChange();
            },
        };

        if (item.kind === 'message-notification' && onNotificationClick && item.conversationId) {
            element.classList?.add?.('is-clickable');
            element.setAttribute?.('role', 'button');
            element.setAttribute?.('tabindex', '0');
            element.setAttribute?.('title', t('点击查看会话'));
            onActivate = (event) => {
                if (record.finished) return;
                event?.preventDefault?.();
                event?.stopPropagation?.();
                try { onNotificationClick(item); }
                catch (error) { onError(error, { action: 'notification.click', sourceId: batch?.sourceId }); }
                record.finish();
            };
            onKeyDown = (event) => {
                if (event?.key === 'Enter' || event?.key === ' ') onActivate?.(event);
            };
            element.addEventListener?.('click', onActivate);
            element.addEventListener?.('keydown', onKeyDown);
        }

        activeRecords.add(record);
        element.addEventListener?.('animationend', record.finish);
        record.timer = ctrl.createManagedTimer(record.finish, settings.durationMs);

        if (card.avatar && item.avatarAssetId && acquireMediaRender) {
            Promise.resolve(acquireMediaRender(item.avatarAssetId)).then((render) => {
                if (!render?.url) return;
                const release = typeof render.release === 'function' ? render.release : null;
                if (record.finished) return releaseSilently(release);
                record.releaseMedia = release;
                const image = documentRef.createElement('img');
                image.alt = '';
                image.src = render.url;
                card.avatar.replaceChildren?.(image);
            }).catch(error => onError(error, { action: 'notification-avatar.load', sourceId: batch?.sourceId }));
        }
        return record;
    };

    const waitForEmission = async (item, batch, signal, playGeneration) => {
        let appearance = null;
        if (options.prepareAppearance) {
            try { appearance = await options.prepareAppearance(item, batch); }
            catch (error) { onError(error, { action: 'notification-appearance.load', sourceId: batch?.sourceId }); }
        }
        while (!ctrl.isDisposed() && ctrl.getGeneration() === playGeneration && !signal?.aborted) {
            if (!ctrl.isPaused()) {
                const settings = normalizeTablePopupRuntimeSettings(options.getSettings());
                const record = tryEmit(item, batch, settings, appearance);
                if (record) return { record, settings };
            }
            if (!await ctrl.waitForStateChange(signal, playGeneration)) break;
        }
        appearance?.dispose();
        return null;
    };

    const clear = () => {
        if (ctrl.isDisposed()) return;
        ctrl.bumpGeneration();
        ctrl.cancelAllTimers();
        for (const record of [...activeRecords]) record.finish();
        ctrl.notifyStateChange();
    };

    return Object.freeze({
        id: TABLE_POPUP_RENDERER_ID,
        async play(batch, context = {}) {
            if (ctrl.isDisposed()) return { status: 'disposed', emittedCount: 0 };
            const items = normalizeItems(batch);
            const { signal } = context;
            const playGeneration = ctrl.getGeneration();
            let emittedCount = 0;

            for (let index = 0; index < items.length; index += 1) {
                const emission = await waitForEmission(items[index], batch, signal, playGeneration);
                if (!emission) break;
                emittedCount += 1;
                if (index < items.length - 1 && !await ctrl.waitForDelay(emission.settings.intervalMs, signal, playGeneration)) break;
            }
            if (emittedCount === items.length && items.length > 0) {
                await ctrl.waitForDelay(ENTRY_HANDOFF_MS, signal, playGeneration);
            }
            return { status: ctrl.resolvePlayStatus(playGeneration, signal), emittedCount };
        },
        clear,
        pause: ctrl.pause,
        resume: ctrl.resume,
        refreshSettings: ctrl.notifyStateChange,
        dispose() {
            if (ctrl.isDisposed()) return;
            clear();
            ctrl.markDisposed();
            ctrl.notifyStateChange();
        },
        getActiveCount: () => activeRecords.size,
        isPaused: ctrl.isPaused,
        isDisposed: ctrl.isDisposed,
    });
}
