/** Visual-neutral shared chassis primitives for multi-platform messaging apps. */
import { subscribePhoneSettingsUpdates } from '../../settings.js';
import {
    getPhoneOverlayMountRoot, getPhoneTemporaryLayerHost, mountPhoneTemporaryLayer,
} from '../../phone-core/shell-temporary-layer-host.js';
import { bindPhoneScrollGuards } from '../../phone-core/scroll-guards.js';
import { normalizeMessagingPlatform } from '../platforms.js';
import { consumePendingChatOpenTarget, subscribePendingChatOpenTarget } from './notification-navigation.js';

const SVG_NS = 'http://www.w3.org/2000/svg', DAY_MS = 86400000, DEFAULT_DIVIDER_MS = 30 * 60 * 1000;
const ZH_WEEKDAYS = Object.freeze(['日', '一', '二', '三', '四', '五', '六']);
const TRANSIENT_CLASSES = Object.freeze(['is-leaving', 'is-drag-under', 'is-push-out', 'is-pop-out']);

const posNum = (v, fb) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : fb; };
const nonNegInt = (v, fb) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fb; };
const setAttrs = (node, map, skip = '') => {
    if (map && typeof map === 'object') {
        for (const [k, v] of Object.entries(map)) if (k !== skip && v !== undefined && v !== null && v !== false) node.setAttribute(k, String(v));
    }
    return node;
};
const cloneHidden = (node, clsName) => { const cp = node.cloneNode(true); cp.className = clsName; cp.setAttribute?.('aria-hidden', 'true'); return cp; };

// 1. Micro DOM & Value Utilities
export const asText = (v) => String(v ?? '').trim();
export const asArray = (v) => (Array.isArray(v) ? v : []);
export const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export function hashSeed(value, fallback = 'PF') {
    const seed = asText(value) || String(fallback ?? 'PF');
    let h = 2166136261;
    for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
    return h >>> 0;
}
export function pickPaletteColor(name, palette, fallback = 'PF') {
    const colors = asArray(palette);
    return colors.length ? colors[hashSeed(name, fallback) % colors.length] : '';
}
export function createPlatformHandleId(prefix, name, id = '', fallbackSeed = 'user', length = 8) {
    const seed = asText(id) || asText(name) || fallbackSeed;
    let h = 5381;
    for (let i = 0; i < seed.length; i += 1) h = ((h << 5) + h) ^ seed.charCodeAt(i);
    return `${prefix}_${(h >>> 0).toString(36).slice(0, length)}`;
}
export function createPlatformDialogUi(prefix, overrides = {}) {
    const p = `yuzi-${prefix}`;
    return Object.freeze({
        layerClass: `${p}-layer`,
        sheetBackdropClass: `${p}-sheet-backdrop`,
        actionSheetClass: `${p}-action-sheet`,
        actionSheetTitleClass: `${p}-action-sheet-title`,
        actionSheetBtnClass: `${p}-action-sheet-btn`,
        actionSheetDangerClass: 'is-danger',
        modalBackdropClass: `${p}-modal-backdrop`,
        dialogClass: `${p}-dialog`,
        dialogBodyClass: `${p}-dialog-body`,
        dialogTitleClass: `${p}-dialog-title`,
        dialogInputClass: `${p}-dialog-input`,
        dialogActionsClass: `${p}-dialog-actions`,
        dialogBtnClass: `${p}-dialog-btn`,
        dialogPrimaryClass: 'is-confirm',
        dialogDangerClass: 'is-danger',
        libraryGridClass: `${p}-library-grid`,
        libraryItemClass: `${p}-library-item`,
        ...overrides,
    });
}
export function createPlatformMediaAttrs(prefix) {
    return Object.freeze({
        scopePlatform: `data-${prefix}-scope-platform`,
        scopeShared: `data-${prefix}-scope-shared`,
        pickLocal: `data-${prefix}-pick-local`,
        pickLibrary: `data-${prefix}-pick-library`,
        restoreShared: `data-${prefix}-restore-shared`,
        clearAsset: `data-${prefix}-clear-asset`,
    });
}
export function estimateVoiceDurationSeconds(msg, displayText = '', { max = 60 } = {}) {
    const ms = Number(msg?.voice?.durationMs);
    if (Number.isFinite(ms) && ms > 0) return Math.max(1, Math.min(max, Math.round(ms / 1000)));
    return Math.max(2, Math.min(59, Math.ceil(String(displayText ?? '').length / 4)));
}
export function initialChar(name, fallback = '?') {
    const text = asText(name);
    return text ? Array.from(text)[0].toUpperCase() : Array.from((typeof fallback === 'string' ? asText(fallback) : '') || '?')[0];
}
export function el(tag, className = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return setAttrs(node, attrs);
}
export function btn(label = '', className = '', attrs = {}) {
    const node = el('button', className, { type: 'button', ...attrs });
    if (label !== undefined && label !== null && String(label) !== '') node.textContent = String(label);
    return node;
}
export function frag(...nodes) {
    const f = document.createDocumentFragment();
    f.append(...nodes.flat().filter(Boolean));
    return f;
}
export function textEl(tag, className = '', text = '', attrs = {}) {
    const node = el(tag, className, attrs);
    if (text !== undefined && text !== null && text !== '') node.textContent = String(text);
    return node;
}
export function iconBtn(icon, className = '', label = '', onClick = null, attrs = {}) {
    const node = btn('', className, { ...(label ? { 'aria-label': label } : {}), ...attrs });
    if (icon) node.append(typeof icon === 'function' ? icon() : icon);
    if (typeof onClick === 'function') node.addEventListener('click', onClick);
    return node;
}
export function svgIcon(paths, { viewBox = '0 0 24 24', fill = 'none', stroke = 'currentColor', strokeWidth = '1.85' } = {}) {
    const svg = setAttrs(document.createElementNS(SVG_NS, 'svg'), {
        viewBox, fill, stroke, 'stroke-width': strokeWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
    });
    for (const spec of asArray(paths)) {
        if (!spec || typeof spec !== 'object') continue;
        svg.append(setAttrs(document.createElementNS(SVG_NS, typeof spec.tag === 'string' && spec.tag ? spec.tag : 'path'), spec, 'tag'));
    }
    return svg;
}

