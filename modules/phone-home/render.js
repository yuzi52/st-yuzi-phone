import { t } from '../i18n/index.js';
import {
    getTableData,
    openVisualizerWithStatus,
    openDatabaseUiWithStatus,
} from '../phone-core/data-api.js';
import { subscribeTableUpdate } from '../phone-core/callbacks.js';
import { getPhoneCoreState, phoneRuntime } from '../phone-core/state.js';
import { registerRoutePageCleanup } from '../phone-core/route-page-lifecycle.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { getCurrentRoute, navigateTo } from '../phone-core/routing.js';
import { defaultSettings, getPhoneSettings } from '../settings.js';
import { escapeHtmlAttr } from '../utils/dom-escape.js';
import { clampNumber } from '../utils/object.js';
import { buildHomeScreenViewModel } from './view-model.js';
import {
    ensureQQHomeUnreadProjection,
    formatQQHomeUnreadBadge,
    normalizeQQHomeUnreadTotal,
} from './qq-unread.js';
import { bindHomeDockInteractions, bindHomeGridInteractions } from './interactions.js';
import { buildHomeShellStyleText, buildHomeShellHtml, buildHomeAppItemHtml, buildDockItemHtml, buildStatusBarHtml } from './templates.js';
import { resolveStatusBarData } from './status-bar-data.js';
import { getQQV2Facade } from '../qq-v2/runtime/default-runtime.js';
import { MESSAGING_APPS } from '../qq-v2/app-definition.js';
import { buildTableNavigationContext } from '../table-navigation/catalog.js';

const HOME_TABLE_READY_RETRY_DELAY_MS = 500;
const HOME_TABLE_READY_RETRY_MAX = 6;
const HOME_TABLE_READY_RETRY_KEY = '__yuziHomeTableReadyRetry';
const platformByAppId = new Map(MESSAGING_APPS.map(app => [app.id, app.platform]));
const renderedHtml = new WeakMap();
const subscribedHomes = new WeakSet();
const homeInteractionRuntimes = new WeakMap();

function ensureHomeInteractionRuntime(container) {
    const previous = homeInteractionRuntimes.get(container);
    if (previous && !previous.isDisposed()) return previous;

    const runtime = createRuntimeScope('phone-home');
    homeInteractionRuntimes.set(container, runtime);
    const releasePage = registerRoutePageCleanup(container, runtime.dispose);
    const releasePhone = phoneRuntime.registerCleanup(runtime.dispose);
    runtime.registerCleanup(() => {
        releasePage();
        releasePhone();
        homeInteractionRuntimes.delete(container);
    });
    return runtime;
}

function patchHomeTables(shell, data, settings, unread, navigationContext) {
    const model = buildHomeScreenViewModel(data, settings, {
        unreadByPlatform: unread?.getByPlatform(), navigationContext,
    });
    patchHomeGrid(shell.grid, model.apps);
    patchStatusBar(shell.statusBar, resolveStatusBarData(data), shell.root);
    return model;
}

function watchHomeTables(container, runtime, shell, unread) {
    if (subscribedHomes.has(runtime)) return;
    let scheduled = false;
    const visible = () => getPhoneCoreState().isPhoneActive && getCurrentRoute() === 'home' && container.isConnected;
    const stop = subscribeTableUpdate(() => {
        if (scheduled || !visible()) return;
        scheduled = true;
        runtime.requestAnimationFrame(() => {
            scheduled = false;
            if (!visible()) return;
            const data = getTableData();
            if (!data) return;
            patchHomeTables(shell, data, getPhoneSettings(), unread, buildTableNavigationContext(data));
        });
    });
    if (stop) {
        subscribedHomes.add(runtime);
        runtime.registerCleanup(stop);
    }
}

function patchHtml(element, html) {
    if (renderedHtml.get(element) === html) return;
    element.innerHTML = html;
    renderedHtml.set(element, html);
}

function resolveHomeAppLabelColorTokens(mode) {
    if (mode === 'black') {
        return {
            color: 'var(--yuzi-phone-home-app-label-color-on-light)',
            shadow: 'var(--yuzi-phone-home-app-label-shadow-on-light)',
        };
    }

    return {
        color: 'var(--yuzi-phone-home-app-label-color-on-dark)',
        shadow: 'var(--yuzi-phone-home-app-label-shadow-on-dark)',
    };
}

function clampHomeGridGap(value) {
    const parsed = Number(value);
    const resolved = Number.isFinite(parsed) ? parsed : defaultSettings.appGridGap;
    return Math.max(8, Math.min(24, resolved));
}

/**
 * 复用或重建主屏 shell DOM。
 * @param {HTMLElement} container
 * @param {string} homeShellStyle 内联样式串
 * @returns {{ root: HTMLElement, grid: HTMLElement, dock: HTMLElement, bootstrapped: boolean }}
 */
