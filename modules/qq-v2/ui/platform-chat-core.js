/**
 * Unified Shared Messaging Core for 微信 / LINE / WhatsApp / KakaoTalk.
 * Reuses mainline QQ v2 & Settings primitives exclusively.
 */
import { QQ_PLATFORM_ID, normalizeMessagingPlatform, resolveMessagingPlatformLabel } from '../platforms.js';
import { createMessageWindow } from './message-window.js';
import { createComposerBatchSubmitter, normalizeComposerSubmission } from './composer.js';
import { createRenderLeaseCoordinator } from './render-lease-coordinator.js';
import {
    filterMessagesForPacing, isMessageHiddenByPacing, isPacingTyping,
    prepareOutgoingSend, revealConversationPacingNow, subscribePacingUpdates,
} from './pacing-engine.js';
import { getConvPrefs, hydrateUxScope, subscribeScopeUxState } from '../storage/ux-state-store.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { pickQQVoice } from '../voice/picker.js';
import { createStickerUploadDialog } from './sticker-upload-dialog.js';
import { buildImageGenButton } from './media-kit.js';
import { launchVoiceVideoCall, parseCallBubbleMessage } from './call-overlay.js';
import { openShowToStoryMultiPicker, showChatMessagesToStory } from './show-to-story.js';
import {
    asArray, asObject, btn, el, getDefaultOverlayContainer, mountPlatformTemporaryOverlay, orderByStoryTime, parseStoryTime,
} from './platform-shell-kit.js';
import { getPhoneTemporaryLayerHost } from '../../phone-core/shell-temporary-layer-host.js';
import { asText } from '../../utils/value-coercion.js';
import { showSettingsActionSheet, showSettingsOptionSheet, showSettingsSheet } from '../../settings-app/ui/settings-layer.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { writeToClipboard } from '../../utils/clipboard.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { createLibraryLoader } from '../../utils/observers.js';

const SELF_ID = '__self__';
export const GROUP_MUTE_DURATIONS = Object.freeze(['10 分钟', '1 小时', '1 天', '7 天', '永久']);
const EDITABLE_MESSAGE_TYPES = new Set(['text', 'voice', 'image', 'video', 'sticker', 'transfer']);
const EMPTY_GLOBAL_SETTINGS = Object.freeze({ sendButtonEnabled: false, worldbook: Object.freeze({ enabled: false }) });

const unpackRawText = (v) => (v && typeof v === 'object' && typeof v.content === 'string' ? v.content : v);
const cssEsc = (s) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));
const safeCatch = (p) => { if (p && typeof p.catch === 'function') p.catch(() => {}); };
const invalid = (reason) => Object.freeze({ ok: false, status: 'invalid', reason });
const schedMicrotask = typeof queueMicrotask === 'function' ? queueMicrotask : (fn) => Promise.resolve().then(fn);

