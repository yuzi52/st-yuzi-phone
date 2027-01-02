import { getContentPresetIndexSnapshot, subscribeContentPresetIndex } from '../content-presets/index-state.js';
import { tryRenderContentPreset } from '../content-presets/renderer.js';
import { resolveTableNavigationTarget } from '../table-navigation/catalog.js';
import { mountBottomTheater } from '../phone-theater/bottom-renderer.js';

const NOOP_STYLE_DEDUPER = Object.freeze({
    scan() {},
    activate() {},
    dispose() {},
});

function getStyleMedia(styleEl) {
    return typeof styleEl?.media === 'string' ? styleEl.media.trim() : '';
}

function isStyleDisabled(styleEl) {
    return Boolean(styleEl?.disabled || styleEl?.sheet?.disabled);
}

function setStyleDisabled(styleEl, disabled) {
    styleEl.disabled = disabled;
    if (styleEl.sheet) styleEl.sheet.disabled = disabled;
}

/**
 * Suppresses staging <style> elements whose exact text & media already match
 * an active <style> on the currently displayed page, preventing duplicate
 * multi-megabyte stylesheets from being active simultaneously during switch.
 */
function createStagingStyleDeduper(container, stagingPage) {
    const activeByLength = new Map();
    for (const el of container.querySelectorAll('style')) {
        if (el.closest?.('[data-staging]') || stagingPage.contains?.(el)) continue;
        if (isStyleDisabled(el)) continue;
        const media = getStyleMedia(el);
        if (media.toLowerCase() === 'not all') continue;
        const text = el.textContent;
        if (!text) continue;
        let bucket = activeByLength.get(text.length);
        if (!bucket) {
            bucket = [];
            activeByLength.set(text.length, bucket);
        }
        bucket.push({ text, media });
    }
    if (activeByLength.size === 0) return NOOP_STYLE_DEDUPER;

    const suppressedStyles = new Set();
    let closed = false;

    const matchesActiveStyle = styleEl => {
        const text = styleEl.textContent;
        if (!text) return false;
        const bucket = activeByLength.get(text.length);
        if (!bucket) return false;
        const media = getStyleMedia(styleEl);
        return bucket.some(entry => entry.media === media && entry.text === text);
    };

    const syncStyle = styleEl => {
        if (closed || !styleEl || styleEl.tagName !== 'STYLE') return;
        if (suppressedStyles.has(styleEl)) {
            if (!matchesActiveStyle(styleEl)) {
                setStyleDisabled(styleEl, false);
                suppressedStyles.delete(styleEl);
            }
            return;
        }
        if (isStyleDisabled(styleEl) || !matchesActiveStyle(styleEl)) return;
        setStyleDisabled(styleEl, true);
        suppressedStyles.add(styleEl);
    };

    const inspectNode = node => {
        if (!node || node.nodeType !== 1) return;
        if (node.tagName === 'STYLE') {
            syncStyle(node);
            return;
        }
        if (node.firstElementChild && typeof node.querySelectorAll === 'function') {
            for (const styleEl of node.querySelectorAll('style')) syncStyle(styleEl);
        }
    };

    const scan = () => {
        if (closed) return;
        for (const styleEl of stagingPage.querySelectorAll('style')) syncStyle(styleEl);
    };

    const observer = typeof MutationObserver === 'function'
        ? new MutationObserver(records => {
            if (closed) return;
            if (!records?.length) {
                scan();
                return;
            }
            for (const record of records) {
                if (record.target?.tagName === 'STYLE') syncStyle(record.target);
                for (const node of record.addedNodes || []) inspectNode(node);
            }
        })
        : null;
    observer?.observe(stagingPage, { childList: true, subtree: true });

    const close = () => {
        if (closed) return false;
        closed = true;
        observer?.disconnect();
        activeByLength.clear();
        return true;
    };

    return {
        scan,
        activate() {
            if (!close()) return;
            for (const styleEl of suppressedStyles) setStyleDisabled(styleEl, false);
            suppressedStyles.clear();
        },
        dispose() {
            if (!close()) return;
            suppressedStyles.clear();
        },
    };
}

/**
 * Owns one open bottom content surface. A saved selection is read only on open;
 * package replacement/deletion is the sole index mutation that retires a live page.
 */
