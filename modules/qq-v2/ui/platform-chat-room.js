/**
 * Unified Zero-Teardown In-Place-Patching Chat Room & Message Bubble Engine
 * for 微信 / LINE / WhatsApp / KakaoTalk.
 */
import { normalizeMessagingPlatform } from '../platforms.js';
import { bindBubbleLongPress, stripCallIdSuffix } from './platform-chat-core.js';
import { normalizeComposerSubmission, shouldSubmitComposerKey } from './composer.js';
import { getConversationPresence, getGlobalUxSettings } from '../storage/ux-state-store.js';
import { isPacingTyping } from './pacing-engine.js';
import { openCallTranscriptModal } from './call-overlay.js';
import { buildImageGenButton } from './media-kit.js';
import { formatPlatformMoney } from './currency-utils.js';
import {
    asArray, asObject, asText, btn, el, parseStoryTime, patchStreamPreservingScroll,
    shouldShowStoryTimeDivider, storyDayStart,
} from './platform-shell-kit.js';
import { iconBtn, textEl } from './platform-app-engine.js';

const SELF_ID = '__self__';

// =========================================================================
// 1. Shared Message Stream & Bubble Primitives
// =========================================================================

export function computeMessageCluster(messages, idx, { gapMs = 180001, checkSameDay = false } = {}) {
    const isNormal = (m) => Boolean(m && m.senderType !== 'system' && m.type !== 'system' && m.type !== 'recalled');
    const samePair = (a, b) => {
        if (!isNormal(a) || !isNormal(b) || a.senderId !== b.senderId) return false;
        const t1 = parseStoryTime(a.storyTime), t2 = parseStoryTime(b.storyTime);
        if (t1 !== null && t2 !== null) {
            if (checkSameDay && storyDayStart(t1) !== storyDayStart(t2)) return false;
            return !shouldShowStoryTimeDivider(a, b, gapMs);
        }
        return false;
    };
    const cur = messages[idx];
    const samePrev = samePair(messages[idx - 1], cur);
    const sameNext = samePair(cur, messages[idx + 1]);
    return { samePrev, sameNext, isFirst: !samePrev, isTail: !sameNext };
}

export function buildCallBubbleNode(ctx, callInfo, attrName) {
    const cb = btn(
        `${callInfo.mode === 'video' ? '📹' : '📞'} ${callInfo.label} · ${callInfo.detail}`,
        `yuzi-ux-call-bubble${callInfo.isMissed ? ' is-missed' : ''}`,
        { [attrName]: callInfo.callId || '1' },
    );
    cb.addEventListener('click', (e) => {
        e.stopPropagation();
        openCallTranscriptModal({
            hostEl: ctx.getRoot(),
            scopeId: ctx.getScopeId(),
            callId: callInfo.callId,
            fallbackLabel: `${callInfo.label} · ${callInfo.detail}`,
        });
    });
    return cb;
}

export function buildLocationCardNode(locName, {
    icon, cardClass, infoClass, nameClass, subClass, mapClass, subText = '位置共享', mapFirst = false, attrs = {},
} = {}) {
    const card = el('div', cardClass, attrs);
    const map = el('div', mapClass);
    if (icon) map.append(typeof icon === 'function' ? icon() : icon);
    const info = el('div', infoClass);
    info.append(textEl('div', nameClass, locName), textEl('div', subClass, subText));
    card.append(...(mapFirst ? [map, info] : [info, map]));
    return card;
}

export function buildStickerBubbleNode(ctx, msg, {
    wrapClass, imgClass, fallbackClass, attrName, stickerKey = '', extraNodes = [],
} = {}) {
    const key = asText(stickerKey || msg.stickerId);
    const desc = asText(msg.content) || '[表情]';
    const wrap = el('div', wrapClass, attrName ? { [attrName]: key || '1' } : {});
    const target = extraNodes.length ? el('div') : wrap;
    target.append(textEl('div', fallbackClass, desc));
    if (key) ctx.mediaCache.bindStickerImage(target, { stickerId: key, imgClass, alt: desc });
    if (extraNodes.length) wrap.append(target, ...extraNodes);
    return wrap;
}

