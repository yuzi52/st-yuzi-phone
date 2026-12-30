'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = process.cwd();
const importMod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ptr = (el, type, pointerId, clientX, clientY, extra = {}) => el.dispatchEvent({ type, pointerId, clientX, clientY, ...extra });

function createEmitter() {
    const map = new Map();
    return {
        addEventListener: (t, fn) => { const s = map.get(t) || new Set(); s.add(fn); map.set(t, s); },
        removeEventListener: (t, fn) => map.get(t)?.delete(fn),
        dispatchEvent: (e) => { for (const fn of [...(map.get(e.type) || [])]) fn(e); return true; },
        _listenerCount: (t) => map.get(t)?.size || 0,
    };
}

function createMockEl(tag, ns = null) {
    const attrs = new Map(), vars = new Map(), tokens = new Set();
    let tfWrites = 0, tfVal = '';
    const el = {
        ...createEmitter(),
        tagName: String(tag || 'div').toUpperCase(), namespaceURI: ns, parentNode: null, children: [],
        textContent: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0, offsetTop: 0,
        _rect: { left: 0, top: 0, width: 300, height: 600 }, _className: '',
        style: {
            get transform() { return tfVal; },
            set transform(v) { tfWrites += 1; tfVal = String(v ?? ''); },
            setProperty: (k, v) => vars.set(String(k), String(v)),
            getPropertyValue: (k) => vars.get(String(k)) || '',
            _writes: () => tfWrites, _resetWrites: () => { tfWrites = 0; },
        },
        get isConnected() { let c = this; while (c.parentNode) c = c.parentNode; return Boolean(c._isRoot); },
        get className() { return this._className; },
        set className(v) { tokens.clear(); for (const p of String(v ?? '').split(/\s+/)) if (p) tokens.add(p); this._className = [...tokens].join(' '); },
        setAttribute: (k, v) => attrs.set(String(k), String(v)),
        getAttribute: (k) => (attrs.has(String(k)) ? attrs.get(String(k)) : null),
        hasAttribute: (k) => attrs.has(String(k)),
        getBoundingClientRect() { return { ...this._rect }; },
        contains(t) { return Boolean(t) && (t === this || this.children.some((c) => c.contains?.(t))); },
        append(...ns2) { for (const n of ns2) if (n) { n.remove?.(); n.parentNode = this; this.children.push(n); } },
        prepend(...ns2) { const ok = ns2.filter(Boolean); for (const n of ok) { n.remove?.(); n.parentNode = this; } this.children.unshift(...ok); },
        insertBefore(n, ref) { if (!n) return n; n.remove?.(); n.parentNode = this; const i = this.children.indexOf(ref); i < 0 ? this.children.push(n) : this.children.splice(i, 0, n); return n; },
        replaceChildren(...ns2) { for (const c of this.children) c.parentNode = null; this.children = []; this.append(...ns2); },
        remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; },
        cloneNode(deep = false) {
            const cp = createMockEl(this.tagName.toLowerCase(), this.namespaceURI);
            cp.className = this.className; cp.textContent = this.textContent;
            for (const [k, v] of attrs) cp.setAttribute(k, v);
            if (deep) for (const c of this.children) cp.append(c.cloneNode(true));
            return cp;
        },
        querySelector(sel) {
            const am = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(String(sel || '').trim());
            const cm = /^\.([a-zA-Z0-9_-]+)$/.exec(String(sel || '').trim());
            const walk = (n) => { for (const c of n.children) { if ((am && c.getAttribute(am[1]) === am[2]) || (cm && c.classList.contains(cm[1]))) return c; const hit = walk(c); if (hit) return hit; } return null; };
            return walk(this);
        },
    };
    const syncCls = () => { el._className = [...tokens].join(' '); };
    el.classList = {
        add: (...xs) => { for (const x of xs) for (const p of String(x ?? '').split(/\s+/)) if (p) tokens.add(p); syncCls(); },
        remove: (...xs) => { for (const x of xs) tokens.delete(String(x ?? '')); syncCls(); },
        contains: (x) => tokens.has(String(x ?? '')),
    };
    return el;
}

