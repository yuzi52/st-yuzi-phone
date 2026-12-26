/**
 * Lightweight launch-origin handoff between home-screen icon taps and route commits.
 * Pure synchronous state — zero DOM timers or animationend listeners.
 */

const ORIGIN_TTL_MS = 800;

let pendingLaunchOrigin = null;

function clampPercent(value) {
    if (!Number.isFinite(value)) return 50;
    return Math.max(8, Math.min(92, Math.round(value * 10) / 10));
}

export function recordLaunchOriginFromElement(element) {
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
    if (!origin) return null;
    if (Date.now() - origin.timestamp > ORIGIN_TTL_MS) return null;
    return { xPercent: origin.xPercent, yPercent: origin.yPercent };
}