// 2. Story-Time Helpers
const fmtClock = (d, style = '24h') => {
    const h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, '0');
    return style === 'zh-12h' ? `${h >= 12 ? '下午' : '上午'} ${h % 12 || 12}:${m}` : `${String(h).padStart(2, '0')}:${m}`;
};
const fmtDate = (d, style = 'slash') => {
    const [y, mo, da] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
    const [mm, dd] = [String(mo).padStart(2, '0'), String(da).padStart(2, '0')];
    return { iso: `${y}-${mm}-${dd}`, 'iso-md': `${mm}-${dd}`, 'zh-md': `${mo}月${da}日`, 'zh-ymd': `${y}年 ${mo}月 ${da}日` }[style] || `${mo}/${da}`;
};
export function parseStoryTime(value) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/.exec(asText(value));
    if (!m) return null;
    const [y, mo, da, h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3]), +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
    if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59 || s > 59) return null;
    const ts = Date.UTC(y, mo - 1, da, h, mi, s), c = new Date(ts);
    return !Number.isNaN(ts) && c.getUTCFullYear() === y && c.getUTCMonth() === mo - 1 && c.getUTCDate() === da ? ts : null;
}
// 仓储按收到消息的先后返回。只在有剧情时刻的位置之间排序，缺时刻的行保留原位。
export function orderByStoryTime(rows) {
    const dated = rows.filter(row => Number.isFinite(row.activityTimestamp))
        .sort((a, b) => b.activityTimestamp - a.activityTimestamp);
    let index = 0;
    return rows.map(row => Number.isFinite(row.activityTimestamp) ? dated[index++] : row);
}

