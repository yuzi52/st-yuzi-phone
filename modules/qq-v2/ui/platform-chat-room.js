/**
 * Unified Zero-Teardown In-Place-Patching Chat Room & Message Bubble Engine
 * for 微信 / LINE / WhatsApp / KakaoTalk.
 */
import { normalizeMessagingPlatform } from '../platforms.js';
import { bindBubbleLongPress, stripCallIdSuffix } from './platform-chat-core.js';
import { normalizeComposerSubmission, shouldSubmitComposerKey } from './composer.js';
import { getConversationPresence, getGlobalUxSettings } from '../storage/ux-state-store.js';
import { getMessageReactions, toggleMessageReaction } from './client-store.js';
import { getLatestNonSelfMessageSequence, getSelfMessageReceiptState, isPacingTyping } from './pacing-engine.js';
import { openCallTranscriptModal, parseCallBubbleMessage } from './call-overlay.js';
import { buildImageGenButton } from './media-kit.js';
import { formatPlatformMoney } from './currency-utils.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import {
    asArray, asObject, asText, btn, el, estimateVoiceDurationSeconds, frag, iconBtn,
    parseStoryTime, patchStreamPreservingScroll, shouldShowStoryTimeDivider, storyDayStart, textEl,
} from './platform-shell-kit.js';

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

function buildMediaBubble(ctx, conv, msg, {
    cardClass, fallbackClass = '', fallbackText = '', imggenAttr = '', cardAttrs = {},
    isVideo = false, customEmptyBox = null, hasImageOnCard = false,
} = {}) {
    const directPath = asText(msg.generatedImagePath);
    const assetId = asText(msg.assetId);
    let resolvedUrl = directPath || (assetId ? ctx.mediaCache.peekMedia(assetId) : '');
    const hasImg = Boolean(directPath || assetId);
    const wrap = el('div', `yuzi-ux-media-wrap${hasImg ? ' has-image' : ''}`);

    const openViewer = async () => {
        const url = isVideo ? '' : (resolvedUrl || (assetId ? await ctx.mediaCache.loadMedia(assetId) : ''));
        ctx.openMediaViewer({
            type: isVideo ? 'video' : 'image', message: msg, url,
            imageGenController: isVideo ? null : ctx.imageGenController,
            conversationId: conv.conversationId,
            onRegenerated: () => ctx.reloadChat(conv.conversationId, { retain: true }),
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
                assetId: directPath ? '' : assetId, directUrl: directPath,
                alt: asText(msg.content) || (isVideo ? '视频' : '图片'),
                onLoaded: (_img, url) => {
                    resolvedUrl = url;
                    wrap.classList.add('has-image');
                },
            });
        }
    }
    card.addEventListener('click', (e) => {
        e.stopPropagation();
        void openViewer();
    });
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

export function syncCountBadge(parentEl, count, { className = '', capAt99 = true } = {}) {
    if (!parentEl || !className) return null;
    let badge = parentEl.querySelector(`.${className}`);
    if (count > 0) {
        if (!badge) {
            badge = el('span', className);
            parentEl.append(badge);
        }
        badge.textContent = capAt99 && count > 99 ? '99+' : String(count);
        return badge;
    }
    badge?.remove();
    return null;
}

export function resolveMessageSender(view, msg, fallbackName = '群成员') {
    if (msg?.senderType === 'self') return null;
    if (!view.isGroup) return view.conv;
    return view.memberMap.get(msg?.senderId) || {
        formalName: asText(msg?.senderName) || fallbackName,
        avatarAssetId: msg?.senderAvatarAssetId,
    };
}

export function appendSpecialMessageRow(api, msg, { className, otherFallback = '对方', recalledSpace = false, stripSystem = true, recalledAttrs = null, onRecalled = null } = {}) {
    if (msg.senderType === 'system' || msg.type === 'system') {
        api.stream.append(textEl('div', className, stripSystem ? stripCallIdSuffix(asText(msg.content)) : asText(msg.content)));
        return true;
    }
    if (msg.type === 'recalled') {
        const isSelf = msg.senderType === 'self' || msg.senderId === SELF_ID;
        const who = isSelf ? '你' : (asText(msg.senderName) || otherFallback);
        const label = isSelf ? '你撤回了一条消息' : `${who}${recalledSpace ? ' ' : ''}撤回了一条消息`;
        const node = textEl('div', className, label, recalledAttrs ? recalledAttrs(msg) : {});
        onRecalled?.(node, msg);
        api.stream.append(node);
        return true;
    }
    return false;
}

