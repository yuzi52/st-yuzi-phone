import { t } from '../i18n/index.js';
import { PHONE_ICONS } from '../phone-home/icons.js';
import { applyAppearanceFontLibrary } from '../settings-app/services/appearance-settings.js';
import {
    defaultSettings,
    getPhoneSettings,
    savePhoneSettingsPatch,
    getDefaultPhoneTogglePosition,
    isMobileDevice,
    constrainPosition,
} from '../settings.js';
import { clampNumber } from '../utils/object.js';
import { escapeCssUrl } from '../utils/sanitize.js';
import { EventManager } from '../utils/event-manager.js';
import { Logger } from '../error-handler.js';

export const DOM_IDS = Object.freeze({
    root: 'yuzi-phone-root',
    container: 'yuzi-phone-standalone',
    toggle: 'yuzi-phone-toggle',
});

const toggleEventManager = new EventManager();
let boundToggleButton = null;

const DEFAULT_TOGGLE_SIZE = 40;
const DEFAULT_TOGGLE_SHAPE = 'circle';
const TOGGLE_LABEL = '玉子';

export function applyPhoneToggleVisibility(btn, settings = getPhoneSettings()) {
    if (!(btn instanceof HTMLElement)) return;

    const shouldHide = settings?.floatingToggleEnabled === false;
    btn.hidden = shouldHide;
    btn.style.display = shouldHide ? 'none' : '';
    btn.setAttribute('aria-hidden', shouldHide ? 'true' : 'false');
}

export function applyPhoneToggleVisualStyle(btn, settings = getPhoneSettings()) {
    if (!(btn instanceof HTMLElement)) return;

    const text = btn.querySelector('.yuzi-phone-toggle-text');
    if (text) text.textContent = t(TOGGLE_LABEL);
    btn.title = t('拖拽移动 / 点击打开');

    const size = clampNumber(settings?.phoneToggleStyleSize, 32, 72, DEFAULT_TOGGLE_SIZE);
    const shapeRaw = String(settings?.phoneToggleStyleShape || DEFAULT_TOGGLE_SHAPE).trim();
    const shape = shapeRaw === 'rounded' ? 'rounded' : DEFAULT_TOGGLE_SHAPE;
    const coverRaw = typeof settings?.phoneToggleCoverImage === 'string'
        ? settings.phoneToggleCoverImage.trim()
        : '';

    btn.style.setProperty('--yuzi-phone-toggle-size', `${size}px`);
    if (coverRaw) {
        btn.style.backgroundImage = `url("${escapeCssUrl(coverRaw)}")`;
    } else {
        btn.style.backgroundImage = '';
    }

    btn.classList.toggle('yuzi-phone-toggle-shape-circle', shape === 'circle');
    btn.classList.toggle('yuzi-phone-toggle-shape-rounded', shape !== 'circle');
    btn.classList.toggle('yuzi-phone-toggle-has-cover', !!coverRaw);
    btn.classList.toggle('yuzi-phone-toggle-cover-only', !!coverRaw);
}

function getPhoneToggleMetrics(btn, settings = getPhoneSettings()) {
    if (btn instanceof HTMLElement) {
        const rect = btn.getBoundingClientRect();
        const width = Math.round(rect.width || btn.offsetWidth || 0);
        const height = Math.round(rect.height || btn.offsetHeight || 0);
        if (width > 0 && height > 0) {
            return { width, height };
        }
    }

    const size = clampNumber(settings?.phoneToggleStyleSize, 32, 72, DEFAULT_TOGGLE_SIZE);
    const shapeRaw = String(settings?.phoneToggleStyleShape || DEFAULT_TOGGLE_SHAPE).trim();
    const shape = shapeRaw === 'rounded' ? 'rounded' : DEFAULT_TOGGLE_SHAPE;

    if (shape === DEFAULT_TOGGLE_SHAPE) {
        return { width: size, height: size };
    }

    return {
        width: Math.round(size * 2.1),
        height: size,
    };
}

function parseOptionalCoordinate(raw) {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return NaN;
    if (typeof raw === 'string' && raw.trim() === '') return NaN;
    return Number(raw);
}

export function applyPhoneTogglePosition(btn, options = {}) {
    if (!(btn instanceof HTMLElement)) return null;

    const settings = options.settings || getPhoneSettings();
    const { width, height } = getPhoneToggleMetrics(btn, settings);
    const defaultPos = getDefaultPhoneTogglePosition(width, height);
    const savedX = parseOptionalCoordinate(settings.phoneToggleX);
    const savedY = parseOptionalCoordinate(settings.phoneToggleY);
    const targetX = options.useDefault
        ? defaultPos.x
        : (Number.isFinite(savedX) ? savedX : defaultPos.x);
    const targetY = options.useDefault
        ? defaultPos.y
        : (Number.isFinite(savedY) ? savedY : defaultPos.y);

    const constrained = constrainPosition(targetX, targetY, width, height);
    btn.style.left = constrained.x + 'px';
    btn.style.top = constrained.y + 'px';

    const shouldPersist = options.persist === true
        || (options.persistIfAdjusted === true
            && (constrained.x !== targetX || constrained.y !== targetY));

    if (shouldPersist) {
        savePhoneSettingsPatch({ phoneToggleX: constrained.x, phoneToggleY: constrained.y });
    }

    return constrained;
}

