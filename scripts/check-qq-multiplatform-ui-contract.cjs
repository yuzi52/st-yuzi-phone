'use strict';

const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { FakeElement, FakeEvent, installFakeDom } = require('./helpers/fake-dom.cjs');
const { flushUi } = require('./helpers/qq-ui-fixture.cjs');

// ============================================================================
// 1. Extended Fake DOM over shared scripts/helpers/fake-dom.cjs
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

class PlatformElement extends FakeElement {
    constructor(tagName = 'div', namespaceURI = null, ownerDocument = null) {
        super(tagName, ownerDocument);
        this.namespaceURI = namespaceURI;
        this.offsetWidth = 360;
        this._rect = null;
        this._transformWrites = 0;
        const style = this.style;
        let tfVal = '';
        Object.defineProperty(style, 'transform', {
            configurable: true,
            enumerable: true,
            get: () => tfVal,
            set: (v) => { this._transformWrites += 1; tfVal = String(v ?? ''); },
        });
        style._writes = () => this._transformWrites;
        style._resetWrites = () => { this._transformWrites = 0; };
    }
    matches(selector) {
        const sel = String(selector || '').trim();
        if (sel.includes(':last-of-type') || sel.includes(':first-of-type')) {
            const groups = sel.split(',').map((s) => s.trim()).filter(Boolean);
            if (groups.length > 1) return groups.some((g) => this.matches(g));
            const base = sel.replace(/:(last|first)-of-type/g, '');
            const sibs = this.parentNode?.children?.filter((c) => c.tagName === this.tagName) || [];
            if (sel.includes(':last-of-type') && sibs.at(-1) !== this) return false;
            if (sel.includes(':first-of-type') && sibs[0] !== this) return false;
            return base ? super.matches(base) : true;
        }
        return super.matches(sel.replace(/\\(.)/g, '$1'));
    }
    getBoundingClientRect() {
        if (this._rect) return { ...this._rect };
        return { top: 0, left: 0, right: 360, bottom: 40, width: 360, height: 40 };
    }
    cloneNode(deep = false) {
        const copy = new PlatformElement(this.tagName.toLowerCase(), this.namespaceURI, this.ownerDocument);
        for (const [k, v] of this._attributes.entries()) copy.setAttribute(k, v);
        Object.assign(copy, { className: this.className, value: this.value, disabled: this.disabled, hidden: this.hidden, tabIndex: this.tabIndex });
        if (deep) {
            for (const child of this.childNodes) {
                copy.appendChild(child.nodeType === 1 ? child.cloneNode(true) : this.ownerDocument.createTextNode(child.textContent));
            }
        }
        return copy;
    }
    async dispatch(type, props = {}) {
        const evt = new FakeEvent(type, { target: this, bubbles: type !== 'input' && type !== 'scroll', ...props });
        this.dispatchEvent(evt);
        return evt;
    }
}

function installPlatformDom({ manualRaf = false } = {}) {
    const rafQ = new Map();
    const raf = { scheduled: 0, cancelled: 0, executed: 0 };
    let nextRafId = 1;
    const requestAnimationFrame = (cb) => {
        const id = nextRafId++;
        raf.scheduled += 1;
        rafQ.set(id, cb);
        if (!manualRaf) {
            queueMicrotask(() => {
                const fn = rafQ.get(id);
                if (fn) { rafQ.delete(id); raf.executed += 1; fn(Date.now()); }
            });
        }
        return id;
    };
    const cancelAnimationFrame = (id) => { if (rafQ.delete(id)) raf.cancelled += 1; };
    const env = installFakeDom({
        globals: {
            HTMLElement: PlatformElement,
            Element: PlatformElement,
            HTMLFormElement: PlatformElement,
            CSS: { escape: (v) => String(v ?? '').replace(/([^\w-])/g, '\\$1') },
            requestAnimationFrame,
            cancelAnimationFrame,
        },
    });
    env.document.createElement = (tag) => new PlatformElement(tag, null, env.document);
    env.document.createElementNS = (ns, tag) => new PlatformElement(tag, ns, env.document);
    env.window.requestAnimationFrame = requestAnimationFrame;
    env.window.cancelAnimationFrame = cancelAnimationFrame;
    return {
        ...env,
        raf,
        flushRaf: () => {
            const xs = [...rafQ.values()];
            rafQ.clear();
            xs.forEach((cb) => { raf.executed += 1; cb(Date.now()); });
            return xs.length;
        },
        resetRaf: () => { rafQ.clear(); raf.scheduled = raf.cancelled = raf.executed = 0; },
    };
}

// ============================================================================
// 2. Multi-Platform Fake Facade Harness
// ============================================================================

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

