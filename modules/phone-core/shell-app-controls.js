import { t } from '../i18n/index.js';
import { registerPhoneTemporaryLayerHost } from './shell-temporary-layer-host.js';
import { bindPhoneProactiveIsland } from './proactive-island.js';

const BOTTOM_BAR_SELECTOR = '[data-phone-bottom-bar]';
const HOME_REGION_BACKGROUND_PROPERTY = '--yuzi-phone-home-region-background';
const STATUS_BAR_MODE_ATTRIBUTE = 'data-yuzi-phone-status-bar-mode';
const STATUS_BAR_TONE_ATTRIBUTE = 'data-yuzi-phone-status-bar-tone';
const STATUS_BAR_TONE_LIGHT_SELECTOR = '[data-yuzi-phone-status-bar-tone="light"]';
const LINE_COVER_OPEN_ATTRIBUTE = 'data-ln-cover-open';
const LINE_COVER_OPEN_SELECTOR = '[data-ln-cover-open="1"]';
const HOME_LABEL_COLOR_MODE_ATTRIBUTE = 'data-home-app-label-color-mode';
const STATUS_BAR_OBSERVED_ATTRIBUTES = new Set([
    STATUS_BAR_TONE_ATTRIBUTE,
    HOME_LABEL_COLOR_MODE_ATTRIBUTE,
    LINE_COVER_OPEN_ATTRIBUTE,
]);
const RELEVANT_NODE_SELECTOR = [
    BOTTOM_BAR_SELECTOR,
    `[${STATUS_BAR_TONE_ATTRIBUTE}]`,
    `[${LINE_COVER_OPEN_ATTRIBUTE}]`,
    `.phone-home[${HOME_LABEL_COLOR_MODE_ATTRIBUTE}]`,
].join(', ');

function isHomeRoute(route) {
    return String(route || '').trim() === 'home';
}

function getCurrentPage(screen) {
    const pages = Array.from(screen?.children || []).filter((child) => (
        child?.classList?.contains?.('phone-page')
        && child.getAttribute?.('aria-hidden') !== 'true'
        && !child.classList.contains('phone-page-exit')
        && !child.classList.contains('phone-page-exit-back')
    ));
    return pages[pages.length - 1] || null;
}

function getComputedStyleFor(element) {
    const view = element?.ownerDocument?.defaultView;
    const readStyle = view?.getComputedStyle || globalThis.getComputedStyle;
    return typeof readStyle === 'function' ? readStyle.call(view || globalThis, element) : null;
}

function isVisibleWithinPage(element, page) {
    for (let current = element; current; current = current.parentElement || current.parentNode) {
        if (current.hidden || current.getAttribute?.('aria-hidden') === 'true') return false;

        const style = getComputedStyleFor(current);
        if (style?.display === 'none'
            || style?.visibility === 'hidden'
            || style?.visibility === 'collapse'
            || style?.pointerEvents === 'none') {
            return false;
        }

        if (current === page) return true;
    }
    return false;
}

function findVisibleBottomBar(page, bottomBars = null) {
    if (!page) return null;

    const bars = Array.isArray(bottomBars)
        ? bottomBars
        : Array.from(page.querySelectorAll?.(BOTTOM_BAR_SELECTOR) || []);
    return bars.find((bar) => isVisibleWithinPage(bar, page)) || null;
}

function getBottomBarBackground(bottomBar) {
    const style = getComputedStyleFor(bottomBar);
    if (!style) return '';

    if (style.backgroundImage && style.backgroundImage !== 'none') {
        return String(style.background || '').trim();
    }

    const backgroundColor = String(style.backgroundColor || '').trim();
    return backgroundColor === 'transparent' ? '' : backgroundColor;
}

function isComposerStyleMutation(mutation) {
    if (mutation?.type !== 'attributes' || mutation.attributeName !== 'style') {
        return false;
    }

    const target = mutation.target;
    return String(target?.tagName || '').toLowerCase() === 'textarea'
        || target?.classList?.contains?.('yuzi-qq-composer-input');
}

function isSelfOrAncestorOfTrackedBottomBar(target, trackedBottomBars, stopAt) {
    if (!target || !Array.isArray(trackedBottomBars) || trackedBottomBars.length === 0) {
        return false;
    }
    for (const bar of trackedBottomBars) {
        for (let current = bar; current; current = current.parentElement || current.parentNode) {
            if (current === target) return true;
            if (current === stopAt) break;
        }
    }
    return false;
}