export function resolveTransferView(msg, view, { defaultCurrency = '人民币', defaultNote = '转账', statusLabels = {} } = {}) {
    const tr = asObject(msg?.transfer);
    const status = asText(tr.status) || 'pending';
    const settled = status !== 'pending';
    const isSelf = msg?.senderType === 'self' || msg?.senderId === SELF_ID;
    const recId = asText(tr.recipientId);
    const recipientName = view.isGroup && recId
        ? (recId === SELF_ID ? view.selfName : (view.resolvePersonName(recId) || recId))
        : '';
    const statusLabel = status === 'accepted' ? (statusLabels.accepted || '已收款')
        : (status === 'returned' || status === 'rejected') ? (statusLabels.returned || '已退还')
            : (isSelf ? (statusLabels.pendingOut || statusLabels.pending || '待收款') : (statusLabels.pendingIn || statusLabels.pending || '待收款'));
    return {
        transfer: tr, status, settled, recipientId: recId, recipientName, statusLabel,
        amountText: formatPlatformMoney(tr.amount, tr.currency || defaultCurrency, defaultCurrency),
        noteText: asText(tr.note) || defaultNote,
        canReceiveInline: !isSelf && status === 'pending' && (!view.isGroup || !recId || recId === SELF_ID),
    };
}

export function getVoiceBubbleState(ctx, api, msg, { maxSeconds = 60, minFallbackSeconds = 2, onBeforePlay = null } = {}) {
    const displayText = parseQQVoiceText(asText(msg?.content)).displayText;
    const rawSecs = estimateVoiceDurationSeconds(msg, displayText, { max: maxSeconds });
    const seconds = Number(msg?.voice?.durationMs) > 0 ? rawSecs : Math.max(minFallbackSeconds, rawSecs);
    const isExpanded = ctx.isTranscriptExpanded(msg.messageId);
    const transcriptBtn = btn(isExpanded ? '收起' : '文', 'yuzi-ux-transcript-btn', { title: '查看语音原文' });
    transcriptBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        ctx.toggleVoiceTranscript(msg.messageId);
    });
    return {
        displayText, seconds, clockLabel: `0:${String(seconds).padStart(2, '0')}`, isExpanded,
        isPlaying: ctx.voiceController.isPlaying(msg.messageId), isLoading: ctx.voiceController.isLoading(msg.messageId),
        triggerPlay: () => ctx.playVoiceMessage(api.cid, msg, { onBeforePlay }),
        transcriptBtn,
        renderTranscript: (className) => (isExpanded && displayText ? textEl('div', className, displayText) : null),
    };
}

export function buildInlineQuoteNode(ctx, quote, {
    wrapClass = '', copyWrapClass = '', authorClass, textClass,
    authorText = '', parseVoiceTags = false, leadingNode = null, itemTag = 'div',
} = {}) {
    if (!quote) return null;
    const stripped = stripCallIdSuffix(asText(quote.content));
    const text = parseVoiceTags ? parseQQVoiceText(stripped).displayText : stripped;
    const wrap = el('div', wrapClass || `yuzi-${ctx.prefix}-inline-quote`);
    if (leadingNode) wrap.append(leadingNode);
    const target = copyWrapClass ? el('div', copyWrapClass) : wrap;
    target.append(textEl(itemTag, authorClass, authorText), textEl(itemTag, textClass, text));
    if (copyWrapClass) wrap.append(target);
    return wrap;
}

export function buildMessageReactionsNode(ctx, messageId, { wrapClass = '', chipClass = '', interactive = false, formatChip = (em) => `${em} 1`, singlePillClass = '' } = {}) {
    const reacts = getMessageReactions(ctx.getScopeId(), messageId);
    if (!reacts.length) return null;
    if (singlePillClass) return textEl('span', singlePillClass, reacts.join(' '));
    const wrap = el('div', wrapClass || `yuzi-${ctx.prefix}-reactions`);
    reacts.forEach((em) => {
        if (interactive) {
            const chip = btn(formatChip(em), chipClass);
            chip.addEventListener('click', () => {
                toggleMessageReaction(ctx.getScopeId(), messageId, em);
                void ctx.render();
            });
            wrap.append(chip);
        } else {
            wrap.append(textEl('span', chipClass, formatChip(em)));
        }
    });
    return wrap;
}