function createMultiplatformFacade({ targetPlatform, scopeId, customConversations = null, customMessages = null }) {
    const conversations = customConversations || [
        ['conv-qq-1', 'qq', 'QQ好友-阿明', 'QQ_ONLY_PREVIEW_TEXT'],
        ['conv-wechat-1', 'wechat', '微信好友-林夏', 'WECHAT_INIT_PREVIEW_你好'],
        ['conv-line-1', 'line', 'LINE好友-美咲', 'LINE_INIT_PREVIEW_こんばんは'],
        ['conv-whatsapp-1', 'whatsapp', 'WA好友-Liam', 'WHATSAPP_INIT_PREVIEW_hello'],
        ['conv-kakaotalk-1', 'kakaotalk', 'KT好友-智恩', 'KAKAOTALK_INIT_PREVIEW_안녕'],
        [`conv-assistant-${targetPlatform}`, targetPlatform, 'LEAKED_ASSISTANT_TITLE', 'LEAKED_ASSISTANT_PREVIEW', 'assistant-char-1'],
    ].map(buildConversation);

    const messagesByConv = customMessages || new Map(conversations.map((c) => [c.conversationId, [{ ...c.lastMessage }]]));
    const subscribers = new Set();
    const capturedSubscribers = [];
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
                calls.unreadQueries += 1;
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
    const appendCustomMessage = (conversationId, fields) => pushMessage(conversationId, 'msg-custom', fields);

    return {
        facade, calls, conversations, targetConversation, appendIncomingMessage, appendCustomMessage, globalSettings,
        emitFacadeEvent: (evt) => { for (const fn of [...subscribers]) fn(evt); },
        emitToCapturedSubscribersEvenIfUnsubscribed: (evt) => { for (const fn of capturedSubscribers) fn(evt); },
        subscriberCount: () => subscribers.size,
    };
}

// ============================================================================
// 3. Platform Contract Verification (WeChat, LINE, WhatsApp, KakaoTalk)
// ============================================================================