export function storyDayStart(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return null;
    const d = new Date(ts);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
function storyTimeParts(value, currentStoryTime, timeStyle) {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return null;
    const date = new Date(ts), curDay = storyDayStart(parseStoryTime(currentStoryTime)), msgDay = storyDayStart(ts);
    return { date, clock: fmtClock(date, timeStyle), diff: curDay !== null && msgDay !== null ? Math.round((curDay - msgDay) / DAY_MS) : null };
}
export function formatStoryListTime(value, currentStoryTime = '', options = {}) {
    const { todayLabel = '', yesterdayLabel = '昨天', timeStyle = '24h', dateStyle = 'slash', fallbackToTimeWhenNoCurrent = false } = asObject(options);
    const p = storyTimeParts(value, currentStoryTime, timeStyle);
    if (!p) return '';
    if (p.diff === 0 || (p.diff === null && fallbackToTimeWhenNoCurrent)) return todayLabel || p.clock;
    if (p.diff === 1 && yesterdayLabel) return String(yesterdayLabel);
    return fmtDate(p.date, dateStyle);
}
export function formatClockFallback(value, { timeStyle = '24h' } = {}) {
    const formatted = formatStoryListTime(value, '', { timeStyle, fallbackToTimeWhenNoCurrent: true });
    if (formatted) return formatted;
    const m = asText(value).match(/(\d{1,2}):(\d{2})/);
    if (!m) return asText(value).slice(-5);
    if (timeStyle === 'zh-12h') {
        const h = Number(m[1]);
        return `${h >= 12 ? '下午' : '上午'} ${h % 12 || 12}:${m[2]}`;
    }
    return `${m[1]}:${m[2]}`;
}
export function formatStoryTimeDivider(value, currentStoryTime = '', options = {}) {
    const { dateOnly = false, todayLabel = '', yesterdayLabel = '昨天', timeStyle = '24h', dateStyle = 'zh-md', showWeekday = false } = asObject(options);
    const p = storyTimeParts(value, currentStoryTime, timeStyle);
    if (!p) return '';
    if (p.diff === 0 && (!dateOnly || todayLabel)) return dateOnly ? String(todayLabel) : (todayLabel ? `${todayLabel} ${p.clock}` : p.clock);
    if (p.diff === 1 && yesterdayLabel) return dateOnly ? String(yesterdayLabel) : `${yesterdayLabel} ${p.clock}`;
    const dateText = fmtDate(p.date, dateStyle) + (showWeekday ? ` (${ZH_WEEKDAYS[p.date.getUTCDay()]})` : '');
    return dateOnly ? dateText : `${dateText} ${p.clock}`;
}
export function shouldShowStoryTimeDivider(prev, msg, thresholdMs = DEFAULT_DIVIDER_MS) {
    if (!msg) return false;
    const t2 = parseStoryTime(typeof msg === 'string' ? msg : msg.storyTime);
    if (!prev) return Number.isFinite(t2);
    const t1 = parseStoryTime(typeof prev === 'string' ? prev : prev.storyTime);
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return false;
    const raw = Number(thresholdMs);
    return Math.abs(t2 - t1) >= (Number.isFinite(raw) ? Math.max(0, raw) : DEFAULT_DIVIDER_MS);
}

// 3. 临时弹层与提示
function normalizeClassTokens(v) {
    return Array.isArray(v) ? v.flatMap(normalizeClassTokens) : String(v ?? '').split(/\s+/).map((t) => t.trim()).filter(Boolean);
}

export function getDefaultOverlayContainer(container = null) {
    if (container) return getPhoneOverlayMountRoot(container) || container;
    if (typeof document === 'undefined') return null;
    const candidate = document.querySelector('.phone-page') || document.body;
    return getPhoneOverlayMountRoot(candidate) || candidate;
}

export function mountPlatformTemporaryOverlay(element, {
    layerClass = '', fallbackHost = null, statusBarTone = '', closeOnEscape = true, onClose = null,
} = {}) {
    if (!element) return () => {};
    for (const token of normalizeClassTokens(layerClass)) element.classList?.add(token);
    const cleanTone = asText(statusBarTone).slice(0, 32);
    if (cleanTone) element.setAttribute?.('data-yuzi-phone-status-bar-tone', cleanTone);

    let closed = false;
    let disposeHost;
    const onKeyDown = (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        close();
    };
    const finalize = () => {
        if (closed) return;
        closed = true;
        if (closeOnEscape && typeof document !== 'undefined') document.removeEventListener?.('keydown', onKeyDown);
        try { onClose?.(); } catch {}
    };
    function close() {
        if (closed) return;
        disposeHost?.();
        finalize();
    }

    if (getPhoneTemporaryLayerHost()) {
        disposeHost = mountPhoneTemporaryLayer(element, finalize);
    } else {
        const host = getDefaultOverlayContainer(fallbackHost);
        if (host && typeof host.appendChild === 'function') {
            host.appendChild(element);
            disposeHost = () => { element.parentNode?.removeChild ? element.parentNode.removeChild(element) : element.remove?.(); };
        }
    }

    if (closeOnEscape && typeof document !== 'undefined') document.addEventListener?.('keydown', onKeyDown);
    return close;
}

export function createPlatformOverlayManager({
    getRoot = () => null, shell = {}, toastClassName = '', toastVisibleClass = 'is-show', toastErrorClass = 'is-error', toastDurationMs = 2200,
} = {}) {
    const active = new Set(), duration = posNum(toastDurationMs, 2200);
    let toastNode = null, toastTimer = null, disposed = false;
    const clearToast = () => { if (toastTimer !== null) { clearTimeout(toastTimer); toastTimer = null; } toastNode?.remove?.(); toastNode = null; };
    const track = (disposeFn) => {
        if (typeof disposeFn !== 'function') return () => {};
        if (disposed) { try { disposeFn(); } catch { /* isolate */ } return () => {}; }
        let released = false;
        const wrapped = () => { if (released) return; released = true; active.delete(wrapped); try { disposeFn(); } catch { /* isolate */ } };
        active.add(wrapped);
        return wrapped;
    };
    const closeAll = () => { for (const fn of [...active]) fn(); active.clear(); };
    const showToast = (text, isError = false) => {
        const msg = disposed ? '' : asText(text);
        if (!msg) return;
        if (typeof shell?.showToast === 'function') { shell.showToast(msg, Boolean(isError)); return; }
        const root = typeof getRoot === 'function' ? getRoot() : null;
        if (!root) return;
        clearToast();
        const node = el('div', toastClassName);
        if (toastVisibleClass) node.classList.add(toastVisibleClass);
        if (isError && toastErrorClass) node.classList.add(toastErrorClass);
        node.textContent = msg; root.append(node); toastNode = node;
        toastTimer = setTimeout(() => {
            toastTimer = null; if (toastNode === node) toastNode = null;
            if (toastVisibleClass) node.classList.remove(toastVisibleClass); node.remove?.();
        }, duration);
    };
    const dispose = () => { disposed = true; closeAll(); clearToast(); };
    return Object.freeze({ track, closeAll, hasActive: () => active.size > 0, count: () => active.size, showToast, dispose });
}

// 4. Scene Viewport, Push/Pop Transition & rAF-Coalesced Swipe-Back
const schedRaf = (cb) => (typeof globalThis.requestAnimationFrame === 'function'
    ? { raf: true, id: globalThis.requestAnimationFrame(cb) } : { raf: false, id: setTimeout(cb, 16) });
const cancelRaf = (h) => h && (h.raf && typeof globalThis.cancelAnimationFrame === 'function'
    ? globalThis.cancelAnimationFrame(h.id) : clearTimeout(h.id));

export function createPlatformSceneViewport({
    sceneClass = '', dragScrimVar = '', stackingMode = 'prepend', maxUnderlayDepth = 8,
    pushDurationMs = 365, popDurationMs = 345, swipeSettleMs = 225, edgeThresholdPx = 28,
    onBeforeDragPop = null, onPopCommitted = null, canStartDrag = () => true, isDisposed = () => false,
} = {}) {
    const cls = asText(sceneClass), scrimVar = asText(dragScrimVar), isAppend = stackingMode === 'append';
    const maxUnderlays = nonNegInt(maxUnderlayDepth, 8), underlayStack = [];
    const [pushMs, popMs, settleMs, edgePx] = [posNum(pushDurationMs, 365), posNum(popDurationMs, 345), posNum(swipeSettleMs, 225), posNum(edgeThresholdPx, 28)];
    let viewport = null, detachListeners = null, transTimer = null, settleTimer = null;
    let drag = null, activeSettling = null, dragRaf = null, lastDepth = 0, skipNext = false, disposed = false;

    const isInactive = () => disposed || Boolean(isDisposed?.());
    const clearTrans = () => { if (transTimer !== null) { clearTimeout(transTimer); transTimer = null; } };
    const cancelDragRaf = () => { if (dragRaf !== null) { cancelRaf(dragRaf); dragRaf = null; } };
    const applyDragStyle = (st, topTf, underTf, scrim) => {
        st.topScene.style.transform = topTf;
        if (st.underlay) { st.underlay.style.transform = underTf; if (scrimVar) st.underlay.style.setProperty(scrimVar, scrim); }
    };
    const clearDragVisuals = (st) => {
        if (!st) return;
        st.underlay?.remove?.(); st.topScene?.classList.remove('is-drag-top', 'is-drag-settling');
        if (st.topScene) st.topScene.style.transform = '';
    };
    const cleanupDrag = () => {
        cancelDragRaf();
        if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; }
        clearDragVisuals(activeSettling); activeSettling = null; clearDragVisuals(drag); drag = null;
    };
    const flushDragFrame = () => {
        dragRaf = null;
        if (!drag?.active || isInactive()) return;
        const p = Math.min(1, drag.dx / drag.width);
        applyDragStyle(drag, `translate3d(${drag.dx}px, 0, 0)`, `translate3d(${(-28 * (1 - p)).toFixed(2)}%, 0, 0)`, (0.14 * (1 - p)).toFixed(3));
    };
    const getCurrentScene = () => {
        if (!viewport || !cls) return null;
        const list = Array.from(viewport.children || []), skip = isAppend ? TRANSIENT_CLASSES : TRANSIENT_CLASSES.slice(0, 2);
        return (isAppend ? list.reverse() : list).find((ch) => ch?.classList?.contains(cls) && !skip.some((k) => ch.classList.contains(k))) || null;
    };
    const purgeTransient = () => { for (const ch of Array.from(viewport?.children || [])) if (TRANSIENT_CLASSES.some((k) => ch?.classList?.contains(k))) ch.remove?.(); };
    const detach = () => { const fn = detachListeners; detachListeners = null; fn?.(); viewport = null; };

    function attach(viewportEl) {
        detach();
        if (!viewportEl) return () => {};
        viewport = viewportEl;
        const onDown = (e) => {
            if (isInactive() || drag || settleTimer !== null || (e.button !== undefined && e.button !== 0)) return;
            if (typeof canStartDrag === 'function' && !canStartDrag()) return;
            const rect = viewportEl.getBoundingClientRect?.();
            const topScene = rect && rect.width > 0 && (e.clientX - rect.left) <= edgePx ? getCurrentScene() : null;
            if (topScene) drag = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, startTime: Date.now(), width: rect.width, active: false, dx: 0, topScene, underlay: null };
        };
        const onMove = (e) => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const dx = Math.max(0, e.clientX - drag.startX), dy = Math.abs(e.clientY - drag.startY);
            if (!drag.active) {
                if (dy > 24 && dy > dx) { cleanupDrag(); return; }
                if (dx < 8) return;
                drag.active = true; clearTrans(); purgeTransient();
                const cached = underlayStack[underlayStack.length - 1];
                if (cached) {
                    drag.underlay = cloneHidden(cached, `${cls} is-drag-under`.trim());
                    if (isAppend) viewportEl.insertBefore(drag.underlay, drag.topScene);
                    else viewportEl.append(drag.underlay);
                }
                drag.topScene.classList.add('is-drag-top');
            }
            drag.dx = dx;
            if (dragRaf === null) dragRaf = schedRaf(flushDragFrame);
        };
        const onEnd = (e) => {
            if (!drag || (e && e.pointerId !== drag.pointerId)) return;
            cancelDragRaf();
            const st = drag; drag = null;
            if (!st.active) return;
            const vel = st.dx / Math.max(1, Date.now() - st.startTime);
            const shouldPop = e?.type !== 'pointercancel' && (st.dx >= st.width * 0.34 || (vel > 0.45 && st.dx > 32));
            st.topScene.classList.add('is-drag-settling'); st.underlay?.classList.add('is-drag-settling');
            activeSettling = st;
            applyDragStyle(st, shouldPop ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 0, 0)', shouldPop ? 'translate3d(0, 0, 0)' : 'translate3d(-28%, 0, 0)', shouldPop ? '0' : '0.14');
            settleTimer = setTimeout(() => {
                settleTimer = null; activeSettling = null;
                if (!shouldPop) { clearDragVisuals(st); return; }
                st.underlay?.remove?.();
                if (isInactive()) return;
                skipNext = true;
                try { onBeforeDragPop?.(); } catch { /* isolate */ }
                try { onPopCommitted?.(); } catch { /* isolate */ }
            }, settleMs);
        };
        const bindings = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onEnd], ['pointercancel', onEnd]];
        for (const [t, fn] of bindings) viewportEl.addEventListener(t, fn);
        let detached = false;
        const doDetach = () => {
            if (detached) return;
            detached = true; cleanupDrag();
            for (const [t, fn] of bindings) viewportEl.removeEventListener(t, fn);
            if (viewport === viewportEl) viewport = null;
            if (detachListeners === doDetach) detachListeners = null;
        };
        return (detachListeners = doDetach);
    }

    function commitScene(nextScene, { depth = 0, mode = 'none', onScrollGuards = bindPhoneScrollGuards } = {}) {
        if (!viewport || !nextScene || isInactive()) return null;
        cleanupDrag(); clearTrans(); purgeTransient();
        const oldScene = getCurrentScene();
        if (cls && !nextScene.classList.contains(cls)) nextScene.classList.add(cls);
        const nextDepth = nonNegInt(depth, 0), reqMode = mode === 'push' || mode === 'pop' ? mode : 'none';
        const skipped = skipNext; skipNext = false;
        const effMode = skipped || !oldScene ? 'none' : reqMode;

        if (nextDepth === 0) underlayStack.length = 0;
        else if ((reqMode === 'push' || nextDepth > lastDepth) && oldScene) {
            if (maxUnderlays > 0) { underlayStack.push(cloneHidden(oldScene, cls)); while (underlayStack.length > maxUnderlays) underlayStack.shift(); }
        } else if (nextDepth < lastDepth) underlayStack.length = Math.min(Math.max(0, underlayStack.length - (lastDepth - nextDepth)), nextDepth);
        else if (reqMode === 'pop' && underlayStack.length) underlayStack.pop();

        if (effMode === 'none') {
            nextScene.classList.remove('is-push-in', 'is-pop-in', 'is-push-out', 'is-pop-out', 'is-leaving');
            viewport.replaceChildren(nextScene);
        } else {
            const [outCls, inCls] = effMode === 'push' ? ['is-push-out', 'is-push-in'] : ['is-pop-out', 'is-pop-in'];
            const leaving = isAppend ? cloneHidden(oldScene, `${cls} ${outCls}`.trim()) : oldScene;
            if (!isAppend) { leaving.classList.remove('is-push-in', 'is-pop-in'); leaving.classList.add('is-leaving', outCls); leaving.setAttribute?.('aria-hidden', 'true'); }
            nextScene.classList.add(inCls);
            if (isAppend) viewport.replaceChildren(leaving, nextScene); else viewport.prepend(nextScene);
            transTimer = setTimeout(() => { transTimer = null; leaving.remove?.(); nextScene.classList.remove('is-push-in', 'is-pop-in'); }, effMode === 'push' ? pushMs : popMs);
        }
        if (typeof onScrollGuards === 'function' && (onScrollGuards !== bindPhoneScrollGuards || (typeof Element !== 'undefined' && nextScene instanceof Element))) onScrollGuards(nextScene);
        lastDepth = nextDepth;
        return { mode: effMode, depth: nextDepth, scene: nextScene };
    }

    const clearUnderlays = () => { underlayStack.length = 0; };
    const reset = () => { cleanupDrag(); clearTrans(); clearUnderlays(); lastDepth = 0; skipNext = false; };
    const dispose = () => { disposed = true; detach(); reset(); };
    return Object.freeze({ attach, getCurrentScene, commitScene, clearUnderlays, getUnderlayCount: () => underlayStack.length, reset, dispose });
}

