import { t } from '../../i18n/index.js';
import { createMediaViewerContent } from '../../ui-runtime/media-viewer-content.js';
import {
    clearPhoneTemporaryLayers,
    getPhoneTemporaryLayerHost,
    mountPhoneTemporaryLayer,
} from '../../phone-core/shell-temporary-layer-host.js';
import { asText, createCleanupBag } from '../ui/page-helpers.js';

let viewerSequence = 0;

function createEl(tagName, className = '') {
    const el = document.createElement(tagName);
    if (className) el.className = className;
    return el;
}

export function showImageViewerDialog({ imagePath, altText = t("图片预览"), runtime = null, frameless = false } = {}) {
    const src = asText(imagePath);
    if (!src || typeof document === 'undefined' || !getPhoneTemporaryLayerHost()) return null;

    clearPhoneTemporaryLayers();
    const titleId = `phone-image-viewer-title-${++viewerSequence}`;
    const previousFocus = document.activeElement;
    const overlay = createEl('div', `phone-image-viewer-overlay${frameless ? ' yuzi-phone-frameless-preview' : ''}`);
    const dialog = createEl('section', 'phone-image-viewer-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = -1;
    let closeButton = null;

    if (frameless) {
        dialog.setAttribute('aria-label', t("查看图片"));
        dialog.append(createMediaViewerContent({ imagePath: src, description: asText(altText) }));
    } else {
        dialog.setAttribute('aria-labelledby', titleId);
        const header = createEl('header', 'phone-image-viewer-header');
        const title = createEl('h2', 'phone-image-viewer-title');
        title.id = titleId; title.textContent = t("查看图片");
        closeButton = createEl('button', 'phone-image-viewer-close');
        closeButton.type = 'button'; closeButton.setAttribute('aria-label', t("关闭图片查看")); closeButton.textContent = '×';
        header.append(title, closeButton);
        const stage = createEl('div', 'phone-image-viewer-stage');
        const image = createEl('img', 'phone-image-viewer-image');
        image.src = src; image.alt = asText(altText) || t("图片预览");
        stage.append(image);
        dialog.append(header, stage);
    }
    overlay.append(dialog);

    const bag = createCleanupBag();
    let closed = false, disposeLayer = () => {};
    const close = () => {
        if (closed) return;
        closed = true;
        bag.dispose();
        disposeLayer();
        if (previousFocus?.isConnected) previousFocus.focus?.();
    };

    disposeLayer = mountPhoneTemporaryLayer(overlay, () => { if (!closed) { closed = true; bag.dispose(); } });
    bag.bind(closeButton, 'click', close);
    bag.bind(overlay, 'click', e => { if (frameless || e.target === overlay) close(); });
    bag.bind(document, 'keydown', (e) => {
        if (frameless && e.key === 'Tab') { e.preventDefault(); dialog.focus(); return; }
        if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    runtime?.registerCleanup?.(close);

    const show = () => {
        if (closed) return;
        overlay.classList.add('is-visible');
        (frameless ? dialog : closeButton).focus?.();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(show);
    else show();
    return close;
}