function parseKeywordsInput(raw) {
    const seen = new Set();
    return String(raw ?? '').split(/[\n,，、;；]+/u).map((s) => s.trim().slice(0, 160)).filter((s) => {
        if (!s) return false;
        const k = s.toLocaleLowerCase('zh-CN');
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

export async function copyTextToClipboard(text) {
    const value = String(text ?? '');
    if (!value) return false;
    try { return (await writeToClipboard(value)) !== false; } catch { return false; }
}

function messageCopyText(message) {
    if (!message) return '';
    if (message.type === 'voice') return parseQQVoiceText(message.content).displayText || asText(message.content);
    if (message.type === 'transfer') {
        const tf = asObject(message.transfer);
        const amount = [asText(tf.amount), asText(tf.currency)].filter(Boolean).join(' ');
        return [amount ? `转账 ${amount}` : '转账', asText(tf.note)].filter(Boolean).join(' · ');
    }
    return stripCallIdSuffix(message.content);
}

// =========================================================================
// 1. Preview & Text Sanitization Helpers
// =========================================================================

export function stripCallIdSuffix(text) {
    const raw = String(text ?? '');
    return raw ? raw.replace(/\s*\|\s*id:[a-zA-Z0-9_-]+(?=\])/gu, '').trim() : '';
}

function formatMessagePreviewBody(msg) {
    if (!msg || typeof msg !== 'object') return '';
    const map = { voice: '[语音]', image: '[图片]', video: '[视频]', sticker: '[表情]', recalled: '撤回了一条消息' };
    const type = asText(msg.type, 32);
    if (map[type]) return map[type];
    if (type === 'transfer') { const note = asText(msg.transfer?.note, 80); return note ? `[转账] ${note}` : '[转账]'; }
    const raw = asText(msg.content), callInfo = parseCallBubbleMessage(raw);
    return callInfo ? `[${callInfo.label} · ${callInfo.detail}]` : stripCallIdSuffix(raw);
}

const senderPrefix = (conv, msg) => (
    conv?.kind === 'group' && msg?.senderName && msg.senderType !== 'self' && msg.senderType !== 'system'
        ? `${msg.senderName}: ` : ''
);

export function formatCleanPreview(conv, scopeId = '', { fallbackMessage = null } = {}) {
    const last = conv?.lastMessage;
    if (!last) return '';
    const scope = asText(scopeId, 512);
    if (scope && last.messageId && isMessageHiddenByPacing(scope, last.messageId)) {
        if (conv?.conversationId && isPacingTyping(scope, conv.conversationId)) return '对方正在输入…';
        if (fallbackMessage && (!fallbackMessage.messageId || !isMessageHiddenByPacing(scope, fallbackMessage.messageId))) {
            const body = formatMessagePreviewBody(fallbackMessage);
            return body ? `${senderPrefix(conv, fallbackMessage)}${body}` : '';
        }
        return '';
    }
    const body = formatMessagePreviewBody(last);
    return body ? `${senderPrefix(conv, last)}${body}` : '';
}

// =========================================================================
// 1.5. Unified Media & Sticker Render-Lease Cache
// =========================================================================

export function createPlatformMediaCache(facade) {
    let disposed = false;
    const elementTokens = new WeakMap();

    function createChannel({ queryFn, releaseFn, idField }) {
        let epoch = 0, explicit = null, rolling = null, scheduled = false;
        const tracked = new Set();
        const releaseLease = (leaseId) => {
            const clean = asText(leaseId, 256);
            if (!clean) return;
            try { safeCatch(releaseFn()?.({ leaseId: clean })); } catch {}
        };
        const coordinator = createRenderLeaseCoordinator({
            cacheLimit: 48,
            acquire: async (id) => {
                const fn = queryFn();
                if (disposed || typeof fn !== 'function') return null;
                const snapEpoch = epoch;
                try {
                    const res = await fn({ [idField]: id });
                    const leaseId = asText(res?.render?.leaseId, 256), url = asText(res?.render?.url, 4096);
                    if (disposed || snapEpoch !== epoch || !res?.ok || !url) {
                        if (leaseId) releaseLease(leaseId);
                        return null;
                    }
                    return { url, leaseId };
                } catch { return null; }
            },
            release: (render) => { if (render?.leaseId) releaseLease(render.leaseId); },
        });
        const commitSession = (sess) => { if (sess) safeCatch(sess.commit()); };
        const commitRolling = () => {
            scheduled = false;
            const s = rolling;
            rolling = null;
            commitSession(s);
        };
        const getSession = () => {
            if (disposed) return null;
            if (explicit) return explicit;
            if (!rolling) {
                rolling = coordinator.begin();
                if (!scheduled) { scheduled = true; schedMicrotask(commitRolling); }
            }
            return rolling;
        };
        return {
            peek: (id) => { const k = asText(id, 256); return disposed || !k ? '' : asText(getSession()?.peek(k)?.url, 4096); },
            load: (id) => {
                const k = asText(id, 256), sess = !k || disposed ? null : getSession();
                if (!sess) return Promise.resolve('');
                const snapEpoch = epoch;
                tracked.add(k);
                return Promise.resolve(sess.load(k))
                    .then((r) => (disposed || snapEpoch !== epoch ? '' : asText(r?.url, 4096)))
                    .catch(() => '');
            },
            invalidate: (id = '') => {
                const k = asText(id, 256);
                if (k) { tracked.delete(k); safeCatch(coordinator.invalidate([k])); return; }
                epoch += 1;
                const keys = [...tracked]; tracked.clear();
                if (keys.length) safeCatch(coordinator.invalidate(keys));
            },
            beginPass: () => { commitRolling(); commitSession(explicit); explicit = coordinator.begin(); },
            commitPass: () => { const s = explicit; explicit = null; commitSession(s); },
            dispose: () => {
                epoch += 1;
                rolling = null;
                explicit = null;
                tracked.clear();
                safeCatch(coordinator.dispose());
            },
        };
    }

    const media = createChannel({
        queryFn: () => facade?.query?.mediaRender,
        releaseFn: () => facade?.intent?.releaseMediaRender,
        idField: 'assetId',
    });
    const sticker = createChannel({
        queryFn: () => facade?.query?.stickerRender,
        releaseFn: () => facade?.intent?.releaseStickerRender,
        idField: 'stickerId',
    });

    const nextToken = (node) => {
        const t = (elementTokens.get(node) || 0) + 1;
        elementTokens.set(node, t);
        return t;
    };

    function bindImageToContainer(containerEl, channel, { key = '', directUrl = '', imgClass = '', alt = '', onLoaded = null } = {}) {
        if (!containerEl || disposed) return;
        const token = nextToken(containerEl), fallbackNodes = Array.from(containerEl.childNodes || []);
        const cleanClass = asText(imgClass, 256), altText = String(alt ?? '');
        const cleanKey = asText(key, 256), fbUrl = asText(directUrl, 2048);

        const mountImg = (url, allowFb = false) => {
            if (!url || disposed || !containerEl || elementTokens.get(containerEl) !== token) return;
            const img = document.createElement('img');
            if (cleanClass) img.className = cleanClass;
            img.alt = altText; img.decoding = 'async';
            img.onerror = () => {
                if (disposed || !containerEl || elementTokens.get(containerEl) !== token) return;
                if (allowFb && fbUrl && fbUrl !== url) { mountImg(fbUrl, false); return; }
                if (fallbackNodes.length) containerEl.replaceChildren(...fallbackNodes);
                else img.remove();
            };
            img.src = url;
            containerEl.replaceChildren(img);
            onLoaded?.(img, url);
        };

        if (cleanKey) {
            const cached = channel.peek(cleanKey);
            if (cached) { mountImg(cached, true); return; }
            void channel.load(cleanKey).then((url) => {
                if (disposed || elementTokens.get(containerEl) !== token) return;
                if (url) mountImg(url, true);
                else if (fbUrl) mountImg(fbUrl, false);
            });
            return;
        }
        if (fbUrl) mountImg(fbUrl, false);
    }

    const bindBackgroundImage = (targetEl, assetId, { onLoaded = null } = {}) => {
        const key = asText(assetId, 256);
        if (!targetEl || disposed || !key) return;
        const token = nextToken(targetEl);
        const applyUrl = (url) => {
            if (!url || disposed || !targetEl || elementTokens.get(targetEl) !== token) return;
            if (String(targetEl.tagName || '').toUpperCase() === 'IMG') { targetEl.decoding = 'async'; targetEl.src = url; }
            else if (targetEl.style) targetEl.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
            onLoaded?.(targetEl, url);
        };
        const cached = media.peek(key);
        if (cached) { applyUrl(cached); return; }
        void media.load(key).then((url) => { if (!disposed && url && elementTokens.get(targetEl) === token) applyUrl(url); });
    };

    return Object.freeze({
        peekMedia: media.peek,
        loadMedia: media.load,
        peekSticker: sticker.peek,
        loadSticker: sticker.load,
        invalidateStickers: () => sticker.invalidate(),
        invalidateMedia: (assetId = '') => media.invalidate(assetId),
        bindMediaImage: (elNode, { assetId = '', directUrl = '', imgClass = '', alt = '', onLoaded = null } = {}) =>
            bindImageToContainer(elNode, media, { key: assetId, directUrl, imgClass, alt, onLoaded }),
        bindStickerImage: (elNode, { stickerId = '', imgClass = '', alt = '', onLoaded = null } = {}) =>
            bindImageToContainer(elNode, sticker, { key: stickerId, imgClass, alt, onLoaded }),
        bindBackgroundImage,
        beginRenderPass: () => { if (!disposed) { media.beginPass(); sticker.beginPass(); } },
        commitRenderPass: () => { if (!disposed) { media.commitPass(); sticker.commitPass(); } },
        dispose: () => { if (!disposed) { disposed = true; media.dispose(); sticker.dispose(); } },
    });
}

// =========================================================================
// 2. Unified Platform Session Controller
// =========================================================================

export function createPlatformSessionController({ facade, platform = 'wechat', onRefresh = null } = {}) {
    const normalizedPlatform = normalizeMessagingPlatform(platform);
    let disposed = false, currentScopeId = '', currentGlobalSettings = EMPTY_GLOBAL_SETTINGS;
    let unsubFacade = null, unsubScopeUx = null;

    const triggerRefresh = (event) => { if (!disposed) { try { onRefresh?.(event); } catch {} } };
    const messageWindow = createMessageWindow({ query: (input) => facade.query.messages(input), canRead: () => !disposed });

    if (typeof facade?.subscribe === 'function') {
        Promise.resolve(facade.subscribe((e) => triggerRefresh({ source: 'facade', ...asObject(e) }))).then((unsub) => {
            if (disposed) { if (typeof unsub === 'function') unsub(); }
            else unsubFacade = typeof unsub === 'function' ? unsub : null;
        }).catch(() => {});
    }

    const unsubPacing = subscribePacingUpdates((payload) => {
        if (!disposed && (!currentScopeId || !payload?.scopeId || payload.scopeId === currentScopeId)) {
            triggerRefresh({ source: 'pacing', ...asObject(payload) });
        }
    });

    const syncScopeSubscription = (nextScopeId) => {
        const clean = asText(nextScopeId, 512);
        if (!clean || clean === currentScopeId) return;
        unsubScopeUx?.(); unsubScopeUx = null;
        currentScopeId = clean;
        safeCatch(hydrateUxScope(clean));
        unsubScopeUx = subscribeScopeUxState(clean, (p) => { if (!disposed) triggerRefresh({ source: 'ux-state', ...asObject(p) }); });
    };

    const resolveEffectiveSilent = (cid, explicitSilent) => {
        const pacing = prepareOutgoingSend(currentScopeId, cid, { isPoke: false, forceWake: false });
        const batchMode = currentGlobalSettings?.sendButtonEnabled === true;
        return {
            silent: explicitSilent === true || pacing.silent === true || (explicitSilent !== false && batchMode),
            deferred: pacing.deferred,
        };
    };

    const loadState = async () => {
        const q = facade?.query || {};
        const [bootstrapRes, convsRes, profileRes] = await Promise.all([
            q.bootstrap?.() ?? { ok: false },
            q.conversations?.({ platform: normalizedPlatform }),
            q.currentProfile?.(),
        ]);
        const context = asObject(bootstrapRes?.context), scopeId = asText(context.scopeId, 512);
        if (scopeId) syncScopeSubscription(scopeId);

        let globalSettings = bootstrapRes?.globalSettings || null;
        if (!globalSettings && typeof q.globalSettings === 'function') {
            globalSettings = (await q.globalSettings())?.settings || null;
        }
        currentGlobalSettings = globalSettings || EMPTY_GLOBAL_SETTINGS;

        const own = asArray(convsRes?.conversations).filter((c) => (
            !c?.assistantCharacterId && normalizeMessagingPlatform(c?.platform) === normalizedPlatform
        ));
        const rows = own.map(conv => ({
            conv,
            pinned: scopeId ? getConvPrefs(scopeId, conv.conversationId).pinned : false,
            activityTimestamp: parseStoryTime(conv?.lastMessage?.storyTime),
        }));
        const conversations = orderByStoryTime(rows.filter(row => row.pinned))
            .concat(orderByStoryTime(rows.filter(row => !row.pinned)))
            .map(row => row.conv);

        const allFriends = own.filter((c) => c?.kind === 'private' && asText(c.personId) && (c.status === 'active' || c.status === 'contact'));

        return Object.freeze({
            ok: bootstrapRes?.ok !== false, platform: normalizedPlatform, scopeId, context, bootstrap: bootstrapRes,
            conversations, allFriends, globalSettings: currentGlobalSettings, currentProfile: asObject(profileRes?.profile),
        });
    };

    const loadMessages = (cid, { prepend = false, retain = false } = {}) => {
        const cleanId = asText(cid, 256);
        return cleanId ? messageWindow.load(cleanId, { prepend: prepend === true, retain: retain === true }) : Promise.resolve(null);
    };
    const getPage = (cid) => messageWindow.get(asText(cid, 256));
    const getVisibleMessages = (cid) => {
        const items = getPage(cid).items;
        return currentScopeId ? filterMessagesForPacing(currentScopeId, items) : items;
    };
    const resetMessages = (cid = '') => { const k = asText(cid, 256); k ? messageWindow.reset(k) : messageWindow.clear(); };

    const bindInfiniteScrollTop = (streamEl, cid, onLoaded = null, { threshold = 48 } = {}) => {
        const cleanId = asText(cid, 256);
        if (!streamEl || typeof streamEl.addEventListener !== 'function' || !cleanId) return () => {};
        let loadingOlder = false;
        const onScroll = async () => {
            if (disposed || loadingOlder || Number(streamEl.scrollTop) > threshold) return;
            const cur = messageWindow.get(cleanId);
            if (!cur?.hasMore || !Number.isInteger(cur.nextBeforeSequence)) return;
            loadingOlder = true;
            const prevScrollHeight = Number(streamEl.scrollHeight) || 0, prevScrollTop = Number(streamEl.scrollTop) || 0;
            const prevCount = cur.items.length;
            try {
                const next = await messageWindow.load(cleanId, { prepend: true });
                if (disposed || !next || next.items.length <= prevCount) return;
                const restoreScrollAnchor = () => {
                    const delta = (Number(streamEl.scrollHeight) || 0) - prevScrollHeight;
                    if (delta > 0) streamEl.scrollTop = prevScrollTop + delta;
                };
                await onLoaded?.(next, { prevScrollHeight, prevScrollTop, addedCount: next.items.length - prevCount, restoreScrollAnchor });
                restoreScrollAnchor();
            } catch {} finally { loadingOlder = false; }
        };
        streamEl.addEventListener('scroll', onScroll, { passive: true });
        return () => streamEl.removeEventListener('scroll', onScroll);
    };

    const dispatchMessage = (cid, silent, message) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return Promise.resolve(invalid('conversation-required'));
        return facade.intent.sendMessage({ conversationId: cleanId, silent: resolveEffectiveSilent(cleanId, silent).silent, message });
    };

    const sendText = async (cid, rawText, { quoteMessageId = '', silent, isGroup = false, mentionIds = [], mentionAll = false } = {}) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return invalid('conversation-required');
        const sub = normalizeComposerSubmission(unpackRawText(rawText));
        if (!sub.ok) return sub;
        const cleanQuote = asText(quoteMessageId, 256);
        const cleanMentions = isGroup ? [...new Set(asArray(mentionIds).map((id) => asText(id, 256)).filter(Boolean))] : [];
        return dispatchMessage(cleanId, silent, {
            type: 'text', content: sub.content,
            ...(cleanQuote ? { quoteMessageId: cleanQuote } : {}),
            ...(cleanMentions.length ? { mentionIds: cleanMentions } : {}),
            ...(isGroup && mentionAll === true ? { mentionAll: true } : {}),
        });
    };

    const sendSimpleMedia = (type) => async (cid, raw, { assetId = '', silent } = {}) => {
        const cleanId = asText(cid, 256), cleanAsset = type === 'image' ? asText(assetId, 256) : '';
        if (!cleanId) return invalid('conversation-required');
        const sub = normalizeComposerSubmission(unpackRawText(raw));
        if (!sub.ok && !cleanAsset) return sub;
        return dispatchMessage(cleanId, silent, {
            type, content: sub.ok ? sub.content : '[图片]', ...(cleanAsset ? { assetId: cleanAsset } : {}),
        });
    };

    const sendSticker = async (cid, stickerId, { description = '', content = '', silent } = {}) => {
        const cleanId = asText(cid, 256), cleanSid = asText(stickerId, 256);
        if (!cleanId) return invalid('conversation-required');
        if (!cleanSid) return invalid('sticker-required');
        return dispatchMessage(cleanId, silent, {
            type: 'sticker', stickerId: cleanSid, content: asText(unpackRawText(description || content), 1000) || '[表情]',
        });
    };

    const sendTransfer = async (cid, { amount = '', currency = '人民币', note = '', recipientId = '', silent, isGroup = false } = {}) => {
        const cleanId = asText(cid, 256), cleanAmt = asText(amount, 64), cleanRec = asText(recipientId, 256);
        if (!cleanId) return invalid('conversation-required');
        if (!cleanAmt) return invalid('amount-required');
        if (isGroup && !cleanRec) return invalid('transfer-recipient-required');
        const cleanNote = asText(note, 500);
        return dispatchMessage(cleanId, silent, {
            type: 'transfer', content: cleanNote || cleanAmt,
            transfer: { amount: cleanAmt, currency: asText(currency, 32) || '人民币', note: cleanNote, status: 'pending', ...(cleanRec ? { recipientId: cleanRec } : {}) },
        });
    };

    const handleTransfer = async (cid, messageId, action) => {
        const cleanCid = asText(cid, 256), cleanMid = asText(messageId, 256), raw = asText(action, 32).toLowerCase();
        const norm = raw === 'accept' ? 'accept' : (raw === 'reject' || raw === 'return' || raw === 'decline') ? 'return' : '';
        if (!cleanCid) return invalid('conversation-required');
        if (!cleanMid) return invalid('message-required');
        if (!norm) return invalid('transfer-action-invalid');
        const res = await facade.intent.handleIncomingTransfer({ conversationId: cleanCid, messageId: cleanMid, action: norm });
        return res?.ok === true ? res : Object.freeze({
            ok: false, status: asText(res?.status, 32) || 'failed',
            ...(res?.reason ? { reason: res.reason } : {}),
            error: res?.error || Object.freeze({ code: 'transfer_failed', message: '转账处理失败' }),
        });
    };

    const editMessage = async (cid, messageId, nextContent) => {
        const cleanCid = asText(cid, 256), cleanMid = asText(messageId, 256);
        if (!cleanCid || !cleanMid) return invalid('message-required');
        const unpacked = unpackRawText(nextContent);
        return facade.intent.editMessage({ conversationId: cleanCid, messageId: cleanMid, content: typeof unpacked === 'string' ? unpacked : String(unpacked ?? '') });
    };

    const recallMessage = async (cid, messageId) => {
        const cleanCid = asText(cid, 256), cleanMid = asText(messageId, 256);
        return !cleanCid || !cleanMid ? invalid('message-required') : facade.intent.recallMessage({ conversationId: cleanCid, messageId: cleanMid });
    };

    const deleteMessages = async (cid, messageIds) => {
        const cleanCid = asText(cid, 256);
        const ids = Array.isArray(messageIds) ? [...new Set(messageIds.map((id) => asText(id, 256)).filter(Boolean))] : [asText(messageIds, 256)].filter(Boolean);
        if (!cleanCid) return invalid('conversation-required');
        return !ids.length ? invalid('messages-required') : facade.intent.deleteMessages({ conversationId: cleanCid, messageIds: ids });
    };

    const stopGeneration = async (cid) => {
        const cleanCid = asText(cid, 256);
        if (!cleanCid) return invalid('conversation-required');
        const fn = facade?.intent?.cancelManualRequest || facade?.intent?.stopGeneration;
        return typeof fn === 'function' ? fn({ conversationId: cleanCid }) : Object.freeze({ ok: false, status: 'unavailable', reason: 'cancelManualRequest-unavailable' });
    };

    const retryRequest = async (cid) => {
        const cleanCid = asText(cid, 256);
        if (!cleanCid) return invalid('conversation-required');
        if (currentScopeId) { revealConversationPacingNow(currentScopeId, cleanCid); prepareOutgoingSend(currentScopeId, cleanCid, { forceWake: true }); }
        return facade.intent.retryRequest({ conversationId: cleanCid, ...(currentScopeId ? { scopeId: currentScopeId } : {}) });
    };

    const createBatchSubmitter = (boundCid = '', { getQuoteMessageId = null, getSendOptions = null, onDraftSaved = null } = {}) => {
        const runner = createComposerBatchSubmitter({
            facade,
            isCurrent: () => !disposed,
            submitDraft: async (targetCid, contentStr) => {
                const extra = typeof getSendOptions === 'function' ? asObject(getSendOptions(targetCid, contentStr)) : {};
                const quoteMessageId = typeof getQuoteMessageId === 'function' ? asText(getQuoteMessageId(targetCid), 256) : asText(extra.quoteMessageId, 256);
                const res = await sendText(targetCid, contentStr, { ...extra, quoteMessageId, silent: true });
                if (res?.ok) { onDraftSaved?.(targetCid, res); return true; }
                return false;
            },
        });
        const runFor = (targetCid, rawText = '') => {
            const cleanTarget = asText(targetCid, 256);
            if (!cleanTarget) return Promise.resolve(invalid('conversation-required'));
            if (currentScopeId) prepareOutgoingSend(currentScopeId, cleanTarget, { forceWake: true });
            const unpacked = unpackRawText(rawText);
            return runner(cleanTarget, typeof unpacked === 'string' ? unpacked : '');
        };
        const cleanBound = asText(boundCid, 256);
        return cleanBound ? (rawText = '') => runFor(cleanBound, rawText) : runFor;
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        unsubFacade?.(); unsubFacade = null;
        unsubScopeUx?.(); unsubScopeUx = null;
        unsubPacing();
        messageWindow.clear();
    };

    return Object.freeze({
        platform: normalizedPlatform, loadState, loadMessages, getPage, getVisibleMessages, resetMessages,
        bindInfiniteScrollTop, stripCallIdSuffix, formatCleanPreview, createBatchSubmitter,
        isBatchSendMode: () => currentGlobalSettings?.sendButtonEnabled === true,
        getScopeId: () => currentScopeId, getGlobalSettings: () => currentGlobalSettings,
        sendText, sendVoice: sendSimpleMedia('voice'), sendImage: sendSimpleMedia('image'), sendVideo: sendSimpleMedia('video'),
        sendSticker, sendTransfer, handleTransfer, editMessage, recallMessage, deleteMessages, stopGeneration, retryRequest, dispose,
    });
}

