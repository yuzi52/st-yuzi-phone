'use strict';

const assert = require('node:assert/strict');
const { FakeElement, flushUi } = require('./helpers/qq-ui-fixture.cjs');

// ============================================================================
// 1. Minimal Extended Fake DOM (reusing FakeElement from qq-ui-fixture.cjs)
// ============================================================================

const dataProp = (attr) => attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());

function parseSelector(selector) {
    const branches = [];
    let tokens = [], cur = '', comb = null, b = 0, p = 0, q = '';
    const flushTok = () => { if (cur) { tokens.push({ comb, compound: cur }); cur = ''; comb = null; } };
    const flushBr = () => { flushTok(); if (tokens.length) { branches.push(tokens); tokens = []; } };
    for (let i = 0; i < selector.length; i += 1) {
        const ch = selector[i];
        if (q) {
            if (ch === '\\' && i + 1 < selector.length) { cur += ch + selector[++i]; continue; }
            cur += ch;
            if (ch === q) q = '';
            continue;
        }
        if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
        if (ch === '[') b += 1; else if (ch === ']') b = Math.max(0, b - 1);
        else if (ch === '(') p += 1; else if (ch === ')') p = Math.max(0, p - 1);
        if (!b && !p && ch === ',') { flushBr(); continue; }
        if (!b && !p && ch === '>') { flushTok(); comb = '>'; continue; }
        if (!b && !p && /\s/.test(ch)) { flushTok(); if (comb === null && tokens.length) comb = ' '; continue; }
        cur += ch;
    }
    flushBr();
    return branches;
}

function matchesCompound(el, compound) {
    if (!el || el.nodeType !== 1) return false;
    const notClauses = [];
    let val = compound.replace(/:not\(([^()]+)\)/g, (_, inner) => (notClauses.push(inner.trim()), ''));
    if (notClauses.some((clause) => clause && matchesExtendedSelector(el, clause))) return false;
    const sibs = () => el.parentNode?.children?.filter((c) => c.tagName === el.tagName) || [];
    if (val.includes(':last-of-type') && sibs().at(-1) !== el) return false;
    if (val.includes(':first-of-type') && sibs()[0] !== el) return false;
    if (val.includes(':checked') && el.checked !== true) return false;
    if (val.includes(':disabled') && !(el.disabled || el.hasAttribute('disabled'))) return false;
    val = val.replace(/:(last-of-type|first-of-type|checked|disabled)/g, '');
    const attrs = [], ids = [], classes = [];
    val = val
        .replace(/\[([^\]]+)\]/g, (_, a) => (attrs.push(a), ''))
        .replace(/#([\w-]+)/g, (_, id) => (ids.push(id), ''))
        .replace(/\.([\w-]+)/g, (_, cls) => (classes.push(cls), ''));
    const tag = val.trim();
    if (tag && tag !== '*' && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    if (!ids.every((id) => (el.getAttribute('id') ?? el.id) === id)) return false;
    if (!classes.every((cls) => el.classList.contains(cls))) return false;
    return attrs.every((attr) => {
        const m = attr.match(/^([\w-]+)(?:=(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s\]]+)))?$/);
        if (!m || !el.hasAttribute(m[1])) return false;
        const expected = m[2] ?? m[3] ?? m[4];
        return expected === undefined || el.getAttribute(m[1]) === expected.replace(/\\(.)/g, '$1');
    });
}

function matchesTokensAt(el, tokens, idx) {
    if (!el || el.nodeType !== 1 || !matchesCompound(el, tokens[idx].compound)) return false;
    if (idx === 0) return true;
    if (tokens[idx].comb === '>') return matchesTokensAt(el.parentNode, tokens, idx - 1);
    for (let anc = el.parentNode; anc; anc = anc.parentNode) {
        if (anc.nodeType === 1 && matchesTokensAt(anc, tokens, idx - 1)) return true;
    }
    return false;
}

const matchesExtendedSelector = (el, selector) =>
    parseSelector(String(selector || '')).some((tokens) => matchesTokensAt(el, tokens, tokens.length - 1));

function createFakeStyle() {
    return new Proxy(Object.create(null), {
        get: (t, k) => k === 'setProperty' ? (n, v) => { t[String(n)] = String(v ?? ''); }
            : k === 'removeProperty' ? (n) => { const prev = t[String(n)] || ''; delete t[String(n)]; return prev; }
            : k === 'getPropertyValue' ? (n) => t[String(n)] || '' : (t[k === 'cssText' ? '_cssText' : k] ?? ''),
        set: (t, k, v) => ((t[k === 'cssText' ? '_cssText' : k] = k === 'cssText' ? String(v ?? '') : v), true),
    });
}

