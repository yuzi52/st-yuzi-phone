import { t } from '../../i18n/index.js';
import { escapeHtmlAttr } from '../../utils/dom-escape.js';
import { asArray, createCleanupBag } from './page-helpers.js';

export const MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE = 16;
export const DEFAULT_FULLSCREEN_OVERLAY_PALETTE = Object.freeze(['#FFFFFF']);

const asIndex = (value) => {
    const index = Number.parseInt(String(value ?? ''), 10);
    return Number.isInteger(index) && index >= 0 ? index : -1;
};

export function normalizeHexColor(value) {
    const text = String(value ?? '').trim();
    const shortMatch = text.match(/^#?([\da-f]{3})$/iu);
    if (shortMatch) {
        return `#${shortMatch[1].split('').map(c => c + c).join('').toUpperCase()}`;
    }
    const fullMatch = text.match(/^#?([\da-f]{6})$/iu);
    return fullMatch ? `#${fullMatch[1].toUpperCase()}` : null;
}

export function normalizeFullscreenOverlayPalette(value, maxSize = MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE) {
    const safeMax = Math.max(1, Math.min(
        MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE,
        Number.parseInt(String(maxSize ?? ''), 10) || MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE,
    ));
    const colors = asArray(value).map(normalizeHexColor).filter(Boolean).slice(0, safeMax);
    return colors.length > 0 ? colors : [...DEFAULT_FULLSCREEN_OVERLAY_PALETTE];
}

export const isEyeDropperSupported = (scope = globalThis) => typeof scope?.EyeDropper === 'function';

export async function requestEyeDropperColor(currentColor, scope = globalThis) {
    const fallbackColor = normalizeHexColor(currentColor) || DEFAULT_FULLSCREEN_OVERLAY_PALETTE[0];
    if (!isEyeDropperSupported(scope)) return { ok: true, changed: false, color: fallbackColor, reason: 'unsupported' };
    try {
        const result = await new scope.EyeDropper().open();
        const nextColor = normalizeHexColor(result?.sRGBHex);
        if (!nextColor) return { ok: true, changed: false, color: fallbackColor, reason: 'invalid_result' };
        return { ok: true, changed: nextColor !== fallbackColor, color: nextColor, reason: '' };
    } catch (error) {
        return { ok: true, changed: false, color: fallbackColor, reason: error?.name === 'AbortError' ? 'cancelled' : 'failed' };
    }
}

function buildColorRowHtml({ color, eyeDropperSupported, rowClass = '', rowAttr = '', indexHtml = '', swatchTitle, inputAttr, inputAria, hexAttr, hexAria, eyeAttr, eyeAria, deleteHtml = '' }) {
    return `<div class="phone-fullscreen-overlay-color-row${rowClass ? ` ${rowClass}` : ''}"${rowAttr}>
        ${indexHtml}
        <label class="phone-fullscreen-overlay-color-swatch" title="${escapeHtmlAttr(swatchTitle)}">
            <input type="color" value="${escapeHtmlAttr(color)}" ${inputAttr} aria-label="${escapeHtmlAttr(inputAria)}">
            <span style="--yuzi-phone-fullscreen-overlay-swatch:${escapeHtmlAttr(color)}"></span>
        </label>
        <input type="text" class="phone-settings-input phone-fullscreen-overlay-color-hex" value="${escapeHtmlAttr(color)}" maxlength="7" spellcheck="false" inputmode="text" ${hexAttr} aria-label="${escapeHtmlAttr(hexAria)}">
        <button type="button" class="phone-settings-btn phone-fullscreen-overlay-icon-btn" ${eyeAttr} title="${escapeHtmlAttr(eyeDropperSupported ? t("吸取界面颜色") : t("当前浏览器不支持吸管取色"))}" aria-label="${escapeHtmlAttr(eyeAria)}"${eyeDropperSupported ? '' : ' disabled'}>◉</button>
        ${deleteHtml}
    </div>`;
}

export function buildFullscreenOverlayColorRowsHtml(palette, options = {}) {
    const colors = normalizeFullscreenOverlayPalette(palette);
    const eyeDropperSupported = options.eyeDropperSupported === true;
    return colors.map((color, index) => buildColorRowHtml({
        color,
        eyeDropperSupported,
        rowAttr: ` data-fullscreen-overlay-color-row="${index}"`,
        indexHtml: `<span class="phone-fullscreen-overlay-color-index">${index + 1}</span>`,
        swatchTitle: t`选择颜色`,
        inputAttr: `data-fullscreen-overlay-color-input="${index}"`,
        inputAria: t`选择第 ${index + 1} 种弹幕颜色`,
        hexAttr: `data-fullscreen-overlay-color-hex="${index}"`,
        hexAria: t`第 ${index + 1} 种弹幕颜色 HEX`,
        eyeAttr: `data-fullscreen-overlay-eyedropper="${index}"`,
        eyeAria: t`吸取第 ${index + 1} 种弹幕颜色`,
        deleteHtml: `<button type="button" class="phone-settings-btn phone-settings-btn-danger phone-fullscreen-overlay-icon-btn" data-fullscreen-overlay-color-delete="${index}" aria-label="${escapeHtmlAttr(t`删除第 ${index + 1} 种弹幕颜色`)}"${colors.length <= 1 ? ' disabled' : ''}>×</button>`,
    })).join('');
}

export function buildFullscreenOverlaySingleColorHtml(value, options = {}) {
    return buildColorRowHtml({
        color: normalizeHexColor(value) || DEFAULT_FULLSCREEN_OVERLAY_PALETTE[0],
        eyeDropperSupported: options.eyeDropperSupported === true,
        rowClass: 'phone-fullscreen-overlay-single-color-row',
        swatchTitle: t`选择背景色`,
        inputAttr: 'data-fullscreen-overlay-single-color-input',
        inputAria: t`选择弹窗背景色`,
        hexAttr: 'data-fullscreen-overlay-single-color-hex',
        hexAria: t`弹窗背景色 HEX`,
        eyeAttr: 'data-fullscreen-overlay-single-eyedropper',
        eyeAria: t`吸取弹窗背景色`,
    });
}

function reportEyeDropperReason(reason, showToast) {
    if (reason === 'unsupported') showToast(t("当前浏览器不支持吸管取色。"), true);
    else if (reason === 'failed') showToast(t("吸管取色失败，请重试。"), true);
}

const syncSwatch = (colorInput, color) => {
    colorInput.value = color;
    colorInput.parentElement?.querySelector('span')?.style.setProperty('--yuzi-phone-fullscreen-overlay-swatch', color);
};

export function createFullscreenOverlayColorControl({
    container,
    pageRuntime,
    getPalette = () => DEFAULT_FULLSCREEN_OVERLAY_PALETTE,
    onPaletteChange = () => {},
    showToast = () => {},
    scope = globalThis,
} = {}) {
    const bag = createCleanupBag({ runtime: pageRuntime });
    let disposed = false;
    const currentPalette = () => normalizeFullscreenOverlayPalette(getPalette());
    const emit = next => { if (!disposed) onPaletteChange(normalizeFullscreenOverlayPalette(next)); };
    const readIndex = (el, attr) => asIndex(el?.getAttribute?.(attr));

    const updateColor = (index, value, input = null) => {
        const palette = currentPalette();
        const color = normalizeHexColor(value);
        if (index < 0 || index >= palette.length || !color) {
            if (input) input.value = palette[index] || DEFAULT_FULLSCREEN_OVERLAY_PALETTE[0];
            showToast(t("请输入有效的 HEX 颜色，例如 #FFFFFF。"), true);
            return;
        }
        palette[index] = color;
        emit(palette);
    };

    const colorInputs = container?.querySelectorAll?.('[data-fullscreen-overlay-color-input]') || [];
    const hexInputs = container?.querySelectorAll?.('[data-fullscreen-overlay-color-hex]') || [];
    colorInputs.forEach(input => bag.bind(input, 'change', () => updateColor(readIndex(input, 'data-fullscreen-overlay-color-input'), input.value, input)));
    hexInputs.forEach(input => bag.bind(input, 'change', () => updateColor(readIndex(input, 'data-fullscreen-overlay-color-hex'), input.value, input)));
    (container?.querySelectorAll?.('[data-fullscreen-overlay-eyedropper]') || []).forEach((button) => {
        bag.bind(button, 'click', async () => {
            const index = readIndex(button, 'data-fullscreen-overlay-eyedropper');
            const palette = currentPalette();
            if (index < 0 || index >= palette.length) return;
            const result = await requestEyeDropperColor(palette[index], scope);
            if (disposed || result.changed !== true) { reportEyeDropperReason(result.reason, showToast); return; }
            palette[index] = result.color;
            emit(palette);
        });
    });
    (container?.querySelectorAll?.('[data-fullscreen-overlay-color-delete]') || []).forEach((button) => {
        bag.bind(button, 'click', () => {
            const palette = currentPalette();
            const index = readIndex(button, 'data-fullscreen-overlay-color-delete');
            if (palette.length <= 1 || index < 0 || index >= palette.length) return;
            palette.splice(index, 1);
            emit(palette);
        });
    });
    bag.bind(container?.querySelector?.('#phone-fullscreen-overlay-add-color'), 'click', () => {
        const palette = currentPalette();
        if (palette.length >= MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE) {
            showToast(t`最多可以添加 ${MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE} 种颜色。`, true);
            return;
        }
        emit([...palette, DEFAULT_FULLSCREEN_OVERLAY_PALETTE[0]]);
    });
    bag.bind(container?.querySelector?.('#phone-fullscreen-overlay-reset-palette'), 'click', () => emit(DEFAULT_FULLSCREEN_OVERLAY_PALETTE));

    return Object.freeze({
        refresh() {
            if (disposed) return;
            const palette = currentPalette();
            colorInputs.forEach(input => syncSwatch(input, palette[readIndex(input, 'data-fullscreen-overlay-color-input')]));
            hexInputs.forEach((input) => {
                if (input !== globalThis.document?.activeElement) input.value = palette[readIndex(input, 'data-fullscreen-overlay-color-hex')];
            });
        },
        dispose() { disposed = true; bag.dispose(); },
    });
}

export function createFullscreenOverlaySingleColorControl({
    container,
    pageRuntime,
    getColor = () => DEFAULT_FULLSCREEN_OVERLAY_PALETTE[0],
    onColorChange = () => {},
    showToast = () => {},
    scope = globalThis,
} = {}) {
    const bag = createCleanupBag({ runtime: pageRuntime });
    let disposed = false;
    const currentColor = () => normalizeHexColor(getColor()) || DEFAULT_FULLSCREEN_OVERLAY_PALETTE[0];
    const updateColor = (value, input = null) => {
        const color = normalizeHexColor(value);
        if (!color) {
            if (input) input.value = currentColor();
            showToast(t("请输入有效的 HEX 颜色，例如 #FFFFFF。"), true);
            return;
        }
        if (!disposed) onColorChange(color);
    };

    const colorInput = container?.querySelector?.('[data-fullscreen-overlay-single-color-input]');
    const hexInput = container?.querySelector?.('[data-fullscreen-overlay-single-color-hex]');
    bag.bind(colorInput, 'change', () => updateColor(colorInput.value, colorInput));
    bag.bind(hexInput, 'change', () => updateColor(hexInput.value, hexInput));
    bag.bind(container?.querySelector?.('[data-fullscreen-overlay-single-eyedropper]'), 'click', async () => {
        const result = await requestEyeDropperColor(currentColor(), scope);
        if (disposed || result.changed !== true) { reportEyeDropperReason(result.reason, showToast); return; }
        onColorChange(result.color);
    });

    return Object.freeze({
        refresh() {
            if (disposed) return;
            const color = currentColor();
            if (colorInput) syncSwatch(colorInput, color);
            if (hexInput && hexInput !== globalThis.document?.activeElement) hexInput.value = color;
        },
        dispose() { disposed = true; bag.dispose(); },
    });
}