function hasMatchingDescendantOrSelf(container, selector) {
    if (!container) return false;
    return Boolean(container.matches?.(selector) || container.querySelector?.(selector));
}

function findDirectHomeLabelColorMode(page) {
    if (!page) return '';
    for (const child of Array.from(page.children || [])) {
        if (!child?.classList?.contains?.('phone-home')) continue;
        const mode = child.getAttribute?.(HOME_LABEL_COLOR_MODE_ATTRIBUTE);
        if (mode === 'black') return 'home-black';
        if (mode === 'white') return 'home-white';
    }
    return '';
}

export function resolveShellStatusBarMode({ page = null, temporaryLayerHost = null } = {}) {
    if (hasMatchingDescendantOrSelf(temporaryLayerHost, STATUS_BAR_TONE_LIGHT_SELECTOR)
        || hasMatchingDescendantOrSelf(page, STATUS_BAR_TONE_LIGHT_SELECTOR)) {
        return 'overlay-light';
    }
    if (hasMatchingDescendantOrSelf(page, LINE_COVER_OPEN_SELECTOR)) {
        return 'line-cover';
    }
    return findDirectHomeLabelColorMode(page);
}

export function syncShellStatusBarMode(shell, mode) {
    if (!shell) return;
    const nextMode = String(mode || '').trim();
    const currentMode = shell.getAttribute?.(STATUS_BAR_MODE_ATTRIBUTE);
    if (!nextMode) {
        if (shell.hasAttribute?.(STATUS_BAR_MODE_ATTRIBUTE)
            || (currentMode !== null && currentMode !== undefined)) {
            shell.removeAttribute?.(STATUS_BAR_MODE_ATTRIBUTE);
        }
        return;
    }
    if (currentMode !== nextMode) {
        shell.setAttribute?.(STATUS_BAR_MODE_ATTRIBUTE, nextMode);
    }
}

function shouldRefreshForMutations(mutations, screen, root, trackedBottomBars = [], temporaryLayerHost = null) {
    const records = Array.from(mutations || []);
    const containsRelevantNode = (node) => node?.matches?.(RELEVANT_NODE_SELECTOR)
        || Boolean(node?.querySelector?.(RELEVANT_NODE_SELECTOR));
    const hasRelevantChildNode = (nodes) => {
        if (!nodes || nodes.length === 0) return false;
        for (const node of nodes) {
            if (!node || (node.nodeType && node.nodeType !== 1)) continue;
            if (node.tagName === 'STYLE'
                || isSelfOrAncestorOfTrackedBottomBar(node, trackedBottomBars, screen)
                || containsRelevantNode(node)) {
                return true;
            }
        }
        return false;
    };
    return records.length === 0 || records.some((mutation) => {
        if (isComposerStyleMutation(mutation)) return false;
        const target = mutation?.target;
        if (target === screen
            || target === root
            || (temporaryLayerHost && target === temporaryLayerHost)
            || target?.tagName === 'STYLE') {
            return true;
        }
        if (mutation?.type === 'attributes') {
            return mutation.attributeName === 'data-phone-bottom-bar'
                || STATUS_BAR_OBSERVED_ATTRIBUTES.has(mutation.attributeName)
                || target?.classList?.contains?.('phone-page')
                || target?.matches?.(BOTTOM_BAR_SELECTOR)
                || isSelfOrAncestorOfTrackedBottomBar(target, trackedBottomBars, screen);
        }
        return hasRelevantChildNode(mutation?.addedNodes)
            || hasRelevantChildNode(mutation?.removedNodes);
    });
}