class FakeTextNode {
    constructor(data = '', ownerDocument = null) { Object.assign(this, { nodeType: 3, data: String(data ?? ''), parentNode: null, ownerDocument }); }
    get textContent() { return this.data; }
    set textContent(v) { this.data = String(v ?? ''); }
    remove() { this.parentNode?.removeChild(this); }
    cloneNode() { return new FakeTextNode(this.data, this.ownerDocument); }
}

class DomElement extends FakeElement {
    constructor(tagName = 'div', namespaceURI = null, ownerDocument = null) {
        super(tagName);
        Object.assign(this, {
            nodeType: 1, namespaceURI, ownerDocument: ownerDocument || global.document || null,
            childNodes: this.childNodes || [], style: createFakeStyle(),
            hidden: false, id: '', title: '', selectionStart: 0, selectionEnd: 0, offsetWidth: 360, _innerHTML: '',
        });
    }
    _sync() { this.children = this.childNodes.filter((n) => n.nodeType === 1); }
    _clearChildren() {
        for (const c of this.childNodes || []) if (c.parentNode === this) c.parentNode = null;
        this.childNodes = [];
        this.children = [];
    }
    _norm(nodes) {
        const out = [];
        for (const item of nodes) {
            if (item == null) continue;
            if (item.nodeType === 11) {
                out.push(...item.childNodes);
                item.childNodes.forEach((c) => { c.parentNode = null; });
                item.childNodes = []; item.children = [];
            } else {
                out.push(item instanceof FakeElement || item instanceof FakeTextNode ? item : new FakeTextNode(String(item), this.ownerDocument));
            }
        }
        return out;
    }
    _insert(nodes, refNode, atStart = false) {
        const list = this._norm(nodes);
        for (const n of list) { n.remove(); n.parentNode = this; }
        const idx = atStart ? 0 : (refNode ? this.childNodes.indexOf(refNode) : -1);
        this.childNodes.splice(idx < 0 ? this.childNodes.length : idx, 0, ...list);
        this._sync();
    }
    get textContent() { return (this.childNodes || []).map((n) => n.textContent).join(''); }
    set textContent(v) { this._clearChildren(); const text = String(v ?? ''); if (text) this.append(new FakeTextNode(text, this.ownerDocument)); }
    get innerHTML() { return this._innerHTML || this.textContent; }
    set innerHTML(v) { this._innerHTML = String(v ?? ''); this.textContent = this._innerHTML.replace(/<[^>]+>/g, ''); }
    append(...nodes) { this._insert(nodes, null); }
    prepend(...nodes) { this._insert(nodes, null, true); }
    insertBefore(newNode, refNode) { this._insert([newNode], refNode); return newNode; }
    replaceChildren(...nodes) { this._clearChildren(); this.append(...nodes); }
    removeChild(child) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        if (child.parentNode === this) child.parentNode = null;
        this._sync();
        return child;
    }
    setAttribute(name, value) {
        super.setAttribute(name, value);
        const attr = String(name), text = String(value);
        if (attr === 'id') this.id = text;
        if (attr === 'value') this.value = text;
    }
    removeAttribute(name) {
        const attr = String(name);
        this._attributes.delete(attr);
        if (attr === 'class') this.className = '';
        if (attr === 'disabled') this.disabled = false;
        if (attr === 'id') this.id = '';
        if (attr.startsWith('data-')) delete this._dataset[dataProp(attr)];
    }
    setSelectionRange(start, end) { this.selectionStart = Number(start) || 0; this.selectionEnd = Number(end) || 0; }
    matches(selector) { return matchesExtendedSelector(this, selector); }
    getBoundingClientRect() { return { top: 0, left: 0, right: 360, bottom: 40, width: 360, height: 40 }; }
    cloneNode(deep = false) {
        const copy = new DomElement(this.tagName.toLowerCase(), this.namespaceURI, this.ownerDocument);
        for (const [k, v] of this._attributes.entries()) copy.setAttribute(k, v);
        Object.assign(copy, { nodeType: this.nodeType, className: this.className, value: this.value, disabled: this.disabled, hidden: this.hidden, tabIndex: this.tabIndex });
        if (deep) for (const child of this.childNodes) copy.append(child.cloneNode(true));
        return copy;
    }
}

