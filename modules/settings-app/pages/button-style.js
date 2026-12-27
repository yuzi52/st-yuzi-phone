import { t } from '../../i18n/index.js';
import { createDebouncedTask } from '../../runtime-manager.js';
import { escapeHtmlAttr } from '../../utils/dom-escape.js';
import { clampNumber } from '../../utils/object.js';
import { STORAGE_BUDGETS } from '../constants.js';
import { buildButtonStylePageHtml } from '../layout/frame.js';
import { pickImageFile, estimateBase64Bytes } from '../services/media-upload.js';
import { PHONE_ICONS } from '../../phone-home/icons.js';
import { syncPhoneInteractionFeelAttribute } from '../../phone-core/route-motion.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';

function buildToggleCoverPreviewHtml(shape, coverDataUrl, sizePx = 40) {
    const safeShape = String(shape || 'circle') === 'rounded' ? 'rounded' : 'circle';
    const safeCover = String(coverDataUrl || '').trim();
    const safeSize = clampNumber(sizePx, 32, 72, 40);
    const coverStyle = safeCover
        ? `background-image:url('${escapeHtmlAttr(safeCover)}');`
        : '';
    const stateClass = safeCover ? 'has-cover' : 'no-cover';
    const shapeClass = safeShape === 'circle' ? 'is-circle' : 'is-rounded';
    const textHtml = safeShape === 'circle' || safeCover
        ? ''
        : `<span class="phone-toggle-preview-text">${t("玉子")}</span>`;

    return `
        <div class="phone-toggle-preview-shell">
            <div class="phone-toggle-preview-button ${shapeClass} ${stateClass}"
                style="${coverStyle}--yuzi-phone-toggle-preview-size:${escapeHtmlAttr(safeSize)}px;"
                role="img"
                aria-label="${safeCover ? t("按钮封面预览") : t("毛玻璃按钮预览")}">
                <span class="phone-toggle-preview-icon">${PHONE_ICONS.phone || ''}</span>
                ${textHtml}
            </div>
        </div>
    `;
}

export function createButtonStylePage(ctx) {
    return {
        mount() {
            renderButtonStylePage(ctx);
        },
        update() {
            renderButtonStylePage(ctx);
        },
        dispose() {},
    };
}