export function buildMediaBubbleNode(ctx, conv, msg, {
    cardClass, fallbackClass = '', fallbackText = '', imggenAttr = '', cardAttrs = {},
    isVideo = false, customEmptyBox = null, hasImageOnCard = false, onReload = null,
} = {}) {
    const directPath = asText(msg.generatedImagePath);
    const assetId = asText(msg.assetId);
    let resolvedUrl = directPath || (assetId ? ctx.mediaCache.peekMedia(assetId) : '');
    const hasImg = !isVideo ? Boolean(directPath || assetId) : Boolean(directPath || assetId);
    const wrap = el('div', `yuzi-ux-media-wrap${hasImg ? ' has-image' : ''}`);

    const openViewer = async () => {
        const url = isVideo ? '' : (resolvedUrl || (assetId ? await ctx.mediaCache.loadMedia(assetId) : ''));
        ctx.openMediaViewer({
            type: isVideo ? 'video' : 'image',
            message: msg,
            url,
            imageGenController: isVideo ? null : ctx.imageGenController,
            conversationId: conv.conversationId,
            onRegenerated: onReload || (() => ctx.reloadChat(conv.conversationId, { retain: true })),
        });
    };

    const card = customEmptyBox && (!hasImg || isVideo)
        ? customEmptyBox()
        : el('div', `${cardClass}${hasImageOnCard && hasImg && !isVideo ? ' has-image' : ''}`, cardAttrs);
    card.style.cursor = 'pointer';
    if (!customEmptyBox || (hasImg && !isVideo)) {
        if (fallbackClass || fallbackText) card.append(textEl('div', fallbackClass, fallbackText));
        if (directPath || assetId) {
            ctx.mediaCache.bindMediaImage(card, {
                assetId: directPath ? '' : assetId,
                directUrl: directPath,
                alt: asText(msg.content) || (isVideo ? '视频' : '图片'),
                onLoaded: (_img, url) => { resolvedUrl = url; wrap.classList.add('has-image'); },
            });
        }
    }
    card.addEventListener('click', (e) => { e.stopPropagation(); void openViewer(); });
    wrap.append(card);

    if (!isVideo && ctx.imageGenController.isEnabled()) {
        wrap.append(buildImageGenButton({
            hasImage: Boolean(resolvedUrl || directPath),
            loading: ctx.imageGenController.isLoading(msg.messageId),
            attrs: imggenAttr ? { [imggenAttr]: msg.messageId } : {},
            onClick: (e) => {
                e?.stopPropagation?.();
                void ctx.imageGenController.generateMessageImage({ conversationId: conv.conversationId, messageId: msg.messageId });
            },
        }));
    }
    return { wrap, card };
}

export function buildVoiceTranscriptBtn(isExpanded, onToggle) {
    const b = btn(isExpanded ? '收起' : '文', 'yuzi-ux-transcript-btn', { title: '查看语音原文' });
    b.addEventListener('click', (e) => { e.stopPropagation(); onToggle(); });
    return b;
}

export function createBatchSendButton(ctx, api, {
    label = '请求回复', icon = null, attrs = {}, getQuoteMessageId = null, getSendOptions = null,
    getDraftText = () => '', onDraftSaved = null, onBeforeSubmit = null,
    onAfterDone = null, failToast = '请求回复失败',
} = {}) {
    let busy = false;
    const b = btn(icon ? '' : label, 'yuzi-pf-batch-send-btn', attrs);
    if (icon) b.append(typeof icon === 'function' ? icon() : icon, document.createTextNode(label));
    b.addEventListener('click', async () => {
        if (busy || b.disabled || !api.view.canSend) return;
        const pendingText = String(getDraftText() ?? '');
        const quoteId = getQuoteMessageId?.();
        const submitter = ctx.session.createBatchSubmitter(api.cid, {
            getQuoteMessageId: () => quoteId,
            getSendOptions: getSendOptions || (() => ({ isGroup: api.isGroup })),
            onDraftSaved: () => {
                // 保存期间可能已开始写下一条消息，不能清掉新草稿。
                if (getDraftText() === pendingText && getQuoteMessageId?.() === quoteId) onDraftSaved?.();
            },
        });
        busy = true;
        b.disabled = true;
        onBeforeSubmit?.(pendingText);
        try {
            const res = await submitter(pendingText);
            if (res?.status === 'draft-failed') {
                ctx.showToast('消息保存失败，请重试', true);
            } else if (!res?.ok && !['stale', 'busy'].includes(res?.status)) {
                ctx.showToast(res?.error?.message || failToast, true);
            } else if (res?.ok) {
                await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
            }
        } catch (err) {
            ctx.reportError(err);
        } finally {
            busy = false;
            if (b.isConnected) b.disabled = !api.view.canSend;
            onAfterDone?.();
        }
    });
    return { button: b, isBusy: () => busy };
}