function installMockDom() {
    const prev = { doc: globalThis.document, win: globalThis.window, ce: globalThis.CustomEvent, raf: globalThis.requestAnimationFrame, craf: globalThis.cancelAnimationFrame };
    const win = createEmitter(), rafQ = new Map(), raf = { scheduled: 0, cancelled: 0, executed: 0 };
    let nextId = 1;
    globalThis.document = { createElement: (t) => createMockEl(t), createElementNS: (ns, t) => createMockEl(t, ns) };
    globalThis.window = win;
    if (typeof globalThis.CustomEvent !== 'function') globalThis.CustomEvent = class { constructor(t, i = {}) { this.type = t; this.detail = i.detail; } };
    globalThis.requestAnimationFrame = (cb) => { const id = nextId++; raf.scheduled += 1; rafQ.set(id, cb); return id; };
    globalThis.cancelAnimationFrame = (id) => { if (rafQ.delete(id)) raf.cancelled += 1; };
    return {
        win, raf,
        flushRaf: () => { const xs = [...rafQ.values()]; rafQ.clear(); xs.forEach((cb) => { raf.executed += 1; cb(Date.now()); }); return xs.length; },
        resetRaf: () => { rafQ.clear(); raf.scheduled = raf.cancelled = raf.executed = 0; },
        restore: () => Object.assign(globalThis, { document: prev.doc, window: prev.win, CustomEvent: prev.ce, requestAnimationFrame: prev.raf, cancelAnimationFrame: prev.craf }),
    };
}

function testVisualNeutrality() {
    const src = fs.readFileSync(path.join(ROOT, 'modules/qq-v2/ui/platform-shell-kit.js'), 'utf8');
    for (const p of ['yuzi-wx-', 'yuzi-ln-', 'yuzi-wa-', 'yuzi-kt-']) assert.equal(src.includes(p), false, `forbidden prefix ${p}`);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false, 'must not hardcode hex colors');
}