export function renderButtonStylePage(ctx) {
    const {
        container,
        state,
        render,
        registerCleanup,
        pageRuntime,
        buttonStylePageService,
    } = ctx;
    const getPhoneSettings = buttonStylePageService.getPhoneSettings;
    const savePhoneSetting = buttonStylePageService.savePhoneSetting;
    const showToast = buttonStylePageService.showToast;

    const readCover = ({ phoneToggleCoverImage } = getPhoneSettings()) =>
        typeof phoneToggleCoverImage === 'string' ? phoneToggleCoverImage.trim() : '';
    const settings = getPhoneSettings();
    const currentSize = clampNumber(settings.phoneToggleStyleSize, 32, 72, 40);
    const currentShape = String(settings.phoneToggleStyleShape || 'circle') === 'rounded' ? 'rounded' : 'circle';
    const floatingToggleEnabled = settings.floatingToggleEnabled !== false;
    const floatingToggleUnreadBadgeEnabled = settings.floatingToggleUnreadBadgeEnabled === true;
    const phoneInteractionFeelEnabled = settings.phoneInteractionFeelEnabled === true;

    container.innerHTML = buildButtonStylePageHtml({
        currentSize,
        currentShape,
        currentCover: readCover(settings),
        floatingToggleEnabled,
        floatingToggleUnreadBadgeEnabled,
        phoneInteractionFeelEnabled,
    });

    const runtime = pageRuntime && typeof pageRuntime === 'object' ? pageRuntime : null;
    const addCleanup = (cleanup) => {
        if (typeof cleanup !== 'function') {
            return () => {};
        }
        if (runtime?.registerCleanup) {
            return runtime.registerCleanup(cleanup);
        }
        if (typeof registerCleanup === 'function') {
            registerCleanup(cleanup);
            return () => {};
        }
        return () => {};
    };
    const addListener = (target, type, handler, options) => {
        if (runtime?.addEventListener) {
            return runtime.addEventListener(target, type, handler, options);
        }
        if (!target || typeof target.addEventListener !== 'function' || typeof handler !== 'function') {
            return () => {};
        }
        target.addEventListener(type, handler, options);
        return addCleanup(() => target.removeEventListener(type, handler, options));
    };
    const isPageDisposed = () => {
        if (runtime && typeof runtime.isDisposed === 'function') {
            return runtime.isDisposed();
        }
        return false;
    };
    const isPageActive = () => !isPageDisposed();

    const getCurrentShape = () => shapeSelect?.value === 'circle' ? 'circle' : 'rounded';
    const getCurrentSize = () => clampNumber(Number(sizeRange?.value), 32, 72, currentSize);
    const renderCoverPreview = (shape, coverDataUrl, sizePx = getCurrentSize()) => {
        if (preview) preview.innerHTML = buildToggleCoverPreviewHtml(shape, coverDataUrl, sizePx);
    };

    const backBtn = container.querySelector('.phone-nav-back');
    addListener(backBtn, 'click', () => {
        state.mode = 'home';
        render();
    });

    const sizeRange = container.querySelector('#phone-toggle-style-size-range');
    const sizeValue = container.querySelector('#phone-toggle-style-size-value');
    const shapeSelect = container.querySelector('#phone-toggle-style-shape');
    const uploadBtn = container.querySelector('#phone-toggle-cover-upload-btn');
    const clearBtn = container.querySelector('#phone-toggle-cover-clear-btn');
    const preview = container.querySelector('#phone-toggle-cover-preview');
    const floatingToggleCheckbox = container.querySelector('#phone-floating-toggle-enabled');
    const floatingToggleUnreadBadgeCheckbox = container.querySelector('#phone-floating-toggle-unread-badge-enabled');
    const interactionFeelCheckbox = container.querySelector('#phone-interaction-feel-enabled');
    const resetPositionBtn = container.querySelector('#phone-toggle-position-reset-btn');

    const emitToggleStyleUpdated = () => {
        window.dispatchEvent(new CustomEvent('yuzi-phone-toggle-style-updated'));
    };
    const emitTogglePositionReset = () => {
        window.dispatchEvent(new CustomEvent('yuzi-phone-toggle-position-reset'));
    };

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

    addListener(sizeRange, 'input', () => {
        setSizeValue(sizeRange.value, false, false);
    });

    addListener(sizeRange, 'change', () => {
        setSizeValue(sizeRange.value, true, true);
    });

    addListener(shapeSelect, 'change', () => {
        const nextShape = getCurrentShape();
        renderCoverPreview(nextShape, readCover());
        savePhoneSetting('phoneToggleStyleShape', nextShape);
        emitToggleStyleUpdated();
        showToast(container, nextShape === 'circle' ? t("按钮已切换为圆形（文字已隐藏）") : t("按钮已切换为长方形"));
    });

    addListener(floatingToggleCheckbox, 'change', () => {
        if (!(floatingToggleCheckbox instanceof HTMLInputElement)) return;
        savePhoneSetting('floatingToggleEnabled', floatingToggleCheckbox.checked);
        emitToggleStyleUpdated();
        showToast(container, floatingToggleCheckbox.checked ? t("悬浮入口已显示") : t("悬浮入口已隐藏"));
    });

    addListener(floatingToggleUnreadBadgeCheckbox, 'change', () => {
        if (!(floatingToggleUnreadBadgeCheckbox instanceof HTMLInputElement)) return;
        savePhoneSetting('floatingToggleUnreadBadgeEnabled', floatingToggleUnreadBadgeCheckbox.checked);
        showToast(container, floatingToggleUnreadBadgeCheckbox.checked ? t("已开启未读红点与弹跳") : t("已关闭未读红点与弹跳"));
    });

    addListener(interactionFeelCheckbox, 'change', () => {
        if (!(interactionFeelCheckbox instanceof HTMLInputElement)) return;
        const enabled = interactionFeelCheckbox.checked;
        savePhoneSetting('phoneInteractionFeelEnabled', enabled);
        syncPhoneInteractionFeelAttribute(null, { phoneInteractionFeelEnabled: enabled });
        showToast(container, enabled ? t("已开启交互手感") : t("已关闭交互手感"));
    });

    addListener(resetPositionBtn, 'click', () => {
        emitTogglePositionReset();
        showToast(container, t("悬浮按钮位置已重置"));
    });

    addListener(uploadBtn, 'click', () => {
        pickImageFile((dataUrl) => {
            if (!isPageActive()) return;

            const safeDataUrl = String(dataUrl || '').trim();
            if (!safeDataUrl) {
                showToast(container, t("封面读取失败：空数据"), true);
                return;
            }

            if (estimateBase64Bytes(safeDataUrl) > STORAGE_BUDGETS.toggleCoverBytes) {
                showToast(container, t`按钮封面过大（>${Math.round(STORAGE_BUDGETS.toggleCoverBytes / 1024 / 1024)}MB）`, true);
                return;
            }

            savePhoneSetting('phoneToggleCoverImage', safeDataUrl);
            emitToggleStyleUpdated();
            renderCoverPreview(getCurrentShape(), safeDataUrl, getCurrentSize());
            if (clearBtn instanceof HTMLButtonElement) {
                clearBtn.disabled = false;
            }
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
            if (clearBtn instanceof HTMLButtonElement) {
                clearBtn.disabled = true;
            }
            showToast(container, t("按钮封面已清除"));
        }, t("清除"), t("取消"), runtime);
    });

    addCleanup(bindSettingsGroupedControls(container, runtime));
}