export function createStopGenButton(ctx, api, { label = '停止', icon = null, className = 'yuzi-pf-batch-send-btn', attrs = {} } = {}) {
    const b = btn(icon ? '' : label, className, attrs);
    if (icon) {
        b.append(typeof icon === 'function' ? icon() : icon);
        if (label) b.append(document.createTextNode(label));
    }
    b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        try {
            const res = await ctx.session.stopGeneration(api.cid);
            if (res?.ok === false) ctx.showToast(res?.error?.message || '停止失败', true);
            await ctx.render();
        } finally {
            if (b.isConnected) b.disabled = false;
        }
    });
    return b;
}

export function buildAttachTileGrid({ gridClass, itemClass, iconWrapClass, tiles = [], attrName = '', useSpanLabel = true } = {}) {
    const grid = el('div', gridClass);
    tiles.forEach((t) => {
        const it = btn('', itemClass, attrName ? { [attrName]: t.label } : {});
        const box = el('span', iconWrapClass);
        if (t.bg) box.style.background = t.bg;
        if (t.ink) box.style.color = t.ink;
        box.append(typeof t.icon === 'function' ? t.icon() : t.icon);
        it.append(box, useSpanLabel ? textEl('span', '', t.label) : document.createTextNode(t.label));
        if (t.disabled) it.disabled = true;
        it.addEventListener('click', t.onClick);
        grid.append(it);
    });
    return grid;
}

export function buildInlineTransferActions(ctx, conv, msg, {
    rowClass, btnClass, acceptClass, returnClass,
    acceptLabel = '收款', returnLabel = '退还',
    acceptAttr = '', returnAttr = '', acceptToast = '已确认收款', returnToast = '已退还转账',
} = {}) {
    const actRow = el('div', rowClass);
    const makeAct = (label, cls, attr, action, okToast, failToast) => {
        const b = btn(label, `${btnClass} ${cls}`.trim(), attr ? { [attr]: msg.messageId } : {});
        b.addEventListener('click', async (e) => {
            e.stopPropagation();
            b.disabled = true;
            const res = await ctx.session.handleTransfer(conv.conversationId, msg.messageId, action);
            if (!res?.ok) { b.disabled = false; ctx.showToast(res?.error?.message || failToast, true); return; }
            ctx.showToast(okToast);
            await ctx.reloadChat(conv.conversationId, { retain: true });
        });
        return b;
    };
    actRow.append(
        makeAct(acceptLabel, acceptClass, acceptAttr, 'accept', acceptToast, '收款处理失败'),
        makeAct(returnLabel, returnClass, returnAttr, 'return', returnToast, '退还转账失败'),
    );
    return actRow;
}