export function bindPhoneShellAppControls(root, {
    getCurrentRoute = () => 'home',
    navigateTo = () => {},
} = {}) {
    const indicator = root?.querySelector?.('[data-yuzi-phone-home-indicator]') || null;
    const shell = root?.querySelector?.('.yuzi-phone-shell') || null;
    const screen = root?.querySelector?.('.yuzi-phone-screen') || null;
    const temporaryLayerHost = root?.querySelector?.('[data-yuzi-phone-temporary-layer-host]') || null;
    const unregisterTemporaryLayerHost = registerPhoneTemporaryLayerHost(temporaryLayerHost);
    const disposeProactiveIsland = bindPhoneProactiveIsland(root);
    const view = root?.ownerDocument?.defaultView || globalThis.window;
    let trackedBottomBars = [];

    const refresh = () => {
        const page = getCurrentPage(screen);
        syncShellStatusBarMode(shell, resolveShellStatusBarMode({ page, temporaryLayerHost }));
        if (!indicator) return;
        const bottomBars = page ? Array.from(page.querySelectorAll?.(BOTTOM_BAR_SELECTOR) || []) : [];
        trackedBottomBars = bottomBars;
        const committedRoute = page?.dataset?.yuziPhoneRoute;
        const hidden = isHomeRoute(committedRoute || getCurrentRoute());
        const bottomBar = hidden ? null : findVisibleBottomBar(page, bottomBars);
        const layout = bottomBar ? 'docked' : 'floating';
        indicator.hidden = hidden;
        indicator.setAttribute?.('aria-hidden', String(hidden));
        indicator.setAttribute?.('aria-label', t('返回手机主页'));
        indicator.tabIndex = hidden ? -1 : 0;
        shell?.setAttribute?.('data-yuzi-phone-home-indicator-layout', layout);
        if (page?.getAttribute?.('data-yuzi-phone-bottom-bar') !== layout) {
            page?.setAttribute?.('data-yuzi-phone-bottom-bar', layout);
        }

        const background = bottomBar ? getBottomBarBackground(bottomBar) : '';
        // Keep the safe-area surface local to the page instead of resizing the screen.
        if (page?.style?.getPropertyValue?.(HOME_REGION_BACKGROUND_PROPERTY) !== background) {
            if (background) page?.style?.setProperty?.(HOME_REGION_BACKGROUND_PROPERTY, background);
            else page?.style?.removeProperty?.(HOME_REGION_BACKGROUND_PROPERTY);
        }
    };

    let refreshFrameId = null;
    const requestFrame = typeof view?.requestAnimationFrame === 'function'
        ? view.requestAnimationFrame.bind(view)
        : null;
    const cancelFrame = typeof view?.cancelAnimationFrame === 'function'
        ? view.cancelAnimationFrame.bind(view)
        : null;
    const scheduleRefresh = () => {
        if (!requestFrame) {
            refresh();
            return;
        }
        if (refreshFrameId !== null) return;
        refreshFrameId = requestFrame(() => {
            refreshFrameId = null;
            refresh();
        });
    };

    const onIndicatorClick = (event) => {
        event?.preventDefault?.();
        if (isHomeRoute(getCurrentRoute())) return;
        navigateTo('home');
    };

    indicator?.addEventListener?.('click', onIndicatorClick);
    const MutationObserverClass = view?.MutationObserver || globalThis.MutationObserver;
    const observer = (screen || temporaryLayerHost) && typeof MutationObserverClass === 'function'
        ? new MutationObserverClass((mutations) => {
            if (shouldRefreshForMutations(mutations, screen, root, trackedBottomBars, temporaryLayerHost)) {
                scheduleRefresh();
            }
        })
        : null;
    if (screen) {
        observer?.observe?.(screen, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [
                'aria-hidden',
                'class',
                'hidden',
                'style',
                'data-phone-bottom-bar',
                STATUS_BAR_TONE_ATTRIBUTE,
                HOME_LABEL_COLOR_MODE_ATTRIBUTE,
                LINE_COVER_OPEN_ATTRIBUTE,
            ],
        });
    }
    if (temporaryLayerHost && temporaryLayerHost !== screen) {
        observer?.observe?.(temporaryLayerHost, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [STATUS_BAR_TONE_ATTRIBUTE],
        });
    }
    if (root && root !== screen && root !== temporaryLayerHost) {
        observer?.observe?.(root, {
            attributes: true,
            attributeFilter: ['data-yuzi-phone-theme', 'lang'],
        });
    }
    view?.addEventListener?.('resize', scheduleRefresh);
    refresh();

    return {
        refresh,
        dispose() {
            disposeProactiveIsland();
            indicator?.removeEventListener?.('click', onIndicatorClick);
            observer?.disconnect?.();
            trackedBottomBars = [];
            if (refreshFrameId !== null) {
                cancelFrame?.(refreshFrameId);
                refreshFrameId = null;
            }
            view?.removeEventListener?.('resize', scheduleRefresh);
            unregisterTemporaryLayerHost();
        },
    };
}
