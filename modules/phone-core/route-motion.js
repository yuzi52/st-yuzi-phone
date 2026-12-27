import { getPhoneSettings } from '../settings.js';

/**
 * 可选“交互手感”统一深模块（默认关闭：关闭态零 DOM 读写、零属性写入、零动画开销）。
 * 负责同步桌面点击坐标交接、页面切入动效标记、设置子页推拉标记与根节点属性。
 */

export const PHONE_INTERACTION_FEEL_SETTING_KEY = 'phoneInteractionFeelEnabled';
export const PHONE_INTERACTION_FEEL_ATTR = 'data-yuzi-interaction-feel';

const PHONE_CONTAINER_ID = 'yuzi-phone-standalone';
const ORIGIN_TTL_MS = 800;

let pendingLaunchOrigin = null;

function clampPercent(value) {
    if (!Number.isFinite(value)) return 50;
    return Math.max(8, Math.min(92, Math.round(value * 10) / 10));
}

function resolveSettings(settings = null) {
    if (settings && typeof settings === 'object') return settings;
    try {
        return getPhoneSettings() || {};
    } catch {
        return {};
    }
}

export function isPhoneInteractionFeelEnabled(settings = null) {
    return resolveSettings(settings)?.[PHONE_INTERACTION_FEEL_SETTING_KEY] === true;
}

export function syncPhoneInteractionFeelAttribute(root = null, settings = null) {
    const enabled = isPhoneInteractionFeelEnabled(settings);
    if (!enabled) pendingLaunchOrigin = null;

    const target = root && typeof root.setAttribute === 'function'
        ? root
        : (typeof document !== 'undefined' ? document.getElementById(PHONE_CONTAINER_ID) : null);
    if (!target || typeof target.setAttribute !== 'function') return enabled;

    if (enabled) {
        if (target.getAttribute(PHONE_INTERACTION_FEEL_ATTR) !== 'on') {
            target.setAttribute(PHONE_INTERACTION_FEEL_ATTR, 'on');
        }
    } else if (target.hasAttribute?.(PHONE_INTERACTION_FEEL_ATTR)) {
        target.removeAttribute(PHONE_INTERACTION_FEEL_ATTR);
    }
    return enabled;
}

export function getHomeAppTapTimings(settings = null) {
    if (isPhoneInteractionFeelEnabled(settings)) {
        return { tapClassMs: 160, navDelayMs: 65 };
    }
    return { tapClassMs: 180, navDelayMs: 150 };
}

export function recordLaunchOriginFromElement(element) {
    if (!isPhoneInteractionFeelEnabled()) {
        pendingLaunchOrigin = null;
        return;
    }
    if (typeof HTMLElement === 'undefined' || !(element instanceof HTMLElement)) {
        pendingLaunchOrigin = null;
        return;
    }
    const screen = element.closest('.yuzi-phone-screen');
    if (!(screen instanceof HTMLElement)) {
        pendingLaunchOrigin = null;
        return;
    }
    const screenRect = screen.getBoundingClientRect();
    const targetRect = element.getBoundingClientRect();
    if (!screenRect.width || !screenRect.height) {
        pendingLaunchOrigin = null;
        return;
    }
    const centerX = targetRect.left + targetRect.width / 2;
    const centerY = targetRect.top + targetRect.height / 2;
    pendingLaunchOrigin = {
        xPercent: clampPercent(((centerX - screenRect.left) / screenRect.width) * 100),
        yPercent: clampPercent(((centerY - screenRect.top) / screenRect.height) * 100),
        timestamp: Date.now(),
    };
}

export function consumeLaunchOrigin() {
    const origin = pendingLaunchOrigin;
    pendingLaunchOrigin = null;
    if (!origin || !isPhoneInteractionFeelEnabled()) return null;
    if (Date.now() - origin.timestamp > ORIGIN_TTL_MS) return null;
    return { xPercent: origin.xPercent, yPercent: origin.yPercent };
}

export function applyRouteMotionAttributes({ previousRoute = '', route = '', page = null, opts = null } = {}) {
    if (!isPhoneInteractionFeelEnabled() || !page || !page.dataset) {
        pendingLaunchOrigin = null;
        return false;
    }
    const launchOrigin = consumeLaunchOrigin();
    const prev = String(previousRoute || '').trim();
    const next = String(route || '').trim();
    if (!prev || prev === next) return false;

    if (prev === 'home' && next !== 'home') {
        page.dataset.yuziRouteMotion = 'launch';
        if (launchOrigin) {
            page.style.setProperty('--yuzi-phone-launch-origin-x', `${launchOrigin.xPercent}%`);
            page.style.setProperty('--yuzi-phone-launch-origin-y', `${launchOrigin.yPercent}%`);
        }
    } else if (next === 'home') {
        page.dataset.yuziRouteMotion = 'home';
    } else if (opts?.isBack === true) {
        page.dataset.yuziRouteMotion = 'back';
    } else {
        page.dataset.yuziRouteMotion = 'push';
    }
    return true;
}

export function applySettingsMotionAttribute({ container = null, previousMode = '', nextMode = '' } = {}) {
    if (!isPhoneInteractionFeelEnabled() || !previousMode || previousMode === nextMode) return false;
    if (!container || typeof container.querySelector !== 'function') return false;
    const settingsEl = container.querySelector('.phone-settings-page');
    if (!settingsEl || !settingsEl.dataset) return false;

    const isPop = nextMode === 'home'
        || (nextMode === 'comm' && String(previousMode).startsWith('comm_'));
    settingsEl.dataset.yuziSettingsMotion = isPop ? 'pop' : 'push';
    return true;
}