function createEventHub() {
    const map = new Map();
    return {
        addEventListener: (t, fn) => { if (typeof fn === 'function') (map.get(t) || map.set(t, new Set()).get(t)).add(fn); },
        removeEventListener: (t, fn) => { map.get(t)?.delete(fn); },
        dispatchEvent: (e) => { const evt = typeof e === 'string' ? { type: e } : e; for (const fn of [...(map.get(evt?.type) || [])]) fn(evt); return true; },
        listenerCount: (t) => map.get(t)?.size || 0,
    };
}

function installMultiplatformFakeDom() {
    const docHub = createEventHub(), winHub = createEventHub(), rafMap = new Map();
    let nextRafId = 1;
    const requestAnimationFrame = (cb) => {
        const id = nextRafId++;
        rafMap.set(id, cb);
        queueMicrotask(() => { const fn = rafMap.get(id); if (fn) { rafMap.delete(id); fn(Date.now()); } });
        return id;
    };
    const cancelAnimationFrame = (id) => { rafMap.delete(id); };
    const getComputedStyle = () => ({ minHeight: '40px', maxHeight: '120px', height: '40px', overflowY: 'hidden', overflowX: 'hidden' });
    const document = {
        ...docHub, activeElement: null, body: null, documentElement: null,
        createElement: (tag) => new DomElement(tag, null, document),
        createElementNS: (ns, tag) => new DomElement(tag, ns, document),
        createDocumentFragment: () => Object.assign(new DomElement('#fragment', null, document), { nodeType: 11 }),
        createTextNode: (text) => new FakeTextNode(text, document),
        querySelector: (sel) => document.body.querySelector(sel),
        querySelectorAll: (sel) => document.body.querySelectorAll(sel),
    };
    document.documentElement = Object.assign(new DomElement('html', null, document), { _rootConnected: true });
    document.body = Object.assign(new DomElement('body', null, document), { _rootConnected: true });
    document.documentElement.append(document.body);

    const store = new Map();
    const localStorage = {
        getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
        setItem: (k, v) => { store.set(String(k), String(v)); },
        removeItem: (k) => { store.delete(String(k)); },
        clear: () => { store.clear(); },
    };
    const window = { ...winHub, getComputedStyle, requestAnimationFrame, cancelAnimationFrame, localStorage, document };
    Object.assign(global, {
        document, window, HTMLElement: DomElement, Element: DomElement, HTMLFormElement: DomElement,
        requestAnimationFrame, cancelAnimationFrame, getComputedStyle, localStorage,
        CSS: { escape: (v) => String(v ?? '').replace(/([^\w-])/g, '\\$1') },
    });
    if (typeof global.CustomEvent !== 'function') {
        global.CustomEvent = class CustomEvent { constructor(type, o = {}) { this.type = String(type); this.detail = o.detail; } };
    }
    return { document, window };
}

// ============================================================================
// 2. Async Wait & Multi-Platform Fake Facade Harness
// ============================================================================

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function flush() { for (let i = 0; i < 6; i += 1) await flushUi(); }
async function waitFor(predicate, { timeoutMs = 800, intervalMs = 8, message = 'waitFor timed out' } = {}) {
    for (const deadline = Date.now() + timeoutMs; Date.now() <= deadline;) {
        await flush();
        if (predicate()) return;
        await sleep(intervalMs);
    }
    assert.fail(message);
}

function buildConversation([conversationId, platform, title, preview, assistantCharacterId = '']) {
    const personId = `person-${conversationId}`;
    const lastMessage = {
        messageId: `msg-init-${conversationId}`, conversationId, sequence: 1,
        senderType: 'npc', senderId: personId, senderName: title, type: 'text', content: preview, storyTime: '2026-09-04 09:20',
    };
    return {
        conversationId, platform, kind: 'private', status: 'active', personId, title, formalName: title,
        remark: '', unreadCount: 1, canSend: true, readOnly: false, muted: false, request: { phase: 'idle' },
        injection: {}, lastMessage, ...(assistantCharacterId ? { assistantCharacterId } : {}),
    };
}