// =========================================================================
// 3. Unified Gesture Utility: Long-Press + Desktop Context Menu
// =========================================================================

export function bindBubbleLongPress(targetEl, onTrigger, { delayMs = 420, moveTolerance = 8 } = {}) {
    if (!targetEl || typeof targetEl.addEventListener !== 'function' || typeof onTrigger !== 'function') return () => {};
    const holdMs = Math.max(120, Number(delayMs) || 420), maxMove = Math.max(0, Number(moveTolerance) || 8);
    let timer = null, activePtr = null, suppressClickUntil = 0;
    const clear = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        activePtr = null;
    };
    const onDown = (e) => {
        if (e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0)) return;
        clear();
        activePtr = { id: e.pointerId, x: Number(e.clientX) || 0, y: Number(e.clientY) || 0 };
        timer = setTimeout(() => {
            timer = null;
            activePtr = null;
            suppressClickUntil = Date.now() + 650;
            onTrigger(e);
        }, holdMs);
    };
    const onMove = (e) => {
        if (activePtr && e.pointerId === activePtr.id && Math.hypot((Number(e.clientX) || 0) - activePtr.x, (Number(e.clientY) || 0) - activePtr.y) > maxMove) clear();
    };
    const onEnd = (e) => { if (!activePtr || e.pointerId === activePtr.id) clear(); };
    const onClickCap = (e) => {
        if (Date.now() < suppressClickUntil) {
            suppressClickUntil = 0;
            e.preventDefault();
            e.stopPropagation();
        }
    };
    const onCtx = (e) => {
        e.preventDefault();
        e.stopPropagation();
        clear();
        if (Date.now() >= suppressClickUntil) onTrigger(e);
    };

    const bindings = [
        ['pointerdown', onDown, false], ['pointermove', onMove, { passive: true }], ['pointerup', onEnd, false],
        ['pointercancel', onEnd, false], ['pointerleave', onEnd, false], ['click', onClickCap, true], ['contextmenu', onCtx, false],
    ];
    bindings.forEach(([t, fn, opt]) => targetEl.addEventListener(t, fn, opt));
    return () => { clear(); bindings.forEach(([t, fn, opt]) => targetEl.removeEventListener(t, fn, typeof opt === 'boolean' ? opt : false)); };
}

// =========================================================================
// 4. Unified Native Sheets & Full QQ Feature Parity
// =========================================================================

export async function openPlatformContactVoicePicker({
    facade, personId, currentVoiceId = '', currentVoice = null, runtime = null, onUpdated = null, onToast = null,
} = {}) {
    const cleanPersonId = asText(personId, 256);
    if (!cleanPersonId) { onToast?.('未找到联系人信息', true); return null; }
    try {
        return await pickQQVoice({
            facade, value: asText(currentVoiceId, 256), voice: currentVoice, runtime,
            onSelect: async (nextVoiceId) => {
                const res = await facade.intent.updatePersonVoice({ personId: cleanPersonId, voiceId: asText(nextVoiceId, 256) });
                if (!res?.ok) { onToast?.(res?.error?.message || '角色音色更新失败', true); return; }
                onToast?.(nextVoiceId ? '已更新角色音色' : '已清除角色音色', false);
                await onUpdated?.(res.person, asText(nextVoiceId, 256));
            },
        });
    } catch (error) { onToast?.(error?.message || '读取音色仓库失败', true); return null; }
}

