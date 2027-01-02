import { t } from '../../../i18n/index.js';
import { clampNumber, loadImage, normalizeCoverage, normalizeCropRect } from './core.js';
import { getPhoneTemporaryLayerHost, mountPhoneTemporaryLayer } from '../../../phone-core/shell-temporary-layer-host.js';

export function mountPhoneImageCropOverlay(overlay, onClose = null) {
    if (!getPhoneTemporaryLayerHost()) return null;
    return mountPhoneTemporaryLayer(overlay, onClose);
}

const centeredRect = (w, h) => normalizeCropRect({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });

function buildInitialCropRect(preset, naturalWidth, naturalHeight, coverage = 0.78) {
    const safePreset = String(preset || '').trim();
    const safeCoverage = normalizeCoverage(coverage);
    const centeredAspect = (aspectRatio, frameCoverage = safeCoverage) => {
        const ratio = Number(aspectRatio);
        if (!Number.isFinite(ratio) || ratio <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
            const s = clampNumber(frameCoverage, 0.5, 0.92, 0.72);
            return centeredRect(s, s);
        }
        const cap = clampNumber(frameCoverage, 0.52, 0.94, 0.78);
        const imageRatio = naturalWidth / naturalHeight;
        let w = cap, h = (w * imageRatio) / ratio;
        if (h > cap) { h = cap; w = (h * ratio) / imageRatio; }
        return centeredRect(w, h);
    };

    if (['icon', 'button-cover', 'toggle-cover'].includes(safePreset)) {
        const size = clampNumber(safeCoverage, 0.5, 0.92, 0.72);
        return centeredRect(size, size);
    }
    if (safePreset === 'toggle-cover-circle') return centeredAspect(1, 0.8);
    if (safePreset === 'toggle-cover-rounded') return centeredAspect(2.6, 0.88);
    if (safePreset === 'background') {
        const isPortrait = naturalHeight > naturalWidth;
        return centeredRect(isPortrait ? 0.88 : 0.92, isPortrait ? 0.84 : 0.78);
    }
    const size = clampNumber(safeCoverage, 0.52, 0.9, 0.78);
    return centeredRect(size, size);
}

function computeNextCropRect(startRect, dragType, dx, dy, constraints = {}) {
    const minW = clampNumber(constraints.minW, 0.02, 0.95, 0.08);
    const minH = clampNumber(constraints.minH, 0.02, 0.95, 0.08);
    const s = normalizeCropRect(startRect, { minW, minH });
    if (dragType === 'move') {
        return {
            x: clampNumber(s.x + dx, 0, Math.max(0, 1 - s.w), s.x),
            y: clampNumber(s.y + dy, 0, Math.max(0, 1 - s.h), s.y),
            w: s.w,
            h: s.h,
        };
    }
    const type = String(dragType);
    let left = s.x + (type.includes('w') ? dx : 0);
    let right = s.x + s.w + (type.includes('e') ? dx : 0);
    let top = s.y + (type.includes('n') ? dy : 0);
    let bottom = s.y + s.h + (type.includes('s') ? dy : 0);

    const clampAxis = (start, end, minSpan, adjustStart) => {
        if (end - start < minSpan) { if (adjustStart) start = end - minSpan; else end = start + minSpan; }
        start = Math.max(0, start); end = Math.min(1, end);
        if (end - start < minSpan) { if (adjustStart) start = Math.max(0, end - minSpan); else end = Math.min(1, start + minSpan); }
        return [start, end];
    };
    [left, right] = clampAxis(left, right, minW, type.includes('w'));
    [top, bottom] = clampAxis(top, bottom, minH, type.includes('n'));
    return normalizeCropRect({ x: left, y: top, w: right - left, h: bottom - top }, { minW, minH });
}