function createMultiplatformFacade({ targetPlatform, scopeId }) {
    const conversations = [
        ['conv-qq-1', 'qq', 'QQ好友-阿明', 'QQ_ONLY_PREVIEW_TEXT'],
        ['conv-wechat-1', 'wechat', '微信好友-林夏', 'WECHAT_INIT_PREVIEW_你好'],
        ['conv-line-1', 'line', 'LINE好友-美咲', 'LINE_INIT_PREVIEW_こんばんは'],
        ['conv-whatsapp-1', 'whatsapp', 'WA好友-Liam', 'WHATSAPP_INIT_PREVIEW_hello'],
        ['conv-kakaotalk-1', 'kakaotalk', 'KT好友-智恩', 'KAKAOTALK_INIT_PREVIEW_안녕'],
        [`conv-assistant-${targetPlatform}`, targetPlatform, 'LEAKED_ASSISTANT_TITLE', 'LEAKED_ASSISTANT_PREVIEW', 'assistant-char-1'],
    ].map(buildConversation);

    const messagesByConv = new Map(conversations.map((c) => [c.conversationId, [{ ...c.lastMessage }]]));
    const subscribers = new Set(), capturedSubscribers = [];
    const calls = { queryConversations: 0, queryMessages: [], openConversation: [], closeConversation: [], sendMessage: [], unreadQueries: 0 };
    const context = { scopeId, storyTime: '2026-09-04 09:30', user: { name: '测试用户', avatar: '' } };
    const globalSettings = { sendButtonEnabled: false, worldbook: { enabled: false } };
    const targetConversation = conversations.find((c) => c.platform === targetPlatform && !c.assistantCharacterId);

    const pushMessage = (conversationId, idPrefix, fields) => {
        const conv = conversations.find((c) => c.conversationId === conversationId);
        const list = messagesByConv.get(conversationId) || [];
        const sequence = (list[list.length - 1]?.sequence || 0) + 1;
        const msg = { messageId: `${idPrefix}-${sequence}`, conversationId, sequence, type: 'text', ...fields };
        list.push(msg);
        messagesByConv.set(conversationId, list);
        if (conv) conv.lastMessage = msg;
        return msg;
    };

    const facade = {
        subscribe(listener) {
            subscribers.add(listener);
            capturedSubscribers.push(listener);
            return () => { subscribers.delete(listener); };
        },
        query: {
            bootstrap: async () => ({ ok: true, context, globalSettings }),
            currentContext: async () => ({ ok: true, context }),
            currentProfile: async () => ({ ok: true, profile: { signature: '契约测试签名' } }),
            globalSettings: async () => ({ ok: true, settings: globalSettings }),
            conversations: async () => { calls.queryConversations += 1; return { ok: true, conversations: conversations.map((c) => ({ ...c })) }; },
            conversation: async ({ conversationId } = {}) => {
                const found = conversations.find((c) => c.conversationId === conversationId);
                return found ? { ok: true, conversation: { ...found } } : { ok: false, status: 'not-found' };
            },
            unreadByPlatform: async () => {
                calls.unreadQueries++;
                const byPlatform = { qq: 0, wechat: 0, line: 0, whatsapp: 0, kakaotalk: 0 };
                for (const c of conversations) if (!c.assistantCharacterId) byPlatform[c.platform] += Number(c.unreadCount) || 0;
                return { ok: true, unread: { byPlatform } };
            },
            messages: async (input = {}) => {
                calls.queryMessages.push({ ...input });
                const list = messagesByConv.get(input.conversationId) || [];
                const before = Number.isInteger(input.beforeSequence) ? list.filter((m) => m.sequence < input.beforeSequence) : list;
                const items = Number.isInteger(input.fromSequence)
                    ? before.filter((m) => m.sequence >= input.fromSequence)
                    : before.slice(-(Number.isInteger(input.limit) ? input.limit : 50));
                return { ok: true, page: { items: items.map((m) => ({ ...m })), hasMore: before.length > items.length, nextBeforeSequence: items[0]?.sequence ?? null } };
            },
            stickers: async () => ({ ok: true, stickers: [] }),
            mediaRender: async () => ({ ok: false, status: 'not-found' }),
            stickerRender: async () => ({ ok: false, status: 'not-found' }),
        },
        intent: {
            openConversation: async (input = {}) => {
                calls.openConversation.push({ ...input });
                const conv = conversations.find((c) => c.conversationId === input.conversationId);
                if (conv) conv.unreadCount = 0;
                return { ok: true, status: 'accepted', unreadCount: 0 };
            },
            closeConversation: async (input = {}) => { calls.closeConversation.push({ ...input }); return { ok: true }; },
            sendMessage: async (input = {}) => {
                calls.sendMessage.push({ conversationId: input.conversationId, silent: input.silent, message: { ...input.message } });
                const msg = pushMessage(input.conversationId, 'msg-self', {
                    senderType: 'self', senderId: '__self__', senderName: context.user.name,
                    type: input.message?.type || 'text', content: String(input.message?.content ?? ''), storyTime: '2026-09-04 09:31',
                });
                return { ok: true, status: 'accepted', result: { message: msg } };
            },
            releaseMediaRender: async () => ({ ok: true }),
            releaseStickerRender: async () => ({ ok: true }),
        },
    };

    const appendIncomingMessage = (conversationId, content, storyTime = '2026-09-04 09:32') => {
        const conv = conversations.find((c) => c.conversationId === conversationId);
        assert.ok(conv, `missing conversation ${conversationId}`);
        return pushMessage(conversationId, 'msg-npc', { senderType: 'npc', senderId: conv.personId, senderName: conv.formalName, content, storyTime });
    };

    return {
        facade, calls, conversations, targetConversation, appendIncomingMessage, globalSettings,
        emitFacadeEvent: (evt) => { for (const fn of [...subscribers]) fn(evt); },
        emitToCapturedSubscribersEvenIfUnsubscribed: (evt) => { for (const fn of capturedSubscribers) fn(evt); },
        subscriberCount: () => subscribers.size,
    };
}

