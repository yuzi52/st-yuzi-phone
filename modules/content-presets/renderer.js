import { t } from '../i18n/index.js';
import { acquireCurrentViewingSheet, releaseCurrentViewingSheet, subscribeTableUpdate } from '../phone-core/callbacks.js';
import { getTableData } from '../phone-core/data-api.js';
import { registerRoutePageCleanup } from '../phone-core/route-page-lifecycle.js';
import { getPhoneCoreState } from '../phone-core/state.js';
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
import { createPresetStateSnapshot, createTableSnapshot } from './snapshot.js';

const contentPresetHostAppearance = createContentPresetHostAppearance();
let styleScopeSequence = 0;

function scopePageStyle(root, style) {
    if (!document.head || typeof root.setAttribute !== 'function') return;
    const scope = `yuzi-preset-${++styleScopeSequence}`;
    root.setAttribute('data-yuzi-preset-scope', scope);
    const source = style.textContent;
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
            style.textContent = scopeRule.cssText;
        }
    } finally {
        style.remove();
        style.media = media;
    }
}

const DEFAULT_RUNTIME_DEPS = Object.freeze({
    acquireCurrentViewingSheet, contentPresetScrollRegistry, createAssetRuntime,
    createContentPresetAppearanceBridge, createContentPresetActions, createContentPresetInstance,
    createContentPresetRuntimeContextController, createPresetAssetsRuntime, contentPresetHostAppearance,
    contentPresetImageGenerationHost, getContentPresetIndexSnapshot, getPhoneCoreState, getPresetRecord,
    getTableData, importContentPresetModule, invokeContentPresetMount, isContentPresetFullPageRuntimeEnabled,
    matchesPresetItem, registerRoutePageCleanup, releaseCurrentViewingSheet, resolveStableChatId, subscribeTableUpdate,
});

const DISABLED_NAV = Object.freeze({ previous: { disabled: true }, next: { disabled: true } });

function createState(rawData, { sheetKey, route }, version, bottom, navigationContext) {
    return createPresetStateSnapshot({
        rawData, sheetKey, route, version,
        navigationState: bottom ? DISABLED_NAV : buildTableNavigationControlState(rawData, sheetKey, { navigationContext }),
    });
}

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
        try {
            initialState = createState(
                options.initialTableData || runtimeDeps.getTableData(), target, version, bottom,
                options.initialTableData ? options.initialNavigationContext : undefined,
            );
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
            instance.transition('importing');

            const record = await runtimeDeps.getPresetRecord(binding.presetId);
            const item = record?.items?.find(entry => entry.id === binding.itemId);
            const currentTable = createTableSnapshot(runtimeDeps.getTableData(), target.sheetKey, { includeRows: false });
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
                item, presetId: binding.presetId, itemId: binding.itemId, sheetKey: target.sheetKey, isCurrent,
            }) || {};
            contextController = runtimeDeps.createContentPresetRuntimeContextController({
                root, signal: instance.signal, initialState,
                actions: Object.freeze({ ...actions, ...imageActions }),
                presetAssets, resolveAsset: assetRuntime.resolveAsset,
            });
            cleanups.push(() => contextController?.dispose());

            const moduleRuntime = await runtimeDeps.importContentPresetModule({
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
            try { options.onCommitted?.(); } catch {}
            try {
                const unsub = runtimeDeps.subscribeTableUpdate(() => {
                    if (!isCurrent()) return;
                    try {
                        const rawData = runtimeDeps.getTableData();
                        const nextTable = createTableSnapshot(rawData, target.sheetKey, { includeRows: false });
                        if (!nextTable || !runtimeDeps.matchesPresetItem(item, { tableName: nextTable.tableName, headers: nextTable.rawHeaders })) {
                            if (bottom) fallback();
                            return;
                        }
                        contextController.publish(createState(rawData, target, ++version, bottom), 'table-data');
                    } catch {}
                });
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
