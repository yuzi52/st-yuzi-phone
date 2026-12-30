import { t } from '../../i18n/index.js';
import { getPhoneOverlayMountRoot } from '../../phone-core/shell-temporary-layer-host.js';
import { showSettingsOptionSheet } from '../../settings-app/ui/settings-layer.js';
import { createElement } from './qq-elements.js';

// QQ 同一时刻只有一层交互。切换弹层、离页和缩放都走同一条清理路径。
export function createQQOverlays({ getRoot, getViewport, cancelPicker, closeEmojiPanel }) {
    let overlay = null;
    let overlayCleanup = null;
    let restoreOverlayFocus = null;
    const sheetRuntime = { registerCleanup: close => { overlayCleanup = close; } };

    const clearOverlay = () => {
        cancelPicker();
        try {
            overlayCleanup?.();
        } catch {}
        overlayCleanup = null;
        overlay?.remove();
        overlay = null;
        const focusTarget = restoreOverlayFocus;
        restoreOverlayFocus = null;
        if (focusTarget?.getAttribute?.('aria-haspopup') === 'menu') {
            focusTarget.setAttribute('aria-expanded', 'false');
        }
        if (focusTarget instanceof HTMLElement && focusTarget.isConnected) queueMicrotask(() => focusTarget.focus());
    };

    const bindDismiss = (layer) => {
        layer.addEventListener('click', (event) => {
            if (event.target === layer) clearOverlay();
        });
        layer.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            clearOverlay();
        });
    };

    const showOptions = ({ title, options, footer, onSelect }) => {
        clearOverlay();
        closeEmojiPanel();
        showSettingsOptionSheet({
            title, className: 'yuzi-qq-settings-layer', groups: [{ options }], footer, runtime: sheetRuntime, onSelect,
        });
    };

    const showDialog = ({ title, content, actions = [], dismissible = true, className = '', presentation = 'dialog', onClose = null }) => {
        clearOverlay();
        closeEmojiPanel();
        restoreOverlayFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const isSheet = presentation === 'sheet';
        const isViewer = presentation === 'viewer';
        const layer = createElement('div', `yuzi-qq-overlay yuzi-qq-settings-layer${isSheet ? ' phone-ios-layer is-visible yuzi-qq-sheet-layer' : ''}`);
        const dialog = createElement('section', `yuzi-qq-dialog ${isViewer ? '' : isSheet ? 'phone-ios-sheet' : 'phone-confirm-dialog'} ${className}`.trim());
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', title || t("QQ 对话框"));
        dialog.tabIndex = -1;
        if (isSheet) dialog.append(createElement('div', 'phone-ios-sheet-grabber'));
        if (title) {
            const heading = createElement('h2', `yuzi-qq-dialog-title ${isSheet ? 'phone-ios-sheet-title' : 'phone-confirm-dialog-title'}`);
            heading.textContent = title;
            dialog.append(heading);
        }
        if (content) {
            content.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea, select')
                .forEach((field) => field.classList.add('phone-ios-field'));
            const body = createElement('div', `yuzi-qq-dialog-body${isViewer ? '' : isSheet ? ' phone-ios-sheet-body' : ' phone-confirm-dialog-message'}`);
            body.append(content);
            dialog.append(body);
        }
        if (actions.length) {
            const controls = createElement('div', 'yuzi-qq-dialog-actions phone-confirm-dialog-buttons');
            actions.forEach((action) => {
                action.classList.add('phone-confirm-dialog-btn');
                controls.append(action);
            });
            dialog.append(controls);
        }
        if (dismissible) bindDismiss(layer);
        layer.addEventListener('keydown', (event) => {
            if (event.key !== 'Tab') return;
            const focusable = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
            if (focusable.length === 0) {
                event.preventDefault();
                dialog.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        });
        layer.append(dialog);
        getPhoneOverlayMountRoot(getRoot())?.append(layer);
        overlay = layer;
        overlayCleanup = onClose;
        queueMicrotask(() => {
            if (overlay !== layer) return;
            (dialog.querySelector('input:not([disabled]), textarea:not([disabled]), button:not([disabled]), select:not([disabled])') || dialog).focus({ preventScroll: true });
        });
        return { layer, dialog };
    };

    const showAnchoredMenu = (anchor, menu) => {
        const viewport = getViewport();
        if (!(anchor instanceof HTMLElement) || !(menu instanceof HTMLElement) || !viewport) return null;
        clearOverlay();
        closeEmojiPanel();
        restoreOverlayFocus = anchor;
        anchor.setAttribute('aria-expanded', 'true');

        const layer = createElement('div', 'yuzi-qq-anchored-menu-layer');
        const viewportRect = viewport.getBoundingClientRect();
        const anchorRect = anchor.getBoundingClientRect();
        const scaleX = viewport.offsetWidth > 0 ? viewportRect.width / viewport.offsetWidth : 1;
        const scaleY = viewport.offsetHeight > 0 ? viewportRect.height / viewport.offsetHeight : 1;
        const anchorTop = Math.max(0, (anchorRect.bottom - viewportRect.top) / scaleY);
        const anchorRight = Math.max(0, (viewportRect.right - anchorRect.right) / scaleX);
        layer.setAttribute('style', `--yuzi-qq-anchored-menu-top:${anchorTop}px;--yuzi-qq-anchored-menu-right:${anchorRight}px`);
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', t("新建"));
        menu.tabIndex = -1;
        const items = [...menu.querySelectorAll('button:not([disabled])')];
        items.forEach((item) => item.setAttribute('role', 'menuitem'));

        bindDismiss(layer);
        layer.append(menu);
        viewport.append(layer);
        overlay = layer;
        menu.addEventListener('keydown', (event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !items.length) return;
            event.preventDefault();
            const current = items.indexOf(document.activeElement);
            const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowDown' ? (current + 1) % items.length
                    : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
            items[index].focus({ preventScroll: true });
        });
        queueMicrotask(() => { if (overlay === layer) menu.focus({ preventScroll: true }); });
        return { layer, menu };
    };

    return { clearOverlay, showDialog, showAnchoredMenu, showOptions, sheetRuntime, getOverlay: () => overlay };
}