export function openPlatformWorldbookSheet({
    facade, conversation, globalWorldbookEnabled = false, runtime = null, container = null, onUpdated = null, onToast = null,
} = {}) {
    const cid = asText(conversation?.conversationId, 256);
    if (!cid) return null;
    const inj = asObject(conversation?.injection);
    const state = {
        enabled: inj.enabled === true, useConversationLight: inj.useConversationLight === true,
        light: inj.light === 'green' ? 'green' : 'blue', useConversationDepth: inj.useConversationDepth === true,
        depth: Number.isInteger(Number(inj.depth)) && Number(inj.depth) >= 0 ? Number(inj.depth) : 999,
        keywords: asArray(inj.keywords).join('、'),
    };
    const swRow = (field, label, sub = '', disabled = false, checked = false) => `
        <label class="phone-ios-row${disabled ? ' is-disabled' : ''}">
            <span class="phone-ios-row-label">${sub ? `<span class="phone-ios-row-title">${label}</span><span class="phone-ios-row-sub">${sub}</span>` : label}</span>
            <span class="phone-ios-switch"><input type="checkbox" data-wb-field="${field}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''} /><span class="phone-ios-switch-track"></span></span>
        </label>`;
    const bodyHtml = `
        <h3 class="phone-ios-group-header">会话世界书注入</h3>
        <div class="phone-ios-group">${swRow('enabled', '启用会话世界书注入', '将该会话的聊天摘要同步至世界书条目', !globalWorldbookEnabled, state.enabled)}</div>
        ${globalWorldbookEnabled ? '' : '<p class="phone-ios-group-footer">全局世界书注入未开启，请先在「设置 → 世界书注入」中打开总开关。</p>'}
        <h3 class="phone-ios-group-header">本会话灯色与关键词</h3>
        <div class="phone-ios-group">
            ${swRow('useConversationLight', '使用本会话灯色', '', false, state.useConversationLight)}
            <div class="phone-ios-row" data-wb-row="light">
                <span class="phone-ios-row-label">灯色</span>
                <div class="phone-ios-seg" role="group" aria-label="灯色" data-wb-light-seg="1">
                    <button type="button" class="phone-ios-seg-item" data-wb-light="blue" aria-pressed="${state.light === 'blue'}">蓝灯</button>
                    <button type="button" class="phone-ios-seg-item" data-wb-light="green" aria-pressed="${state.light === 'green'}">绿灯</button>
                </div>
            </div>
            <label class="phone-ios-row is-block" data-wb-row="keywords">
                <span class="phone-ios-field-label">本会话关键词（绿灯生效，顿号或逗号分隔）</span>
                <input type="text" class="phone-ios-field" data-wb-field="keywords" value="${escapeHtmlAttr(state.keywords)}" placeholder="例：咖啡馆、约定、秘密" />
            </label>
        </div>
        <h3 class="phone-ios-group-header">本会话深度</h3>
        <div class="phone-ios-group">
            ${swRow('useConversationDepth', '使用本会话深度', '', false, state.useConversationDepth)}
            <label class="phone-ios-row" data-wb-row="depth">
                <span class="phone-ios-row-label">深度数值</span>
                <input type="number" class="phone-ios-inline-input" data-wb-field="depth" min="0" step="1" value="${escapeHtmlAttr(String(state.depth))}" />
            </label>
        </div>
        <p class="phone-ios-group-footer" data-wb-status="1" role="status" aria-live="polite"></p>`;

    const sheet = showSettingsSheet({
        title: '单会话世界书配置', subtitle: asText(conversation?.title || conversation?.formalName, 80),
        doneText: '完成', className: 'phone-settings-page', bodyHtml, container, runtime,
    });
    if (!sheet) return null;

    const q = (sel) => sheet.overlay.querySelector(sel);
    const [enabledEl, useLightEl, lightRowEl, useDepthEl, depthRowEl, depthEl, keywordsEl, statusEl] = [
        '[data-wb-field="enabled"]', '[data-wb-field="useConversationLight"]', '[data-wb-row="light"]',
        '[data-wb-field="useConversationDepth"]', '[data-wb-row="depth"]', '[data-wb-field="depth"]',
        '[data-wb-field="keywords"]', '[data-wb-status="1"]',
    ].map(q);
    const lightButtons = [...sheet.overlay.querySelectorAll('[data-wb-light]')];

    const syncDisabled = () => {
        const localLight = useLightEl?.checked === true, localDepth = useDepthEl?.checked === true;
        lightRowEl?.classList.toggle('is-disabled', !localLight);
        lightButtons.forEach((b) => { b.disabled = !localLight; b.setAttribute('aria-pressed', String(b.getAttribute('data-wb-light') === state.light)); });
        depthRowEl?.classList.toggle('is-disabled', !localDepth);
        if (depthEl) depthEl.disabled = !localDepth;
    };
    const persist = async () => {
        const nextDepth = Number(depthEl?.value);
        if (!Number.isInteger(nextDepth) || nextDepth < 0) { if (statusEl) statusEl.textContent = '深度必须是大于等于 0 的整数'; return; }
        Object.assign(state, {
            enabled: enabledEl?.checked === true, useConversationLight: useLightEl?.checked === true,
            useConversationDepth: useDepthEl?.checked === true, depth: nextDepth, keywords: String(keywordsEl?.value ?? ''),
        });
        if (statusEl) statusEl.textContent = '保存中…';
        try {
            const res = await facade.intent.setConversationInjection({
                conversationId: cid,
                injection: { ...state, keywords: parseKeywordsInput(state.keywords) },
            });
            if (!res?.ok) throw new Error(res?.error?.message || '世界书配置保存失败');
            if (statusEl) statusEl.textContent = '已自动保存';
            await onUpdated?.(res.injection);
        } catch (err) {
            const msg = err?.message || '世界书配置保存失败';
            if (statusEl) statusEl.textContent = msg;
            onToast?.(msg, true);
        }
    };

    [enabledEl, useLightEl, useDepthEl, depthEl, keywordsEl].forEach((inp) => sheet.bind(inp, 'change', () => { syncDisabled(); void persist(); }));
    lightButtons.forEach((b) => sheet.bind(b, 'click', () => {
        if (b.disabled) return;
        const next = b.getAttribute('data-wb-light') === 'green' ? 'green' : 'blue';
        if (state.light !== next) { state.light = next; syncDisabled(); void persist(); }
    }));
    syncDisabled();
    return sheet;
}