export function createBottomContentRenderer(container, options = {}) {
    let openedSheet = '', binding = null, rawData = null;
    let current = null, pending = null;
    let custom = false, waitingForIndex = false, disposed = false;
    const setCustom = value => { custom = value; container.dataset.beautified = String(value); };
    const disposeView = view => {
        view?.styleDeduper?.dispose();
        if (view) view.styleDeduper = null;
        view?.instance?.dispose();
        view?.theater?.dispose();
        view?.page?.remove();
    };
    const cancelPending = () => {
        const previous = pending; pending = null;
        disposeView(previous);
    };
    const commit = view => {
        view?.styleDeduper?.scan();
        options.onBeforeChange?.();
        const children = view ? [...view.page.children] : [];
        if (pending) children.push(pending.page);
        const previous = current; current = view;
        disposeView(previous);
        if (view) {
            view.styleDeduper?.activate();
            view.styleDeduper = null;
        } else if (pending) {
            pending.styleDeduper?.activate();
            pending.styleDeduper = null;
        }
        container.replaceChildren(...children);
        view?.page.remove();
        setCustom(!!view);
    };
    const fallback = view => {
        if (view !== current && view !== pending) return;
        if (view === pending) cancelPending();
        if (view.key === openedSheet) binding = null;
        commit(null);
        options.onChange?.();
    };
    const update = (sheetKey, raw) => {
        if (disposed) return false;
        rawData = raw;
        const key = sheetKey === 'review' ? '' : String(sheetKey || '');
        if (key === openedSheet) {
            if (current?.theater && current.key === key) {
                if (resolveTableNavigationTarget(raw, key)?.sceneId !== binding.sceneId) fallback(current);
                else { try { current.theater.update(raw); } catch { fallback(current); } }
            }
            return custom || !!pending;
        }
        cancelPending();
        openedSheet = key; binding = null; waitingForIndex = false;
        if (key && current?.key === key) { binding = current.binding; return custom; }
        if (!key) { commit(null); return false; }
        const index = getContentPresetIndexSnapshot();
        waitingForIndex = index.status === 'loading';
        if (waitingForIndex) return custom;
        binding = index.status === 'ready' ? index.bottomByTable.get(key) : null;
        if (!binding) { commit(null); return false; }
        const view = { key, binding, instance: null, theater: null, page: null, styleDeduper: null };
        const isCurrent = () => !disposed && (current === view || pending === view) && container.isConnected;
        if (binding.kind === 'builtin') {
            commit(null);
            if (resolveTableNavigationTarget(raw, key)?.sceneId !== binding.sceneId) { binding = null; return false; }
            current = view; setCustom(true);
            try { view.theater = mountBottomTheater(container, key, binding.sceneId, raw, { isCurrent }); }
            catch { fallback(view); }
        } else {
            // Keep the displayed page alive, as QQ does while preparing a chat.
            // A connected, full-size stage also preserves author layout measurements.
            view.page = document.createElement('div');
            view.page.className = 'yuzi-bottom-content';
            view.page.dataset.beautified = 'true';
            view.page.dataset.staging = 'true';
            view.page.inert = true;
            view.page.setAttribute('aria-hidden', 'true');
            pending = view;
            container.append(view.page);
            view.styleDeduper = createStagingStyleDeduper(container, view.page);
            void tryRenderContentPreset(view.page, { sheetKey: key, route: `table:${key}` }, {
                surface: 'bottom', binding, initialTableData: raw, isCurrent,
                importModule: options.importModule,
                onInstance: value => { view.instance = value; },
                onCommitted: () => {
                    if (!isCurrent() || pending !== view) return;
                    pending = null;
                    commit(view);
                    options.onChange?.();
                },
                originalRenderer: () => { if (isCurrent()) fallback(view); },
            }).then(handled => { if (!handled && isCurrent()) fallback(view); })
                .catch(() => { if (isCurrent()) fallback(view); });
        }
        return custom || !!pending;
    };
    const unsubscribe = subscribeContentPresetIndex(index => {
        if (disposed || !openedSheet) return;
        for (const view of [current, pending]) {
            if (view?.binding.presetId && index.changedPresetIds.includes(view.binding.presetId)) fallback(view);
        }
        if (waitingForIndex && index.status !== 'loading') {
            const key = openedSheet; openedSheet = '';
            update(key, rawData);
            options.onChange?.();
        }
    });
    return {
        update,
        get pending() { return !!pending || waitingForIndex; },
        dispose() {
            if (disposed) return;
            disposed = true; unsubscribe(); cancelPending(); commit(null);
        },
    };
}