function buildCropDataUrl(sourceImage, cropRect) {
    const naturalWidth = Number(sourceImage?.naturalWidth || sourceImage?.width || 0);
    const naturalHeight = Number(sourceImage?.naturalHeight || sourceImage?.height || 0);
    if (naturalWidth <= 0 || naturalHeight <= 0) throw new Error(t("图片尺寸无效，无法裁剪"));
    const safeRect = normalizeCropRect(cropRect, { minW: Math.max(0.02, 24 / naturalWidth), minH: Math.max(0.02, 24 / naturalHeight) });
    const sw = Math.max(1, Math.round(safeRect.w * naturalWidth));
    const sh = Math.max(1, Math.round(safeRect.h * naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = sw; canvas.height = sh;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error(t("无法创建裁剪画布"));
    ctx.drawImage(sourceImage, Math.max(0, Math.round(safeRect.x * naturalWidth)), Math.max(0, Math.round(safeRect.y * naturalHeight)), sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL('image/png');
}

export async function compressDataUrl(rawDataUrl, { maxWidth = 1440, maxHeight = 1440, quality = 0.82 } = {}) {
    const img = await loadImage(rawDataUrl);
    const srcW = Number(img.naturalWidth || img.width || 0), srcH = Number(img.naturalHeight || img.height || 0);
    if (srcW <= 0 || srcH <= 0) return rawDataUrl;
    const ratio = Math.min(1, maxWidth / srcW, maxHeight / srcH);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(srcW * ratio));
    canvas.height = Math.max(1, Math.round(srcH * ratio));
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return rawDataUrl;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = canvas.toDataURL('image/webp', clampNumber(quality, 0.5, 0.92, 0.82));
    return typeof webp === 'string' && webp.startsWith('data:image/webp')
        ? webp : canvas.toDataURL('image/jpeg', clampNumber(quality, 0.5, 0.9, 0.82));
}

export function createCropRuntimeAdapter(runtime) {
    const safeRuntime = runtime && typeof runtime === 'object' ? runtime : null;
    const cleanups = new Set();
    const track = (disposer) => {
        if (typeof disposer !== 'function') return () => {};
        let done = false;
        const wrapped = () => {
            if (done) return;
            done = true;
            cleanups.delete(wrapped);
            disposer();
        };
        cleanups.add(wrapped);
        return wrapped;
    };

    return {
        addEventListener(target, type, handler, options) {
            if (!target || typeof target.addEventListener !== 'function' || typeof handler !== 'function') return () => {};
            if (safeRuntime?.addEventListener) {
                const off = safeRuntime.addEventListener(target, type, handler, options);
                return track(typeof off === 'function' ? off : () => target.removeEventListener(type, handler, options));
            }
            target.addEventListener(type, handler, options);
            return track(() => target.removeEventListener(type, handler, options));
        },
        setTimeout(callback, delay) {
            let cancel = () => {};
            const wrappedCallback = (...args) => {
                cleanups.delete(cancel);
                callback?.(...args);
            };
            if (safeRuntime?.setTimeout) {
                const id = safeRuntime.setTimeout(wrappedCallback, delay);
                if (id !== null && id !== undefined) {
                    cancel = track(() => (safeRuntime.clearTimeout ? safeRuntime.clearTimeout(id) : window.clearTimeout(id)));
                }
                return id;
            }
            const id = window.setTimeout(wrappedCallback, delay);
            cancel = track(() => window.clearTimeout(id));
            return id;
        },
        requestAnimationFrame(callback) {
            let cancel = () => {};
            const wrappedCallback = (...args) => {
                cleanups.delete(cancel);
                callback?.(...args);
            };
            if (safeRuntime?.requestAnimationFrame) {
                const id = safeRuntime.requestAnimationFrame(wrappedCallback);
                if (id !== null && id !== undefined) {
                    cancel = track(() => (safeRuntime.cancelAnimationFrame ? safeRuntime.cancelAnimationFrame(id) : window.cancelAnimationFrame(id)));
                }
                return id;
            }
            const id = window.requestAnimationFrame(wrappedCallback);
            cancel = track(() => window.cancelAnimationFrame(id));
            return id;
        },
        registerCleanup(cleanup) {
            if (typeof cleanup !== 'function') return () => {};
            if (safeRuntime?.registerCleanup) {
                const unregister = safeRuntime.registerCleanup(cleanup);
                return track(typeof unregister === 'function' ? unregister : () => {});
            }
            return track(cleanup);
        },
        isDisposed() {
            return !!safeRuntime?.isDisposed?.();
        },
        cleanupAll() {
            [...cleanups].forEach((cleanup) => { try { cleanup(); } catch {} });
            cleanups.clear();
        },
    };
}

export async function openImageCropDialog(rawDataUrl, options = {}) {
    const sourceImage = await loadImage(rawDataUrl);
    const runtime = createCropRuntimeAdapter(options.runtime || options.pageRuntime);
    if (runtime.isDisposed()) return null;

    const title = String(options.cropTitle || t("裁剪图片")).trim() || t("裁剪图片");
    const description = String(options.cropDescription || t("拖动裁剪框与边缘圆点，确认后再保存。")).trim();
    const preset = String(options.cropPreset || '').trim();
    const initialCoverage = normalizeCoverage(options.cropInitialCoverage);
    const showFullImageButton = options.showCropFullImageButton !== false;
    const fullImageButtonText = String(options.cropFullImageButtonText || t("全图")).trim() || t("全图");

    const handlesHtml = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
        .map(h => `<span class="phone-image-crop-handle" data-handle="${h}"></span>`).join('');
    const overlay = document.createElement('div');
    overlay.className = 'phone-image-crop-overlay';
    overlay.innerHTML = `<div class="phone-image-crop-dialog" role="dialog" aria-modal="true">
        <div class="phone-image-crop-head"><div class="phone-image-crop-title"></div><div class="phone-image-crop-desc"></div></div>
        <div class="phone-image-crop-stage-wrap"><div class="phone-image-crop-stage">
            <img class="phone-image-crop-image" alt="${t`待裁剪图片`}">
            <div class="phone-image-crop-box">
                <div class="phone-image-crop-grid">
                    <span class="phone-image-crop-guideline is-vertical is-one"></span><span class="phone-image-crop-guideline is-vertical is-two"></span>
                    <span class="phone-image-crop-guideline is-horizontal is-one"></span><span class="phone-image-crop-guideline is-horizontal is-two"></span>
                </div>
                ${handlesHtml}
            </div>
        </div></div>
        <div class="phone-image-crop-meta"></div>
        <div class="phone-image-crop-actions">
            <div class="phone-image-crop-actions-secondary">
                <button type="button" class="phone-settings-btn phone-image-crop-reset">${t`重置`}</button>
                ${showFullImageButton ? '<button type="button" class="phone-settings-btn phone-image-crop-full"></button>' : ''}
            </div>
            <div class="phone-image-crop-actions-main">
                <button type="button" class="phone-settings-btn phone-image-crop-cancel">${t`取消`}</button>
                <button type="button" class="phone-settings-btn phone-settings-btn-primary phone-image-crop-confirm">${t`确认裁剪`}</button>
            </div>
        </div>
    </div>`;

    const q = sel => overlay.querySelector(sel);
    const imageEl = q('.phone-image-crop-image'), stageEl = q('.phone-image-crop-stage');
    const boxEl = q('.phone-image-crop-box'), metaEl = q('.phone-image-crop-meta'), fullBtn = q('.phone-image-crop-full');
    if (q('.phone-image-crop-title')) q('.phone-image-crop-title').textContent = title;
    if (q('.phone-image-crop-desc')) q('.phone-image-crop-desc').textContent = description;
    if (fullBtn) fullBtn.textContent = fullImageButtonText;
    if (imageEl instanceof HTMLImageElement) imageEl.src = rawDataUrl;

    const naturalWidth = Number(sourceImage.naturalWidth || sourceImage.width || 0);
    const naturalHeight = Number(sourceImage.naturalHeight || sourceImage.height || 0);
    const constraints = {
        minW: Math.max(0.04, Math.min(0.4, 48 / Math.max(1, naturalWidth))),
        minH: Math.max(0.04, Math.min(0.4, 48 / Math.max(1, naturalHeight))),
    };

    let cropRect = buildInitialCropRect(preset, naturalWidth, naturalHeight, initialCoverage);
    let displayRect = null, dragState = null, resolvePromise, isClosed = false, unmountOverlay = () => {};
    const isDialogActive = () => !isClosed && !runtime.isDisposed();

    const renderCropBox = () => {
        if (!isDialogActive() || !(boxEl instanceof HTMLElement) || !(metaEl instanceof HTMLElement) || !displayRect) return;
        Object.assign(boxEl.style, {
            left: `${displayRect.left + cropRect.x * displayRect.width}px`,
            top: `${displayRect.top + cropRect.y * displayRect.height}px`,
            width: `${cropRect.w * displayRect.width}px`,
            height: `${cropRect.h * displayRect.height}px`,
        });
        metaEl.textContent = t`裁剪区域：${Math.max(1, Math.round(cropRect.w * naturalWidth))} × ${Math.max(1, Math.round(cropRect.h * naturalHeight))}px`;
    };

    const syncDisplayRect = () => {
        if (!isDialogActive()) return;
        if (!(stageEl instanceof HTMLElement) || !(imageEl instanceof HTMLImageElement)) return;
        const stageBox = stageEl.getBoundingClientRect(), imageBox = imageEl.getBoundingClientRect();
        if (imageBox.width <= 0 || imageBox.height <= 0) return;
        displayRect = { left: imageBox.left - stageBox.left, top: imageBox.top - stageBox.top, width: imageBox.width, height: imageBox.height };
        renderCropBox();
    };

    const stopDragging = () => { dragState = null; overlay.classList.remove('is-dragging'); };
    const startDragging = (type, event) => {
        if (!isDialogActive() || !displayRect) return;
        dragState = { type, startX: event.clientX, startY: event.clientY, startRect: { ...cropRect } };
        overlay.classList.add('is-dragging');
        event.preventDefault();
    };
    const closeDialog = (result) => {
        if (isClosed) return;
        isClosed = true;
        stopDragging(); runtime.cleanupAll(); unmountOverlay();
        overlay.classList.remove('is-visible');
        try { overlay.remove(); } catch {}
        resolvePromise(result);
    };

    runtime.addEventListener(boxEl, 'pointerdown', (event) => {
        const handle = event.target instanceof HTMLElement ? event.target.closest('.phone-image-crop-handle') : null;
        if (handle) { const type = String(handle.dataset.handle || '').trim(); if (type) { event.stopPropagation(); startDragging(type, event); } return; }
        startDragging('move', event);
    });
    runtime.addEventListener(q('.phone-image-crop-reset'), 'click', () => {
        if (!isDialogActive()) return;
        cropRect = buildInitialCropRect(preset, naturalWidth, naturalHeight, initialCoverage);
        renderCropBox();
    });
    if (fullBtn) runtime.addEventListener(fullBtn, 'click', () => {
        if (!isDialogActive()) return;
        cropRect = normalizeCropRect({ x: 0, y: 0, w: 1, h: 1 }, constraints);
        renderCropBox();
    });
    runtime.addEventListener(q('.phone-image-crop-cancel'), 'click', () => closeDialog(null));
    runtime.addEventListener(overlay, 'click', e => { if (e.target === overlay) closeDialog(null); });
    runtime.addEventListener(q('.phone-image-crop-confirm'), 'click', () => {
        if (!isDialogActive()) return;
        try { closeDialog(buildCropDataUrl(sourceImage, cropRect)); }
        catch (error) { closeDialog(Promise.reject(error)); }
    });

    const resultPromise = new Promise((resolve) => { resolvePromise = resolve; });
    if (runtime.isDisposed()) return null;
    unmountOverlay = mountPhoneImageCropOverlay(overlay, () => { if (!isClosed) closeDialog(null); });
    if (!unmountOverlay) { runtime.cleanupAll(); return null; }

    runtime.addEventListener(window, 'pointermove', (event) => {
        if (!isDialogActive() || !dragState || !displayRect) return;
        cropRect = computeNextCropRect(
            dragState.startRect, dragState.type,
            (event.clientX - dragState.startX) / Math.max(1, displayRect.width),
            (event.clientY - dragState.startY) / Math.max(1, displayRect.height),
            constraints,
        );
        renderCropBox();
    });
    runtime.addEventListener(window, 'pointerup', stopDragging);
    runtime.addEventListener(window, 'pointercancel', stopDragging);
    runtime.addEventListener(window, 'keydown', (e) => { if (isDialogActive() && e.key === 'Escape') { e.preventDefault(); closeDialog(null); } });
    runtime.addEventListener(window, 'resize', syncDisplayRect);
    runtime.registerCleanup(() => { unmountOverlay(); overlay.remove(); });

    const scheduleSync = () => {
        runtime.requestAnimationFrame(syncDisplayRect);
        runtime.setTimeout(() => { if (isDialogActive()) syncDisplayRect(); }, 30);
    };
    runtime.requestAnimationFrame(() => {
        if (!isDialogActive()) return;
        overlay.classList.add('is-visible');
        syncDisplayRect();
        runtime.setTimeout(() => { if (isDialogActive()) syncDisplayRect(); }, 30);
    });
    if (imageEl instanceof HTMLImageElement) {
        if (imageEl.complete) runtime.requestAnimationFrame(syncDisplayRect);
        else runtime.addEventListener(imageEl, 'load', () => { if (isDialogActive()) scheduleSync(); }, { once: true });
    }
    return await resultPromise;
}