export function openPlatformGroupManageSheet({
    facade, conversation, samePlatformFriends = [], runtime = null, container = null, onUpdated = null, onLeft = null, onToast = null,
} = {}) {
    const cid = asText(conversation?.conversationId, 256), group = conversation?.group;
    if (!cid || conversation?.kind !== 'group' || !group?.groupId) { onToast?.('当前会话不是有效群聊', true); return null; }

    const groupId = group.groupId, isActive = group.status === 'active' && group.selfExited !== true;
    const isOwner = group.selfRole === 'owner' || group.ownerId === SELF_ID;
    const isAdmin = group.selfRole === 'admin' || asArray(group.adminIds).includes(SELF_ID);
    const isManager = isActive && (isOwner || isAdmin);
    const adminSet = new Set(asArray(group.adminIds)), memberIdSet = new Set(asArray(group.memberIds)), mutes = asObject(group.mutes);
    const members = asArray(group.members).length > 0 ? group.members : asArray(group.memberIds).map((id) => ({ personId: id, formalName: id }));
    const groupPlatform = normalizeMessagingPlatform(conversation?.platform);
    const addableFriends = asArray(samePlatformFriends).filter((f) => {
        const pid = asText(f?.personId, 256);
        return pid && !f?.assistantCharacterId && normalizeMessagingPlatform(f?.platform) === groupPlatform && !memberIdSet.has(pid);
    });

    const reopenRefreshed = async () => {
        try {
            const refreshed = await facade.query.conversation({ conversationId: cid });
            if (refreshed?.ok && refreshed.conversation) {
                await onUpdated?.(refreshed.conversation);
                openPlatformGroupManageSheet({ facade, conversation: refreshed.conversation, samePlatformFriends, runtime, container, onUpdated, onLeft, onToast });
                return;
            }
        } catch {}
        await onUpdated?.(null);
    };

    const roleTag = (r) => (r === 'owner' ? '<span class="phone-ios-badge">群主</span>' : r === 'admin' ? '<span class="phone-ios-badge">管理员</span>' : '');
    const selfBadge = isOwner ? roleTag('owner') : isAdmin ? roleTag('admin') : '<span class="phone-ios-badge is-muted">成员</span>';
    const memberRowsHtml = members.map((m, idx) => {
        const pid = asText(m?.personId, 256), name = asText(m?.formalName, 120) || pid || '群成员';
        const role = group.ownerId === pid ? 'owner' : (adminSet.has(pid) ? 'admin' : 'member');
        const muteUntil = asText(mutes[pid], 128);
        const subText = muteUntil ? (muteUntil === 'permanent' ? '永久禁言中' : `禁言至 ${muteUntil}`) : '';
        const canManage = isActive && ((isOwner && pid !== SELF_ID) || (isAdmin && role === 'member'));
        return `<button type="button" class="phone-ios-row${canManage ? ' is-tappable' : ''}" data-grp-member-index="${idx}" data-grp-member-id="${escapeHtmlAttr(pid)}">
            <span class="phone-ios-row-label"><span>${escapeHtml(name)}${roleTag(role)}${muteUntil ? '<span class="phone-ios-badge is-danger">禁言中</span>' : ''}</span>
            ${subText ? `<span class="phone-ios-row-sub">${escapeHtml(subText)}</span>` : ''}</span>
            ${canManage ? '<span class="phone-ios-row-chevron" aria-hidden="true">›</span>' : ''}</button>`;
    }).join('');

    const lifecycleLabel = isOwner ? '解散群聊' : '退出群聊';
    const bodyHtml = `
        <h3 class="phone-ios-group-header">群资料</h3>
        <div class="phone-ios-group">
            <div class="phone-ios-row">
                <span class="phone-ios-row-field-label">群名称</span>
                <input type="text" class="phone-ios-inline-input" data-grp-name-input="1" value="${escapeHtmlAttr(group.name || '')}" maxlength="120"${isManager ? '' : ' disabled'} placeholder="输入群名称" />
                ${isManager ? '<button type="button" class="phone-ios-mini-btn" data-grp-name-save="1">保存</button>' : ''}
            </div>
            ${isManager ? `<button type="button" class="phone-ios-row is-tappable" data-grp-add-member="1">
                <span class="phone-ios-row-label">拉同平台好友入群</span>
                <span class="phone-ios-row-value"><span class="phone-ios-row-value-text">${addableFriends.length > 0 ? `可邀 ${addableFriends.length} 人` : '暂无可邀好友'}</span><span class="phone-ios-row-chevron" aria-hidden="true">›</span></span>
            </button>` : ''}
        </div>
        <h3 class="phone-ios-group-header">群成员（${members.length + (group.selfExited ? 0 : 1)} 人）</h3>
        <div class="phone-ios-group is-scrollable">
            ${group.selfExited ? '' : `<div class="phone-ios-row"><span class="phone-ios-row-label">我${selfBadge}${group.selfMuted ? '<span class="phone-ios-badge is-danger">禁言中</span>' : ''}</span></div>`}
            ${memberRowsHtml}
        </div>
        ${isActive ? `<div class="phone-ios-group"><button type="button" class="phone-ios-row is-action is-danger" data-grp-lifecycle="1">${escapeHtml(lifecycleLabel)}</button></div>` : '<p class="phone-ios-group-footer">该群聊当前为只读状态。</p>'}`;

    const sheet = showSettingsSheet({
        title: '群聊管理', subtitle: group.name || '', doneText: '完成', className: 'phone-settings-page', bodyHtml, container, runtime,
    });
    if (!sheet) return null;

    const runAction = async (payload, okMsg = '') => {
        try {
            const res = await facade.intent.manageGroup({ groupId, ...payload });
            if (!res?.ok) { onToast?.(res?.error?.message || '群管理操作失败', true); return null; }
            if (okMsg) onToast?.(okMsg, false);
            return res;
        } catch (err) { onToast?.(err?.message || '群管理操作失败', true); return null; }
    };
    const confirmThen = (title, message, okLabel, onOk) => {
        const host = getDefaultOverlayContainer(container);
        if (host) showConfirmDialog(host, title, message, onOk, okLabel, '取消', runtime);
    };

    const nameInput = sheet.overlay.querySelector('[data-grp-name-input="1"]');
    const nameSaveBtn = sheet.overlay.querySelector('[data-grp-name-save="1"]');
    if (nameSaveBtn && nameInput) {
        const doRename = async () => {
            const nextName = asText(nameInput.value, 120);
            if (!nextName) { onToast?.('群名称不能为空', true); return; }
            if (nextName === asText(group.name, 120)) return;
            nameSaveBtn.disabled = true;
            const res = await runAction({ action: 'rename', value: nextName }, '群名称已修改');
            nameSaveBtn.disabled = false;
            if (res?.ok) { sheet.close(); await reopenRefreshed(); }
        };
        sheet.bind(nameSaveBtn, 'click', () => { void doRename(); });
        sheet.bind(nameInput, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void doRename(); } });
    }

    const addBtn = sheet.overlay.querySelector('[data-grp-add-member="1"]');
    if (addBtn) {
        sheet.bind(addBtn, 'click', () => {
            if (!addableFriends.length) { onToast?.('本平台暂无可添加的好友（需先加为本平台好友）', true); return; }
            sheet.close();
            showSettingsOptionSheet({
                title: '拉同平台好友入群', subtitle: '仅可邀请同一通讯软件中的现有好友', runtime,
                groups: [{
                    options: addableFriends.map((f) => ({
                        value: f.personId, label: asText(f.title || f.formalName, 120) || f.personId,
                        sub: f.remark && f.formalName && f.remark !== f.formalName ? f.formalName : '',
                    })),
                }],
                onSelect: async (personId) => { if ((await runAction({ action: 'add', targetPersonId: personId }, '已邀请好友入群'))?.ok) await reopenRefreshed(); },
            });
        });
    }

    sheet.overlay.querySelectorAll('[data-grp-member-index]').forEach((rowBtn) => {
        sheet.bind(rowBtn, 'click', () => {
            const m = members[Number(rowBtn.getAttribute('data-grp-member-index'))];
            if (!m?.personId) return;
            const pid = m.personId, name = asText(m.formalName, 120) || pid;
            const role = group.ownerId === pid ? 'owner' : (adminSet.has(pid) ? 'admin' : 'member');
            const canManage = isActive && ((isOwner && pid !== SELF_ID) || (isAdmin && role === 'member'));
            if (!canManage) { if (isActive) onToast?.('当前群身份没有管理该成员的权限'); return; }

            const actions = [];
            if (isOwner) {
                actions.push({
                    label: role === 'admin' ? '取消管理员' : '设为管理员',
                    onSelect: async () => {
                        const res = await runAction(
                            { action: role === 'admin' ? 'revoke-admin' : 'appoint-admin', targetPersonId: pid },
                            role === 'admin' ? `已取消 ${name} 的管理员` : `已将 ${name} 设为管理员`,
                        );
                        if (res?.ok) await reopenRefreshed();
                    },
                });
            }
            if (mutes[pid]) {
                actions.push({
                    label: '解除禁言',
                    onSelect: async () => { if ((await runAction({ action: 'unmute', targetPersonId: pid }, `已解除 ${name} 的禁言`))?.ok) await reopenRefreshed(); },
                });
            } else {
                actions.push({
                    label: '禁言成员',
                    onSelect: () => showSettingsOptionSheet({
                        title: `禁言 ${name}`, subtitle: '选择禁言时长', runtime,
                        groups: [{ options: GROUP_MUTE_DURATIONS.map((d) => ({ value: d, label: d })) }],
                        onSelect: async (duration) => { if ((await runAction({ action: 'mute', targetPersonId: pid, duration }, `已将 ${name} 禁言 ${duration}`))?.ok) await reopenRefreshed(); },
                    }),
                });
            }
            if (isOwner) {
                actions.push({
                    label: '转让群主',
                    onSelect: () => confirmThen('转让群主', `确定将群主转让给「${name}」吗？转让后你将变为普通群成员。`, '确认转让', async () => {
                        if ((await runAction({ action: 'transfer-owner', targetPersonId: pid }, `已将群主转让给 ${name}`))?.ok) await reopenRefreshed();
                    }),
                });
            }
            actions.push({
                label: '移出群聊', danger: true,
                onSelect: () => confirmThen('移出群聊', `确定将「${name}」移出群聊吗？`, '移出', async () => {
                    if ((await runAction({ action: 'kick', targetPersonId: pid }, `已将 ${name} 移出群聊`))?.ok) await reopenRefreshed();
                }),
            });
            sheet.close();
            showSettingsActionSheet({ title: `管理成员 · ${name}`, actions, runtime });
        });
    });

    const lifecycleBtn = sheet.overlay.querySelector('[data-grp-lifecycle="1"]');
    if (lifecycleBtn) {
        sheet.bind(lifecycleBtn, 'click', () => {
            const action = isOwner ? 'dissolve' : 'leave';
            const msg = isOwner
                ? '解散后所有成员都不能继续发言，历史消息仍会保留。如需保留群聊，请先将群主转让给其他成员。'
                : '退出后你将无法继续发言，但仍可查看历史消息。';
            sheet.close();
            confirmThen(lifecycleLabel, msg, lifecycleLabel, async () => {
                const res = await runAction({ action }, isOwner ? '已解散群聊' : '已退出群聊');
                if (res?.ok) { await onUpdated?.(res.group); await onLeft?.(res.group, action); }
            });
        });
    }
    return sheet;
}