// 5. Host Hook Binder
export function bindPlatformAppHostHooks({ platformId = '', syncTheme = null, onCloseOverlays = null, onOpenChat = null, isDisposed = () => false } = {}) {
    const platform = normalizeMessagingPlatform(platformId);
    let disposed = false;
    const isInactive = () => disposed || Boolean(isDisposed?.());
    const unsubSettings = typeof syncTheme === 'function' ? subscribePhoneSettingsUpdates((d) => { if (!isInactive()) syncTheme(d); }) : () => {};
    const onResize = () => { if (!isInactive()) onCloseOverlays?.(); };
    if (typeof onCloseOverlays === 'function') globalThis.window?.addEventListener?.('yuzi-phone-resize-start', onResize);
    const unsubNotif = typeof onOpenChat === 'function' ? subscribePendingChatOpenTarget((t) => {
        const cid = !isInactive() && normalizeMessagingPlatform(t?.platform) === platform ? asText(t?.conversationId) : '';
        if (!cid) return false;
        void onOpenChat(cid, t); return true;
    }) : () => {};
    const consumeInitialTarget = () => {
        if (isInactive()) return '';
        const cid = asText(consumePendingChatOpenTarget(platform));
        if (cid && typeof onOpenChat === 'function') void onOpenChat(cid);
        return cid;
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        try { unsubSettings(); } catch { /* ignore */ }
        try { unsubNotif(); } catch { /* ignore */ }
        if (typeof onCloseOverlays === 'function') globalThis.window?.removeEventListener?.('yuzi-phone-resize-start', onResize);
    };
    return Object.freeze({ consumeInitialTarget, dispose });
}