// ============================================================================
// 3. Platform Contract Verification Suite (WeChat, LINE, WhatsApp, KakaoTalk)
// ============================================================================

async function verifyPlatformContract(spec, { document, window }) {
    const scopeId = `scope-contract-${spec.id}`, tag = `[${spec.id}]`;
    const {
        facade, calls, conversations, targetConversation, globalSettings,
        appendIncomingMessage, emitFacadeEvent, emitToCapturedSubscribersEvenIfUnsubscribed, subscriberCount,
    } = createMultiplatformFacade({ targetPlatform: spec.id, scopeId });
    const cid = targetConversation.conversationId, errors = [];
    const { patchConvPrefs } = await import('../modules/qq-v2/storage/ux-state-store.js');
    patchConvPrefs(scopeId, cid, { muted: true });
    let themeMode = 'light';
    const app = spec.createApp({ facade, scopeId, getSettings: () => ({ phoneThemeMode: themeMode }), onError: (err) => errors.push(err) });
    const container = document.createElement('div');
    document.body.append(container);

    const getThemeHost = () => (spec.rootIsContainer ? container : container.querySelector(`.${spec.rootClass}`));
    const getViewport = () => container.querySelector(spec.viewportSelector);
    const getActiveScene = () => getViewport()?.querySelector(spec.activeSceneSelector) || null;
    const getStream = () => getActiveScene()?.querySelector(spec.streamSelector(cid)) || null;
    const getComposer = () => getActiveScene()?.querySelector(spec.composerInputSelector) || null;

    try {
        // 1. Mount & initial Chats list render + strict platform & assistant isolation
        app.mount(container);
        assert.equal(await app.whenReady(), true, `${tag} app.whenReady() must resolve to true`);
        await flush();

        const themeHost = getThemeHost();
        assert.ok(themeHost, `${tag} root .${spec.rootClass} must exist`);
        assert.equal(themeHost.classList.contains(spec.rootClass), true, `${tag} root must have .${spec.rootClass}`);
        assert.equal(themeHost.getAttribute('data-yuzi-phone-theme'), 'light', `${tag} initial theme must be "light"`);
        assert.ok(getViewport(), `${tag} viewport ${spec.viewportSelector} must exist`);

        const chatsScene = getActiveScene();
        assert.ok(chatsScene, `${tag} active chats scene must exist`);
        const tabBar = chatsScene.querySelector('[data-phone-bottom-bar]');
        if (spec.id === 'wechat') assert.equal(tabBar.querySelector('.yuzi-wx-badge'), null, '微信静音消息不计入底栏');
        if (spec.id === 'line') assert.equal(tabBar.querySelector('.yuzi-ln-tab-badge')?.textContent, '1', 'LINE 静音消息仍计入底栏');
        assert.equal(calls.unreadQueries, 0, `${tag} 列表已有未读数，不再请求全平台汇总`);
        const renderedRows = chatsScene.querySelectorAll(spec.chatRowListSelector);
        assert.equal(renderedRows.length, 1, `${tag} chats list must show only 1 own-platform non-assistant row`);
        assert.equal(renderedRows[0].getAttribute(spec.chatRowIdAttr), cid, `${tag} rendered row must match ${cid}`);
        const rowTitle = renderedRows[0].querySelector(spec.chatRowTitleSelector);
        const rowPreview = renderedRows[0].querySelector(spec.chatRowPreviewSelector);
        assert.ok(rowTitle && rowPreview, `${tag} row title & preview elements must exist`);
        assert.equal(rowTitle.textContent, targetConversation.title, `${tag} row title mismatch`);
        assert.ok(rowPreview.textContent.includes(targetConversation.lastMessage.content), `${tag} row preview mismatch`);

        const chatsSceneText = chatsScene.textContent;
        for (const other of conversations) {
            if (other.conversationId === cid) continue;
            assert.equal(chatsSceneText.includes(other.title), false, `${tag} leaked title "${other.title}"`);
            assert.equal(chatsSceneText.includes(other.lastMessage.content), false, `${tag} leaked preview "${other.lastMessage.content}"`);
        }

        // 2. Open chat room & render initial messages + composer
        const clickTarget = chatsScene.querySelector(spec.chatRowClickSelector(cid));
        assert.ok(clickTarget, `${tag} clickable chat row target must exist`);
        await clickTarget.click();
        await waitFor(() => Boolean(getStream()) && Boolean(getComposer()), { message: `${tag} open chat room timed out` });
        assert.ok(calls.queryMessages.some((c) => c.conversationId === cid), `${tag} must call query.messages(${cid})`);
        assert.ok(calls.openConversation.some((c) => c.conversationId === cid), `${tag} must call openConversation(${cid})`);
        const streamEl = getStream(), inputEl = getComposer();
        assert.ok(streamEl && inputEl, `${tag} chat stream and composer input must exist`);
        assert.equal(inputEl.tagName, 'TEXTAREA', `${tag} composer input must be <textarea>`);
        assert.equal(inputEl.disabled, false, `${tag} composer textarea must be enabled`);
        assert.equal(streamEl.querySelectorAll(spec.messageRowSelector).length, 1, `${tag} initial stream must have 1 message`);
        assert.ok(streamEl.textContent.includes(targetConversation.lastMessage.content), `${tag} initial message must render`);

        // 3. Send messages via composer (Enter key AND send button click)
        const sendAndAssert = async (text, count, mode, trigger) => {
            const composer = getComposer();
            composer.value = text;
            await composer.dispatch('input');
            await flush();
            const sendBtn = getActiveScene().querySelector(spec.sendButtonSelector);
            assert.ok(sendBtn, `${tag} send button must exist for ${mode}`);
            await trigger(composer, sendBtn);
            await waitFor(() => calls.sendMessage.length === count && (getStream()?.textContent || '').includes(text), {
                message: `${tag} ${mode} did not invoke sendMessage and render sent message`,
            });
            const sent = calls.sendMessage[count - 1];
            assert.equal(sent.conversationId, cid, `${tag} ${mode} conversationId mismatch`);
            assert.equal(sent.message.type, 'text', `${tag} ${mode} type must be "text"`);
            assert.equal(sent.message.content, text, `${tag} ${mode} content mismatch`);
            assert.equal(getComposer().value, '', `${tag} composer input must clear after ${mode}`);
        };
        await sendAndAssert(`你好-${spec.id}-回车发送`, 1, 'Enter send', (el) => el.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false }));
        await sendAndAssert(`你好-${spec.id}-按钮发送`, 2, 'button click send', (_el, btn) => btn.click());

        // 4. No double-render (handleChange) + Zero-teardown in-place live push & app.refresh()
        assert.equal(app.handleChange({ scopeId: 'scope-multiplatform', reason: 'messages-updated', conversationId: cid }), true, `${tag} handleChange() must return true`);
        const sceneBeforeLive = getActiveScene(), streamBeforeLive = getStream(), inputBeforeLive = getComposer();
        assert.ok(sceneBeforeLive && streamBeforeLive && inputBeforeLive, `${tag} active chat nodes must exist before live refresh`);
        const assertSameNodes = (phase) => {
            assert.equal(getActiveScene(), sceneBeforeLive, `${tag} ${phase} must preserve scene node`);
            assert.equal(getStream(), streamBeforeLive, `${tag} ${phase} must preserve stream node`);
            assert.equal(getComposer(), inputBeforeLive, `${tag} ${phase} must preserve composer textarea node`);
        };
        const pushedNpcText = `实时推送回复-${spec.id}-01`;
        appendIncomingMessage(cid, pushedNpcText, '2026-09-04 09:32');
        emitFacadeEvent({ reason: 'messages-updated', conversationId: cid });
        await waitFor(() => (getStream()?.textContent || '').includes(pushedNpcText), { message: `${tag} facade event did not live-render incoming NPC message` });
        assertSameNodes('live push');

        const refreshedNpcText = `手动刷新回复-${spec.id}-02`;
        appendIncomingMessage(cid, refreshedNpcText, '2026-09-04 09:33');
        await app.refresh();
        await flush();
        assertSameNodes('app.refresh()');
        assert.ok(getStream().textContent.includes(refreshedNpcText), `${tag} app.refresh() must render incoming message`);
        assert.equal(getStream().querySelectorAll(spec.messageRowSelector).length, 5, `${tag} stream must show all 5 messages`);

        // Batch mode saves the message before requesting a reply. Only the save consumes the draft.
        globalSettings.sendButtonEnabled = true;
        await app.refresh();
        const typeDraft = async (text) => {
            const input = getComposer();
            input.value = text;
            await input.dispatch('input');
        };
        const requestReply = () => getActiveScene().querySelector('.yuzi-pf-batch-send-btn').click();
        const draft = '  待保存的草稿\n第二行  ';
        await typeDraft(draft);
        const sendMessage = facade.intent.sendMessage;
        let replyRequests = 0;
        facade.intent.retryRequest = async () => { replyRequests += 1; return { ok: true }; };
        let attempted;
        facade.intent.sendMessage = async (input) => { attempted = input; return { ok: false }; };
        await requestReply();
        assert.equal(attempted?.message.content, draft);
        assert.equal(attempted.silent, true);
        assert.equal(getComposer().value, draft, `${tag} failed save must preserve the exact draft`);
        assert.equal(replyRequests, 0, `${tag} failed save must not request a reply`);

        let finishSave;
        facade.intent.sendMessage = (input) => new Promise((resolve) => {
            finishSave = () => resolve(sendMessage(input));
        });
        const pending = requestReply();
        await waitFor(() => Boolean(finishSave));
        await typeDraft('下一条消息');
        finishSave();
        await pending;
        assert.equal(getComposer().value, '下一条消息', `${tag} saving must not erase later edits`);
        assert.equal(calls.sendMessage.at(-1).message.content, draft);
        assert.equal(replyRequests, 1);
        facade.intent.sendMessage = sendMessage;

        facade.intent.retryRequest = async () => {
            replyRequests += 1;
            return { ok: false, error: { message: '请求失败' } };
        };
        await requestReply();
        assert.equal(calls.sendMessage.at(-1).message.content, '下一条消息');
        assert.equal(getComposer().value, '', `${tag} a failed reply must not requeue an already saved message`);
        const savedCount = calls.sendMessage.length;
        await requestReply();
        assert.equal(replyRequests, 3, `${tag} empty composer must allow retrying a reply`);
        assert.equal(calls.sendMessage.length, savedCount, `${tag} retry must not send the saved message twice`);

        // 5. Theme sync + Back navigation + Clean destroy() & late-event safety
        for (const mode of ['dark', 'light']) {
            themeMode = mode;
            window.dispatchEvent(new CustomEvent('yuzi-phone-settings-updated', { detail: { key: 'phoneThemeMode' } }));
            assert.equal(getThemeHost().getAttribute('data-yuzi-phone-theme'), mode, `${tag} theme must sync to "${mode}"`);
        }
        const backBtn = getActiveScene().querySelector(spec.backButtonSelector);
        assert.ok(backBtn, `${tag} back button ${spec.backButtonSelector} must exist`);
        await backBtn.click();
        await waitFor(() => {
            const s = getActiveScene();
            return Boolean(s) && !s.querySelector(spec.streamSelector(cid)) && s.querySelectorAll(spec.chatRowListSelector).length === 1;
        }, { message: `${tag} clicking back did not return cleanly to chats list` });
        assert.ok(calls.closeConversation.some((c) => c.conversationId === cid), `${tag} back must call closeConversation(${cid})`);

        const detachedViewport = getViewport(), detachedViewportSnapshot = detachedViewport.textContent;
        const queriesBeforeDestroy = { conversations: calls.queryConversations, messages: calls.queryMessages.length };
        app.destroy();
        assert.equal(container.children.length, 0, `${tag} destroy() must empty container children`);
        assert.equal(getViewport(), null, `${tag} destroy() must remove viewport`);
        if (spec.rootIsContainer) {
            assert.equal(container.classList.contains(spec.rootClass), false, `${tag} destroy() must remove .${spec.rootClass}`);
            assert.equal(container.getAttribute('data-yuzi-phone-theme'), null, `${tag} destroy() must remove theme attr`);
        } else {
            assert.equal(container.querySelector(`.${spec.rootClass}`), null, `${tag} destroy() must remove root node`);
        }
        assert.equal(subscriberCount(), 0, `${tag} destroy() must unsubscribe facade listener`);
        assert.equal(window.listenerCount('yuzi-phone-settings-updated'), 0, `${tag} destroy() must remove settings listener`);
        assert.equal(window.listenerCount('yuzi-phone-resize-start'), 0, `${tag} destroy() must remove resize listener`);
        assert.equal(document.querySelector('[data-yuzi-qq-composer-height-measurer]'), null, `${tag} destroy() must dispose measurer`);

        appendIncomingMessage(cid, `销毁后迟到消息-${spec.id}`, '2026-09-04 09:35');
        emitFacadeEvent({ reason: 'messages-updated', conversationId: cid });
        emitToCapturedSubscribersEvenIfUnsubscribed({ reason: 'messages-updated', conversationId: cid });
        themeMode = 'dark';
        window.dispatchEvent(new CustomEvent('yuzi-phone-settings-updated', { detail: { key: 'phoneThemeMode' } }));
        await sleep(40);
        await flush();
        assert.equal(container.children.length, 0, `${tag} late events must not re-populate container`);
        assert.equal(detachedViewport.textContent, detachedViewportSnapshot, `${tag} late events must not mutate detached DOM`);
        assert.equal(calls.queryConversations, queriesBeforeDestroy.conversations, `${tag} late events must not re-query conversations`);
        assert.equal(calls.queryMessages.length, queriesBeforeDestroy.messages, `${tag} late events must not re-query messages`);

        app.destroy(); // idempotent second destroy
        assert.deepEqual(errors, [], `${tag} unexpected app errors: ${errors.map((e) => e?.message || e).join('; ')}`);
        console.log(`[qq-multiplatform-ui-contract] ${spec.id} passed`);
    } finally {
        try { app.destroy(); } catch {}
        container.remove();
    }
}