export function openPlatformEditMessageSheet({
    facade, conversation, message, runtime = null, container = null, onUpdated = null, onToast = null,
} = {}) {
    const cid = asText(conversation?.conversationId, 256), mid = asText(message?.messageId, 256);
    const msgType = asText(message?.type, 32) || 'text';
    if (!cid || !mid || message?.senderType === 'system' || !EDITABLE_MESSAGE_TYPES.has(msgType)) {
        onToast?.('该消息类型不支持编辑', true); return null;
    }
    const isTransfer = msgType === 'transfer';
    const initialValue = isTransfer ? String(message?.transfer?.note ?? '') : String(message?.content ?? '');
    const labels = { text: '消息正文', voice: '语音台词', image: '图片画面描述', video: '视频画面描述', sticker: '表情描述', transfer: '转账备注' };
    const bodyHtml = `
        <div class="phone-ios-group"><label class="phone-ios-row is-block">
            <span class="phone-ios-field-label">${escapeHtml(labels[msgType] || '消息内容')}</span>
            <textarea class="phone-ios-field" rows="4" data-edit-msg-input="1" maxlength="12000">${escapeHtml(initialValue)}</textarea>
        </label></div>
        <div class="phone-ios-group"><button type="button" class="phone-ios-row is-action" data-edit-msg-save="1">保存修改</button></div>
        <p class="phone-ios-group-footer" data-edit-msg-error="1" role="alert"></p>`;

    let saving = false, triggerSave = null;
    const sheet = showSettingsSheet({
        title: isTransfer ? '编辑转账备注' : '编辑消息', doneText: '保存', className: 'phone-settings-page',
        bodyHtml, container, runtime, onDone: () => { void triggerSave?.(); return false; },
    });
    if (!sheet) return null;

    const inputEl = sheet.overlay.querySelector('[data-edit-msg-input="1"]');
    const saveBtn = sheet.overlay.querySelector('[data-edit-msg-save="1"]');
    const errorEl = sheet.overlay.querySelector('[data-edit-msg-error="1"]');
    const syncSave = () => { if (saveBtn && inputEl) saveBtn.disabled = saving || (!isTransfer && !String(inputEl.value || '').trim()); };

    triggerSave = async () => {
        if (saving || !inputEl) return;
        const nextContent = String(inputEl.value ?? '');
        if (!isTransfer && !nextContent.trim()) { if (errorEl) errorEl.textContent = '消息内容不能为空'; return; }
        saving = true; inputEl.disabled = true; if (errorEl) errorEl.textContent = ''; syncSave();
        try {
            const res = await facade.intent.editMessage({ conversationId: cid, messageId: mid, content: nextContent });
            if (!res?.ok) throw new Error(res?.error?.message || '消息保存失败');
            onToast?.('消息已更新', false);
            sheet.close();
            await onUpdated?.(res.result?.message);
        } catch (err) {
            saving = false; inputEl.disabled = false;
            const msg = err?.message || '消息保存失败';
            if (errorEl) errorEl.textContent = msg;
            onToast?.(msg, true); syncSave();
        }
    };
    sheet.bind(inputEl, 'input', syncSave);
    sheet.bind(saveBtn, 'click', () => { void triggerSave(); });
    syncSave();
    setTimeout(() => inputEl?.focus?.(), 60);
    return sheet;
}

export async function openPlatformStickerSheet({
    facade, conversationId = '', runtime = null, container = null, onSendSticker = null, onChanged = null, onToast = null,
} = {}) {
    let stickers = [];
    try {
        const res = await facade.query.stickers();
        if (!res?.ok) throw new Error(res?.error?.message || '读取表情包失败');
        stickers = asArray(res.stickers);
    } catch (err) { onToast?.(err?.message || '读取表情包失败', true); return null; }

    const activeLeases = new Set();
    let closed = false, manageMode = false;
    const notifyChanged = () => { try { safeCatch(onChanged?.()); } catch {} };
    const releaseAll = () => {
        closed = true;
        for (const leaseId of activeLeases) void facade?.intent?.releaseStickerRender?.({ leaseId });
        activeLeases.clear();
    };
    const gridHtml = stickers.length > 0
        ? stickers.map((s, idx) => `<button type="button" class="phone-ios-icon-cell" data-stk-index="${idx}" data-stk-id="${escapeHtmlAttr(s.stickerId)}" title="${escapeHtmlAttr(s.description || '表情')}"><span class="phone-ios-icon-cell-art" data-stk-art="${escapeHtmlAttr(s.stickerId)}">…</span><span class="phone-ios-icon-cell-label">${escapeHtml(s.description || '表情')}</span></button>`).join('')
        : '<div class="phone-ios-row phone-ios-row-empty">暂无自定义表情，点击上方「上传新表情」添加</div>';
    const bodyHtml = `
        <div class="phone-ios-group"><div class="phone-ios-row">
            <span class="phone-ios-row-label">自定义表情（${stickers.length}）</span>
            <div class="phone-ios-row-actions">
                <button type="button" class="phone-ios-mini-btn" data-stk-upload="1">上传新表情</button>
                ${stickers.length > 0 ? '<button type="button" class="phone-ios-mini-btn is-danger" data-stk-manage="1">管理</button>' : ''}
            </div>
        </div></div>
        <div class="phone-ios-group is-scrollable"><div class="phone-ios-icon-grid" data-stk-grid="1">${gridHtml}</div></div>`;

    const sheet = showSettingsSheet({
        title: '表情包', subtitle: '点击表情直接发送', doneText: '完成',
        className: 'phone-settings-page yuzi-pf-sticker-sheet', bodyHtml, container, runtime, onClose: releaseAll,
    });
    if (!sheet) return null;

    const reopenSelf = () => void openPlatformStickerSheet({ facade, conversationId, runtime, container, onSendSticker, onChanged, onToast });

    stickers.forEach((st) => {
        const sid = asText(st?.stickerId, 256);
        if (!sid || typeof facade?.query?.stickerRender !== 'function') return;
        const sel = `[data-stk-art="${cssEsc(sid)}"]`, fb = asText(st?.description, 120) || '表情';
        void facade.query.stickerRender({ stickerId: sid }).then((rendered) => {
            const leaseId = asText(rendered?.render?.leaseId, 256);
            if (closed) { if (leaseId) void facade?.intent?.releaseStickerRender?.({ leaseId }); return; }
            const slot = sheet.overlay.querySelector(sel);
            if (!rendered?.ok || !rendered?.render?.url) {
                if (leaseId) void facade?.intent?.releaseStickerRender?.({ leaseId });
                if (slot) slot.textContent = fb;
                return;
            }
            if (leaseId) activeLeases.add(leaseId);
            if (!slot) return;
            const img = el('img', 'yuzi-pf-sticker-img', { alt: asText(st?.description, 120) });
            img.decoding = 'async';
            img.onerror = () => { if (!closed) slot.textContent = fb; };
            img.src = rendered.render.url;
            slot.replaceChildren(img);
        }).catch(() => { if (!closed) { const slot = sheet.overlay.querySelector(sel); if (slot) slot.textContent = fb; } });
    });

    const uploadBtn = sheet.overlay.querySelector('[data-stk-upload="1"]');
    if (uploadBtn) {
        sheet.bind(uploadBtn, 'click', () => pickImageFiles((files) => {
            if (!files?.length) return;
            sheet.close();
            let uploadSheet = null;
            const dialog = createStickerUploadDialog({
                files, close: () => uploadSheet?.close?.(), save: (items) => facade.intent.saveStickers({ stickers: items }),
                onSaved: () => { onToast?.('表情上传成功', false); notifyChanged(); reopenSelf(); },
            });
            uploadSheet = showSettingsSheet({
                title: files.length === 1 ? '添加表情' : `添加 ${files.length} 个表情`, doneText: '关闭',
                className: 'phone-settings-page yuzi-qq-settings-layer', container, runtime, onClose: () => dialog.dispose(),
            });
            const body = uploadSheet?.overlay?.querySelector('.phone-ios-sheet-body');
            if (!body) { dialog.dispose(); return; }
            dialog.content.querySelectorAll('input, textarea, select').forEach((f) => {
                if (!(f.tagName === 'INPUT' && ['checkbox', 'radio', 'hidden', 'file', 'range'].includes(f.type))) f.classList.add('phone-ios-field');
            });
            const actionBar = el('div', 'phone-ios-row-actions');
            actionBar.style.cssText = 'margin-top:12px;justify-content:flex-end;';
            actionBar.append(...dialog.actions);
            body.append(dialog.content, actionBar);
            dialog.focus();
        }, { maxSizeMB: 8, runtime, onError: (msg) => onToast?.(msg || '选择图片失败', true) }));
    }

    const manageBtn = sheet.overlay.querySelector('[data-stk-manage="1"]');
    const subtitleEl = sheet.overlay.querySelector('.phone-ios-sheet-subtitle');
    if (manageBtn) {
        sheet.bind(manageBtn, 'click', () => {
            manageMode = !manageMode;
            manageBtn.textContent = manageMode ? '退出管理' : '管理';
            if (subtitleEl) subtitleEl.textContent = manageMode ? '点击表情将其删除' : '点击表情直接发送';
            sheet.overlay.querySelectorAll('[data-stk-index]').forEach((c) => c.classList.toggle('is-custom', manageMode));
        });
    }

    sheet.overlay.querySelectorAll('[data-stk-index]').forEach((cell) => {
        sheet.bind(cell, 'click', async () => {
            const st = stickers[Number(cell.getAttribute('data-stk-index'))];
            if (!st?.stickerId) return;
            if (manageMode) {
                const host = getDefaultOverlayContainer(container);
                if (!host) return;
                showConfirmDialog(host, '删除表情', `确定删除表情「${st.description || '未命名'}」吗？`, async () => {
                    const res = await facade.intent.deleteSticker({ stickerId: st.stickerId });
                    if (!res?.ok) { onToast?.(res?.error?.message || '删除表情失败', true); return; }
                    onToast?.('已删除表情', false); notifyChanged(); sheet.close(); reopenSelf();
                }, '删除', '取消', runtime);
                return;
            }
            sheet.close();
            if (typeof onSendSticker === 'function') await onSendSticker(st);
            else if (conversationId) {
                const res = await facade.intent.sendMessage({ conversationId, message: { type: 'sticker', stickerId: st.stickerId, content: st.description || '[表情]' } });
                if (!res?.ok) onToast?.(res?.error?.message || '发送表情失败', true);
            }
        });
    });
    return sheet;
}

export function captureScrollAnchor(scrollEl) {
    if (!scrollEl) return null;
    const scrollTop = Math.max(0, Number(scrollEl.scrollTop) || 0);
    let anchorPostId = '', anchorOffsetTop = 0;
    if (typeof scrollEl.getBoundingClientRect === 'function') {
        const rect = scrollEl.getBoundingClientRect();
        let card = scrollEl.querySelector?.('[data-ux-post-id][data-ux-active-card="1"]') || null;
        if (!card && typeof document !== 'undefined' && document.activeElement && scrollEl.contains(document.activeElement)) {
            card = document.activeElement.closest?.('[data-ux-post-id]') || null;
        }
        if (!card && scrollTop > 0) {
            card = [...(scrollEl.querySelectorAll?.('[data-ux-post-id]') || [])].find((c) => c.getBoundingClientRect().bottom > rect.top + 8) || null;
        }
        const pid = asText(card?.getAttribute?.('data-ux-post-id'), 128);
        if (card && pid) { anchorPostId = pid; anchorOffsetTop = card.getBoundingClientRect().top - rect.top; }
    }
    return { scrollTop, anchorPostId, anchorOffsetTop };
}