// 6. Opened Conversation Runtime Sync
export function createOpenedConversationSync({
    facade = null, getScopeId = () => '', getOpenedConversationId = () => '',
    isVisible = () => true, isDisposed = () => false, onOpenError,
} = {}) {
    let curScope = '', curConv = '', curVisible = false;
    const dispatch = (prevScope, prevConv, nextScope, nextConv, nextVisible, forceOpen = false) => {
        const intent = facade?.intent;
        if (!intent || typeof intent !== 'object') return null;
        if (typeof intent.setRuntimeOpenedConversation === 'function') return intent.setRuntimeOpenedConversation({ scopeId: nextScope, conversationId: nextConv, visible: nextVisible });
        const changed = prevConv !== nextConv || prevScope !== nextScope;
        if (prevConv && changed) void intent.closeConversation?.({ conversationId: prevConv });
        if (!nextConv || (!forceOpen && !changed) || typeof intent.openConversation !== 'function') return null;
        // 切页或折叠可能发生在等待仓储事务期间，提交前再核对一次。
        const current = () => curConv === nextConv && curScope === nextScope && !isDisposed() && isVisible()
            && getOpenedConversationId() === nextConv;
        const failed = (error) => {
            if (!current()) return;
            curConv = ''; curVisible = false;
            onOpenError?.(error);
        };
        return Promise.resolve(intent.openConversation({ conversationId: nextConv, isVisible: current })).then(result => {
            if (result?.ok === false) failed(result.error);
            return result;
        }, failed);
    };
    function sync(visible = isVisible()) {
        const effVisible = Boolean(visible) && !Boolean(isDisposed?.()), nextScope = asText(getScopeId?.());
        const nextConv = effVisible ? asText(getOpenedConversationId?.()) : '', nextVisible = Boolean(effVisible && nextConv);
        if (nextScope === curScope && nextConv === curConv && nextVisible === curVisible) return curConv;
        const [prevScope, prevConv] = [curScope, curConv];
        curScope = nextScope; curConv = nextConv; curVisible = nextVisible;
        dispatch(prevScope, prevConv, nextScope, nextConv, nextVisible);
        return curConv;
    }
    async function openNow(conversationId) {
        const nextConv = isDisposed?.() ? '' : asText(conversationId);
        if (!nextConv) return null;
        const [prevScope, prevConv, nextScope] = [curScope, curConv, asText(getScopeId?.())];
        curScope = nextScope; curConv = nextConv; curVisible = true;
        return dispatch(prevScope, prevConv, nextScope, nextConv, true, true);
    }
    sync.sync = sync; sync.openNow = openNow;
    sync.getCurrent = () => curConv; sync.reset = () => { curScope = ''; curConv = ''; curVisible = false; };
    return Object.freeze(sync);
}