function testDomAndValueUtils(kit) {
    assert.deepEqual([kit.asText('  hi  '), kit.asText(null), kit.asText(42), ...[' a ', ' b '].map(kit.asText)], ['hi', '', '42', 'a', 'b']);
    const arr = [1], obj = { a: 1 };
    assert.equal(kit.asArray(arr), arr); assert.deepEqual([kit.asArray('x'), kit.asObject([1]), kit.asObject(null)], [[], {}, {}]);
    assert.equal(kit.asObject(obj), obj);
    const h = kit.hashSeed('Alice');
    assert.equal(h === kit.hashSeed('Alice') && Number.isInteger(h) && h >= 0 && h <= 0xFFFFFFFF, true);
    assert.equal(kit.hashSeed('', 'WA'), kit.hashSeed('WA')); assert.notEqual(kit.hashSeed('', 'WA'), kit.hashSeed('', 'KT'));
    const pal = ['c0', 'c1', 'c2', 'c3'], picked = kit.pickPaletteColor('Bob', pal);
    assert.equal(pal.includes(picked) && kit.pickPaletteColor('Bob', pal) === picked, true);
    assert.deepEqual([kit.pickPaletteColor('Bob', []), kit.pickPaletteColor('Bob', null)], ['', '']);
    assert.deepEqual([kit.initialChar('alice'), kit.initialChar('小明'), kit.initialChar('😀hi'), kit.initialChar('', '微'), ...['bob', ''].map(kit.initialChar)], ['A', '小', '😀', '微', 'B', '?']);
    const div = kit.el('div', 'box active', { 'data-id': 'x1', disabled: false, empty: null, missing: undefined, tabindex: 0 });
    assert.deepEqual([div.className, div.getAttribute('data-id'), div.getAttribute('tabindex'), div.hasAttribute('disabled'), div.hasAttribute('empty'), div.hasAttribute('missing')], ['box active', 'x1', '0', false, false, false]);
    const b = kit.btn('Send', 'pri', { 'aria-label': 'Send' });
    assert.deepEqual([b.tagName, b.getAttribute('type'), b.textContent, kit.btn('0', 'badge').textContent], ['BUTTON', 'button', 'Send', '0']);
    const icon = kit.svgIcon([{ d: 'M1 2 L3 4' }, { tag: 'circle', cx: '12', cy: '12', r: '5', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 20 20', strokeWidth: '2.1' });
    assert.deepEqual([icon.namespaceURI, icon.getAttribute('stroke-width'), icon.getAttribute('aria-hidden'), icon.children.length, icon.children[0].tagName, icon.children[1].tagName], ['http://www.w3.org/2000/svg', '2.1', 'true', 2, 'PATH', 'CIRCLE']);
}

function testStoryTime(kit) {
    const ts = kit.parseStoryTime('2026-03-15 09:05');
    assert.deepEqual([ts, kit.parseStoryTime('2026-3-5T9:05:30'), kit.parseStoryTime('2026-03-15')], [Date.UTC(2026, 2, 15, 9, 5), Date.UTC(2026, 2, 5, 9, 5, 30), Date.UTC(2026, 2, 15)]);
    for (const bad of ['2026-02-31 10:00', '2026-03-15 25:00', 'bad', '']) assert.equal(kit.parseStoryTime(bad), null);
    assert.deepEqual([kit.storyDayStart(ts), kit.storyDayStart(null), kit.storyDayStart(NaN)], [Date.UTC(2026, 2, 15), null, null]);

    const now = '2026-03-15 18:30';
    const wa = { yesterdayLabel: '', dateStyle: 'iso-md', fallbackToTimeWhenNoCurrent: true };
    const kt = { timeStyle: 'zh-12h', dateStyle: 'zh-md' };
    const ln = { dateOnly: true, todayLabel: '今天', yesterdayLabel: '昨天', showWeekday: true };
    for (const [val, cur, opt, exp] of [
        ['2026-03-15 09:05', now, undefined, '09:05'], ['2026-03-14 22:10', now, undefined, '昨天'],
        ['2026-03-10 08:00', now, undefined, '3/10'], ['invalid', now, undefined, ''],
        ['2026-03-14 22:10', now, wa, '03-14'], ['2026-03-14 22:10', '', wa, '22:10'],
        ['2026-03-15 09:05', now, kt, '上午 9:05'], ['2026-03-15 12:30', now, kt, '下午 12:30'],
        ['2026-03-15 15:45', now, kt, '下午 3:45'], ['2026-03-15 00:05', now, kt, '上午 12:05'], ['2026-03-10 08:00', now, kt, '3月10日'],
    ]) assert.equal(kit.formatStoryListTime(val, cur, opt), exp);
    for (const [val, opt, exp] of [
        ['2026-03-15 09:05', undefined, '09:05'], ['2026-03-14 22:10', undefined, '昨天 22:10'], ['2026-03-10 08:00', undefined, '3月10日 08:00'],
        ['2026-03-15 09:05', ln, '今天'], ['2026-03-14 22:10', ln, '昨天'], ['2026-03-10 08:00', ln, '3月10日 (二)'],
        ['2026-03-14 22:10', { dateOnly: true, todayLabel: '今天', yesterdayLabel: '', dateStyle: 'iso' }, '2026-03-14'],
        ['2026-03-15 09:05', { dateOnly: true, todayLabel: '', yesterdayLabel: '', dateStyle: 'zh-ymd' }, '2026年 3月 15日'],
    ]) assert.equal(kit.formatStoryTimeDivider(val, now, opt), exp);
    for (const [p, m, th, exp] of [
        [null, { storyTime: '2026-03-15 09:00' }, undefined, true], [null, { storyTime: '' }, undefined, false],
        [{ storyTime: '2026-03-15 09:00' }, { storyTime: '2026-03-15 09:29' }, undefined, false],
        [{ storyTime: '2026-03-15 09:00' }, { storyTime: '2026-03-15 09:30' }, undefined, true],
        ['2026-03-15 09:00', '2026-03-15 09:05', 300000, true], ['2026-03-15 09:00', '2026-03-15 09:04', 300000, false],
    ]) assert.equal(kit.shouldShowStoryTimeDivider(p, m, th), exp);
}

async function testOverlayManager(kit) {
    const root = Object.assign(createMockEl('div'), { _isRoot: true }), shellLog = [];
    const sm = kit.createPlatformOverlayManager({ getRoot: () => root, shell: { showToast: (t, e) => shellLog.push([t, e]) } });
    sm.showToast('  Saved  ', false); sm.showToast('Boom', true); sm.showToast('  ');
    assert.deepEqual([shellLog, root.children.length], [[['Saved', false], ['Boom', true]], 0]); sm.dispose();

    const mgr = kit.createPlatformOverlayManager({ getRoot: () => root, toastClassName: 'pf-toast', toastDurationMs: 40 });
    let a = 0, b = 0, c = 0, late = false;
    const dA = mgr.track(() => { a += 1; });
    mgr.track(() => { b += 1; throw new Error('boom'); });
    mgr.track(() => { c += 1; });
    assert.deepEqual([mgr.count(), mgr.hasActive()], [3, true]);
    dA(); dA(); assert.deepEqual([a, mgr.count()], [1, 2]);
    mgr.closeAll(); assert.deepEqual([b, c, mgr.count(), mgr.hasActive()], [1, 1, 0, false]);

    mgr.showToast('First', false);
    assert.equal(root.children.length === 1 && root.children[0].classList.contains('is-show'), true);
    mgr.showToast('Err', true);
    assert.equal(root.children.length === 1 && root.children[0].classList.contains('is-error'), true);
    await wait(65); assert.equal(root.children.length, 0);
    mgr.showToast('Gone', false); mgr.dispose(); mgr.showToast('Ignored', false); mgr.track(() => { late = true; });
    assert.deepEqual([root.children.length, late], [0, true]);
}

async function testSceneViewport(kit, env) {
    const mkVp = () => Object.assign(createMockEl('div'), { _isRoot: true });
    // 1. Prepend mode + bounded underlays + rAF-coalesced swipe-back
    env.resetRaf();
    const vp = mkVp(), evs = [], guards = []; let allow = true;
    const ctl = kit.createPlatformSceneViewport({
        sceneClass: 'pf-scene', dragScrimVar: '--pf-scrim', stackingMode: 'prepend', maxUnderlayDepth: 2,
        pushDurationMs: 35, popDurationMs: 35, swipeSettleMs: 35, canStartDrag: () => allow,
        onBeforeDragPop: () => evs.push('before'), onPopCommitted: () => evs.push('pop'),
    });
    const detach = ctl.attach(vp);
    assert.equal(vp._listenerCount('pointerdown'), 1);
    const [s0, s1, s2, s3, s2r] = Array.from({ length: 5 }, () => kit.el('div', 'pf-scene'));
    ctl.commitScene(s0, { depth: 0, mode: 'none', onScrollGuards: (n) => guards.push(n) });
    ctl.commitScene(s1, { depth: 1, mode: 'push', onScrollGuards: (n) => guards.push(n) });
    assert.deepEqual([vp.children, guards.length, s0.classList.contains('is-leaving'), s0.classList.contains('is-push-out'), s1.classList.contains('is-push-in')], [[s1, s0], 2, true, true, true]);
    await wait(55); assert.deepEqual([vp.children, s1.classList.contains('is-push-in')], [[s1], false]);

    ctl.commitScene(s2, { depth: 2, mode: 'push', onScrollGuards: null });
    ctl.commitScene(s3, { depth: 3, mode: 'push', onScrollGuards: null });
    assert.equal(ctl.getUnderlayCount(), 2);
    ctl.commitScene(s2r, { depth: 2, mode: 'pop', onScrollGuards: null });
    assert.deepEqual([s3.classList.contains('is-pop-out'), s2r.classList.contains('is-pop-in'), ctl.getUnderlayCount()], [true, true, 1]);
    await wait(55); assert.deepEqual(vp.children, [s2r]);

    allow = false; ptr(vp, 'pointerdown', 1, 10, 100, { button: 0 }); ptr(vp, 'pointermove', 1, 140, 100);
    allow = true; ptr(vp, 'pointerdown', 2, 60, 100, { button: 0 }); ptr(vp, 'pointermove', 2, 180, 100);
    assert.equal(vp.children.length, 1);

    env.resetRaf(); s2r.style._resetWrites();
    ptr(vp, 'pointerdown', 3, 10, 120, { button: 0 });
    for (const x of [25, 45, 70, 95, 130]) ptr(vp, 'pointermove', 3, x, 120);
    assert.deepEqual([vp.children.length, vp.children[1].classList.contains('is-drag-under'), env.raf.scheduled, s2r.style._writes()], [2, true, 1, 0]);
    assert.deepEqual([env.flushRaf(), s2r.style._writes(), s2r.style.transform, vp.children[1].style.getPropertyValue('--pf-scrim')], [1, 1, 'translate3d(120px, 0, 0)', '0.084']);
    ptr(vp, 'pointermove', 3, 150, 120); ptr(vp, 'pointerup', 3, 150, 120);
    assert.deepEqual([env.raf.cancelled, s2r.style.transform], [1, 'translate3d(100%, 0, 0)']);
    await wait(55); assert.deepEqual(evs, ['before', 'pop']);
    assert.equal(ctl.commitScene(kit.el('div', 'pf-scene'), { depth: 1, mode: 'pop', onScrollGuards: null }).mode, 'none');

    // Vertical scroll cancel, clearUnderlays, interrupted push, reset, detach
    ctl.commitScene(kit.el('div', 'pf-scene'), { depth: 2, mode: 'push', onScrollGuards: null }); await wait(55);
    ptr(vp, 'pointerdown', 4, 10, 100, { button: 0 }); ptr(vp, 'pointermove', 4, 12, 140); ptr(vp, 'pointermove', 4, 150, 140);
    assert.equal(vp.children.length, 1);
    ctl.clearUnderlays(); assert.equal(ctl.getUnderlayCount(), 0);
    const r1 = kit.el('div', 'pf-scene'), r2 = kit.el('div', 'pf-scene');
    ctl.commitScene(r1, { depth: 1, mode: 'push', onScrollGuards: null }); ctl.commitScene(r2, { depth: 2, mode: 'push', onScrollGuards: null });
    assert.deepEqual(vp.children, [r2, r1]);
    ctl.reset(); detach(); ctl.dispose(); assert.deepEqual([ctl.getUnderlayCount(), vp._listenerCount('pointerdown')], [0, 0]);

    // 2. Append mode + pointercancel + dispose mid-drag
    env.resetRaf();
    const vp2 = mkVp(); let pops = 0;
    const ap = kit.createPlatformSceneViewport({ sceneClass: 'ap-scene', stackingMode: 'append', pushDurationMs: 35, popDurationMs: 35, swipeSettleMs: 35, onPopCommitted: () => { pops += 1; } });
    ap.attach(vp2);
    const a0 = kit.el('div', 'ap-scene'), a1 = kit.el('div', 'ap-scene');
    ap.commitScene(a0, { depth: 0, mode: 'none', onScrollGuards: null }); ap.commitScene(a1, { depth: 1, mode: 'push', onScrollGuards: null });
    assert.equal(vp2.children.length === 2 && vp2.children[0] !== a0 && vp2.children[0].classList.contains('is-push-out') && vp2.children[1] === a1, true);
    await wait(55); assert.deepEqual(vp2.children, [a1]);
    ptr(vp2, 'pointerdown', 10, 8, 100, { button: 0 }); ptr(vp2, 'pointermove', 10, 28, 100);
    assert.equal(vp2.children[0].classList.contains('is-drag-under') && vp2.children[1] === a1, true);
    ptr(vp2, 'pointermove', 10, 220, 100); ptr(vp2, 'pointercancel', 10, 220, 100);
    assert.deepEqual([env.raf.cancelled, a1.style.transform], [1, 'translate3d(0, 0, 0)']);
    await wait(55); assert.deepEqual([pops, a1.classList.contains('is-drag-top')], [0, false]);
    env.resetRaf(); ptr(vp2, 'pointerdown', 11, 8, 100, { button: 0 }); ptr(vp2, 'pointermove', 11, 60, 100);
    ap.dispose();
    assert.deepEqual([env.raf.cancelled, vp2.children.length, vp2._listenerCount('pointerdown'), ap.getUnderlayCount()], [1, 1, 0, 0]);
}

async function testHostHooksAndSync(kit, env) {
    const { PHONE_SETTINGS_UPDATED_EVENT } = await importMod('modules/settings.js');
    const nav = await importMod('modules/qq-v2/ui/notification-navigation.js');
    let themes = 0, closes = 0, dead = false; const opened = [];
    nav.setPendingChatOpenTarget({ platform: 'wechat', conversationId: 'conv-init' });
    const hooks = kit.bindPlatformAppHostHooks({
        platformId: 'wechat', syncTheme: () => { themes += 1; }, onCloseOverlays: () => { closes += 1; },
        onOpenChat: (cid) => opened.push(cid), isDisposed: () => dead,
    });
    assert.deepEqual([hooks.consumeInitialTarget(), hooks.consumeInitialTarget()], ['conv-init', '']);
    env.win.dispatchEvent(new CustomEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'phoneThemeMode' } }));
    env.win.dispatchEvent(new CustomEvent('yuzi-phone-resize-start'));
    nav.setPendingChatOpenTarget({ platform: 'line', conversationId: 'conv-line' });
    assert.equal(nav.consumePendingChatOpenTarget('line'), 'conv-line');
    nav.setPendingChatOpenTarget({ platform: 'wechat', conversationId: 'conv-live' });
    assert.deepEqual([themes, closes, opened], [1, 1, ['conv-init', 'conv-live']]);
    dead = true; env.win.dispatchEvent(new CustomEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: {} })); env.win.dispatchEvent(new CustomEvent('yuzi-phone-resize-start'));
    dead = false; hooks.dispose(); hooks.dispose();
    env.win.dispatchEvent(new CustomEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: {} })); env.win.dispatchEvent(new CustomEvent('yuzi-phone-resize-start'));
    nav.setPendingChatOpenTarget({ platform: 'wechat', conversationId: 'conv-after' });
    assert.deepEqual([nav.consumePendingChatOpenTarget('wechat'), themes, closes, opened], ['conv-after', 1, 1, ['conv-init', 'conv-live']]);

    const rt = []; let cid = 'a';
    const sRt = kit.createOpenedConversationSync({ facade: { intent: { setRuntimeOpenedConversation: (p) => rt.push(p) } }, getScopeId: () => 's1', getOpenedConversationId: () => cid });
    sRt(); sRt(true); sRt.sync(true); cid = 'b'; sRt(); sRt(false); sRt(false);
    assert.deepEqual(rt, [{ scopeId: 's1', conversationId: 'a', visible: true }, { scopeId: 's1', conversationId: 'b', visible: true }, { scopeId: 's1', conversationId: '', visible: false }]);

    const log = []; let ac = 'c1', disp = false;
    const sStd = kit.createOpenedConversationSync({
        facade: { intent: { openConversation: async ({ conversationId }) => log.push(`o:${conversationId}`), closeConversation: async ({ conversationId }) => log.push(`c:${conversationId}`) } },
        getOpenedConversationId: () => ac, isDisposed: () => disp,
    });
    sStd(true); sStd(true); ac = 'c2'; sStd(true); await sStd.openNow('c3'); ac = 'c3'; sStd(true); sStd(false);
    assert.deepEqual([log, sStd.getCurrent()], [['o:c1', 'c:c1', 'o:c2', 'c:c2', 'o:c3', 'c:c3'], '']);
    ac = 'c9'; sStd(true); disp = true; sStd(true); disp = false; sStd(true); sStd.reset();
    assert.deepEqual([sStd.getCurrent(), log.slice(-3)], ['', ['o:c9', 'c:c9', 'o:c9']]);
}

