import { t } from '../../i18n/index.js';
import { createDebouncedTask } from '../../runtime-manager.js';
import { clampNumber } from '../../utils/object.js';
import { STORAGE_BUDGETS } from '../constants.js';
import { buildButtonStylePageHtml } from '../layout/frame.js';
import { buildToggleCoverPreviewHtml } from '../layout/page-builders/appearance-builders.js';
import { pickImageFile, estimateBase64Bytes } from '../services/media-upload.js';
import { syncPhoneInteractionFeelAttribute } from '../../phone-core/route-motion.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { createSimplePageFactory } from '../ui/page-helpers.js';

export const createButtonStylePage = createSimplePageFactory(renderButtonStylePage);

export function renderButtonStylePage(ctx) {
    const { container, state, render, registerCleanup, pageRuntime, buttonStylePageService } = ctx;
    const { getPhoneSettings, savePhoneSetting, showToast } = buttonStylePageService;
    const readCover = ({ phoneToggleCoverImage } = getPhoneSettings()) => (typeof phoneToggleCoverImage === 'string' ? phoneToggleCoverImage.trim() : '');
    const settings = getPhoneSettings();
    const currentSize = clampNumber(settings.phoneToggleStyleSize, 32, 72, 40);
    const currentShape = String(settings.phoneToggleStyleShape || 'circle') === 'rounded' ? 'rounded' : 'circle';

    container.innerHTML = buildButtonStylePageHtml({
        currentSize,
        currentShape,
        currentCover: readCover(settings),
        floatingToggleEnabled: settings.floatingToggleEnabled !== false,
        floatingToggleUnreadBadgeEnabled: settings.floatingToggleUnreadBadgeEnabled === true,
        phoneInteractionFeelEnabled: settings.phoneInteractionFeelEnabled === true,
    });

    const runtime = pageRuntime && typeof pageRuntime === 'object' ? pageRuntime : null;
    const addCleanup = (cleanup) => {
        if (typeof cleanup !== 'function') return () => {};
        if (runtime?.registerCleanup) return runtime.registerCleanup(cleanup);
        if (typeof registerCleanup === 'function') { registerCleanup(cleanup); return () => {}; }
        return () => {};
    };
    const addListener = (target, type, handler, options) => {
        if (runtime?.addEventListener) return runtime.addEventListener(target, type, handler, options);
        if (!target || typeof target.addEventListener !== 'function' || typeof handler !== 'function') return () => {};
        target.addEventListener(type, handler, options);
        return addCleanup(() => target.removeEventListener(type, handler, options));
    };
    const isPageDisposed = () => {
        if (runtime && typeof runtime.isDisposed === 'function') return runtime.isDisposed();
        return false;
    };
    const isPageActive = () => !isPageDisposed();

    const q = sel => container.querySelector(sel);
    const sizeRange = q('#phone-toggle-style-size-range'), sizeValue = q('#phone-toggle-style-size-value');
    const shapeSelect = q('#phone-toggle-style-shape'), clearBtn = q('#phone-toggle-cover-clear-btn'), preview = q('#phone-toggle-cover-preview');
    const getCurrentShape = () => (shapeSelect?.value === 'circle' ? 'circle' : 'rounded');
    const getCurrentSize = () => clampNumber(Number(sizeRange?.value), 32, 72, currentSize);
    const renderCoverPreview = (shape, coverDataUrl, sizePx = getCurrentSize()) => {
        if (!preview) return;
        preview.style.setProperty('--yuzi-phone-toggle-preview-size', `${clampNumber(sizePx, 32, 72, 40)}px`);
        preview.innerHTML = buildToggleCoverPreviewHtml(shape, coverDataUrl, sizePx);
    };
    const emitToggleStyleUpdated = () => window.dispatchEvent(new CustomEvent('yuzi-phone-toggle-style-updated'));

    const saveToggleSizeDebounced = createDebouncedTask((next) => {
        savePhoneSetting('phoneToggleStyleSize', next);
        emitToggleStyleUpdated();
    }, 180);
    addCleanup(() => saveToggleSizeDebounced.flush?.());

    const setSizeValue = (raw, withToast = false, immediate = false) => {
        const next = clampNumber(raw, 32, 72, 40);
        if (sizeRange) sizeRange.value = String(next);
        if (sizeValue) sizeValue.textContent = `${next}px`;
        if (immediate) {
            saveToggleSizeDebounced.cancel?.();
            savePhoneSetting('phoneToggleStyleSize', next);
            emitToggleStyleUpdated();
        } else {
            saveToggleSizeDebounced(next);
        }
        if (withToast) showToast(container, t`按钮大小已调整为 ${next}px`);
        renderCoverPreview(getCurrentShape(), readCover(), next);
    };

    addListener(q('.phone-nav-back'), 'click', () => { state.mode = 'home'; render(); });
    addListener(sizeRange, 'input', () => {
        setSizeValue(sizeRange.value, false, false);
    });
    addListener(sizeRange, 'change', () => setSizeValue(sizeRange.value, true, true));
    addListener(shapeSelect, 'change', () => {
        const nextShape = getCurrentShape();
        renderCoverPreview(nextShape, readCover());
        savePhoneSetting('phoneToggleStyleShape', nextShape);
        emitToggleStyleUpdated();
        showToast(container, nextShape === 'circle' ? t("按钮已切换为圆形（文字已隐藏）") : t("按钮已切换为长方形"));
    });

    const bindToggle = (sel, key, onMsg, offMsg, onAfter) => {
        const input = q(sel);
        addListener(input, 'change', () => {
            if (!(input instanceof HTMLInputElement)) return;
            savePhoneSetting(key, input.checked);
            onAfter?.(input.checked);
            showToast(container, input.checked ? onMsg : offMsg);
        });
    };
    bindToggle('#phone-floating-toggle-enabled', 'floatingToggleEnabled', t("悬浮入口已显示"), t("悬浮入口已隐藏"), emitToggleStyleUpdated);
    bindToggle('#phone-floating-toggle-unread-badge-enabled', 'floatingToggleUnreadBadgeEnabled', t("已开启未读红点与弹跳"), t("已关闭未读红点与弹跳"));
    bindToggle('#phone-interaction-feel-enabled', 'phoneInteractionFeelEnabled', t("已开启交互手感"), t("已关闭交互手感"), (enabled) => {
        syncPhoneInteractionFeelAttribute(null, { phoneInteractionFeelEnabled: enabled });
    });

    addListener(q('#phone-toggle-position-reset-btn'), 'click', () => {
        window.dispatchEvent(new CustomEvent('yuzi-phone-toggle-position-reset'));
        showToast(container, t("悬浮按钮位置已重置"));
    });

    addListener(q('#phone-toggle-cover-upload-btn'), 'click', () => {
        pickImageFile((dataUrl) => {
            if (!isPageActive()) return;
            const safeDataUrl = String(dataUrl || '').trim();
            if (!safeDataUrl) { showToast(container, t("封面读取失败：空数据"), true); return; }
            if (estimateBase64Bytes(safeDataUrl) > STORAGE_BUDGETS.toggleCoverBytes) {
                showToast(container, t`按钮封面过大（>${Math.round(STORAGE_BUDGETS.toggleCoverBytes / 1024 / 1024)}MB）`, true);
                return;
            }
            savePhoneSetting('phoneToggleCoverImage', safeDataUrl);
            emitToggleStyleUpdated();
            renderCoverPreview(getCurrentShape(), safeDataUrl, getCurrentSize());
            if (clearBtn instanceof HTMLButtonElement) clearBtn.disabled = false;
            showToast(container, t("按钮封面已更新"));
        }, {
            runtime,
            compress: false,
            maxSizeMB: 8,
            cropTitle: t("裁剪悬浮按钮图片"),
            cropDescription: t("可自由调整按钮封面区域，建议保留主体在中心位置。"),
            cropPreset: getCurrentShape() === 'circle' ? 'toggle-cover-circle' : 'toggle-cover-rounded',
            onError: (msg) => {
                if (!isPageActive()) return;
                showToast(container, msg || t("按钮封面上传失败"), true);
            },
        });
    });

    addListener(clearBtn, 'click', () => {
        showConfirmDialog(container, t("清除按钮封面？"), t("清除后恢复毛玻璃按钮。"), () => {
            if (!isPageActive()) return;
            savePhoneSetting('phoneToggleCoverImage', null);
            emitToggleStyleUpdated();
            renderCoverPreview(getCurrentShape(), null);
            if (clearBtn instanceof HTMLButtonElement) clearBtn.disabled = true;
            showToast(container, t("按钮封面已清除"));
        }, t("清除"), t("取消"), runtime);
    });

    addCleanup(bindSettingsGroupedControls(container, runtime));
}