// 7. In-Place Chat Stream Scroll-Preserving Patcher
function measureOffset(streamEl, targetEl, scrollTop) {
    if (!targetEl) return null;
    if (typeof targetEl.getBoundingClientRect === 'function' && typeof streamEl.getBoundingClientRect === 'function') {
        const [t, s] = [targetEl.getBoundingClientRect(), streamEl.getBoundingClientRect()];
        if (Number.isFinite(t?.top) && Number.isFinite(s?.top)) return { mode: 'rect', value: t.top - s.top };
    }
    return typeof targetEl.offsetTop === 'number' && Number.isFinite(targetEl.offsetTop) ? { mode: 'offsetTop', value: targetEl.offsetTop - scrollTop } : null;
}
function resolveAnchor(streamEl, spec) {
    if (!spec || (spec !== true && typeof spec !== 'string' && typeof spec !== 'object')) return { active: false };
    if (spec === true) return { active: true };
    if (typeof spec === 'object' && (typeof spec.getBoundingClientRect === 'function' || typeof spec.offsetTop === 'number')) return { active: true, element: spec };
    const sel = asText(typeof spec === 'string' ? spec : spec.selector);
    if (sel) return { active: true, selector: sel, element: streamEl.querySelector?.(sel) || null };
    const [h, top] = [Number(spec.prevScrollHeight), Number(spec.prevScrollTop)];
    return typeof spec === 'object' && Number.isFinite(h) && Number.isFinite(top) ? { active: true, snapshot: { h, top } } : { active: false };
}
export function patchStreamPreservingScroll(streamEl, updateDomFn, { nearBottomThreshold = 72, forceScrollBottom = false, isReadingOlderAnchor = null } = {}) {
    if (!streamEl || typeof updateDomFn !== 'function') return null;
    const raw = Number(nearBottomThreshold), threshold = Number.isFinite(raw) ? Math.max(0, raw) : 72;
    const [prevScrollTop, prevScrollHeight, prevClientHeight] = [Number(streamEl.scrollTop) || 0, Number(streamEl.scrollHeight) || 0, Number(streamEl.clientHeight) || 0];
    const wasNearBottom = prevScrollHeight <= prevClientHeight || (prevScrollHeight - prevScrollTop - prevClientHeight) <= threshold;
    const anchor = resolveAnchor(streamEl, typeof isReadingOlderAnchor === 'function' ? isReadingOlderAnchor(streamEl) : isReadingOlderAnchor);
    const before = anchor.element ? measureOffset(streamEl, anchor.element, prevScrollTop) : null;
    const result = updateDomFn(streamEl), nextScrollHeight = Number(streamEl.scrollHeight) || 0;
    let mode = 'preserve';
    if (forceScrollBottom || (!anchor.active && wasNearBottom)) {
        streamEl.scrollTop = nextScrollHeight; mode = 'bottom';
    } else if (anchor.active) {
        mode = 'anchor';
        const afterEl = anchor.selector ? (streamEl.querySelector?.(anchor.selector) || null)
            : (anchor.element && (typeof streamEl.contains === 'function' ? streamEl.contains(anchor.element) : anchor.element.isConnected !== false) ? anchor.element : null);
        const after = afterEl && before ? measureOffset(streamEl, afterEl, prevScrollTop) : null;
        streamEl.scrollTop = Math.max(0, after && before && after.mode === before.mode
            ? (after.mode === 'rect' ? prevScrollTop + after.value - before.value : afterEl.offsetTop - before.value)
            : (anchor.snapshot ? anchor.snapshot.top + (nextScrollHeight - anchor.snapshot.h) : prevScrollTop + (nextScrollHeight - prevScrollHeight)));
    } else streamEl.scrollTop = prevScrollTop;
    return { wasNearBottom, prevScrollTop, prevScrollHeight, nextScrollTop: Number(streamEl.scrollTop) || 0, nextScrollHeight, mode, result };
}