async function verifyPlatformContract(spec, { document, window }) {
    const scopeId = `scope-contract-${spec.id}`;
    const tag = `[${spec.id}]`;
    const {
        facade, calls, conversations, targetConversation, globalSettings,
        appendIncomingMessage, appendCustomMessage, emitFacadeEvent, emitToCapturedSubscribersEvenIfUnsubscribed, subscriberCount,
    } = createMultiplatformFacade({ targetPlatform: spec.id, scopeId });
    const cid = targetConversation.conversationId;
    const errors = [];
    const { patchConvPrefs } = await importModule('modules/qq-v2/storage/ux-state-store.js');
    const { toggleMessageBookmark, updateGlobalUxSettings } = await importModule('modules/qq-v2/ui/client-store.js');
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
        // 1. Mount & Chats list isolation
        app.mount(container);
        assert.equal(await app.whenReady(), true, `${tag} app.whenReady() must resolve to true`);
        await flush();

        const themeHost = getThemeHost();
        assert.ok(themeHost && themeHost.classList.contains(spec.rootClass), `${tag} root .${spec.rootClass} must exist`);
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
        assert.equal(renderedRows[0].querySelector(spec.chatRowTitleSelector)?.textContent, targetConversation.title, `${tag} row title mismatch`);
        assert.ok(renderedRows[0].querySelector(spec.chatRowPreviewSelector)?.textContent.includes(targetConversation.lastMessage.content), `${tag} row preview mismatch`);
        for (const other of conversations) {
            if (other.conversationId === cid) continue;
            assert.equal(chatsScene.textContent.includes(other.title), false, `${tag} leaked title "${other.title}"`);
            assert.equal(chatsScene.textContent.includes(other.lastMessage.content), false, `${tag} leaked preview "${other.lastMessage.content}"`);
        }

        // 2. Open chat room & render initial messages + composer
        const clickTarget = chatsScene.querySelector(spec.chatRowClickSelector(cid));
        assert.ok(clickTarget, `${tag} clickable chat row target must exist`);
        clickTarget.click();
        await waitFor(() => Boolean(getStream()) && Boolean(getComposer()), { message: `${tag} open chat room timed out` });
        assert.ok(calls.queryMessages.some((c) => c.conversationId === cid), `${tag} must call query.messages(${cid})`);
        assert.ok(calls.openConversation.some((c) => c.conversationId === cid), `${tag} must call openConversation(${cid})`);
        assert.equal(getComposer().tagName, 'TEXTAREA', `${tag} composer input must be <textarea>`);
        assert.equal(getComposer().disabled, false, `${tag} composer textarea must be enabled`);
        assert.equal(getStream().querySelectorAll(spec.messageRowSelector).length, 1, `${tag} initial stream must have 1 message`);
        assert.ok(getStream().textContent.includes(targetConversation.lastMessage.content), `${tag} initial message must render`);

        // 3. Send messages via Enter & send button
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

        // 4. Zero-teardown live push + app.refresh() + batch mode draft preservation
        assert.equal(app.handleChange({ scopeId: 'scope-multiplatform', reason: 'messages-updated', conversationId: cid }), true, `${tag} handleChange() must return true`);
        const sceneBeforeLive = getActiveScene(), streamBeforeLive = getStream(), inputBeforeLive = getComposer();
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

        globalSettings.sendButtonEnabled = true;
        await app.refresh();
        const typeDraft = async (text) => { const input = getComposer(); input.value = text; await input.dispatch('input'); };
        const requestReply = () => { getActiveScene().querySelector('.yuzi-pf-batch-send-btn').click(); };
        const draft = '  待保存的草稿\n第二行  ';
        await typeDraft(draft);
        const origSendMessage = facade.intent.sendMessage;
        let replyRequests = 0;
        facade.intent.retryRequest = async () => { replyRequests += 1; return { ok: true }; };
        let attempted;
        facade.intent.sendMessage = async (input) => { attempted = input; return { ok: false }; };
        requestReply();
        await flush();
        assert.equal(attempted?.message.content, draft);
        assert.equal(attempted.silent, true);
        assert.equal(getComposer().value, draft, `${tag} failed save must preserve the exact draft`);
        assert.equal(replyRequests, 0, `${tag} failed save must not request a reply`);

        let finishSave;
        facade.intent.sendMessage = (input) => new Promise((resolve) => { finishSave = () => resolve(origSendMessage(input)); });
        requestReply();
        await waitFor(() => Boolean(finishSave));
        await typeDraft('下一条消息');
        finishSave();
        await waitFor(() => replyRequests === 1);
        await flush();
        assert.equal(getComposer().value, '下一条消息', `${tag} saving must not erase later edits`);
        assert.equal(calls.sendMessage.at(-1).message.content, draft);
        facade.intent.sendMessage = origSendMessage;

        facade.intent.retryRequest = async () => { replyRequests += 1; return { ok: false, error: { message: '请求失败' } }; };
        requestReply();
        await waitFor(() => replyRequests === 2);
        await flush();
        assert.equal(calls.sendMessage.at(-1).message.content, '下一条消息');
        assert.equal(getComposer().value, '', `${tag} a failed reply must not requeue an already saved message`);
        const savedCount = calls.sendMessage.length;
        requestReply();
        await waitFor(() => replyRequests === 3);
        assert.equal(calls.sendMessage.length, savedCount, `${tag} retry must not send the saved message twice`);

        // 4b. Regressions: drawer DOM sync, bookmarked menu icon, search read receipts, [位置]/[礼物] guard, KT quote clear
        globalSettings.sendButtonEnabled = false;
        await app.refresh();
        await flush();

        const toggleDrawerBtn = getActiveScene().querySelector(spec.drawerToggleSelector);
        assert.ok(toggleDrawerBtn, `${tag} drawer toggle button ${spec.drawerToggleSelector} must exist`);
        toggleDrawerBtn.click();
        await waitFor(() => Boolean(getActiveScene().querySelector(spec.drawerSelector)), { message: `${tag} drawer did not open` });
        const closeTile = spec.drawerCloseTileText
            ? getActiveScene().querySelectorAll(`${spec.drawerSelector} button`).find((b) => b.textContent.includes(spec.drawerCloseTileText))
            : getActiveScene().querySelector(spec.drawerCloseTileSelector);
        assert.ok(closeTile, `${tag} closeDrawer tile must exist`);
        closeTile.click();
        await flush();
        assert.equal(getActiveScene().querySelector(spec.drawerSelector), null, `${tag} closeDrawer tile must immediately remove mounted drawer DOM`);
        const dispatchEscape = () => {
            const evt = new FakeEvent('keydown', { key: 'Escape' });
            window.dispatchEvent(evt);
            document.dispatchEvent(evt);
        };
        dispatchEscape();
        await flush();
        getActiveScene().querySelector(spec.drawerToggleSelector).click();
        await waitFor(() => Boolean(getActiveScene().querySelector(spec.drawerSelector)), { message: `${tag} first toggle click after closeDrawer cancel must reopen drawer` });
        getActiveScene().querySelector(spec.drawerToggleSelector).click();
        await flush();
        assert.equal(getActiveScene().querySelector(spec.drawerSelector), null, `${tag} clicking toggle while open must close drawer`);

        if (spec.id === 'wechat' || spec.id === 'line' || spec.id === 'whatsapp') {
            const firstRow = getStream().querySelector(spec.messageRowSelector);
            const firstMsgId = firstRow?.getAttribute(spec.msgRowAttr);
            assert.ok(firstMsgId, `${tag} first message id must exist`);
            toggleMessageBookmark(scopeId, {
                platform: spec.id, conversationId: cid, conversationTitle: targetConversation.title,
                messageId: firstMsgId, senderName: targetConversation.title, content: firstRow.textContent,
            });
            await firstRow.querySelector(spec.bubbleSelector).dispatch('contextmenu');
            await flush();
            const unbookmarkLabel = spec.id === 'wechat' ? '取消收藏' : spec.id === 'line' ? '移出 Keep' : '取消星标';
            const menuItem = [...getThemeHost().querySelectorAll('[role="menuitem"]')].find((n) => n.textContent.includes(unbookmarkLabel));
            assert.ok(menuItem, `${tag} bookmarked menu must include "${unbookmarkLabel}"`);
            const svgPaths = [...menuItem.querySelectorAll('path')];
            const hasYellowStar = svgPaths.some((p) => p.getAttribute('fill') === '#FBBF24' || p.getAttribute('stroke') === '#FBBF24');
            if (spec.id === 'whatsapp') {
                assert.equal(hasYellowStar, true, `${tag} WhatsApp unbookmark menu must keep filled yellow star`);
            } else {
                assert.equal(hasYellowStar, false, `${tag} ${spec.id} unbookmark menu must NOT regress to yellow star`);
                if (spec.id === 'wechat') assert.equal(svgPaths.some((p) => p.getAttribute('stroke') === '#FA9D3B'), true, `${tag} WeChat unbookmark menu must keep WX_ICONS.favorites`);
                else assert.equal(svgPaths.some((p) => (p.getAttribute('d') || '').startsWith('M6.5 4.5h11')), true, `${tag} LINE unbookmark menu must keep LN_ICONS.keep`);
            }
            dispatchEscape();
            await flush();
        }

        if (spec.id === 'line' || spec.id === 'kakaotalk') {
            updateGlobalUxSettings({ pacingEnabled: true });
            try {
                await app.refresh();
                await flush();
                const searchBtn = getActiveScene().querySelector(spec.inChatSearchBtnSelector);
                searchBtn.click();
                await flush();
                const searchInput = getActiveScene().querySelector(spec.inChatSearchInputSelector);
                searchInput.value = `你好-${spec.id}-按钮发送`;
                await searchInput.dispatch('input');
                await flush();
                const matchedRows = getStream().querySelectorAll(spec.messageRowSelector);
                assert.equal(matchedRows.length, 1, `${tag} search must filter down to the single matching self message`);
                if (spec.id === 'line') assert.equal(matchedRows[0].querySelector('.yuzi-ln-read-receipt')?.textContent, '已读', `${tag} LINE search must preserve "已读" when NPC reply is filtered out`);
                else assert.equal(matchedRows[0].querySelector('[data-kt-unread-num]'), null, `${tag} KakaoTalk search must NOT show unread "1" when NPC reply is filtered out`);
                searchInput.value = '完全不存在的关键词_NO_MATCH';
                await searchInput.dispatch('input');
                await flush();
                assert.equal(getStream().querySelectorAll(spec.messageRowSelector).length, 0, `${tag} non-matching query must show 0 message rows`);
                assert.ok(getStream().querySelector(spec.inChatSearchEmptySelector)?.textContent.includes('未找到匹配消息'), `${tag} empty search must display "未找到匹配消息" hint`);
                searchBtn.click();
                await flush();
            } finally {
                updateGlobalUxSettings({ pacingEnabled: false });
            }
        }

        const transferMsg = appendCustomMessage(cid, {
            senderType: 'npc', senderId: targetConversation.personId, senderName: targetConversation.formalName,
            type: 'transfer',
            content: spec.id === 'kakaotalk' ? '[礼物] ☕|冰美式|转账备注' : '[位置] 涩谷站前',
            transfer: { amount: '88', currency: spec.id === 'kakaotalk' ? '韩元' : '人民币', note: '房租', status: 'pending' },
            storyTime: '2026-09-04 09:34',
        });
        await app.refresh();
        await flush();
        const transferRow = getStream().querySelector(`[${spec.msgRowAttr}="${transferMsg.messageId}"]`);
        assert.ok(transferRow?.querySelector(spec.transferCardSelector), `${tag} prefixed transfer must render as transfer card`);
        assert.equal(transferRow.querySelector(spec.nonTransferHijackSelector), null, `${tag} prefixed transfer must NOT be hijacked as location/gift card`);

        if (spec.id === 'kakaotalk') {
            globalSettings.sendButtonEnabled = true;
            await app.refresh();
            await flush();
            await getStream().querySelector('.yuzi-kt-bubble').dispatch('contextmenu');
            await flush();
            [...getThemeHost().querySelectorAll('[role="menuitem"]')].find((n) => n.textContent.includes('回复')).click();
            await waitFor(() => Boolean(getActiveScene().querySelector('.yuzi-kt-reply-bar')), { message: '[kakaotalk] quote bar did not appear' });
            const comp = getComposer();
            comp.value = '带引用的批量消息';
            await comp.dispatch('input');
            facade.intent.retryRequest = async () => ({ ok: false, error: { message: '模拟请求失败' } });
            getActiveScene().querySelector('.yuzi-pf-batch-send-btn').click();
            await flush();
            assert.equal(getActiveScene().querySelector('.yuzi-kt-reply-bar'), null, '[kakaotalk] batch quote bar must clear after draft save even if retryRequest fails');
            globalSettings.sendButtonEnabled = false;
            await app.refresh();
            await flush();
        }

        // 5. Theme sync, back navigation, clean destroy() & late-event safety
        for (const mode of ['dark', 'light']) {
            themeMode = mode;
            window.dispatchEvent(new FakeEvent('yuzi-phone-settings-updated', { detail: { key: 'phoneThemeMode' } }));
            assert.equal(getThemeHost().getAttribute('data-yuzi-phone-theme'), mode, `${tag} theme must sync to "${mode}"`);
        }
        getActiveScene().querySelector(spec.backButtonSelector).click();
        await waitFor(() => {
            const s = getActiveScene();
            return Boolean(s) && !s.querySelector(spec.streamSelector(cid)) && s.querySelectorAll(spec.chatRowListSelector).length === 1;
        }, { message: `${tag} clicking back did not return cleanly to chats list` });
        assert.ok(calls.closeConversation.some((c) => c.conversationId === cid), `${tag} back must call closeConversation(${cid})`);

        const detachedViewport = getViewport();
        const detachedViewportSnapshot = detachedViewport.textContent;
        const queriesBeforeDestroy = { conversations: calls.queryConversations, messages: calls.queryMessages.length };
        app.destroy();
        assert.equal(container.children.length, 0, `${tag} destroy() must empty container children`);
        assert.equal(getViewport(), null, `${tag} destroy() must remove viewport`);
        if (spec.rootIsContainer) {
            assert.equal(container.classList.contains(spec.rootClass), false);
            assert.equal(container.getAttribute('data-yuzi-phone-theme'), null);
        } else {
            assert.equal(container.querySelector(`.${spec.rootClass}`), null);
        }
        assert.equal(subscriberCount(), 0, `${tag} destroy() must unsubscribe facade listener`);
        assert.equal(window.listenerCount('yuzi-phone-settings-updated'), 0);
        assert.equal(window.listenerCount('yuzi-phone-resize-start'), 0);
        assert.equal(document.querySelector('[data-yuzi-qq-composer-height-measurer]'), null);

        appendIncomingMessage(cid, `销毁后迟到消息-${spec.id}`, '2026-09-04 09:35');
        emitFacadeEvent({ reason: 'messages-updated', conversationId: cid });
        emitToCapturedSubscribersEvenIfUnsubscribed({ reason: 'messages-updated', conversationId: cid });
        themeMode = 'dark';
        window.dispatchEvent(new FakeEvent('yuzi-phone-settings-updated', { detail: { key: 'phoneThemeMode' } }));
        await sleep(40);
        await flush();
        assert.equal(container.children.length, 0);
        assert.equal(detachedViewport.textContent, detachedViewportSnapshot);
        assert.equal(calls.queryConversations, queriesBeforeDestroy.conversations);
        assert.equal(calls.queryMessages.length, queriesBeforeDestroy.messages);

        app.destroy();
        assert.deepEqual(errors, [], `${tag} unexpected app errors: ${errors.map((e) => e?.message || e).join('; ')}`);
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
        msgRowAttr: isSheet ? `data-${p}-msg` : `data-${p}-msg-id`,
        bubbleSelector: `.yuzi-${p}-bubble`,
        composerInputSelector: `[data-${p}-input="1"]`, sendButtonSelector: isSheet ? `[data-${p}-send-btn="1"]` : `[data-${p}-send="1"]`,
        backButtonSelector: `[data-${p}-back="1"]`,
        drawerToggleSelector: isSheet ? `[data-${p}-attach-btn="1"]` : `[data-${p}-drawer-toggle="1"]`,
        drawerSelector: isSheet ? `.yuzi-${p}-drawer` : `[data-${p}-plus-drawer="1"]`,
        inChatSearchEmptySelector: `[data-${p}-search-empty="1"]`,
        nonTransferHijackSelector: `.yuzi-${p}-location-card`,
        ...overrides,
    };
}