export function ensureHomeShell(container, homeShellStyle) {
    const currentRoot = container.querySelector('[data-home-shell="root"]') || container.querySelector('.phone-home');
    const currentGrid = container.querySelector('[data-shell-region="home-grid"]') || container.querySelector('.phone-app-grid');
    const currentDock = container.querySelector('[data-shell-region="home-dock"]') || container.querySelector('.phone-dock');
    const currentStatusBar = container.querySelector('[data-shell-region="home-status-bar"]');

    if (currentRoot instanceof HTMLElement && currentGrid instanceof HTMLElement && currentDock instanceof HTMLElement) {
        const style = String(homeShellStyle || '');
        if (currentRoot.getAttribute('style') !== style) currentRoot.setAttribute('style', style);
        return {
            root: currentRoot,
            grid: currentGrid,
            dock: currentDock,
            statusBar: currentStatusBar,
            bootstrapped: false,
        };
    }

    container.innerHTML = buildHomeShellHtml(homeShellStyle);

    return {
        root: container.querySelector('[data-home-shell="root"]') || container.querySelector('.phone-home'),
        grid: container.querySelector('[data-shell-region="home-grid"]') || container.querySelector('.phone-app-grid'),
        dock: container.querySelector('[data-shell-region="home-dock"]') || container.querySelector('.phone-dock'),
        statusBar: container.querySelector('[data-shell-region="home-status-bar"]'),
        bootstrapped: true,
    };
}

/**
 * 局部更新主屏 grid 区域（不重建 shell）。
 * @param {HTMLElement | null | undefined} grid
 * @param {Array} apps view-model 输出的 apps 列表
 */
export function patchHomeGrid(grid, apps = []) {
    if (!(grid instanceof HTMLElement)) return;
    const previous = [...grid.children];
    const byKey = new Map(previous.map(node => [node.dataset.sheetKey, node]));
    const next = apps.map(item => {
        let app = byKey.get(item.key);
        if (!app) {
            app = document.createElement('div');
            app.className = 'phone-app-item';
            app.dataset.sheetKey = item.key;
        }
        if (item.route) {
            if (app.dataset.route !== item.route) app.dataset.route = item.route;
        } else if (app.hasAttribute('data-route')) delete app.dataset.route;
        if (app.style.animationDelay !== item.animationDelay) app.style.animationDelay = item.animationDelay;
        patchHtml(app, buildHomeAppItemHtml(item.iconHtml, item.name));
        patchHomeBadge(app, item.badgeText, item.totalCount, platformByAppId.has(item.key));
        return app;
    });
    if (next.length !== previous.length || next.some((node, index) => node !== previous[index])) grid.replaceChildren(...next);
}

/**
 * 局部更新主屏 dock 区域。
 * @param {HTMLElement | null | undefined} dock
 * @param {Array} dockApps view-model 输出的 dockApps 列表
 */
export function patchHomeDock(dock, dockApps = []) {
    if (!(dock instanceof HTMLElement)) return;

    const items = dockApps.map(app => `<div class="phone-dock-item phone-dock-item-${escapeHtmlAttr(app.safeAppIdClass)}" data-dock-app-id="${escapeHtmlAttr(app.id)}" aria-label="${escapeHtmlAttr(app.name || '')}">${buildDockItemHtml(app.iconHtml, app.name)}</div>`);
    patchHtml(dock, `<div class="phone-dock-material">${items.join('')}</div>`);
}

function patchHomeBadge(app, badgeText, total, unread) {
    const iconWrap = app.querySelector('.phone-app-icon');
    if (!iconWrap) return;
    let badge = iconWrap.querySelector('.phone-table-count-badge');
    if (!badgeText) {
        badge?.remove();
        return;
    }

    if (!(badge instanceof HTMLElement)) {
        badge = document.createElement('div');
        badge.className = 'phone-table-count-badge';
        iconWrap.appendChild(badge);
    }
    if (badge.textContent !== badgeText) badge.textContent = badgeText;
    const label = unread ? t`未读消息 ${total}` : t`总条目数 ${total}`;
    if (badge.getAttribute('aria-label') !== label) badge.setAttribute('aria-label', label);
}

function patchHomeUnread(grid, counts) {
    if (!(grid instanceof HTMLElement)) return;
    for (const app of grid.children) {
        const platform = platformByAppId.get(app.dataset.sheetKey);
        if (!platform) continue;
        const total = normalizeQQHomeUnreadTotal(counts?.[platform]);
        patchHomeBadge(app, formatQQHomeUnreadBadge(total), total, true);
    }
}