export function restoreScrollAnchor(scrollEl, snapshot) {
    if (!scrollEl || !snapshot) return;
    const targetTop = Math.max(0, Number(snapshot.scrollTop) || 0);
    const anchorPostId = asText(snapshot.anchorPostId, 128), anchorOffsetTop = Number(snapshot.anchorOffsetTop);
    const applyOnce = () => {
        if (!scrollEl.isConnected) return;
        if (anchorPostId && Number.isFinite(anchorOffsetTop) && typeof scrollEl.getBoundingClientRect === 'function') {
            const card = scrollEl.querySelector(`[data-ux-post-id="${cssEsc(anchorPostId)}"]`);
            if (card) {
                const delta = (card.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top) - anchorOffsetTop;
                if (Math.abs(delta) > 0.5) scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + delta);
                return;
            }
        }
        scrollEl.scrollTop = targetTop;
    };
    scrollEl.scrollTop = targetTop; applyOnce();
    if (typeof window === 'undefined') return;

    let stopped = false;
    const cleanups = [];
    const cancel = () => { if (stopped) return; stopped = true; while (cleanups.length) { try { cleanups.pop()(); } catch {} } };
    const reapply = () => { if (stopped || !scrollEl.isConnected) cancel(); else applyOnce(); };
    for (const evt of ['wheel', 'touchstart', 'pointerdown']) {
        scrollEl.addEventListener(evt, cancel, { passive: true, once: true });
        cleanups.push(() => scrollEl.removeEventListener(evt, cancel));
    }
    if (typeof requestAnimationFrame === 'function') {
        const r1 = requestAnimationFrame(() => { reapply(); const r2 = requestAnimationFrame(reapply); cleanups.push(() => cancelAnimationFrame(r2)); });
        cleanups.push(() => cancelAnimationFrame(r1));
    }
    scrollEl.querySelectorAll?.('img').forEach((img) => {
        if (img.complete) return;
        img.addEventListener('load', reapply, { once: true });
        img.addEventListener('error', reapply, { once: true });
        cleanups.push(() => { img.removeEventListener('load', reapply); img.removeEventListener('error', reapply); });
    });
    const timer = setTimeout(cancel, 1200);
    cleanups.push(() => clearTimeout(timer));
}

export function openPlatformMediaViewer({
    type = '', kind = '', title = '', caption = '', message = null, url = '',
    imageGenController = null, conversationId = '', runtime = null, container = null, fallbackHost = null, onRegenerated = null, onToast = null,
} = {}) {
    if (typeof document === 'undefined') return null;
    const isVideo = (asText(kind, 16) || asText(type, 16) || (message?.type === 'video' ? 'video' : 'image')) === 'video';
    let currentUrl = asText(url, 4096) || asText(message?.generatedImagePath, 4096);
    const captionText = asText(title, 4000) || asText(caption, 4000) || asText(message?.content, 4000);

    const viewer = el('div', 'yuzi-pf-media-viewer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': isVideo ? '视频查看' : '图片查看' });
    const closeBtn = btn('×', 'yuzi-pf-media-viewer-close', { 'aria-label': '关闭', 'data-pf-media-close': '1' });
    viewer.append(closeBtn);

    let mediaEl = null;
    if (currentUrl) {
        mediaEl = isVideo
            ? Object.assign(el('video', 'yuzi-pf-media-viewer-video'), { controls: true, playsInline: true, src: currentUrl })
            : Object.assign(el('img', 'yuzi-pf-media-viewer-img', { alt: captionText || '图片预览' }), { decoding: 'async', src: currentUrl });
        if (isVideo) mediaEl.addEventListener('click', (e) => e.stopPropagation());
        viewer.append(mediaEl);
    }

    const displayCaption = captionText || (!currentUrl ? (isVideo ? '暂无视频画面描述' : '暂未生成图片画面') : '');
    let captionEl = null;
    if (displayCaption) {
        captionEl = el('div', 'yuzi-pf-media-viewer-caption');
        captionEl.textContent = displayCaption;
        captionEl.addEventListener('click', (e) => e.stopPropagation());
        viewer.append(captionEl);
    }

    let closed = false, unreg = () => {};
    const close = mountPlatformTemporaryOverlay(viewer, {
        fallbackHost: fallbackHost || container || null, statusBarTone: 'light', closeOnEscape: true,
        onClose: () => { closed = true; unreg(); unreg = () => {}; },
    });
    unreg = runtime?.registerCleanup?.(close) || (() => {});
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); close(); });
    viewer.addEventListener('click', (e) => { if (e.target === viewer || (!isVideo && e.target === mediaEl)) close(); });

    if (!isVideo && imageGenController?.isEnabled?.() && conversationId && message?.messageId) {
        const slot = el('div');
        slot.addEventListener('click', (e) => e.stopPropagation());
        viewer.append(slot);
        const renderGenBtn = () => {
            if (closed) return;
            slot.replaceChildren(buildImageGenButton({
                hasImage: Boolean(currentUrl), loading: imageGenController.isLoading(message.messageId),
                label: currentUrl ? '🔄 重新生图' : '✨ AI 生成图片',
                onClick: async () => {
                    renderGenBtn();
                    const res = await imageGenController.generateMessageImage({ conversationId, messageId: message.messageId });
                    const nextPath = asText(res?.result?.message?.generatedImagePath, 4096);
                    if (!closed && res?.ok && nextPath) {
                        currentUrl = nextPath;
                        const nextImg = Object.assign(el('img', 'yuzi-pf-media-viewer-img', { alt: captionText || '图片预览' }), { decoding: 'async', src: currentUrl });
                        if (mediaEl?.parentNode) mediaEl.replaceWith(nextImg);
                        else (captionEl?.parentNode ? captionEl : slot).before(nextImg);
                        mediaEl = nextImg;
                        if (captionEl && !captionText) { captionEl.remove(); captionEl = null; }
                        await onRegenerated?.(res.result);
                    } else if (!res?.ok && res?.error?.message) onToast?.(res.error.message, true);
                    renderGenBtn();
                },
            }));
        };
        renderGenBtn();
    }
    return close;
}

export async function openPlatformMediaLibraryPicker({
    facade, mediaCache = null, library = 'avatar', title = '从图片资料选择', layerClass = '',
    dialogClass = '', gridClass = '', itemClass = '', cancelClass = '', selectedAssetId = '',
    cancelText = '取消', fallbackHost = null, onSelect = null, onToast = null,
} = {}) {
    if (typeof facade?.query?.imageLibrary !== 'function') { onToast?.('当前环境未启用图片资料库', true); return null; }
    let assets = [];
    try {
        const res = await facade.query.imageLibrary({ library });
        assets = res?.ok ? asArray(res.assets) : [];
    } catch (err) { onToast?.(err?.message || '读取图片资料库失败', true); return null; }

    if (!assets.length) {
        onToast?.(library === 'avatar' ? '图片资料库暂无头像，请先从相册上传'
            : library === 'profile-background' ? '图片资料库暂无封面图，请先从相册上传' : '图片资料库暂无聊天背景，请先从相册上传', false);
        return null;
    }
    if (typeof document === 'undefined') return null;

    const cleanDlg = asText(dialogClass, 256), baseDlg = cleanDlg.split(/\s+/)[0] || '';
    const cleanSel = asText(selectedAssetId, 256), resolvedTitle = asText(title, 120) || '从图片资料选择';
    const resolvedItemCls = asText(itemClass, 256) || 'yuzi-pf-sticker-cell';
    const backdrop = el('div', 'yuzi-ux-modal-backdrop', { 'data-pf-media-library-picker': '1' });
    const dialog = el('div', cleanDlg || 'yuzi-ux-modal-card', { role: 'dialog', 'aria-modal': 'true', 'aria-label': resolvedTitle });
    const body = el('div', baseDlg ? `${baseDlg}-body` : 'yuzi-ux-modal-body');
    const heading = el('h3', baseDlg ? `${baseDlg}-title` : 'yuzi-ux-modal-title'); heading.textContent = resolvedTitle;
    const grid = el('div', asText(gridClass, 256) || 'yuzi-pf-sticker-grid', { 'data-pf-media-library-grid': '1' });
    const actions = el('div', baseDlg ? `${baseDlg}-actions` : 'yuzi-ux-modal-actions');
    const cancelBtn = btn(asText(cancelText, 32) || '取消', asText(cancelClass, 256) || (baseDlg ? `${baseDlg}-btn` : 'yuzi-ux-btn'));
    if (baseDlg) cancelBtn.style.gridColumn = '1 / -1';
    actions.append(cancelBtn); body.append(heading, grid); dialog.append(body, actions); backdrop.append(dialog);

    let closed = false;
    const loader = createLibraryLoader({ root: grid, rootMargin: '140px 0px' });
    const fbLeases = new Set();
    const releaseFb = () => { for (const leaseId of fbLeases) try { safeCatch(facade?.intent?.releaseMediaRender?.({ leaseId })); } catch {} fbLeases.clear(); };
    const loadUrl = async (assetId) => {
        if (typeof mediaCache?.loadMedia === 'function') return mediaCache.loadMedia(assetId);
        if (typeof facade?.query?.mediaRender !== 'function') return '';
        try {
            const r = await facade.query.mediaRender({ assetId });
            const leaseId = asText(r?.render?.leaseId, 256), url = asText(r?.render?.url, 4096);
            if (closed || !r?.ok || !url) { if (leaseId) safeCatch(facade?.intent?.releaseMediaRender?.({ leaseId })); return ''; }
            if (leaseId) fbLeases.add(leaseId);
            return url;
        } catch { return ''; }
    };
    const close = mountPlatformTemporaryOverlay(backdrop, {
        layerClass, fallbackHost, closeOnEscape: true,
        onClose: () => { closed = true; loader.dispose(); releaseFb(); },
    });
    cancelBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

    assets.forEach((asset) => {
        const assetId = asText(asset?.assetId, 256);
        if (!assetId) return;
        const selected = Boolean(cleanSel && assetId === cleanSel);
        const item = btn('', `${resolvedItemCls}${selected ? ' is-selected' : ''}`, { 'data-pf-library-asset': assetId, ...(selected ? { 'aria-pressed': 'true' } : {}) });
        item.addEventListener('click', () => { close(); safeCatch(Promise.resolve(onSelect?.(assetId, asset))); });
        grid.append(item);
        loader.loadWhenVisible(item, async () => {
            if (closed || !item.isConnected) return;
            const url = await loadUrl(assetId);
            if (closed || !url || !item.isConnected) return;
            const img = Object.assign(el('img', '', { alt: asText(asset?.name, 120) }), { decoding: 'async', src: url });
            item.replaceChildren(img);
            try { await img.decode?.(); } catch {}
        });
    });
    return close;
}