export function resetPhoneTogglePosition() {
    const btn = document.getElementById(DOM_IDS.toggle);
    if (!btn) return false;

    const pos = applyPhoneTogglePosition(btn, { useDefault: true, persist: true });
    if (!pos) return false;

    Logger.info('手机位置已重置');
    return true;
}

export function syncPhoneToggleVisualStyle() {
    const btn = document.getElementById(DOM_IDS.toggle);
    if (!btn) return;

    const settings = getPhoneSettings();
    applyPhoneToggleVisualStyle(btn, settings);
    applyPhoneTogglePosition(btn, { settings, persistIfAdjusted: true });
    applyPhoneToggleVisibility(btn, settings);
}

export function createPhoneRoot() {
    let root = document.getElementById(DOM_IDS.root);
    if (root) return root;

    root = document.createElement('div');
    root.id = DOM_IDS.root;
    root.className = 'yuzi-phone-root';
    document.body.appendChild(root);
    return root;
}

export function createPhoneContainer() {
    let container = document.getElementById(DOM_IDS.container);
    if (container) {
        applyAppearanceFontLibrary(container);
        return container;
    }

    const root = createPhoneRoot();
    container = document.createElement('div');
    container.id = DOM_IDS.container;
    container.className = 'yuzi-phone-standalone';

    const settings = getPhoneSettings();
    const defaultWidth = defaultSettings.phoneContainerWidth;
    const defaultHeight = defaultSettings.phoneContainerHeight;

    const savedWidth = Number(settings.phoneContainerWidth);
    const savedHeight = Number(settings.phoneContainerHeight);

    const width = Number.isFinite(savedWidth) && savedWidth > 0 ? savedWidth : defaultWidth;
    const height = Number.isFinite(savedHeight) && savedHeight > 0 ? savedHeight : defaultHeight;

    const defaultX = Math.max(10, window.innerWidth - width - 40);
    const defaultY = Math.max(60, Math.floor((window.innerHeight - height) / 2));

    const savedX = parseOptionalCoordinate(settings.phoneContainerX);
    const savedY = parseOptionalCoordinate(settings.phoneContainerY);

    const initialX = Number.isFinite(savedX) ? savedX : defaultX;
    const initialY = Number.isFinite(savedY) ? savedY : defaultY;

    const constrained = constrainPosition(initialX, initialY, width, height);

    container.style.left = constrained.x + 'px';
    container.style.top = constrained.y + 'px';
    container.style.width = width + 'px';
    container.style.height = height + 'px';

    root.appendChild(container);
    applyAppearanceFontLibrary(container);
    return container;
}