function testPatchStream(kit) {
    const mk = (h, top) => Object.assign(createMockEl('div'), { _isRoot: true, scrollHeight: h, clientHeight: 400, scrollTop: top });
    const s1 = mk(1000, 550), r1 = kit.patchStreamPreservingScroll(s1, (e) => { e.scrollHeight = 1240; return 'ok'; });
    assert.deepEqual([r1.wasNearBottom, r1.mode, r1.result, s1.scrollTop], [true, 'bottom', 'ok', 1240]);
    const s2 = mk(1000, 180);
    assert.deepEqual([kit.patchStreamPreservingScroll(s2, (e) => { e.scrollHeight = 1150; }).mode, s2.scrollTop], ['preserve', 180]);
    assert.deepEqual([kit.patchStreamPreservingScroll(s2, (e) => { e.scrollHeight = 1300; }, { forceScrollBottom: true }).mode, s2.scrollTop], ['bottom', 1300]);
    const s3 = mk(1000, 24);
    assert.deepEqual([kit.patchStreamPreservingScroll(s3, (e) => { e.scrollHeight = 1600; }, { isReadingOlderAnchor: true }).mode, s3.scrollTop], ['anchor', 624]);
    const s4 = mk(1000, 120); s4._rect = { left: 0, top: 100, width: 300, height: 400 };
    const row = kit.el('div', 'msg-row', { 'data-msg-id': 'm10' }); row._rect = { left: 0, top: 145, width: 300, height: 40 };
    s4.append(row);
    assert.deepEqual([kit.patchStreamPreservingScroll(s4, (e) => { e.scrollHeight = 1260; row._rect = { left: 0, top: 385, width: 300, height: 40 }; }, { isReadingOlderAnchor: '[data-msg-id="m10"]' }).mode, s4.scrollTop], ['anchor', 360]);
    const s5 = mk(900, 15);
    assert.deepEqual([kit.patchStreamPreservingScroll(s5, (e) => { e.scrollHeight = 1200; }, { isReadingOlderAnchor: () => ({ prevScrollHeight: 900, prevScrollTop: 15 }) }).mode, s5.scrollTop], ['anchor', 315]);
}

async function main() {
    testVisualNeutrality();
    const env = installMockDom();
    try {
        const kit = await importMod('modules/qq-v2/ui/platform-shell-kit.js');
        testDomAndValueUtils(kit); testStoryTime(kit); await testOverlayManager(kit);
        await testSceneViewport(kit, env); await testHostHooksAndSync(kit, env); testPatchStream(kit);
        console.log('check-qq-platform-shell-kit-contract: PASS');
    } finally { env.restore(); }
}

main().catch((err) => { console.error('check-qq-platform-shell-kit-contract: FAIL', err); process.exit(1); });