export function openPlatformCall({
    facade, scopeId = '', platform = 'wechat', conversation, hostEl, mode = 'voice',
    selfName = '我', storyTime = '', renderAvatar = null, onFinished = null, onToast = null,
} = {}) {
    if (!conversation?.conversationId) { onToast?.('未选择通话会话', true); return { dispose() {} }; }
    if (conversation.kind === 'group') { onToast?.('群聊暂不支持发起单人通话'); return { dispose() {} }; }
    const targetHost = hostEl || getDefaultOverlayContainer(null);
    if (!targetHost && !getPhoneTemporaryLayerHost()) { onToast?.('当前界面无法打开通话浮层', true); return { dispose() {} }; }
    let avatarNode = null;
    try { avatarNode = typeof renderAvatar === 'function' ? (renderAvatar(conversation, { selfName }) || null) : null; } catch {}
    return launchVoiceVideoCall({
        hostEl: targetHost, platform: normalizeMessagingPlatform(platform),
        scopeId: asText(scopeId, 512) || asText(conversation?.scopeId, 512), conversation,
        mode: mode === 'video' ? 'video' : 'voice', avatarNode, facade,
        storyTime: asText(storyTime, 128) || asText(conversation?.lastMessage?.storyTime, 128),
        onFinished: (record) => { void onFinished?.(record); },
    }) || { dispose() {} };
}

export function openPlatformMessageActionSheet({
    facade, scopeId = '', platform = 'wechat', conversation, message, allMessages = [],
    selfName = '我', resolvePersonName = null, runtime = null, container = null, onReply = null, onUpdated = null, onToast = null, extraActions = [],
} = {}) {
    const cid = asText(conversation?.conversationId, 256), mid = asText(message?.messageId, 256);
    if (!cid || !mid) return null;
    const resolvedScope = asText(scopeId, 512) || asText(conversation?.scopeId, 512);
    const msgType = asText(message?.type, 32) || 'text';
    const isSystem = message?.senderType === 'system' || message?.senderId === '__system__' || msgType === 'system';
    const isRecalled = msgType === 'recalled', isSelf = message?.senderType === 'self' || message?.senderId === SELF_ID;
    const actions = [];

    if (!isSystem && !isRecalled && typeof onReply === 'function') actions.push({ label: '回复 / 引用', onSelect: () => onReply(message) });
    if (!isRecalled) {
        actions.push({
            label: '复制内容',
            onSelect: async () => {
                const t = messageCopyText(message);
                if (!t) { onToast?.('该消息无可复制文字', true); return; }
                const ok = await copyTextToClipboard(t);
                onToast?.(ok ? '已复制' : '复制失败', !ok);
            },
        });
    }
    if (!isSystem && !isRecalled && EDITABLE_MESSAGE_TYPES.has(msgType)) {
        actions.push({
            label: msgType === 'transfer' ? '编辑转账备注' : '编辑消息',
            onSelect: () => openPlatformEditMessageSheet({
                facade, conversation, message, runtime, container, onToast,
                onUpdated: (updatedMsg) => onUpdated?.({ reason: 'message-edited', message: updatedMsg }),
            }),
        });
    }
    if (isSelf && !isSystem && !isRecalled) {
        actions.push({
            label: '撤回消息',
            onSelect: async () => {
                try {
                    const res = await facade.intent.recallMessage({ conversationId: cid, messageId: mid });
                    if (!res?.ok) { onToast?.(res?.error?.message || '撤回失败', true); return; }
                    onToast?.('已撤回消息', false);
                    await onUpdated?.({ reason: 'message-recalled', result: res.result });
                } catch (err) { onToast?.(err?.message || '撤回失败', true); }
            },
        });
    }
    if (!isSystem && !isRecalled) {
        actions.push({
            label: '给正文角色看',
            onSelect: () => showChatMessagesToStory({ platform, conversation, messages: [message], selfName, scopeId: resolvedScope, resolvePersonName, onToast }),
        });
        if (asArray(allMessages).length > 0) {
            actions.push({
                label: '多选给正文看',
                onSelect: () => openShowToStoryMultiPicker({
                    platform, conversation, allMessages, initialMessageId: mid, selfName, scopeId: resolvedScope, resolvePersonName, runtime, container, onToast,
                }),
            });
        }
    }
    for (const extra of asArray(extraActions)) {
        if (extra?.label && typeof extra.onSelect === 'function') actions.push({ label: String(extra.label), danger: extra.danger === true, onSelect: () => extra.onSelect(message) });
    }
    actions.push({
        label: '删除消息', danger: true,
        onSelect: () => {
            const host = getDefaultOverlayContainer(container);
            if (!host) return;
            showConfirmDialog(host, '删除消息', '确定删除这条消息吗？删除后无法恢复。', async () => {
                try {
                    const res = await facade.intent.deleteMessages({ conversationId: cid, messageIds: [mid] });
                    if (!res?.ok) { onToast?.(res?.error?.message || '删除消息失败', true); return; }
                    onToast?.('已删除消息', false);
                    await onUpdated?.({ reason: 'messages-deleted', messageIds: [mid], result: res.result });
                } catch (err) { onToast?.(err?.message || '删除消息失败', true); }
            }, '删除', '取消', runtime);
        },
    });
    const full = messageCopyText(message), preview = full.slice(0, 32);
    return showSettingsActionSheet({
        title: preview ? `消息操作 · “${preview}${full.length > 32 ? '…' : ''}”` : '消息操作',
        className: 'phone-settings-page yuzi-pf-action-sheet-layer', actions, runtime,
    });
}

export async function addOrMigratePrivateContact({
    facade, name, targetPlatform = QQ_PLATFORM_ID, container = null, onToast = null, scopeId, current = () => true,
} = {}) {
    const cleanName = asText(name, 256), target = normalizeMessagingPlatform(targetPlatform);
    if (!cleanName) return { ok: false, reason: 'empty', error: { message: '请输入联系人姓名' } };

    let existing = null;
    if (typeof facade?.query?.conversations === 'function') {
        try {
            const listRes = await facade.query.conversations({ kind: 'private', formalName: cleanName });
            if (listRes?.ok === false) return listRes;
            const matches = asArray(listRes?.conversations).filter((c) => c?.kind === 'private' && !c?.assistantCharacterId && asText(c?.formalName, 256) === cleanName);
            if (matches.length > 1) return { ok: false, error: { message: '有多位同名联系人，请到资料页操作' } };
            existing = matches[0];
        } catch { return { ok: false, error: { message: '读取联系人失败，请重试' } }; }
    }

    if (!current()) return { ok: false, cancelled: true };
    if (existing && normalizeMessagingPlatform(existing.platform) !== target) {
        const other = normalizeMessagingPlatform(existing.platform);
        const otherLabel = resolveMessagingPlatformLabel(other), targetLabel = resolveMessagingPlatformLabel(target);
        const shellHost = getPhoneTemporaryLayerHost();
        const mountRoot = (shellHost && (!container || shellHost.parentElement?.contains?.(container))) ? shellHost : getDefaultOverlayContainer(container);
        if (!mountRoot) {
            onToast?.(`联系人已在${otherLabel}，当前无法打开迁移确认框`, true);
            return { ok: false, cancelled: true, existingPlatform: other };
        }
        const confirmed = await new Promise((resolve) => {
            let settled = false;
            const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
            try {
                showConfirmDialog(
                    mountRoot, `联系人已在${otherLabel}`,
                    `是否将“${cleanName}”从 ${otherLabel} ${['removed', 'readonly'].includes(existing.status) ? '重新加为好友并' : ''}迁移到 ${targetLabel}？迁移后将从 ${otherLabel} 列表移出，原有聊天记录保留。`,
                    () => finish(true), `迁移到${targetLabel}`, '取消', null, { onCancel: () => finish(false) },
                );
            } catch { finish(false); }
        });
        if (!confirmed || !current()) return { ok: false, cancelled: true, existingPlatform: other };

        if (['removed', 'readonly', 'contact'].includes(existing.status)) {
            const restore = await facade?.intent?.createPrivateConversation?.({ name: existing.formalName || cleanName, platform: target, scopeId });
            if (restore && !restore.ok) return restore;
        }
        if (!current()) return { ok: false, cancelled: true };
        const move = await facade?.intent?.updateConversationPlatform?.({ conversationId: existing.conversationId, platform: target, scopeId });
        if (move && !move.ok) return move;
        return { ok: true, migrated: true, created: false, person: existing, fromPlatform: other, conversation: move?.result?.conversation || move?.conversation || { ...existing, platform: target } };
    }

    const res = await facade?.intent?.createPrivateConversation?.({ name: cleanName, platform: target, scopeId });
    if (!res?.ok) return res || { ok: false, error: { message: '添加联系人失败' } };
    return { ok: true, migrated: false, created: res.result?.created !== false, person: res.result?.person, conversation: res.result?.conversation || res.conversation };
}