function makeSpec(id, p, createApp, isSheet = false, overrides = {}) {
    return {
        id, createApp, rootClass: `yuzi-${p}-app`, rootIsContainer: isSheet,
        viewportSelector: `.yuzi-${p}-viewport`,
        activeSceneSelector: isSheet ? `.yuzi-${p}-scene:last-of-type` : `.yuzi-${p}-scene:not(.is-leaving)`,
        chatRowListSelector: isSheet ? `.yuzi-${p}-chat-row[data-${p}-chat]` : `.yuzi-${p}-swipe-item[data-${p}-conversation-id]`,
        chatRowIdAttr: isSheet ? `data-${p}-chat` : `data-${p}-conversation-id`,
        chatRowClickSelector: (cid) => (isSheet ? `[data-${p}-chat="${cid}"]` : `[data-${p}-conversation-id="${cid}"] .yuzi-${p}-chat-row`),
        chatRowTitleSelector: `.yuzi-${p}-chat-row-name`, chatRowPreviewSelector: `.yuzi-${p}-chat-row-preview`,
        streamSelector: (cid) => `[data-${p}-stream="${cid}"]`, messageRowSelector: isSheet ? `[data-${p}-msg]` : `[data-${p}-msg-id]`,
        composerInputSelector: `[data-${p}-input="1"]`, sendButtonSelector: isSheet ? `[data-${p}-send-btn="1"]` : `[data-${p}-send="1"]`,
        backButtonSelector: `[data-${p}-back="1"]`, ...overrides,
    };
}