export function openTransferDetailSheet(ctx, conv, message, {
    sheetClass, headerClass, bodyClass, closeIcon, closeBtnClass,
    title = '', defaultCurrency = '人民币', defaultNote = '转账',
    renderStatusVisual, statusLabels = {},
    acceptBtnClass, acceptLabel = '收款', acceptAttr = '', acceptToast = '已收款',
    returnBtnClass, returnLabel = '退还', returnAttr = '', returnToast = '已退还转账',
    moneyClass = '', moneyStyle = '', noteStyle = '',
} = {}) {
    ctx.closeOverlays();
    if (!ctx.getRoot()) return;
    const transfer = asObject(message.transfer);
    const status = asText(transfer.status) || 'pending';
    const isIncoming = message.senderType !== 'self';
    const canHandle = isIncoming && status === 'pending' && typeof ctx.facade.intent.handleIncomingTransfer === 'function';

    const sheet = el('div', sheetClass);
    let dismissTimer = null, closeSheet = () => {};
    const dismiss = () => {
        if (sheet.classList.contains('is-closing')) return;
        sheet.classList.add('is-closing');
        dismissTimer = setTimeout(() => { dismissTimer = null; closeSheet(); }, 205);
    };

    const header = el('header', headerClass);
    const closeBtn = iconBtn(closeIcon, closeBtnClass, '关闭', dismiss);
    if (title) header.append(closeBtn, textEl('h1', `yuzi-${ctx.prefix}-sub-title`, title), el('div'));
    else {
        const left = el('div', `yuzi-${ctx.prefix}-header-left`);
        left.append(closeBtn);
        header.append(left, el('div'), el('div', `yuzi-${ctx.prefix}-header-right`));
    }

    const body = el('div', bodyClass);
    const statusText = status === 'accepted' ? (statusLabels.accepted || '已收款')
        : (status === 'returned' || status === 'rejected') ? (statusLabels.returned || '已退还')
            : isIncoming ? (statusLabels.pendingIn || '待你收款') : (statusLabels.pendingOut || '待对方收款');
    if (typeof renderStatusVisual === 'function') body.append(...asArray(renderStatusVisual(status, statusText)));
    const moneyEl = textEl('div', moneyClass, formatPlatformMoney(transfer.amount, transfer.currency || defaultCurrency, defaultCurrency));
    if (moneyStyle) moneyEl.style.cssText = moneyStyle;
    const noteEl = textEl('div', '', asText(transfer.note) || defaultNote);
    if (noteStyle) noteEl.style.cssText = noteStyle;
    body.append(moneyEl, noteEl);

    if (canHandle) {
        const bindAct = (label, cls, attr, action, okToast, failMsg) => {
            const b = btn(label, cls, attr ? { [attr]: '1' } : {});
            b.addEventListener('click', async () => {
                b.disabled = true;
                try {
                    const res = await ctx.session.handleTransfer(conv.conversationId, message.messageId, action);
                    if (!res?.ok) throw new Error(res?.error?.message || failMsg);
                    closeSheet();
                    ctx.showToast(okToast);
                    await ctx.reloadChat(conv.conversationId, { retain: true });
                } catch (err) { ctx.reportError(err); b.disabled = false; }
            });
            return b;
        };
        const acc = bindAct(acceptLabel, acceptBtnClass, acceptAttr, 'accept', acceptToast, '收款失败');
        const ret = bindAct(returnLabel, returnBtnClass, returnAttr, 'return', returnToast, '退还失败');
        if (title) ret.style.marginTop = '14px';
        body.append(acc, ret);
    }
    sheet.append(header, body);
    closeSheet = ctx.mountTrackedOverlay(sheet, {
        closeOnEscape: true,
        onClose: () => { if (dismissTimer !== null) { clearTimeout(dismissTimer); dismissTimer = null; } },
    });
}