export function renderCommonMessageBody(ctx, api, msg, {
    skipSticker = false, stickerWrapClass = '', stickerImgClass = '', stickerAttr = '', stickerKey = '',
    stickerFallbackEmptyAttr = '', mediaCardClass = null, mediaFallbackClass = '', mediaFallbackText = null,
    mediaCardAttrs = null, mediaCustomEmptyBox = null, mediaHasImageOnCard = false,
    skipLocation = false, locationInfoClass = '', locationSubText = '位置共享', locationMapFirst = false, locationAttrs = {},
} = {}) {
    const p = ctx.prefix;
    const raw = asText(msg.content);
    if (!skipSticker && msg.type === 'sticker') {
        const key = stickerKey !== '' ? stickerKey : asText(msg.stickerId);
        if (stickerFallbackEmptyAttr && !key) {
            const fb = textEl('div', `yuzi-${p}-bubble`, raw || '[表情]', { [stickerFallbackEmptyAttr]: '1' });
            return { node: fb, menuTarget: fb };
        }
        const s = buildStickerBubbleNode(ctx, msg, {
            wrapClass: stickerWrapClass || `yuzi-${p}-sticker-wrap`, imgClass: stickerImgClass || `yuzi-${p}-sticker-img`,
            fallbackClass: `yuzi-${p}-bubble`, attrName: stickerAttr, stickerKey: key,
        });
        return { node: s, menuTarget: s };
    }
    if (msg.type === 'image' || msg.type === 'video') {
        const isVid = msg.type === 'video';
        const { wrap, card } = buildMediaBubble(ctx, api.view.conv, msg, {
            cardClass: mediaCardClass !== null ? mediaCardClass : `yuzi-${p}-media-card`,
            fallbackClass: mediaFallbackClass,
            fallbackText: typeof mediaFallbackText === 'function' ? mediaFallbackText(isVid, raw) : (mediaFallbackText || ''),
            cardAttrs: typeof mediaCardAttrs === 'function' ? mediaCardAttrs(isVid) : (mediaCardAttrs || {}),
            customEmptyBox: mediaCustomEmptyBox ? () => mediaCustomEmptyBox(isVid) : null,
            hasImageOnCard: mediaHasImageOnCard,
            imggenAttr: isVid ? '' : `data-${p}-imggen`, isVideo: isVid,
        });
        return { node: wrap, menuTarget: card };
    }
    const isPlainTextMsg = !['voice', 'transfer', 'image', 'video', 'sticker'].includes(msg.type);
    if (!skipLocation && isPlainTextMsg && raw.startsWith('[位置] ')) {
        const loc = el('div', `yuzi-${p}-location-card`, locationAttrs);
        const map = el('div', `yuzi-${p}-location-map`);
        if (ctx.icons?.location) map.append(ctx.icons.location());
        const info = el('div', locationInfoClass || `yuzi-${p}-location-info`);
        info.append(textEl('div', `yuzi-${p}-location-name`, raw.slice(5)), textEl('div', `yuzi-${p}-location-sub`, locationSubText));
        loc.append(...(locationMapFirst ? [map, info] : [info, map]));
        return { node: loc, menuTarget: loc };
    }
    const callInfo = isPlainTextMsg ? parseCallBubbleMessage(raw) : null;
    if (callInfo) {
        const cb = btn(
            `${callInfo.mode === 'video' ? '📹' : '📞'} ${callInfo.label} · ${callInfo.detail}`,
            `yuzi-ux-call-bubble${callInfo.isMissed ? ' is-missed' : ''}`,
            { [`data-${p}-call-bubble`]: callInfo.callId || '1' },
        );
        cb.addEventListener('click', (e) => {
            e.stopPropagation();
            openCallTranscriptModal({
                hostEl: ctx.getRoot(), scopeId: ctx.getScopeId(), callId: callInfo.callId,
                fallbackLabel: `${callInfo.label} · ${callInfo.detail}`,
            });
        });
        return { node: cb, menuTarget: cb };
    }
    return null;
}

function stickerListSignature(stickers) {
    return asArray(stickers).map((s) => `${asText(s?.stickerId)}:${asText(s?.description)}`).join('|');
}

function createQuotePreviewController(ctx, api, {
    mountParent, getInsertBefore = () => null, barClass, pillClass = '', copyClass = '',
    titleClass = '', textClass = '', closeBtnClass = '', closeLabel = '取消引用',
    rerenderOnClear = true, formatTitle = null, formatText = null,
} = {}) {
    let barEl = null;
    let renderedKey = '';
    const clear = () => {
        barEl?.remove();
        barEl = null;
        renderedKey = '';
    };
    const sync = () => {
        const q = ctx.quoteDrafts.get(api.cid) || null;
        if (!q) {
            clear();
            return null;
        }
        const title = formatTitle ? formatTitle(q) : '';
        const text = formatText ? formatText(q) : asText(q.content);
        const key = `${asText(q.messageId)}|${title}|${text}`;
        if (barEl && renderedKey === key) return barEl;
        barEl?.remove();
        barEl = el('div', barClass);
        if (copyClass) {
            const copy = el('div', copyClass);
            copy.append(textEl('div', titleClass, title), textEl('div', textClass, text));
            barEl.append(copy);
        } else {
            barEl.append(pillClass ? textEl('div', pillClass, text) : textEl('span', '', text));
        }
        barEl.append(iconBtn(ctx.icons?.close, closeBtnClass || `yuzi-${ctx.prefix}-icon-btn`, closeLabel, () => {
            ctx.quoteDrafts.delete(api.cid);
            if (rerenderOnClear) void ctx.render();
            else clear();
        }));
        const parent = typeof mountParent === 'function' ? mountParent() : mountParent;
        const refNode = typeof getInsertBefore === 'function' ? getInsertBefore() : getInsertBefore;
        if (parent) {
            if (refNode && refNode.parentNode === parent) parent.insertBefore(barEl, refNode);
            else parent.append(barEl);
        }
        renderedKey = key;
        return barEl;
    };
    return { sync, clear, getElement: () => barEl };
}