async function testAllFourPlatforms() {
    const dom = installPlatformDom();
    try {
        const [{ createWeChatApp }, { createLineApp }, { createWhatsAppApp }, { createKakaoTalkApp }] = await Promise.all([
            importModule('modules/qq-v2/ui/wechat-app.js'),
            importModule('modules/qq-v2/ui/line-app.js'),
            importModule('modules/qq-v2/ui/whatsapp-app.js'),
            importModule('modules/qq-v2/ui/kakaotalk-app.js'),
        ]);
        for (const spec of [
            makeSpec('wechat', 'wx', createWeChatApp, false, { drawerCloseTileSelector: '[data-wx-tile="视频通话"]', transferCardSelector: '[data-wx-transfer]' }),
            makeSpec('line', 'ln', createLineApp, false, { drawerCloseTileSelector: '[data-ln-tile="通话"]', transferCardSelector: '[data-ln-transfer]', inChatSearchBtnSelector: '[data-ln-inchat-search-btn="1"]', inChatSearchInputSelector: '[data-ln-inchat-search-input="1"]' }),
            makeSpec('whatsapp', 'wa', createWhatsAppApp, true, { chatRowPreviewSelector: '.yuzi-wa-chat-row-preview-text', drawerCloseTileSelector: '[data-wa-attach-drawer] .yuzi-wa-attach-item', drawerCloseTileText: '表情包', transferCardSelector: '.yuzi-wa-pay-card' }),
            makeSpec('kakaotalk', 'kt', createKakaoTalkApp, true, { chatRowTitleSelector: '.yuzi-kt-row-name', chatRowPreviewSelector: '.yuzi-kt-row-preview', drawerCloseTileSelector: '[data-kt-attach-item="送礼物"]', transferCardSelector: '.yuzi-kt-pay-msg', nonTransferHijackSelector: '[data-kt-gift-card]', inChatSearchBtnSelector: '[data-kt-search-toggle="1"]', inChatSearchInputSelector: '[data-kt-inchat-search-input="1"]' }),
        ]) {
            await verifyPlatformContract(spec, dom);
        }

        // Targeted regressions: KakaoTalk group search read receipts + LINE menu search + LINE status prefill
        const { document } = dom;
        const mountTemp = async (createApp, facade, scopeId, fn) => {
            const container = document.createElement('div');
            document.body.append(container);
            const app = createApp({ facade, scopeId, getSettings: () => ({ phoneThemeMode: 'light' }) });
            try {
                app.mount(container);
                await app.whenReady();
                await flush();
                await fn(container);
            } finally {
                app.destroy();
                container.remove();
            }
        };

        // A. KakaoTalk group chat in-chat search preserves group read status by sequence
        {
            const scopeId = 'scope-kt-group-search-regression';
            const cid = 'conv-kt-group-1';
            const msgs = [
                { messageId: 'm1', conversationId: cid, sequence: 1, senderType: 'self', senderId: '__self__', senderName: '我', type: 'text', content: '大家今晚聚餐吗', storyTime: '2026-09-04 10:00' },
                { messageId: 'm2', conversationId: cid, sequence: 2, senderType: 'npc', senderId: 'p1', senderName: '智恩', type: 'text', content: '收到啦', storyTime: '2026-09-04 10:01' },
                { messageId: 'm3', conversationId: cid, sequence: 3, senderType: 'self', senderId: '__self__', senderName: '我', type: 'text', content: '那我先订位子', storyTime: '2026-09-04 10:02' },
            ];
            const groupConv = {
                conversationId: cid, platform: 'kakaotalk', kind: 'group', status: 'active',
                title: '首尔小分队', formalName: '首尔小分队', unreadCount: 0, canSend: true,
                readOnly: false, muted: false, request: { phase: 'idle' }, injection: {},
                group: { members: [{ personId: 'p1', formalName: '智恩' }, { personId: 'p2', formalName: '敏俊' }] },
                lastMessage: msgs[1],
            };
            const { facade } = createMultiplatformFacade({ targetPlatform: 'kakaotalk', scopeId, customConversations: [groupConv], customMessages: new Map([[cid, msgs]]) });
            await mountTemp(createKakaoTalkApp, facade, scopeId, async (c) => {
                c.querySelector(`[data-kt-chat="${cid}"]`).click();
                await waitFor(() => Boolean(c.querySelector(`[data-kt-stream="${cid}"]`)));
                c.querySelector('[data-kt-search-toggle="1"]').click();
                await flush();
                const inp = c.querySelector('[data-kt-inchat-search-input="1"]');
                inp.value = '聚餐'; await inp.dispatch('input'); await flush();
                const m1Row = c.querySelector('[data-kt-msg="m1"]');
                assert.ok(m1Row && m1Row.querySelector('[data-kt-unread-num]') === null, '[kakaotalk-group] m1 must stay read when m2 is filtered out');
                inp.value = '订位子'; await inp.dispatch('input'); await flush();
                assert.equal(c.querySelector('[data-kt-msg="m3"]')?.querySelector('[data-kt-unread-num]')?.textContent, '2', '[kakaotalk-group] m3 must keep group unread count 2');
            });
        }

        // B. LINE Home -> Profile -> Gear -> 搜索消息 opens chat room with search focused
        {
            const scopeId = 'scope-ln-menu-search-regression';
            const { facade, targetConversation } = createMultiplatformFacade({ targetPlatform: 'line', scopeId });
            const cid = targetConversation.conversationId;
            await mountTemp(createLineApp, facade, scopeId, async (c) => {
                c.querySelector('[data-ln-tab="home"]').click();
                await waitFor(() => Boolean(c.querySelector(`[data-ln-friend-id="${cid}"]`)));
                c.querySelector(`[data-ln-friend-id="${cid}"]`).click();
                await waitFor(() => Boolean(c.querySelector(`[data-ln-profile-sheet="${cid}"]`)));
                [...c.querySelectorAll(`[data-ln-profile-sheet="${cid}"] button`)].find((b) => b.getAttribute('aria-label') === '聊天设置').click();
                await waitFor(() => [...c.querySelectorAll('.yuzi-ln-menu-quick-btn')].some((b) => b.textContent.includes('搜索消息')));
                [...c.querySelectorAll('.yuzi-ln-menu-quick-btn')].find((b) => b.textContent.includes('搜索消息')).click();
                await waitFor(() => Boolean(c.querySelector(`[data-ln-stream="${cid}"]`) && c.querySelector('[data-ln-inchat-search-input="1"]')));
                await flush();
                assert.equal(document.activeElement, c.querySelector('[data-ln-inchat-search-input="1"]'), '[line] in-chat search input must be focused on open');
            });
        }

        // C. LINE fresh instance openStatusDialog prefills saved stateData.selfProfile.signature
        {
            const scopeId = 'scope-ln-status-prefill-regression';
            const { facade } = createMultiplatformFacade({ targetPlatform: 'line', scopeId });
            await mountTemp(createLineApp, facade, scopeId, async (c) => {
                c.querySelector('[data-ln-tab="home"]').click();
                await waitFor(() => Boolean(c.querySelector('[data-ln-home-me="1"]')));
                c.querySelector('[data-ln-home-me="1"]').click();
                await waitFor(() => Boolean(c.querySelector('[data-ln-self-edit="1"]')));
                c.querySelector('[data-ln-self-edit="1"]').click();
                await waitFor(() => Boolean(c.querySelector('[data-ln-edit-status="1"]')));
                c.querySelector('[data-ln-edit-status="1"]').click();
                await waitFor(() => Boolean(c.querySelector('input[type="text"]')));
                assert.equal(c.querySelector('input[type="text"]').value, '契约测试签名', '[line] openStatusDialog must prefill saved signature');
            });
        }
    } finally {
        dom.restore();
    }
}

