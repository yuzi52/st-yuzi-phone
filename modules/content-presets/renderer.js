import { t } from '../i18n/index.js';
import { acquireCurrentViewingSheet, releaseCurrentViewingSheet, subscribeTableUpdate } from '../phone-core/callbacks.js';
import { getTableData } from '../phone-core/data-api.js';
import { registerRoutePageCleanup } from '../phone-core/route-page-lifecycle.js';
import { getPhoneCoreState, subscribePhoneActivity } from '../phone-core/state.js';
import { buildTableNavigationControlState } from '../table-navigation/controls.js';
import { resolveStableChatId } from '../integration/chat-identity.js';
import { isContentPresetFullPageRuntimeEnabled } from './activation-gate.js';
import { createAssetRuntime, decodePresetFileText } from './asset-runtime.js';
import { createContentPresetAppearanceBridge, createContentPresetHostAppearance } from './host-appearance.js';
import { contentPresetImageGenerationHost } from './image-generation-host.js';
import { getContentPresetIndexSnapshot } from './index-state.js';
import { createContentPresetInstance } from './instance-coordinator.js';
import { matchesPresetItem } from './matcher.js';
import { createPresetAssetsRuntime } from './preset-assets.js';
import { getPresetRecord } from './repository.js';
import { createContentPresetActions } from './runtime-actions.js';
import { createContentPresetRuntimeContextController } from './runtime-context.js';
import { importContentPresetModule, invokeContentPresetMount } from './script-runtime.js';
import { contentPresetScrollRegistry } from './scroll-registry.js';
import { createPresetStateSnapshot } from './snapshot.js';

const contentPresetHostAppearance = createContentPresetHostAppearance();
const MAX_SCOPED_STYLE_CACHE = 16;
const scopedStyleCache = new Map();
let styleScopeSequence = 0;

export function clearScopedPageStyleCache() {
    scopedStyleCache.clear();
}

function readScopedStyleCache(source) {
    if (!scopedStyleCache.has(source)) return null;
    const entry = scopedStyleCache.get(source);
    scopedStyleCache.delete(source);
    scopedStyleCache.set(source, entry);
    return entry;
}

function writeScopedStyleCache(source, entry) {
    if (scopedStyleCache.has(source)) scopedStyleCache.delete(source);
    scopedStyleCache.set(source, entry);
    while (scopedStyleCache.size > MAX_SCOPED_STYLE_CACHE) {
        const oldestKey = scopedStyleCache.keys().next().value;
        scopedStyleCache.delete(oldestKey);
    }
}