function scheduleHomeTableReadyRetry(container, runtime, navigationContext) {
    const host = /** @type {any} */ (container);
    const existingStop = host[HOME_TABLE_READY_RETRY_KEY];

    if (navigationContext?.catalog?.length > 0) {
        if (typeof existingStop === 'function') existingStop();
        return false;
    }
    if (typeof existingStop === 'function') return false;

    let remainingAttempts = HOME_TABLE_READY_RETRY_MAX;
    let intervalId = null;
    let unregisterCleanup = () => {};

    const stop = () => {
        if (intervalId !== null) {
            runtime.clearInterval(intervalId);
            intervalId = null;
        }
        if (host[HOME_TABLE_READY_RETRY_KEY] === stop) {
            delete host[HOME_TABLE_READY_RETRY_KEY];
        }
        unregisterCleanup();
        unregisterCleanup = () => {};
    };

    intervalId = runtime.setInterval(() => {
        const phoneContainer = container.closest('#yuzi-phone-standalone');
        if (runtime.isDisposed()
            || getCurrentRoute() !== 'home'
            || !phoneContainer?.classList.contains('visible')) {
            stop();
            return;
        }

        remainingAttempts -= 1;
        const rawData = getTableData();
        const readyContext = rawData && buildTableNavigationContext(rawData);
        if (readyContext?.catalog.length) {
            stop();
            renderHomeScreen(container, rawData, readyContext);
            return;
        }

        if (remainingAttempts <= 0) stop();
    }, HOME_TABLE_READY_RETRY_DELAY_MS);

    host[HOME_TABLE_READY_RETRY_KEY] = stop;
    unregisterCleanup = runtime.registerCleanup(stop);
    return true;
}

/**
 * 主屏渲染入口。
 * @param {HTMLElement} container
 * @param {object} [initialTableData] 重试时刚读到的表格数据，仅用于本次渲染。
 */
export function renderHomeScreen(container, initialTableData, initialNavigation) {
    if (!(container instanceof HTMLElement)) return;

    const rawData = initialTableData ?? getTableData();
    const phoneSettings = getPhoneSettings();

    const appIconSize = clampNumber(phoneSettings.appIconSize, 40, 88, defaultSettings.appIconSize);
    const appIconRadius = clampNumber(phoneSettings.appIconRadius, 6, 26, defaultSettings.appIconRadius);
    const appGridColumns = clampNumber(phoneSettings.appGridColumns, 3, 6, defaultSettings.appGridColumns);
    const appGridGap = clampHomeGridGap(phoneSettings.appGridGap);
    const dockIconSize = clampNumber(phoneSettings.dockIconSize, 32, 72, defaultSettings.dockIconSize);
    const { color: homeAppLabelColor, shadow: homeAppLabelShadow } = resolveHomeAppLabelColorTokens(phoneSettings.homeAppLabelColorMode);

    const bgStyle = phoneSettings.backgroundImage
        ? `background-image: url(${escapeHtmlAttr(phoneSettings.backgroundImage)}); background-size: cover; background-position: center;`
        : '';

    const homeShellStyle = buildHomeShellStyleText({
        bgStyle,
        homeAppLabelColor,
        homeAppLabelShadow,
        appIconSize,
        appIconRadius,
        appGridColumns,
        appGridGap,
        dockIconSize,
    });

    const interactionRuntime = ensureHomeInteractionRuntime(container);
    const shell = ensureHomeShell(container, homeShellStyle);
    if (shell.root instanceof HTMLElement) {
        shell.root.dataset.homeAppLabelColorMode = phoneSettings.homeAppLabelColorMode === 'black' ? 'black' : 'white';
    }
    const grid = shell.grid;
    const dock = shell.dock;
    const unreadProjection = ensureQQHomeUnreadProjection({
        container,
        facade: getQQV2Facade(),
        runtime: interactionRuntime,
        onChange: (_qqUnreadTotal, counts) => {
            if (!interactionRuntime.isDisposed()) patchHomeUnread(grid, counts);
        },
    });
    const navigationContext = initialNavigation ?? (rawData ? buildTableNavigationContext(rawData) : null);
    const viewModel = patchHomeTables(shell, rawData, phoneSettings, unreadProjection, navigationContext);
    bindHomeGridInteractions(grid, { navigateTo, runtime: interactionRuntime });

    patchHomeDock(dock, viewModel.dockApps);
    bindHomeDockInteractions(dock, viewModel.dockApps, container, {
        navigateTo,
        openVisualizerWithStatus,
        openDatabaseUiWithStatus,
        runtime: interactionRuntime,
    });
    watchHomeTables(container, interactionRuntime, shell, unreadProjection);
    scheduleHomeTableReadyRetry(container, interactionRuntime, navigationContext);
}


/**
 * 局部更新主屏时间栏内容。
 * @param {HTMLElement | null | undefined} statusBarEl
 * @param {object} data
 * @param {HTMLElement | null | undefined} rootEl
 */
export function patchStatusBar(statusBarEl, data, rootEl) {
    if (!(statusBarEl instanceof HTMLElement)) return;

    const hasData = data && (data.currentTime || data.weekday || data.dayStatus || data.weather || data.majorEvent);

    if (!hasData) {
        statusBarEl.style.display = 'none';
        patchHtml(statusBarEl, '');
        if (rootEl instanceof HTMLElement) rootEl.classList.remove('has-status-bar');
        return;
    }

    if (rootEl instanceof HTMLElement) rootEl.classList.add('has-status-bar');
    statusBarEl.style.display = '';
    patchHtml(statusBarEl, buildStatusBarHtml(data));
}