export function buildInlineStickerDrawer(ctx, conv, stickers, {
    drawerClass, drawerAttrs = {}, gridClass, gridAttrs = {}, cellClass, sendAttr,
    manageBtnClass = '', manageBtnStyle = '', manageBtnAttr = '',
    addTileAttr = '', addTileIcon, grabberClass = '', addTileFirst = false,
    onOpenManage, onSent,
} = {}) {
    const drawer = el('div', drawerClass, drawerAttrs);
    if (grabberClass) drawer.append(el('div', grabberClass));

    const headBar = el('div');
    headBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;padding:0 2px;';
    const headTitle = textEl('span', '', '表情包');
    headTitle.style.cssText = `font-size:13px;font-weight:600;color:var(--yuzi-${ctx.prefix}-text-secondary);`;
    const manageBtn = btn('上传 / 管理', manageBtnClass, manageBtnAttr ? { [manageBtnAttr]: '1' } : {});
    if (manageBtnStyle) manageBtn.style.cssText = manageBtnStyle;
    manageBtn.addEventListener('click', onOpenManage);
    headBar.append(headTitle, manageBtn);

    const grid = el('div', gridClass, gridAttrs);
    const addTile = btn('', 'yuzi-pf-sticker-cell yuzi-pf-sticker-add', addTileAttr ? { [addTileAttr]: '1' } : {});
    addTile.append(typeof addTileIcon === 'function' ? addTileIcon() : addTileIcon, textEl('span', '', '上传 / 管理'));
    addTile.addEventListener('click', onOpenManage);

    if (addTileFirst) grid.append(addTile);
    const list = asArray(stickers);
    if (!list.length) {
        grid.append(textEl('div', 'yuzi-pf-sticker-empty', '暂无自定义表情，点击「上传 / 管理」添加'));
    } else {
        list.forEach((st) => {
            const label = asText(st.description) || '表情';
            const cell = btn('', cellClass, { title: label, 'aria-label': label, ...(sendAttr ? { [sendAttr]: st.stickerId } : {}) });
            cell.append(textEl('span', 'yuzi-pf-sticker-label', label));
            ctx.mediaCache.bindStickerImage(cell, { stickerId: st.stickerId, imgClass: 'yuzi-pf-sticker-img', alt: label });
            cell.addEventListener('click', async () => {
                const res = await ctx.session.sendSticker(conv.conversationId, st.stickerId, {
                    description: asText(st.description), content: asText(st.description) || '[表情]', isGroup: conv.kind === 'group',
                });
                if (!res?.ok) { ctx.showToast(res?.error?.message || '发送表情失败', true); return; }
                await onSent?.(res);
            });
            grid.append(cell);
        });
    }
    if (!addTileFirst) grid.append(addTile);
    drawer.append(headBar, grid);
    return drawer;
}

// =========================================================================
// 2. Unified Zero-Teardown In-Place-Patching Chat Room Controller
// =========================================================================