function scopePageStyle(root, style) {
    if (!document.head || typeof root.setAttribute !== 'function') return;
    const source = style.textContent;
    const cached = readScopedStyleCache(source);
    if (cached) {
        root.setAttribute('data-yuzi-preset-scope', cached.scope);
        style.textContent = cached.cssText;
        return;
    }

    const scope = `yuzi-preset-${++styleScopeSequence}`;
    root.setAttribute('data-yuzi-preset-scope', scope);
    const { media } = style;
    style.media = 'not all';
    style.textContent = `@scope ([data-yuzi-preset-scope="${scope}"]) {${source}}`;
    document.head.append(style);
    try {
        const scopeRule = style.sheet?.cssRules?.[0];
        if (!scopeRule?.cssRules || !scopeRule.cssText.startsWith('@scope')) {
            style.textContent = source;
        } else {
            const normalizeSelectors = (rules) => {
                for (const rule of rules) {
                    if (rule.selectorText) rule.selectorText = rule.selectorText.replace(/:root\b|:host\b(?![-(])/g, ':scope');
                    if (rule.cssRules) normalizeSelectors(rule.cssRules);
                }
            };
            normalizeSelectors(scopeRule.cssRules);
            const { cssText } = scopeRule;
            style.textContent = cssText;
            writeScopedStyleCache(source, { scope, cssText });
        }
    } finally {
        style.remove();
        style.media = media;
    }
}

function collectStyleElements(root) {
    if (!root) return [];
    if (typeof root.querySelectorAll === 'function') {
        return Array.from(root.querySelectorAll('style'));
    }
    const found = [];
    const visit = (node) => {
        const children = node?.children;
        if (!children) return;
        for (const child of children) {
            if (String(child?.tagName || '').toLowerCase() === 'style') found.push(child);
            visit(child);
        }
    };
    visit(root);
    return found;
}

function createPresetStyleSuspender(root) {
    const disabledStyles = new Set();
    return {
        setSuspended(suspended) {
            if (!root) return;
            if (suspended) {
                for (const styleEl of collectStyleElements(root)) {
                    if (disabledStyles.has(styleEl) || styleEl.disabled === true || styleEl.sheet?.disabled === true) {
                        continue;
                    }
                    disabledStyles.add(styleEl);
                    styleEl.disabled = true;
                    if (styleEl.sheet) styleEl.sheet.disabled = true;
                }
                if (root.dataset) root.dataset.yuziPresetSuspended = 'true';
            } else {
                for (const styleEl of disabledStyles) {
                    styleEl.disabled = false;
                    if (styleEl.sheet) styleEl.sheet.disabled = false;
                }
                disabledStyles.clear();
                if (root.dataset) delete root.dataset.yuziPresetSuspended;
            }
        },
        clear() {
            disabledStyles.clear();
        },
    };
}

function readRawTableMeta(rawData, sheetKey) {
    const key = String(sheetKey ?? '').trim();
    const sheet = rawData?.[key];
    if (!key || !sheet || !Array.isArray(sheet.content)) return null;
    return {
        tableName: String(sheet.name || key).trim() || key,
        rawHeaders: Array.isArray(sheet.content[0]) ? sheet.content[0] : [],
    };
}

function computeTableStateSignature(rawData, sheetKey, navigationState) {
    const key = String(sheetKey ?? '').trim();
    const sheet = rawData?.[key];
    if (!key || !sheet || !Array.isArray(sheet.content)) return '';

    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    const mixCode = (code) => {
        h1 = Math.imul(h1 ^ code, 0x01000193);
        h2 = Math.imul(h2 ^ (code + 0x9e3779b9), 0x85ebca6b);
    };
    const mixString = (value) => {
        mixCode(value.length);
        for (let i = 0; i < value.length; i += 1) {
            mixCode(value.charCodeAt(i));
        }
    };
    const mixCell = (cell) => {
        if (typeof cell === 'string') {
            mixCode(1);
            mixString(cell);
        } else if (cell === null) {
            mixCode(2);
        } else if (cell === undefined) {
            mixCode(3);
        } else if (typeof cell === 'number') {
            mixCode(4);
            mixString(Object.is(cell, -0) ? '-0' : String(cell));
        } else if (typeof cell === 'boolean') {
            mixCode(cell ? 5 : 6);
        } else {
            mixCode(7);
            try { mixString(JSON.stringify(cell) ?? ''); } catch { mixString(String(cell)); }
        }
    };

    const tableName = String(sheet.name || key).trim() || key;
    mixString(tableName);

    const rawHeaders = Array.isArray(sheet.content[0]) ? sheet.content[0] : [];
    mixCode(rawHeaders.length);
    for (let i = 0; i < rawHeaders.length; i += 1) {
        mixString(String(rawHeaders[i] ?? '').trim() || `列${i + 1}`);
    }

    let rowCount = 0;
    let cellCount = 0;
    for (let r = 1; r < sheet.content.length; r += 1) {
        const row = sheet.content[r];
        if (!Array.isArray(row)) continue;
        rowCount += 1;
        cellCount += row.length;
        mixCode(row.length);
        for (let c = 0; c < row.length; c += 1) {
            mixCell(row[c]);
        }
    }

    const { previous = {}, next = {} } = navigationState || {};
    const canPrevious = previous.disabled !== true && !!previous.target ? 1 : 0;
    const canNext = next.disabled !== true && !!next.target ? 1 : 0;
    return `${canPrevious}:${canNext}:${rowCount}:${cellCount}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

const DEFAULT_RUNTIME_DEPS = Object.freeze({
    acquireCurrentViewingSheet, contentPresetScrollRegistry, createAssetRuntime,
    createContentPresetAppearanceBridge, createContentPresetActions, createContentPresetInstance,
    createContentPresetRuntimeContextController, createPresetAssetsRuntime, contentPresetHostAppearance,
    contentPresetImageGenerationHost, getContentPresetIndexSnapshot, getPhoneCoreState, getPresetRecord,
    getTableData, importContentPresetModule, invokeContentPresetMount, isContentPresetFullPageRuntimeEnabled,
    matchesPresetItem, registerRoutePageCleanup, releaseCurrentViewingSheet, resolveStableChatId,
    subscribePhoneActivity, subscribeTableUpdate,
});

const DISABLED_NAV = Object.freeze({ previous: { disabled: true }, next: { disabled: true } });

export function __test__createTryRenderContentPreset(overrides = {}) {
    const runtimeDeps = { ...DEFAULT_RUNTIME_DEPS, ...overrides };
    const isActiveToken = renderToken => !Number.isFinite(renderToken) || runtimeDeps.getPhoneCoreState().routeRenderToken === renderToken;

    return async function tryRenderContentPreset(page, target, options = {}) {
        if (!runtimeDeps.isContentPresetFullPageRuntimeEnabled()) return false;
        const bottom = options.surface === 'bottom';
        const indexSnapshot = runtimeDeps.getContentPresetIndexSnapshot();
        const binding = bottom ? options.binding : (indexSnapshot.status === 'ready' ? indexSnapshot.activeByTable.get(target?.sheetKey) : null);
        if (!binding || !(page instanceof HTMLElement) || !target?.sheetKey) return false;

        let version = 0;
        let initialState;
        let lastStateSignature = '';
        try {
            const initialRawData = options.initialTableData || runtimeDeps.getTableData();
            const initialNavigationState = bottom
                ? DISABLED_NAV
                : buildTableNavigationControlState(initialRawData, target.sheetKey, {
                    navigationContext: options.initialTableData ? options.initialNavigationContext : undefined,
                });
            initialState = createPresetStateSnapshot({
                rawData: initialRawData,
                sheetKey: target.sheetKey,
                route: target.route,
                version,
                navigationState: initialNavigationState,
            });
            if (initialState) {
                lastStateSignature = computeTableStateSignature(initialRawData, target.sheetKey, initialNavigationState);
            }
        } catch { return false; }
        if (!initialState) return false;

        const root = document.createElement('div');
        root.className = 'phone-content-preset-root';
        page.replaceChildren(root);

        const cleanups = [];
        let owner = null;
        let contextController = null;
        let instance = null;
        let fallbackStarted = false;
        let committed = false;
        let item = null;
        const phoneState = bottom ? null : runtimeDeps.getPhoneCoreState();
        let suspended = !bottom && phoneState?.isPhoneActive === false && phoneState?.isPhoneUiInitialized !== false;
        let pendingUpdateWhileHidden = false;
        const styleSuspender = bottom ? null : createPresetStyleSuspender(root);
        if (styleSuspender) cleanups.push(() => styleSuspender.clear());
        const scrollKey = { surface: bottom ? 'bottom' : 'page', chatId: '', sheetKey: target.sheetKey, presetId: binding.presetId, itemId: binding.itemId };
        const cleanup = () => {
            cleanups.splice(0).reverse().forEach((fn) => { try { fn?.(); } catch {} });
            contextController = null;
            runtimeDeps.releaseCurrentViewingSheet(owner);
            owner = null;
            root.remove();
        };
        const isCurrent = () => instance?.isCurrent(bottom ? undefined : runtimeDeps.getPhoneCoreState().routeRenderToken) === true;
        const fallback = () => {
            if (fallbackStarted || !isCurrent()) return;
            fallbackStarted = true;
            instance.dispose();
            options.originalRenderer?.(page);
        };
        const handleTableUpdate = () => {
            if (!isCurrent()) return;
            if (suspended) {
                pendingUpdateWhileHidden = true;
                return;
            }
            try {
                const rawData = runtimeDeps.getTableData();
                const nextTable = readRawTableMeta(rawData, target.sheetKey);
                if (!nextTable || !runtimeDeps.matchesPresetItem(item, { tableName: nextTable.tableName, headers: nextTable.rawHeaders })) {
                    if (bottom) fallback();
                    return;
                }
                const navState = bottom ? DISABLED_NAV : buildTableNavigationControlState(rawData, target.sheetKey);
                const nextSignature = computeTableStateSignature(rawData, target.sheetKey, navState);
                if (nextSignature === lastStateSignature) return;
                const nextState = createPresetStateSnapshot({
                    rawData,
                    sheetKey: target.sheetKey,
                    route: target.route,
                    version: version + 1,
                    navigationState: navState,
                });
                if (!nextState) return;
                version += 1;
                lastStateSignature = nextSignature;
                contextController.publish(nextState, 'table-data');
            } catch {}
        };

        try {
            if (!bottom) owner = runtimeDeps.acquireCurrentViewingSheet(target.sheetKey);
            instance = runtimeDeps.createContentPresetInstance({
                surface: bottom ? 'bottom' : 'page',
                sheetKey: target.sheetKey,
                routeToken: bottom ? undefined : options.renderToken,
                isPageOwner: bottom ? options.isCurrent : () => isActiveToken(options.renderToken),
                onStopUpdates: () => contextController?.dispose(),
                onCaptureScroll: () => { if (committed && scrollKey.chatId) runtimeDeps.contentPresetScrollRegistry.write(scrollKey, root.scrollTop); },
                onHostCleanup: cleanup,
            });
            options.onInstance?.(instance);
            cleanups.push(runtimeDeps.registerRoutePageCleanup(page, () => instance.dispose()));
            if (!bottom) {
                try {
                    const unsubActivity = runtimeDeps.subscribePhoneActivity?.((active) => {
                        if (!isCurrent()) return;
                        if (active === false) {
                            suspended = true;
                            if (committed) styleSuspender.setSuspended(true);
                        } else if (active === true) {
                            suspended = false;
                            if (committed) {
                                styleSuspender.setSuspended(false);
                                if (pendingUpdateWhileHidden) {
                                    pendingUpdateWhileHidden = false;
                                    handleTableUpdate();
                                }
                            }
                        }
                    });
                    if (typeof unsubActivity === 'function') cleanups.push(unsubActivity);
                } catch {}
            }
            instance.transition('importing');

            const record = await runtimeDeps.getPresetRecord(binding.presetId);
            item = record?.items?.find(entry => entry.id === binding.itemId);
            const currentTable = readRawTableMeta(runtimeDeps.getTableData(), target.sheetKey);
            if (!item?.activatable || !runtimeDeps.matchesPresetItem(item, { tableName: initialState.tableName, headers: currentTable?.rawHeaders })) {
                throw new Error(t("绑定项已失效"));
            }
            if (!isCurrent()) { instance.dispose(); return true; }

            const assetRuntime = runtimeDeps.createAssetRuntime(record);
            cleanups.push(() => assetRuntime.dispose());
            const presetAssets = runtimeDeps.createPresetAssetsRuntime(record.id);
            cleanups.push(() => presetAssets.dispose());

            const html = decodePresetFileText(record, item.entry.html);
            const css = decodePresetFileText(record, item.entry.css);
            root.innerHTML = html ? assetRuntime.rewriteHtml(html, item.entry.html) : '';
            if (css) {
                const style = document.createElement('style');
                style.textContent = assetRuntime.rewriteCss(css, item.entry.css);
                scopePageStyle(root, style);
                root.prepend(style);
            }
            cleanups.push(runtimeDeps.createContentPresetAppearanceBridge(root, item, runtimeDeps.contentPresetHostAppearance));
            scrollKey.chatId = runtimeDeps.resolveStableChatId();

            const actions = runtimeDeps.createContentPresetActions({
                sheetKey: target.sheetKey,
                disabled: bottom,
                getRoute: () => (bottom ? target.route : runtimeDeps.getPhoneCoreState().currentRoute),
                isCurrent,
            });
            const imageActions = runtimeDeps.contentPresetImageGenerationHost?.createPageActions?.({
                item, presetId: binding.presetId, itemId: binding.itemId, sheetKey: target.sheetKey, surface: bottom ? 'bottom' : 'page', isCurrent,
            }) || {};
            contextController = runtimeDeps.createContentPresetRuntimeContextController({
                root, signal: instance.signal, initialState,
                actions: Object.freeze({ ...actions, ...imageActions }),
                presetAssets, resolveAsset: assetRuntime.resolveAsset,
            });
            cleanups.push(() => contextController?.dispose());

            const moduleRuntime = await runtimeDeps.importContentPresetModule({
                cacheKey: record.id && item.entry?.mount ? `${record.id}\0${item.entry.mount}` : '',
                source: decodePresetFileText(record, item.entry.mount),
                signal: instance.signal,
                importModule: options.importModule,
            });
            cleanups.push(() => moduleRuntime.disposeModuleUrl());
            if (!isCurrent()) { instance.dispose(); return true; }

            instance.transition('mounting');
            const disposer = await runtimeDeps.invokeContentPresetMount({
                mount: moduleRuntime.mount,
                context: contextController.context,
                signal: instance.signal,
                onLateDisposer: lateDisposer => instance.setAuthorDisposer(lateDisposer),
            });
            instance.setAuthorDisposer(disposer);
            if (!isCurrent()) { instance.dispose(); return true; }

            instance.transition('active');
            committed = true;
            if (suspended) styleSuspender?.setSuspended(true);
            try { options.onCommitted?.(); } catch {}
            try {
                const unsub = runtimeDeps.subscribeTableUpdate(handleTableUpdate);
                if (typeof unsub === 'function') cleanups.push(unsub);
            } catch {}
            try {
                if (scrollKey.chatId) cleanups.push(runtimeDeps.contentPresetScrollRegistry.restore(root, scrollKey, isCurrent));
            } catch {}
            return true;
        } catch {
            if (!instance) cleanup();
            else if (!committed) fallback();
            return true;
        }
    };
}

export const tryRenderContentPreset = __test__createTryRenderContentPreset();