function createComposerDrawerController({ ctx = null, getKind = null, getVersion = () => 0, stickerKind = 'sticker', mountEl, renderDrawer, onSync = null } = {}) {
    let drawerEl = null;
    let lastSig = '';
    let lastStickers = null;
    const readKind = getKind || (() => ctx?.getDrawer?.() || '');
    const sync = (stickersList = lastStickers) => {
        lastStickers = stickersList;
        const kind = asText(readKind());
        if (!kind) {
            drawerEl?.remove();
            drawerEl = null;
            lastSig = '';
            onSync?.('', null);
            return null;
        }
        const ver = getVersion(kind);
        const sig = kind === stickerKind ? `${kind}:${ver}:${stickerListSignature(stickersList)}` : `${kind}:${ver}`;
        if (sig === lastSig && drawerEl) {
            onSync?.(kind, drawerEl);
            return drawerEl;
        }
        drawerEl?.remove();
        drawerEl = renderDrawer(kind, stickersList) || null;
        lastSig = sig;
        const host = typeof mountEl === 'function' ? mountEl() : mountEl;
        if (drawerEl && host) host.append(drawerEl);
        onSync?.(kind, drawerEl);
        return drawerEl;
    };
    return { sync, getElement: () => drawerEl };
}

function createBatchSendButton(ctx, api, {
    label = '请求回复', icon = null, attrs = null, getQuoteMessageId = null, getSendOptions = null,
    getInput = null, getDraftText = null, quoteCtrl = null, onDraftSaved = null, onBeforeSubmit = null,
    onAfterDone = null, failToast = '请求回复失败',
} = {}) {
    let busy = false;
    const readQuoteId = getQuoteMessageId || (() => asText(ctx.quoteDrafts.get(api.cid)?.messageId));
    const readDraft = getDraftText || (() => getInput?.()?.value ?? '');
    const b = btn(icon ? '' : label, 'yuzi-pf-batch-send-btn', attrs || { [`data-${ctx.prefix}-batch-send`]: '1' });
    if (icon) b.append(typeof icon === 'function' ? icon() : icon, document.createTextNode(label));
    b.addEventListener('click', async () => {
        if (busy || b.disabled || !api.view.canSend) return;
        const pendingText = String(readDraft() ?? '');
        const quoteId = readQuoteId();
        const submitter = ctx.session.createBatchSubmitter(api.cid, {
            getQuoteMessageId: () => quoteId,
            getSendOptions: getSendOptions || (() => ({ isGroup: api.isGroup })),
            onDraftSaved: () => {
                // 保存期间可能已开始写下一条消息，不能清掉新草稿。
                if (readDraft() !== pendingText || readQuoteId() !== quoteId) return;
                ctx.drafts.delete(api.cid);
                ctx.quoteDrafts.delete(api.cid);
                const inp = getInput?.();
                if (inp) {
                    inp.value = '';
                    inp.style.height = '';
                    ctx.composerAutoHeight.schedule(inp);
                }
                quoteCtrl?.clear?.();
                onDraftSaved?.();
            },
        });
        busy = true;
        b.disabled = true;
        onBeforeSubmit?.(pendingText);
        try {
            const res = await submitter(pendingText);
            if (res?.status === 'draft-failed') ctx.showToast('消息保存失败，请重试', true);
            else if (!res?.ok && !['stale', 'busy'].includes(res?.status)) ctx.showToast(res?.error?.message || failToast, true);
            else if (res?.ok) await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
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

function createStopGenButton(ctx, api, { label = '停止', icon = null, className = 'yuzi-pf-batch-send-btn', attrs = {} } = {}) {
    const b = btn(icon ? '' : label, className, { 'aria-label': '停止生成', ...attrs });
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

async function execTransferAction(ctx, cid, mid, action, { okToast, failToast, onSuccess = null } = {}) {
    const res = await ctx.session.handleTransfer(cid, mid, action);
    if (!res?.ok) throw new Error(res?.error?.message || failToast);
    onSuccess?.();
    ctx.showToast(okToast);
    await ctx.reloadChat(cid, { retain: true });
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
            try {
                await execTransferAction(ctx, conv.conversationId, msg.messageId, action, { okToast, failToast });
            } catch (err) {
                b.disabled = false;
                ctx.showToast(err?.message || failToast, true);
            }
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
    sheetClass = '', headerClass, bodyClass = '', closeIcon, closeBtnClass,
    title = '', defaultCurrency = '人民币', defaultNote = '转账',
    renderStatusVisual, statusLabels = {},
    acceptBtnClass = '', acceptLabel = '收款', acceptAttr = '', acceptToast = '已收款',
    returnBtnClass, returnLabel = '退还', returnAttr = '', returnToast = '已退还转账',
    moneyClass = '', moneyStyle = '', noteStyle = '',
} = {}) {
    ctx.closeOverlays();
    if (!ctx.getRoot()) return;
    const p = ctx.prefix;
    const transfer = asObject(message.transfer);
    const status = asText(transfer.status) || 'pending';
    const isGroup = conv?.kind === 'group';
    const recId = asText(transfer.recipientId);
    const isIncoming = message.senderType !== 'self' && message.senderId !== SELF_ID;
    const isForSelf = !isGroup || !recId || recId === SELF_ID;
    const canHandle = isIncoming && isForSelf && status === 'pending' && typeof ctx.facade.intent.handleIncomingTransfer === 'function';

    const sheet = el('div', sheetClass || `yuzi-${p}-transfer-sheet`);
    let dismissTimer = null;
    let closeSheet = () => {};
    const dismiss = () => {
        if (sheet.classList.contains('is-closing')) return;
        sheet.classList.add('is-closing');
        dismissTimer = setTimeout(() => {
            dismissTimer = null;
            closeSheet();
        }, 205);
    };

    const header = el('header', headerClass);
    const closeBtn = iconBtn(closeIcon || ctx.icons?.close, closeBtnClass, '关闭', dismiss);
    if (title) {
        header.append(closeBtn, textEl('h1', `yuzi-${p}-sub-title`, title), el('div'));
    } else {
        const left = el('div', `yuzi-${p}-header-left`);
        left.append(closeBtn);
        header.append(left, el('div'), el('div', `yuzi-${p}-header-right`));
    }

    const body = el('div', bodyClass || `yuzi-${p}-transfer-sheet-body`);
    const statusText = status === 'accepted' ? (statusLabels.accepted || '已收款')
        : (status === 'returned' || status === 'rejected') ? (statusLabels.returned || '已退还')
            : (isIncoming && isForSelf) ? (statusLabels.pendingIn || '待你收款') : (statusLabels.pendingOut || '待对方收款');
    if (typeof renderStatusVisual === 'function') body.append(...asArray(renderStatusVisual(status, statusText)));
    const moneyEl = textEl('div', moneyClass, formatPlatformMoney(transfer.amount, transfer.currency || defaultCurrency, defaultCurrency));
    if (moneyStyle) moneyEl.style.cssText = moneyStyle;
    const noteEl = textEl('div', '', asText(transfer.note) || defaultNote);
    if (noteStyle) noteEl.style.cssText = noteStyle;
    body.append(moneyEl, noteEl);

    if (canHandle) {
        const bindAct = (label, cls, attr, action, okToast, failToast) => {
            const b = btn(label, cls, attr ? { [attr]: '1' } : {});
            b.addEventListener('click', async () => {
                b.disabled = true;
                try {
                    await execTransferAction(ctx, conv.conversationId, message.messageId, action, { okToast, failToast, onSuccess: closeSheet });
                } catch (err) {
                    ctx.reportError(err);
                    b.disabled = false;
                }
            });
            return b;
        };
        const acc = bindAct(acceptLabel, acceptBtnClass || `yuzi-${p}-primary-btn`, acceptAttr, 'accept', acceptToast, '收款失败');
        const ret = bindAct(returnLabel, returnBtnClass, returnAttr, 'return', returnToast, '退还失败');
        if (title) ret.style.marginTop = '14px';
        body.append(acc, ret);
    }
    sheet.append(header, body);
    closeSheet = ctx.mountTrackedOverlay(sheet, {
        closeOnEscape: true,
        onClose: () => {
            if (dismissTimer !== null) {
                clearTimeout(dismissTimer);
                dismissTimer = null;
            }
        },
    });
}

export function buildInlineStickerDrawer(ctx, conv, stickers, {
    drawerClass = '', drawerAttrs = {}, gridClass = 'yuzi-pf-sticker-grid', gridAttrs = {},
    cellClass = 'yuzi-pf-sticker-cell', sendAttr, manageBtnClass = '', manageBtnStyle = '', manageBtnAttr = '',
    addTileAttr = '', addTileIcon = null, grabberClass = '', addTileFirst = false,
    onCloseDrawer = null, onOpenManage = null, onSent = null,
} = {}) {
    const p = ctx.prefix;
    const drawer = el('div', drawerClass || `yuzi-${p}-drawer`, drawerAttrs);
    if (grabberClass) drawer.append(el('div', grabberClass));
    const closeDrawer = onCloseDrawer || (() => ctx.setDrawer(''));
    const handleManage = onOpenManage || (() => {
        closeDrawer();
        ctx.openStickerSheet(conv);
    });
    const handleSent = onSent || (async () => {
        closeDrawer();
        await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
    });

    const headBar = el('div');
    headBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;padding:0 2px;';
    const headTitle = textEl('span', '', '表情包');
    headTitle.style.cssText = `font-size:13px;font-weight:600;color:var(--yuzi-${p}-text-secondary);`;
    const manageBtn = btn('上传 / 管理', manageBtnClass, manageBtnAttr ? { [manageBtnAttr]: '1' } : {});
    if (manageBtnStyle) manageBtn.style.cssText = manageBtnStyle;
    manageBtn.addEventListener('click', handleManage);
    headBar.append(headTitle, manageBtn);

    const grid = el('div', gridClass, gridAttrs);
    const addTile = btn('', 'yuzi-pf-sticker-cell yuzi-pf-sticker-add', addTileAttr ? { [addTileAttr]: '1' } : {});
    const icon = addTileIcon || ctx.icons?.plus;
    addTile.append(typeof icon === 'function' ? icon() : icon, textEl('span', '', '上传 / 管理'));
    addTile.addEventListener('click', handleManage);

    if (addTileFirst) grid.append(addTile);
    const list = asArray(stickers);
    if (!list.length) {
        grid.append(textEl('div', 'yuzi-pf-sticker-empty', '暂无自定义表情，点击「上传 / 管理」添加'));
    } else {
        list.forEach((st) => {
            const label = asText(st.description) || '表情';
            const cell = btn('', cellClass, {
                title: label,
                'aria-label': label,
                ...(sendAttr ? { [sendAttr]: st.stickerId } : {}),
            });
            cell.append(textEl('span', 'yuzi-pf-sticker-label', label));
            ctx.mediaCache.bindStickerImage(cell, { stickerId: st.stickerId, imgClass: 'yuzi-pf-sticker-img', alt: label });
            cell.addEventListener('click', async () => {
                const res = await ctx.session.sendSticker(conv.conversationId, st.stickerId, {
                    description: asText(st.description),
                    content: asText(st.description) || '[表情]',
                    isGroup: conv.kind === 'group',
                });
                if (!res?.ok) {
                    ctx.showToast(res?.error?.message || '发送表情失败', true);
                    return;
                }
                await handleSent(res);
            });
            grid.append(cell);
        });
    }
    if (!addTileFirst) grid.append(addTile);
    drawer.append(headBar, grid);
    return drawer;
}

function createInChatSearchBar(api, {
    isOpen,
    getQuery,
    onQueryChange,
    onClose,
    barClass,
    barAttrs = {},
    boxClass = '',
    searchIcon = null,
    inputClass = '',
    inputAttr = '',
    placeholder = '搜索本聊天室消息',
    closeLabel = '关闭',
    closeClass = '',
    closeStyle = '',
} = {}) {
    let barEl = null;
    let inpEl = null;
    const sync = ({ focus = false } = {}) => {
        if (isOpen?.()) {
            const query = String(getQuery?.() ?? '');
            if (!barEl) {
                barEl = el('div', barClass, barAttrs);
                inpEl = el('input', inputClass, {
                    type: 'search',
                    placeholder,
                    value: query,
                    ...(inputAttr ? { [inputAttr]: '1' } : {}),
                });
                inpEl.addEventListener('input', () => {
                    onQueryChange?.(inpEl.value);
                    api.syncSearch();
                });
                const closeBtn = btn(closeLabel, closeClass);
                if (closeStyle) closeBtn.style.cssText = closeStyle;
                closeBtn.addEventListener('click', () => {
                    onClose?.();
                    api.syncSearch();
                });
                if (boxClass) {
                    const box = el('div', boxClass);
                    if (searchIcon) box.append(typeof searchIcon === 'function' ? searchIcon() : searchIcon);
                    box.append(inpEl);
                    barEl.append(box, closeBtn);
                } else {
                    if (searchIcon) barEl.append(typeof searchIcon === 'function' ? searchIcon() : searchIcon);
                    barEl.append(inpEl, closeBtn);
                }
                api.room.insertBefore(barEl, api.stream);
            } else if (inpEl && inpEl.value !== query) {
                inpEl.value = query;
            }
            if (focus && inpEl?.isConnected) {
                inpEl.focus?.({ preventScroll: true });
            }
        } else if (barEl) {
            barEl.remove();
            barEl = null;
            inpEl = null;
        }
    };
    return { sync };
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
        const selfEntity = { formalName: selfName, ...asObject(sd?.selfProfile), avatarUrl: sd?.context?.user?.avatar };
        const resolvePersonName = (pid) => (!pid ? '' : pid === SELF_ID ? selfName
            : asText(memberMap.get(pid)?.formalName) || (conv.personId === pid ? asText(conv.remark || conv.formalName || conv.title) : ''));
        return {
            cid, conv, stateData: sd, isGroup, isRunning: running, isTyping: typing,
            convPresence, canSend, batchMode: ctx.session.isBatchSendMode(),
            memberMap, selfName, selfEntity, resolvePersonName, allVisibleMessages: [],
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

    const openedWithSearch = Boolean(spec.inChatSearch && ctx.consumeInChatSearch(cid));
    let searchOpen = openedWithSearch;
    let searchQuery = '';
    let searchCtrl = null;
    let appliedSearchQuery = '';
    let latestNpcSeq = Number.NEGATIVE_INFINITY;
    let currentVisibleMsgs = [];
    const readSearchQuery = () => (spec.inChatSearch && searchOpen ? searchQuery : '');
    const filterMessagesBySearch = (allMsgs, kw) => {
        if (!kw) return allMsgs;
        const matcher = spec.matchSearchMessage || ((m) => stripCallIdSuffix(asText(m.content)));
        return allMsgs.filter((m) => asText(matcher(m)).toLowerCase().includes(kw));
    };
    const createSendDispatcher = ({
        getInput, drafts = ctx.drafts, quoteMap = ctx.quoteDrafts, quoteCtrl = null, canSend = () => view.canSend,
        getExtraSendOpts = null, onClear = null, onRestore = null,
    } = {}) => () => {
        const input = getInput?.();
        if (!input || !canSend()) return;
        const raw = input.value;
        const quoted = quoteMap?.get(cid) || null;
        const norm = normalizeComposerSubmission(raw);
        if (!norm.ok) {
            onClear?.({ raw, quoted, empty: true });
            return;
        }
        const resolveQuoteCtrl = () => (typeof quoteCtrl === 'function' ? quoteCtrl() : quoteCtrl);
        drafts?.delete(cid);
        quoteMap?.delete(cid);
        input.value = '';
        input.style.height = '';
        ctx.composerAutoHeight.schedule(input);
        resolveQuoteCtrl()?.clear?.();
        onClear?.({ raw, quoted, empty: false });
        const extra = typeof getExtraSendOpts === 'function' ? asObject(getExtraSendOpts(norm.content)) : {};
        void ctx.session.sendText(cid, norm.content, { quoteMessageId: asText(quoted?.messageId), isGroup, ...extra }).then(async (res) => {
            if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
            await ctx.reloadChat(cid, { retain: true, scrollBottom: true });
        }).catch((err) => {
            drafts?.set(cid, raw);
            if (quoted) quoteMap?.set(cid, quoted);
            input.value = raw;
            ctx.composerAutoHeight.schedule(input);
            if (quoted) resolveQuoteCtrl()?.sync?.();
            onRestore?.({ raw, quoted, err });
            ctx.reportError(err);
        });
    };

    const api = {
        get view() { return view; },
        cid, isGroup, room, stream, bindLongPress, createSendDispatcher, triggerRetry, wireTextarea,
        getSearchQuery: () => asText(readSearchQuery()),
        toggleSearch: () => {
            searchOpen = !searchOpen;
            if (!searchOpen) searchQuery = '';
            api.syncSearch({ focus: searchOpen });
        },
        getSelfReceipt: (msg) => getSelfMessageReceiptState(ctx.platformId, msg, view.convPresence, latestNpcSeq),
        openMessageMenu: (msg, menuOpts = {}) => ctx.openMessageMenu({
            conversation: view.conv, message: msg, visibleMessages: currentVisibleMsgs,
            selfName: view.selfName, resolvePersonName: view.resolvePersonName, ...menuOpts,
        }),
        bindMessageMenu: (target, msg, menuOpts = {}) => bindLongPress(target, () => api.openMessageMenu(msg, { anchorEl: target, ...menuOpts })),
        createQuoteBar: (opts) => createQuotePreviewController(ctx, api, opts),
        createDrawer: (opts) => {
            const ctrl = createComposerDrawerController({ ctx, ...opts });
            sceneCleanups.push(ctx.bindDrawerSync(() => ctrl.sync()));
            return ctrl;
        },
        createBatchButton: (opts) => createBatchSendButton(ctx, api, opts),
        createStopButton: (opts) => createStopGenButton(ctx, api, opts),
        getVisibleMessages: () => filterMessagesBySearch(ctx.session.getVisibleMessages(cid), asText(readSearchQuery()).toLowerCase()),
        paintStream: () => {
            appliedSearchQuery = asText(readSearchQuery()).toLowerCase();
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
                    const prevScrollHeight = Number(stream.scrollHeight) || 0;
                    const prevScrollTop = Number(stream.scrollTop) || 0;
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
            const allVisibleMsgs = ctx.session.getVisibleMessages(cid);
            const visibleMsgs = filterMessagesBySearch(allVisibleMsgs, appliedSearchQuery);
            view.allVisibleMessages = allVisibleMsgs;
            currentVisibleMsgs = visibleMsgs;
            latestNpcSeq = isGroup ? Number.NEGATIVE_INFINITY : getLatestNonSelfMessageSequence(allVisibleMsgs);
            if (appliedSearchQuery && !visibleMsgs.length && spec.inChatSearch) {
                stream.append(textEl('div', `yuzi-${p}-date-pill`, '未找到匹配消息', { [`data-${p}-search-empty`]: '1' }));
                return;
            }
            spec.renderMessages(api, visibleMsgs);
        },
        rerenderStream: ({ preserveScroll = true, forceScrollBottom = false } = {}) => {
            if (viewDisposed || ctx.isDisposed() || !stream.isConnected) return false;
            if (preserveScroll) {
                patchStreamPreservingScroll(stream, api.paintStream, {
                    nearBottomThreshold: 72,
                    forceScrollBottom,
                });
            } else {
                api.paintStream();
            }
            return true;
        },
        syncSearch: ({ focus = false, forceRerender = false, preserveScroll = true } = {}) => {
            if (viewDisposed || ctx.isDisposed()) return false;
            searchCtrl?.sync?.({ focus });
            const nextQuery = asText(readSearchQuery()).toLowerCase();
            if (forceRerender || nextQuery !== appliedSearchQuery) {
                return api.rerenderStream({ preserveScroll });
            }
            return true;
        },
    };

    sceneCleanups.push(ctx.session.bindInfiniteScrollTop(stream, cid, (_nextPage, info) => {
        if (ctx.isDisposed() || !stream.isConnected) return;
        patchStreamPreservingScroll(stream, () => api.paintStream(), {
            isReadingOlderAnchor: { prevScrollHeight: info.prevScrollHeight, prevScrollTop: info.prevScrollTop },
        });
    }));

    const headerCtrl = spec.createHeader(api);
    searchCtrl = spec.inChatSearch
        ? createInChatSearchBar(api, {
            inputAttr: `data-${p}-inchat-search-input`,
            ...spec.inChatSearch,
            isOpen: () => searchOpen,
            getQuery: () => searchQuery,
            onQueryChange: (val) => { searchQuery = val; },
            onClose: () => {
                searchOpen = false;
                searchQuery = '';
            },
        })
        : null;
    const composerCtrl = spec.createComposer(api);

    const fragment = spec.layout === 'canvas-wrap'
        ? (room.append(headerCtrl.el, stream, composerCtrl.el), frag(room))
        : spec.layout === 'composer-outside'
            ? (room.append(stream), frag(headerCtrl.el, room, composerCtrl.el))
            : (room.append(stream, composerCtrl.el), frag(headerCtrl.el, room));

    const syncAll = (stickers, { preserveScroll = false } = {}) => {
        headerCtrl.sync();
        syncBackground();
        searchCtrl?.sync?.();
        if (preserveScroll) {
            patchStreamPreservingScroll(stream, api.paintStream, {
                nearBottomThreshold: 72,
                forceScrollBottom: ctx.consumeForceScrollBottom(cid),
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
        attachScene(sceneEl) {
            this.scene = sceneEl;
            if (openedWithSearch) {
                const focusSearch = () => {
                    if (viewDisposed || ctx.isDisposed() || !sceneEl?.isConnected || ctx.hasActiveOverlay()) return;
                    searchCtrl?.sync?.({ focus: true });
                };
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusSearch);
                else queueMicrotask(focusSearch);
            }
        },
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

    return { fragment, chatView };
}