// ============================================================================
// 4. Platform Shell Kit Contract (absorbed from check-qq-platform-shell-kit-contract)
// ============================================================================

async function testPlatformShellKitContract() {
    const src = readSource('modules/qq-v2/ui/platform-shell-kit.js');
    for (const p of ['yuzi-wx-', 'yuzi-ln-', 'yuzi-wa-', 'yuzi-kt-']) assert.equal(src.includes(p), false, `forbidden prefix ${p}`);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false, 'must not hardcode hex colors');

    const env = installPlatformDom({ manualRaf: true });
    const ptr = (el, type, pointerId, clientX, clientY, extra = {}) => el.dispatchEvent(new FakeEvent(type, { pointerId, clientX, clientY, ...extra }));
    try {
        const kit = await importModule('modules/qq-v2/ui/platform-shell-kit.js');

        // Value & DOM helpers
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

        // StoryTime parsing & formatting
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

        // Overlay manager
        const root = Object.assign(env.document.createElement('div'), { _rootConnected: true });
        const shellLog = [];
        const sm = kit.createPlatformOverlayManager({ getRoot: () => root, shell: { showToast: (t, e) => shellLog.push([t, e]) } });
        sm.showToast('  Saved  ', false); sm.showToast('Boom', true); sm.showToast('  ');
        assert.deepEqual([shellLog, root.children.length], [[['Saved', false], ['Boom', true]], 0]); sm.dispose();

        const mgr = kit.createPlatformOverlayManager({ getRoot: () => root, toastClassName: 'pf-toast', toastDurationMs: 40 });
        let a = 0, bv = 0, c = 0, late = false;
        const dA = mgr.track(() => { a += 1; });
        mgr.track(() => { bv += 1; throw new Error('boom'); });
        mgr.track(() => { c += 1; });
        assert.deepEqual([mgr.count(), mgr.hasActive()], [3, true]);
        dA(); dA(); assert.deepEqual([a, mgr.count()], [1, 2]);
        mgr.closeAll(); assert.deepEqual([bv, c, mgr.count(), mgr.hasActive()], [1, 1, 0, false]);
        mgr.showToast('First', false);
        assert.equal(root.children.length === 1 && root.children[0].classList.contains('is-show'), true);
        mgr.showToast('Err', true);
        assert.equal(root.children.length === 1 && root.children[0].classList.contains('is-error'), true);
        await sleep(65); assert.equal(root.children.length, 0);
        mgr.showToast('Gone', false); mgr.dispose(); mgr.showToast('Ignored', false); mgr.track(() => { late = true; });
        assert.deepEqual([root.children.length, late], [0, true]);

        // Scene viewport (prepend + bounded underlays + rAF swipe-back + append + cancel/dispose)
        const mkVp = () => Object.assign(env.document.createElement('div'), { _rootConnected: true, _rect: { left: 0, top: 0, width: 300, height: 600 } });
        env.resetRaf();
        const vp = mkVp(), evs = [], guards = [];
        let allow = true;
        const ctl = kit.createPlatformSceneViewport({
            sceneClass: 'pf-scene', dragScrimVar: '--pf-scrim', stackingMode: 'prepend', maxUnderlayDepth: 2,
            pushDurationMs: 35, popDurationMs: 35, swipeSettleMs: 35, canStartDrag: () => allow,
            onBeforeDragPop: () => evs.push('before'), onPopCommitted: () => evs.push('pop'),
        });
        const detach = ctl.attach(vp);
        assert.equal(vp.listenerCount('pointerdown'), 1);
        const [s0, s1, s2, s3, s2r] = Array.from({ length: 5 }, () => kit.el('div', 'pf-scene'));
        ctl.commitScene(s0, { depth: 0, mode: 'none', onScrollGuards: (n) => guards.push(n) });
        ctl.commitScene(s1, { depth: 1, mode: 'push', onScrollGuards: (n) => guards.push(n) });
        assert.deepEqual([vp.children, guards.length, s0.classList.contains('is-leaving'), s0.classList.contains('is-push-out'), s1.classList.contains('is-push-in')], [[s1, s0], 2, true, true, true]);
        await sleep(55); assert.deepEqual([vp.children, s1.classList.contains('is-push-in')], [[s1], false]);
        ctl.commitScene(s2, { depth: 2, mode: 'push', onScrollGuards: null });
        ctl.commitScene(s3, { depth: 3, mode: 'push', onScrollGuards: null });
        assert.equal(ctl.getUnderlayCount(), 2);
        ctl.commitScene(s2r, { depth: 2, mode: 'pop', onScrollGuards: null });
        assert.deepEqual([s3.classList.contains('is-pop-out'), s2r.classList.contains('is-pop-in'), ctl.getUnderlayCount()], [true, true, 1]);
        await sleep(55); assert.deepEqual(vp.children, [s2r]);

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
        await sleep(55); assert.deepEqual(evs, ['before', 'pop']);
        assert.equal(ctl.commitScene(kit.el('div', 'pf-scene'), { depth: 1, mode: 'pop', onScrollGuards: null }).mode, 'none');

        ctl.commitScene(kit.el('div', 'pf-scene'), { depth: 2, mode: 'push', onScrollGuards: null }); await sleep(55);
        ptr(vp, 'pointerdown', 4, 10, 100, { button: 0 }); ptr(vp, 'pointermove', 4, 12, 140); ptr(vp, 'pointermove', 4, 150, 140);
        assert.equal(vp.children.length, 1);
        ctl.clearUnderlays(); assert.equal(ctl.getUnderlayCount(), 0);
        const r1 = kit.el('div', 'pf-scene'), r2 = kit.el('div', 'pf-scene');
        ctl.commitScene(r1, { depth: 1, mode: 'push', onScrollGuards: null }); ctl.commitScene(r2, { depth: 2, mode: 'push', onScrollGuards: null });
        assert.deepEqual(vp.children, [r2, r1]);
        ctl.reset(); detach(); ctl.dispose(); assert.deepEqual([ctl.getUnderlayCount(), vp.listenerCount('pointerdown')], [0, 0]);

        env.resetRaf();
        const vp2 = mkVp(); let pops = 0;
        const ap = kit.createPlatformSceneViewport({ sceneClass: 'ap-scene', stackingMode: 'append', pushDurationMs: 35, popDurationMs: 35, swipeSettleMs: 35, onPopCommitted: () => { pops += 1; } });
        ap.attach(vp2);
        const a0 = kit.el('div', 'ap-scene'), a1 = kit.el('div', 'ap-scene');
        ap.commitScene(a0, { depth: 0, mode: 'none', onScrollGuards: null }); ap.commitScene(a1, { depth: 1, mode: 'push', onScrollGuards: null });
        assert.equal(vp2.children.length === 2 && vp2.children[0] !== a0 && vp2.children[0].classList.contains('is-push-out') && vp2.children[1] === a1, true);
        await sleep(55); assert.deepEqual(vp2.children, [a1]);
        ptr(vp2, 'pointerdown', 10, 8, 100, { button: 0 }); ptr(vp2, 'pointermove', 10, 28, 100);
        assert.equal(vp2.children[0].classList.contains('is-drag-under') && vp2.children[1] === a1, true);
        ptr(vp2, 'pointermove', 10, 220, 100); ptr(vp2, 'pointercancel', 10, 220, 100);
        assert.deepEqual([env.raf.cancelled, a1.style.transform], [1, 'translate3d(0, 0, 0)']);
        await sleep(55); assert.deepEqual([pops, a1.classList.contains('is-drag-top')], [0, false]);
        env.resetRaf(); ptr(vp2, 'pointerdown', 11, 8, 100, { button: 0 }); ptr(vp2, 'pointermove', 11, 60, 100);
        ap.dispose();
        assert.deepEqual([env.raf.cancelled, vp2.children.length, vp2.listenerCount('pointerdown'), ap.getUnderlayCount()], [1, 1, 0, 0]);

        // Host hooks & opened conversation sync
        const { PHONE_SETTINGS_UPDATED_EVENT } = await importModule('modules/settings.js');
        const nav = await importModule('modules/qq-v2/ui/notification-navigation.js');
        let themes = 0, closes = 0, dead = false;
        const opened = [];
        nav.setPendingChatOpenTarget({ platform: 'wechat', conversationId: 'conv-init' });
        const hooks = kit.bindPlatformAppHostHooks({
            platformId: 'wechat', syncTheme: () => { themes += 1; }, onCloseOverlays: () => { closes += 1; },
            onOpenChat: (cid) => opened.push(cid), isDisposed: () => dead,
        });
        assert.deepEqual([hooks.consumeInitialTarget(), hooks.consumeInitialTarget()], ['conv-init', '']);
        env.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'phoneThemeMode' } }));
        env.window.dispatchEvent(new FakeEvent('yuzi-phone-resize-start'));
        nav.setPendingChatOpenTarget({ platform: 'line', conversationId: 'conv-line' });
        assert.equal(nav.consumePendingChatOpenTarget('line'), 'conv-line');
        nav.setPendingChatOpenTarget({ platform: 'wechat', conversationId: 'conv-live' });
        assert.deepEqual([themes, closes, opened], [1, 1, ['conv-init', 'conv-live']]);
        dead = true; env.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: {} })); env.window.dispatchEvent(new FakeEvent('yuzi-phone-resize-start'));
        dead = false; hooks.dispose(); hooks.dispose();
        env.window.dispatchEvent(new FakeEvent(PHONE_SETTINGS_UPDATED_EVENT, { detail: {} })); env.window.dispatchEvent(new FakeEvent('yuzi-phone-resize-start'));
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

        // Patch stream scroll preservation
        const mkStream = (height, top) => Object.assign(env.document.createElement('div'), { _rootConnected: true, scrollHeight: height, clientHeight: 400, scrollTop: top });
        const s1s = mkStream(1000, 550);
        const r1s = kit.patchStreamPreservingScroll(s1s, (e) => { e.scrollHeight = 1240; return 'ok'; });
        assert.deepEqual([r1s.wasNearBottom, r1s.mode, r1s.result, s1s.scrollTop], [true, 'bottom', 'ok', 1240]);
        const s2s = mkStream(1000, 180);
        assert.deepEqual([kit.patchStreamPreservingScroll(s2s, (e) => { e.scrollHeight = 1150; }).mode, s2s.scrollTop], ['preserve', 180]);
        assert.deepEqual([kit.patchStreamPreservingScroll(s2s, (e) => { e.scrollHeight = 1300; }, { forceScrollBottom: true }).mode, s2s.scrollTop], ['bottom', 1300]);
        const s3s = mkStream(1000, 24);
        assert.deepEqual([kit.patchStreamPreservingScroll(s3s, (e) => { e.scrollHeight = 1600; }, { isReadingOlderAnchor: true }).mode, s3s.scrollTop], ['anchor', 624]);
        const s4s = mkStream(1000, 120); s4s._rect = { left: 0, top: 100, width: 300, height: 400 };
        const row = kit.el('div', 'msg-row', { 'data-msg-id': 'm10' }); row._rect = { left: 0, top: 145, width: 300, height: 40 };
        s4s.append(row);
        assert.deepEqual([kit.patchStreamPreservingScroll(s4s, (e) => { e.scrollHeight = 1260; row._rect = { left: 0, top: 385, width: 300, height: 40 }; }, { isReadingOlderAnchor: '[data-msg-id="m10"]' }).mode, s4s.scrollTop], ['anchor', 360]);
        const s5s = mkStream(900, 15);
        assert.deepEqual([kit.patchStreamPreservingScroll(s5s, (e) => { e.scrollHeight = 1200; }, { isReadingOlderAnchor: () => ({ prevScrollHeight: 900, prevScrollTop: 15 }) }).mode, s5s.scrollTop], ['anchor', 315]);
    } finally {
        env.restore();
    }
}

runSuite('qq-multiplatform-ui-contract', [
    ['WeChat, LINE, WhatsApp & KakaoTalk UI contract + regressions', testAllFourPlatforms],
    ['platform-shell-kit primitives, viewport, host hooks & scroll patch', testPlatformShellKitContract],
]);