function bindPhoneToggleDraggable(btn, onToggle) {
    if (!(btn instanceof HTMLElement)) return;

    toggleEventManager.dispose();
    boundToggleButton = btn;

    const runtime = toggleEventManager.ensureRuntime();
    let hasMoved = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let dragWidth = 0;
    let dragHeight = 0;
    let offsetX = 0;
    let offsetY = 0;
    let nextLeft = 0;
    let nextTop = 0;
    let pointerId = null;
    let startTime = 0;
    let frameId = null;

    const DRAG_THRESHOLD = 5;

    const renderPosition = () => {
        frameId = null;
        btn.style.transform = `translate3d(${nextLeft - startLeft}px, ${nextTop - startTop}px, 0)`;
    };

    const cancelPendingFrame = () => {
        if (frameId !== null) {
            runtime.cancelAnimationFrame(frameId);
            frameId = null;
        }
    };

    const onContextMenu = (e) => e.preventDefault();
    const onPointerDown = (e) => {
        cancelPendingFrame();
        startTime = Date.now();
        hasMoved = false;
        pointerId = e.pointerId;

        const rect = btn.getBoundingClientRect();
        startLeft = rect.left;
        startTop = rect.top;
        dragWidth = Math.round(rect.width || btn.offsetWidth || 0);
        dragHeight = Math.round(rect.height || btn.offsetHeight || 0);
        offsetX = e.clientX - startLeft;
        offsetY = e.clientY - startTop;
        startX = e.clientX;
        startY = e.clientY;
        nextLeft = startLeft;
        nextTop = startTop;

        btn.setPointerCapture(e.pointerId);
        btn.classList.add('dragging');
        e.preventDefault();
    };

    const onPointerMove = (e) => {
        if (e.pointerId !== pointerId) return;

        if (!hasMoved && (Math.abs(e.clientX - startX) > DRAG_THRESHOLD || Math.abs(e.clientY - startY) > DRAG_THRESHOLD)) {
            hasMoved = true;
            btn.style.transition = 'none';
        }
        if (!hasMoved) return;

        const newX = e.clientX - offsetX;
        const newY = e.clientY - offsetY;
        const constrained = constrainPosition(newX, newY, dragWidth, dragHeight);

        nextLeft = constrained.x;
        nextTop = constrained.y;
        if (frameId === null) {
            frameId = runtime.requestAnimationFrame(renderPosition);
        }

        e.preventDefault();
    };

    const onPointerUp = (e) => {
        if (e.pointerId !== pointerId) return;

        cancelPendingFrame();
        try { btn.releasePointerCapture(e.pointerId); } catch {}
        btn.classList.remove('dragging');

        if (hasMoved) {
            btn.style.left = nextLeft + 'px';
            btn.style.top = nextTop + 'px';
            btn.style.transform = '';
            // Flush committed layout before restoring CSS transitions so clearing
            // translate3d does not animate back from the drag offset.
            void btn.offsetWidth;
            btn.style.transition = '';
            savePhoneSettingsPatch({
                phoneToggleX: nextLeft,
                phoneToggleY: nextTop,
            });
        } else {
            btn.style.transform = '';
            btn.style.transition = '';
        }

        if (!hasMoved && e.type !== 'pointercancel' && Date.now() - startTime < 300 && typeof onToggle === 'function') {
            onToggle();
        }

        hasMoved = false;
        pointerId = null;
    };

    toggleEventManager.add(btn, 'contextmenu', onContextMenu);
    toggleEventManager.add(btn, 'pointerdown', onPointerDown);
    toggleEventManager.add(btn, 'pointermove', onPointerMove);
    toggleEventManager.add(btn, 'pointerup', onPointerUp);
    toggleEventManager.add(btn, 'pointercancel', onPointerUp);
    toggleEventManager.registerCleanup(() => {
        cancelPendingFrame();
        hasMoved = false;
        pointerId = null;
        btn.classList.remove('dragging');
        btn.style.transform = '';
        btn.style.transition = '';
    });
}

export function createPhoneToggleButton(options = {}) {
    const { onToggle } = options;
    let btn = document.getElementById(DOM_IDS.toggle);

    if (btn && btn === boundToggleButton) {
        const settings = getPhoneSettings();
        applyPhoneToggleVisualStyle(btn, settings);
        applyPhoneTogglePosition(btn, { settings, persistIfAdjusted: true });
        applyPhoneToggleVisibility(btn, settings);
        return btn;
    }

    if (!btn) {
        const root = createPhoneRoot();
        const isMobile = isMobileDevice();
        const settings = getPhoneSettings();
        const shapeRaw = String(settings?.phoneToggleStyleShape || DEFAULT_TOGGLE_SHAPE).trim();
        const shape = shapeRaw === 'rounded' ? 'rounded' : DEFAULT_TOGGLE_SHAPE;
        const shapeClass = shape === 'rounded' ? 'yuzi-phone-toggle-shape-rounded' : 'yuzi-phone-toggle-shape-circle';

        btn = document.createElement('div');
        btn.id = DOM_IDS.toggle;
        btn.className = `yuzi-phone-toggle ${shapeClass} ${isMobile ? 'yuzi-phone-toggle-mobile' : ''}`;

        const iconSpan = document.createElement('span');
        iconSpan.className = 'yuzi-phone-toggle-icon';
        iconSpan.innerHTML = String(PHONE_ICONS.phone || '');

        const textSpan = document.createElement('span');
        textSpan.className = 'yuzi-phone-toggle-text';
        textSpan.textContent = t(TOGGLE_LABEL);

        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'yuzi-phone-toggle-badge';
        badgeSpan.setAttribute('aria-hidden', 'true');
        badgeSpan.hidden = true;

        btn.appendChild(iconSpan);
        btn.appendChild(textSpan);
        btn.appendChild(badgeSpan);
        btn.title = t("拖拽移动 / 点击打开");
        btn.style.visibility = 'hidden';

        root.appendChild(btn);
    }

    const settings = getPhoneSettings();
    applyPhoneToggleVisualStyle(btn, settings);
    applyPhoneTogglePosition(btn, { settings, persistIfAdjusted: true });
    btn.style.visibility = '';
    applyPhoneToggleVisibility(btn, settings);
    bindPhoneToggleDraggable(btn, onToggle);
    return btn;
}

export function disposePhoneToggleInteractions() {
    toggleEventManager.dispose();
    boundToggleButton = null;
}
