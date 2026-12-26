import { t } from '../../../i18n/index.js';
import {
    PHONE_CONTAINER_SIZE_LIMITS,
    constrainPosition,
    defaultSettings,
    getPhoneSettings,
    savePhoneSettingsPatch,
    subscribePhoneSettingsUpdates,
} from '../../../settings.js';
import { showToast } from '../../ui/toast.js';

export const PHONE_WINDOW_SIZE_PRESETS = Object.freeze([
    Object.freeze({
        id: 'compact',
        get label() { return t('小窗'); },
        width: 280,
        height: 596,
    }),
    Object.freeze({
        id: 'phone',
        get label() { return t('正常手机'); },
        width: 375,
        height: 790,
    }),
    Object.freeze({
        id: 'tablet',
        get label() { return t('平板'); },
        width: 560,
        height: 820,
    }),
]);

const PRESET_MATCH_TOLERANCE_PX = 20;

export function getPhoneWindowSizePresetById(presetId) {
    const id = String(presetId || '').trim();
    return PHONE_WINDOW_SIZE_PRESETS.find((item) => item.id === id) || null;
}

export function getCurrentWindowSizeMetrics(settings = getPhoneSettings()) {
    const rawW = Number(settings?.phoneContainerWidth);
    const rawH = Number(settings?.phoneContainerHeight);
    const width = Number.isFinite(rawW) && rawW > 0 ? Math.round(rawW) : defaultSettings.phoneContainerWidth;
    const height = Number.isFinite(rawH) && rawH > 0 ? Math.round(rawH) : defaultSettings.phoneContainerHeight;
    return { width, height };
}

export function resolveWindowSizePresetId(settings = getPhoneSettings()) {
    const { width, height } = getCurrentWindowSizeMetrics(settings);
    for (const preset of PHONE_WINDOW_SIZE_PRESETS) {
        if (Math.abs(width - preset.width) <= PRESET_MATCH_TOLERANCE_PX
            && Math.abs(height - preset.height) <= PRESET_MATCH_TOLERANCE_PX) {
            return preset.id;
        }
    }
    return '';
}

export function clampWindowSizeForViewport(targetWidth, targetHeight, viewport = globalThis.window) {
    const widthLimit = PHONE_CONTAINER_SIZE_LIMITS.width;
    const heightLimit = PHONE_CONTAINER_SIZE_LIMITS.height;
    const vw = Number.isFinite(viewport?.innerWidth) && viewport.innerWidth > 0
        ? Math.max(widthLimit.min, Math.floor(viewport.innerWidth - 16))
        : widthLimit.max;
    const vh = Number.isFinite(viewport?.innerHeight) && viewport.innerHeight > 0
        ? Math.max(heightLimit.min, Math.floor(viewport.innerHeight - 16))
        : heightLimit.max;

    const width = Math.max(widthLimit.min, Math.min(widthLimit.max, vw, Math.round(Number(targetWidth) || defaultSettings.phoneContainerWidth)));
    const height = Math.max(heightLimit.min, Math.min(heightLimit.max, vh, Math.round(Number(targetHeight) || defaultSettings.phoneContainerHeight)));
    return { width, height };
}

export function applyWindowSizePreset(presetId, { viewport = globalThis.window, documentRef = globalThis.document } = {}) {
    const preset = getPhoneWindowSizePresetById(presetId);
    if (!preset) return null;

    const { width, height } = clampWindowSizeForViewport(preset.width, preset.height, viewport);
    const settings = getPhoneSettings();
    const phoneEl = documentRef?.getElementById?.('yuzi-phone-standalone') || null;
    const currentLeft = phoneEl
        ? (parseInt(phoneEl.style.left, 10) || phoneEl.getBoundingClientRect?.().left || 0)
        : (Number.isFinite(Number(settings?.phoneContainerX)) ? Number(settings.phoneContainerX) : 20);
    const currentTop = phoneEl
        ? (parseInt(phoneEl.style.top, 10) || phoneEl.getBoundingClientRect?.().top || 0)
        : (Number.isFinite(Number(settings?.phoneContainerY)) ? Number(settings.phoneContainerY) : 20);

    const constrained = constrainPosition(currentLeft, currentTop, width, height);

    if (phoneEl instanceof HTMLElement) {
        phoneEl.classList.add('yuzi-phone-size-animating');
        phoneEl.style.width = `${width}px`;
        phoneEl.style.height = `${height}px`;
        phoneEl.style.left = `${constrained.x}px`;
        phoneEl.style.top = `${constrained.y}px`;
        const clearTimer = viewport?.setTimeout || globalThis.setTimeout;
        if (typeof clearTimer === 'function') {
            clearTimer(() => phoneEl.classList.remove('yuzi-phone-size-animating'), 280);
        }
    }

    savePhoneSettingsPatch({
        phoneContainerX: constrained.x,
        phoneContainerY: constrained.y,
        phoneContainerWidth: width,
        phoneContainerHeight: height,
    });

    try {
        viewport?.dispatchEvent?.(new CustomEvent('yuzi-phone-window-size-changed', {
            detail: { presetId: preset.id, width, height },
        }));
    } catch { /* ignore in non-DOM test envs */ }

    return { presetId: preset.id, label: preset.label, width, height, x: constrained.x, y: constrained.y };
}

export function buildWindowSizePresetButtonsHtml(activePresetId = resolveWindowSizePresetId()) {
    return PHONE_WINDOW_SIZE_PRESETS.map((preset) => (
        `<button type="button" class="phone-ios-seg-item" data-window-size-preset="${preset.id}" aria-pressed="${preset.id === activePresetId ? 'true' : 'false'}">${preset.label}</button>`
    )).join('');
}

export function setupWindowSizePresetSettings(container) {
    if (!(container instanceof HTMLElement)) return () => {};

    const syncUi = () => {
        const settings = getPhoneSettings();
        const activeId = resolveWindowSizePresetId(settings);
        const { width, height } = getCurrentWindowSizeMetrics(settings);
        container.querySelectorAll('[data-window-size-preset]').forEach((btn) => {
            btn.setAttribute('aria-pressed', String(btn.dataset.windowSizePreset === activeId));
        });
        container.querySelectorAll('[data-window-size-current-label]').forEach((el) => {
            el.textContent = `${width}×${height}`;
        });
    };

    const onClick = (event) => {
        const button = event.target?.closest?.('[data-window-size-preset]');
        if (!(button instanceof HTMLElement) || !container.contains(button)) return;
        const presetId = String(button.dataset.windowSizePreset || '').trim();
        const applied = applyWindowSizePreset(presetId);
        if (!applied) return;
        syncUi();
        showToast(container, t`已切换为${applied.label}（${applied.width}×${applied.height}）`);
    };

    container.addEventListener('click', onClick);
    const unsub = subscribePhoneSettingsUpdates((detail) => {
        const key = String(detail?.key || '');
        if (!key || key === 'phoneContainerWidth' || key === 'phoneContainerHeight') {
            syncUi();
        }
    });
    syncUi();

    return () => {
        container.removeEventListener('click', onClick);
        unsub?.();
    };
}