export async function createPlatformChatRoom(ctx, token, pageInfo, stateData, spec) {
    const p = ctx.prefix;
    const resolveConv = async (sd) => {
        let found = asArray(sd?.conversations).find((c) => c.conversationId === pageInfo.conversationId) || null;
        if (!found && spec.allowRemoteConvFallback && typeof ctx.facade.query.conversation === 'function') {
            const fetched = (await ctx.facade.query.conversation({ conversationId: pageInfo.conversationId }))?.conversation;
            if (fetched && !fetched.assistantCharacterId && normalizeMessagingPlatform(fetched.platform) === ctx.platformId) found = fetched;
        }
        return found;
    };

    const initialConv = await resolveConv(stateData);
    if (!ctx.isActive(token)) return { fragment: document.createDocumentFragment(), chatView: null };
    if (!initialConv) {
        ctx.pageStack.pop();
        return { fragment: spec.renderFallbackChatsTab(stateData), chatView: null };
    }

    const cid = initialConv.conversationId;
    const isGroup = initialConv.kind === 'group';
    if (!ctx.session.getPage(cid)?.items?.length) {
        await ctx.session.loadMessages(cid, { prepend: false, retain: false });
        if (!ctx.isActive(token)) return { fragment: document.createDocumentFragment(), chatView: null };
    }
    const loadStickersIfNeeded = async () => {
        if (!spec.needsStickers?.(view)) return null;
        try { const res = await ctx.facade.query.stickers?.(); return res?.ok ? asArray(res.stickers) : []; } catch { return []; }
    };

    const computeView = (conv, sd) => {
        const running = ['queued', 'running'].includes(conv.request?.phase);
        const typing = running || (!isGroup && isPacingTyping(ctx.getScopeId(), cid));
        const convPresence = !isGroup ? getConversationPresence(ctx.getScopeId(), cid) : null;
        const canSend = conv.canSend !== false && !conv.readOnly && !conv.muted;
        const memberMap = new Map(asArray(conv.group?.members).map((m) => [m.personId, m]));
        const selfName = asText(sd?.context?.user?.name) || '我';
        const resolvePersonName = (pid) => (!pid ? '' : pid === SELF_ID ? selfName
            : asText(memberMap.get(pid)?.formalName) || (conv.personId === pid ? asText(conv.remark || conv.formalName || conv.title) : ''));
        return {
            cid, conv, stateData: sd, isGroup, isRunning: running, isTyping: typing,
            convPresence, canSend, batchMode: ctx.session.isBatchSendMode(),
            memberMap, selfName, resolvePersonName,
        };
    };

    let view = computeView(initialConv, stateData);
    let viewDisposed = false;
    const initialStickers = await loadStickersIfNeeded();
    if (!ctx.isActive(token)) return { fragment: document.createDocumentFragment(), chatView: null };

    const bubbleCleanups = [];
    const sceneCleanups = [];
    const clearBubbleCleanups = () => { while (bubbleCleanups.length) { try { bubbleCleanups.pop()?.(); } catch {} } };
    const bindLongPress = (target, fn) => { bubbleCleanups.push(bindBubbleLongPress(target, fn, { delayMs: 420, moveTolerance: 8 })); };

    // Build room container, header, background, optional search, stream, deferred bar, composer
    const room = el('div', spec.roomClass);
    const stream = el('section', `${spec.streamClass} phone-app-body`, { [`data-${p}-stream`]: cid });
    stream.style.cssText = spec.streamStyle || `background:transparent;color:var(--yuzi-${p}-text);padding:12px 12px 16px;`;

    let customBgImg = null;
    let appliedBgId = '';
    const syncBackground = () => {
        if (spec.bgMode === 'img-layer') {
            const extraCls = spec.resolveBgPresetClass?.(view) || '';
            const bgId = asText(view.conv.backgroundAssetId);
            room.className = [spec.roomClass, extraCls, bgId && spec.customBgHasClass ? spec.customBgHasClass : ''].filter(Boolean).join(' ');
            if (bgId !== appliedBgId) {
                appliedBgId = bgId;
                customBgImg?.remove(); customBgImg = null;
                if (bgId) {
                    customBgImg = el('img', spec.customBgImgClass, { alt: '' });
                    ctx.mediaCache.bindBackgroundImage(customBgImg, bgId);
                    room.insertBefore(customBgImg, room.firstChild);
                }
            }
            return;
        }
        const bgId = asText(view.conv.backgroundAssetId);
        if (bgId === appliedBgId) return;
        appliedBgId = bgId;
        if (bgId) {
            ctx.mediaCache.bindBackgroundImage(room, bgId, {
                onLoaded: (_t, url) => {
                    if (appliedBgId !== bgId) return;
                    room.style.setProperty(`--yuzi-${p}-chat-bg-image`, `url("${url.replace(/"/g, '\\"')}")`);
                    room.classList.add('has-bg');
                },
            });
        } else {
            room.style.removeProperty(`--yuzi-${p}-chat-bg-image`);
            room.style.backgroundImage = '';
            room.classList.remove('has-bg');
        }
    };

    const submitText = async (rawText, { drafts, quoteMap, quoteMessageId = '', getExtraSendOpts = null, onBeforeSend = null, onFailed = null } = {}) => {
        const norm = normalizeComposerSubmission(rawText);
        if (!norm.ok) return false;
        const quote = quoteMap?.get(cid);
        const effectiveQuoteId = asText(quoteMessageId || quote?.messageId);
        drafts?.delete(cid);
        quoteMap?.delete(cid);
        onBeforeSend?.();
        const extra = typeof getExtraSendOpts === 'function' ? asObject(getExtraSendOpts(norm.content)) : {};
        const res = await ctx.session.sendText(cid, norm.content, { quoteMessageId: effectiveQuoteId, isGroup, ...extra });
        if (!res?.ok) {
            drafts?.set(cid, rawText);
            if (quote) quoteMap?.set(cid, quote);
            onFailed?.(res);
            throw new Error(res?.error?.message || '发送失败');
        }
        await ctx.reloadChat(cid, { retain: true, scrollBottom: true });
        return true;
    };

    const triggerRetry = async () => {
        const res = await ctx.session.retryRequest(cid);
        if (!res?.ok) ctx.showToast(res?.error?.message || '暂时无法请求回复', true);
        else await ctx.reloadChat(cid, { retain: true, scrollBottom: true });
        return res;
    };

    const wireTextarea = (textarea, { drafts, onInputExtra = null, onSubmit, onFocus = null } = {}) => {
        textarea.value = drafts.get(cid) || '';
        textarea.addEventListener('input', () => {
            drafts.set(cid, textarea.value);
            ctx.composerAutoHeight.schedule(textarea);
            onInputExtra?.();
        });
        if (onFocus) textarea.addEventListener('focus', onFocus);
        textarea.addEventListener('keydown', (e) => {
            if (!shouldSubmitComposerKey(e)) return;
            e.preventDefault();
            e.stopPropagation();
            onSubmit();
        });
        return textarea;
    };

    let deferredBarEl = null, deferredTextEl = null, deferredWakeBtn = null, wakingDeferred = false;
    const syncDeferredBar = (insertBeforeNode) => {
        const checkPacing = spec.deferredRequiresPacingFlag !== false ? getGlobalUxSettings().pacingEnabled === true : true;
        const deferred = !isGroup && checkPacing ? view.convPresence?.deferred : null;
        if (!deferred) {
            deferredBarEl?.remove();
            deferredBarEl = deferredTextEl = deferredWakeBtn = null;
            return;
        }
        const statusText = asText(deferred.statusText || view.convPresence?.statusText) || '忙碌中';
        const label = typeof spec.formatDeferredText === 'function'
            ? spec.formatDeferredText(statusText) : `对方当前「${statusText}」，留言已暂存`;
        if (!deferredBarEl) {
            deferredBarEl = el('div', 'yuzi-pf-deferred-bar', { [`data-${p}-deferred-bar`]: spec.deferredAttrVal === 'cid' ? cid : '1' });
            deferredTextEl = el('span', 'yuzi-pf-deferred-text');
            deferredWakeBtn = btn('立即请求回复', 'yuzi-pf-deferred-wake', { [`data-${p}-deferred-wake`]: spec.deferredAttrVal === 'cid' ? cid : '1' });
            deferredWakeBtn.addEventListener('click', async () => {
                if (wakingDeferred || deferredWakeBtn.disabled) return;
                wakingDeferred = true;
                deferredWakeBtn.disabled = true;
                try { await triggerRetry(); } catch (err) { ctx.reportError(err); } finally {
                    wakingDeferred = false;
                    if (deferredWakeBtn?.isConnected) deferredWakeBtn.disabled = view.isRunning;
                }
            });
            deferredBarEl.append(deferredTextEl, deferredWakeBtn);
            room.insertBefore(deferredBarEl, insertBeforeNode || null);
        }
        deferredTextEl.textContent = label;
        deferredWakeBtn.disabled = wakingDeferred || view.isRunning;
    };

    const api = {
        get view() { return view; },
        cid, isGroup, room, stream, bindLongPress, submitText, triggerRetry, wireTextarea,
        getVisibleMessages: () => {
            const paced = ctx.session.getVisibleMessages(cid);
            const kw = asText(spec.getSearchQuery?.()).toLowerCase();
            if (!kw) return paced;
            const matcher = spec.matchSearchMessage || ((m) => stripCallIdSuffix(asText(m.content)));
            return paced.filter((m) => asText(matcher(m)).toLowerCase().includes(kw));
        },
        paintStream: () => {
            clearBubbleCleanups();
            stream.replaceChildren();
            const msgPage = ctx.session.getPage(cid);
            if (msgPage?.hasMore) {
                const olderBtn = btn(spec.loadOlderLabel || '加载更早消息…', 'yuzi-pf-load-older', {
                    [`data-${p}-load-older`]: spec.loadOlderAttrVal === 'cid' ? cid : '1',
                });
                olderBtn.addEventListener('click', async () => {
                    if (olderBtn.disabled) return;
                    olderBtn.disabled = true;
                    olderBtn.classList.add('is-loading');
                    olderBtn.textContent = '加载中…';
                    const prevScrollHeight = Number(stream.scrollHeight) || 0, prevScrollTop = Number(stream.scrollTop) || 0;
                    try {
                        const nextPage = await ctx.session.loadMessages(cid, { prepend: true });
                        if (!ctx.isDisposed() && stream.isConnected && nextPage) {
                            patchStreamPreservingScroll(stream, () => api.paintStream(), {
                                isReadingOlderAnchor: { prevScrollHeight, prevScrollTop },
                            });
                        }
                    } catch (err) {
                        ctx.reportError(err);
                        if (olderBtn.isConnected) {
                            olderBtn.disabled = false;
                            olderBtn.classList.remove('is-loading');
                            olderBtn.textContent = spec.loadOlderLabel || '加载更早消息…';
                        }
                    }
                });
                stream.append(olderBtn);
            }
            spec.renderMessages(api, api.getVisibleMessages());
        },
    };

    sceneCleanups.push(ctx.session.bindInfiniteScrollTop(stream, cid, (_nextPage, info) => {
        if (ctx.isDisposed() || !stream.isConnected) return;
        patchStreamPreservingScroll(stream, () => api.paintStream(), {
            isReadingOlderAnchor: { prevScrollHeight: info.prevScrollHeight, prevScrollTop: info.prevScrollTop },
        });
    }));

    const headerCtrl = spec.createHeader(api);
    const searchCtrl = spec.createSearchBar?.(api) || null;
    const composerCtrl = spec.createComposer(api);

    const frag = document.createDocumentFragment();
    if (spec.layout === 'canvas-wrap') {
        room.append(headerCtrl.el, stream, composerCtrl.el);
        frag.append(room);
    } else if (spec.layout === 'composer-outside') {
        room.append(stream);
        frag.append(headerCtrl.el, room, composerCtrl.el);
    } else {
        room.append(stream, composerCtrl.el);
        frag.append(headerCtrl.el, room);
    }

    const syncAll = (stickers, { preserveScroll = false } = {}) => {
        headerCtrl.sync();
        syncBackground();
        searchCtrl?.sync?.();
        if (preserveScroll) {
            const restore = ctx.getPendingScrollRestore()?.conversationId === cid ? ctx.getPendingScrollRestore() : null;
            if (restore) ctx.setPendingScrollRestore(null);
            const forceBottom = ctx.consumeForceScrollBottom(cid) || restore?.mode === 'bottom';
            patchStreamPreservingScroll(stream, api.paintStream, {
                nearBottomThreshold: 72,
                forceScrollBottom: forceBottom,
                isReadingOlderAnchor: restore?.mode === 'anchor'
                    ? { prevScrollHeight: restore.prevScrollHeight, prevScrollTop: restore.prevScrollTop }
                    : null,
            });
        } else {
            api.paintStream();
        }
        const deferredBefore = spec.layout === 'composer-outside' ? (composerCtrl.getDeferredAnchor?.() || null) : (composerCtrl.getDeferredAnchor?.() || composerCtrl.el);
        syncDeferredBar(deferredBefore);
        composerCtrl.sync(stickers);
    };

    syncAll(initialStickers, { preserveScroll: false });

    const chatView = {
        conversationId: cid,
        scene: null,
        stream,
        get input() { return composerCtrl.getInput?.() || null; },
        attachScene(sceneEl) { this.scene = sceneEl; },
        canPatch(nextStateData) {
            const nextConv = asArray(nextStateData?.conversations).find((c) => c.conversationId === cid);
            if (!nextConv || nextConv.kind !== initialConv.kind) return false;
            return spec.canPatch ? spec.canPatch(nextConv, nextStateData, api) : true;
        },
        async patch(nextStateData, patchToken) {
            if (viewDisposed || ctx.isDisposed() || !this.scene?.isConnected) return false;
            const nextConv = await resolveConv(nextStateData);
            if (!ctx.isActive(patchToken)) return true;
            if (!nextConv || nextConv.kind !== initialConv.kind) return false;
            view = computeView(nextConv, nextStateData);
            const nextStickers = await loadStickersIfNeeded();
            if (!ctx.isActive(patchToken)) return true;
            if (viewDisposed || !this.scene?.isConnected) return false;
            syncAll(nextStickers, { preserveScroll: true });
            const inp = this.input;
            if (inp) ctx.composerAutoHeight.schedule(inp);
            return true;
        },
        dispose() {
            if (viewDisposed) return;
            viewDisposed = true;
            clearBubbleCleanups();
            while (sceneCleanups.length) { try { sceneCleanups.pop()?.(); } catch {} }
            composerCtrl.dispose?.();
        },
    };

    return { fragment: frag, chatView };
}