async function main() {
    const startedAt = Date.now(), dom = installMultiplatformFakeDom();
    const [{ createWeChatApp }, { createLineApp }, { createWhatsAppApp }, { createKakaoTalkApp }] = await Promise.all([
        import('../modules/qq-v2/ui/wechat-app.js'),
        import('../modules/qq-v2/ui/line-app.js'),
        import('../modules/qq-v2/ui/whatsapp-app.js'),
        import('../modules/qq-v2/ui/kakaotalk-app.js'),
    ]);
    for (const spec of [
        makeSpec('wechat', 'wx', createWeChatApp),
        makeSpec('line', 'ln', createLineApp),
        makeSpec('whatsapp', 'wa', createWhatsAppApp, true, { chatRowPreviewSelector: '.yuzi-wa-chat-row-preview-text' }),
        makeSpec('kakaotalk', 'kt', createKakaoTalkApp, true, { chatRowTitleSelector: '.yuzi-kt-row-name', chatRowPreviewSelector: '.yuzi-kt-row-preview' }),
    ]) await verifyPlatformContract(spec, dom);
    console.log(`[qq-multiplatform-ui-contract] all 4 platforms passed in ${Date.now() - startedAt}ms`);
}

main().catch((err) => { console.error('[qq-multiplatform-ui-contract] failed\n', err); process.exitCode = 1; });
