/**
 * Unified Presence & Realistic Reply Pacing Engine across all 5 messaging apps.
 *
 * - Controlled by global toggle `pacingEnabled` (default false to keep classic instant mode intact).
 * - Strict 0-overhead guard: when `pacingEnabled !== true`, skips all presence writes, timer scheduling,
 *   deferred wakeups, and realistic pacing prompt injection.
 * - Strict live-status guard: `patchConversationActivity` is NEVER written unless `liveStatusWorldbookEnabled === true`.
 * - Hybrid mode:
 *   1. Online / short delay: 3 tiers (`instant` 2-4s, `normal` 6-15s, `busy` 20-45s) deducting API latency,
 *      with read-receipt -> typing indicator -> staggered bubble reveal (1.2-2.8s per bubble).
 *   2. Offline / unread (`[unread|状态|轮数]`): non-blocking, stays unread until story advances 1-2+ turns.
 *      Extra user messages and poke/tickle stay silent in unread queue (0 API calls, never wake).
 *      Only Voice/Video calls or explicit manual "请求回复" attempt to wake an offline character.
 * - Platform-authentic UI helpers for QQ / 微信 / LINE / WhatsApp / KakaoTalk.
 */

import {
    getConversationActivity,
    getConversationPresence,
    getCurrentStoryFloor,
    getGlobalUxSettings,
    listDeferredConversations,
    patchConversationActivity,
    patchConversationPresence,
} from '../storage/ux-state-store.js';
const REALISTIC_PACING_PROMPT_RULE = [
    '【拟真回复节奏（本轮额外允许的协议扩展）】',
    '在遵循上述 <qq> 格式的前提下，本轮私聊额外支持以下节奏指令（请结合故事时间、人物性格与当下处境选择）：',
    '- 秒回（正看着手机/热恋/急事）：首行可写 [pace|instant] 后再写消息；',
    '- 日常随手回（6~15秒）：首行可写 [pace|normal]（或省略）后再写消息；',
    '- 手头在忙稍后回（20~45秒，如洗澡/结账/开小差）：首行可写 [pace|busy|状态短语] 后再写消息；',
    '- 此刻没看手机 / 离线（睡觉、上课、开会、工作无法看手机）：<qq> 块内只输出一行 [unread|状态短语|延后正文轮数(1或2)]，例如 [unread|睡觉中|2] 或 [unread|开会中|1]，不要发送消息文本，用于代替普通回复；',
    '- 已读不回（看了消息但不想回/生气）：<qq> 块内只输出一行 [read]。',
].join('\n');

const REALISTIC_PACING_ACTIVE_CHAT_RULE = [
    '【拟真回复节奏 · 当前正在实时热聊中（本轮额外允许的协议扩展）】',
    '对方刚刚才在线回复过你（或刚结束通话），此刻正拿着手机在聊天框里和你实时对话：',
    '- 请保持在线连贯回复，优先在消息前使用 [pace|instant] 或 [pace|normal]；手头偶有小事可用 [pace|busy|状态短语]；',
    '- 严禁无征兆突然输出 [unread|...] 失联；若剧情上临时真有急事必须离开，请先发一条自然的告别消息（如“老师来了先不聊了”）再结束本轮；',
    '- 若因剧情被惹生气想已读不回，仍可单行输出 [read]。',
].join('\n');

const DEFAULT_ACTIVE_LIVE_CHAT_MINUTES = 10;

const sendStartedAtByKey = new Map();
const hiddenMessageRevealAt = new Map(); // `${scopeId}\0${messageId}` -> timestamp ms
const activeTimersByConv = new Map(); // `${scopeId}\0${conversationId}` -> Set<timerId>
const liveTypingByConv = new Map(); // `${scopeId}\0${conversationId}` -> boolean
const liveChatTouchByConv = new Map(); // `${scopeId}\0${conversationId}` -> { at: number, floor: number }
const renderCallbacks = new Set();

function convKey(scopeId, conversationId) {
    return `${String(scopeId || '__default_scope__')}\u0000${String(conversationId || '')}`;
}

function msgKey(scopeId, messageId) {
    return `${String(scopeId || '__default_scope__')}\u0000${String(messageId || '')}`;
}

function randomBetween(min, max) {
    return Math.round(min + Math.random() * Math.max(0, max - min));
}

function clockHHMM(storyTime = '') {
    const m = /(\d{2}:\d{2})/.exec(String(storyTime || ''));
    if (m) return m[1];
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function notifyPacingRender(payload = {}) {
    for (const fn of [...renderCallbacks]) {
        try { fn(payload); } catch { /* isolate UI subscribers */ }
    }
}

export function subscribePacingUpdates(listener) {
    if (typeof listener !== 'function') return () => {};
    renderCallbacks.add(listener);
    return () => renderCallbacks.delete(listener);
}

function scheduleTimer(scopeId, conversationId, ms, fn) {
    const key = convKey(scopeId, conversationId);
    let bag = activeTimersByConv.get(key);
    if (!bag) {
        bag = new Set();
        activeTimersByConv.set(key, bag);
    }
    const id = setTimeout(() => {
        bag.delete(id);
        fn();
    }, Math.max(0, ms));
    bag.add(id);
    return id;
}

export function clearPacingTimers(scopeId, conversationId) {
    const key = convKey(scopeId, conversationId);
    const bag = activeTimersByConv.get(key);
    if (bag) {
        for (const id of bag) clearTimeout(id);
        bag.clear();
    }
    liveTypingByConv.delete(key);
}

export function revealConversationPacingNow(scopeId, conversationId) {
    clearPacingTimers(scopeId, conversationId);
    const prefix = `${String(scopeId || '__default_scope__')}\u0000`;
    let revealed = false;
    for (const key of [...hiddenMessageRevealAt.keys()]) {
        if (key.startsWith(prefix)) {
            hiddenMessageRevealAt.delete(key);
            revealed = true;
        }
    }
    if (revealed) notifyPacingRender({ scopeId, conversationId, phase: 'revealed' });
    return revealed;
}

export function isPacingTyping(scopeId, conversationId) {
    return liveTypingByConv.get(convKey(scopeId, conversationId)) === true;
}

export function isMessageHiddenByPacing(scopeId, messageId) {
    if (!messageId) return false;
    const revealAt = hiddenMessageRevealAt.get(msgKey(scopeId, messageId));
    if (!revealAt) return false;
    if (Date.now() >= revealAt) {
        hiddenMessageRevealAt.delete(msgKey(scopeId, messageId));
        return false;
    }
    return true;
}

export function filterMessagesForPacing(scopeId, messages = []) {
    if (!Array.isArray(messages) || !messages.length) return [];
    const now = Date.now();
    return messages.filter((m) => {
        if (!m?.messageId) return true;
        const key = msgKey(scopeId, m.messageId);
        const revealAt = hiddenMessageRevealAt.get(key);
        if (!revealAt) return true;
        if (now >= revealAt) {
            hiddenMessageRevealAt.delete(key);
            return true;
        }
        return false;
    });
}

export function getHiddenCountForConversation(scopeId, messages = []) {
    if (!Array.isArray(messages)) return 0;
    const now = Date.now();
    let count = 0;
    for (const m of messages) {
        const revealAt = m?.messageId ? hiddenMessageRevealAt.get(msgKey(scopeId, m.messageId)) : 0;
        if (revealAt && now < revealAt) count += 1;
    }
    return count;
}

/**
 * Mark send timestamp and determine whether the message should be sent silently
 * (i.e. character is currently offline / deferred; never wake on regular messages or pokes!).
 */
export function prepareOutgoingSend(scopeId, conversationId, { isPoke = false, forceWake = false } = {}) {
    const ux = getGlobalUxSettings();
    // If previous AI bubbles were still staggered-hidden while user replies again, reveal them immediately.
    if (hiddenMessageRevealAt.size > 0 || activeTimersByConv.size > 0) {
        revealConversationPacingNow(scopeId, conversationId);
    }
    if (!ux.pacingEnabled) {
        return { silent: false, deferred: null };
    }
    const presence = getConversationPresence(scopeId, conversationId);
    if (forceWake) {
        if (presence.deferred) {
            patchConversationPresence(scopeId, conversationId, {
                deferred: null,
                status: 'online',
                statusText: '在线',
            });
        }
        sendStartedAtByKey.set(convKey(scopeId, conversationId), Date.now());
        return { silent: false, deferred: null };
    }
    if (presence.deferred) {
        // Offline / not looking at phone: BOTH regular multi-messages AND poke/tickle stay silent!
        return { silent: true, deferred: presence.deferred, isPoke };
    }
    sendStartedAtByKey.set(convKey(scopeId, conversationId), Date.now());
    return { silent: false, deferred: null };
}

/**
 * Apply an AI pacing result after reply commits.
 * Supports:
 * - `unread`: character is offline/busy, defer reply until story floor advances.
 * - `read`: read without reply (已读不回).
 * - `reply`: stagger bubble reveal according to `tier` (`instant` | `normal` | `busy`), deducting API latency.
 */
export function applyReplyPacingResult(scopeId, conversationId, result = {}) {
    const ux = getGlobalUxSettings();
    if (!ux.pacingEnabled) {
        clearPacingTimers(scopeId, conversationId);
        return;
    }
    const storyTime = String(result.storyTime || '');
    const latestSelfSeq = Math.max(0, Math.trunc(Number(result.latestSelfSeq) || 0));
    const replyMessages = Array.isArray(result.replyMessages) ? result.replyMessages : [];
    const tier = ['instant', 'normal', 'busy'].includes(result.tier) ? result.tier : 'normal';
    const key = convKey(scopeId, conversationId);

    if (result.outcome === 'unread') {
        clearPacingTimers(scopeId, conversationId);
        liveChatTouchByConv.delete(key);
        const currentFloor = getCurrentStoryFloor();
        const deferTurns = Math.max(1, Math.min(3, Math.trunc(Number(result.deferTurns) || 1)));
        const statusText = String(result.statusText || '忙碌中').trim().slice(0, 32) || '忙碌中';
        const isOffline = /睡|关机|离线|休息|没电/.test(statusText);
        patchConversationPresence(scopeId, conversationId, {
            status: isOffline ? 'offline' : 'busy',
            statusText,
            lastSeenTime: clockHHMM(storyTime),
            deferred: {
                statusText,
                reason: String(result.reason || statusText).slice(0, 120),
                createdAtFloor: currentFloor,
                unlockAtFloor: currentFloor + deferTurns,
                createdAtMs: Date.now(),
            },
        });
        if (ux.liveStatusWorldbookEnabled === true) {
            patchConversationActivity(scopeId, conversationId, {
                deferredFloor: currentFloor,
                readUnrepliedFloor: null,
            });
        }
        notifyPacingRender({ scopeId, conversationId, phase: 'unread' });
        return;
    }

    if (result.outcome === 'read') {
        clearPacingTimers(scopeId, conversationId);
        patchConversationPresence(scopeId, conversationId, {
            status: 'online',
            statusText: '在线',
            lastSeenTime: clockHHMM(storyTime),
            readUpToSeq: Math.max(latestSelfSeq, getConversationPresence(scopeId, conversationId).readUpToSeq),
            deliveredUpToSeq: Math.max(latestSelfSeq, getConversationPresence(scopeId, conversationId).deliveredUpToSeq),
            deferred: null,
        });
        if (ux.liveStatusWorldbookEnabled === true) {
            patchConversationActivity(scopeId, conversationId, {
                deferredFloor: null,
            });
        }
        notifyPacingRender({ scopeId, conversationId, phase: 'read-no-reply' });
        return;
    }

    // Standard reply with messages: stamp active online live-chat touch so character won't suddenly ghost mid-chat!
    const replyFloorNow = getCurrentStoryFloor();
    const replyAtNow = Date.now();
    liveChatTouchByConv.set(key, { at: replyAtNow, floor: replyFloorNow });
    if (ux.liveStatusWorldbookEnabled === true) {
        patchConversationActivity(scopeId, conversationId, {
            deferredFloor: null,
            readUnrepliedFloor: null,
            lastOnlineReplyAt: replyAtNow,
            lastOnlineReplyFloor: replyFloorNow,
        });
    }
    if (!replyMessages.length) {
        clearPacingTimers(scopeId, conversationId);
        patchConversationPresence(scopeId, conversationId, {
            status: 'online',
            statusText: String(result.statusText || '在线 - 5G').slice(0, 32),
            lastSeenTime: clockHHMM(storyTime),
            readUpToSeq: Math.max(latestSelfSeq, getConversationPresence(scopeId, conversationId).readUpToSeq),
            deliveredUpToSeq: Math.max(latestSelfSeq, getConversationPresence(scopeId, conversationId).deliveredUpToSeq),
            deferred: null,
        });
        notifyPacingRender({ scopeId, conversationId, phase: 'delivered' });
        return;
    }

    // Pacing enabled: calculate remaining delay deducting actual API latency!
    clearPacingTimers(scopeId, conversationId);
    const startedAt = sendStartedAtByKey.get(key) || Date.now();
    sendStartedAtByKey.delete(key);
    const apiElapsedMs = Math.max(0, Date.now() - startedAt);

    let targetInitialMs;
    if (tier === 'instant') targetInitialMs = randomBetween(2000, 3800);
    else if (tier === 'busy') targetInitialMs = randomBetween(20000, 40000);
    else targetInitialMs = randomBetween(6000, 14000);

    // Allow preview speedup override for automated tests without affecting production UX
    const speedScale = typeof globalThis.__YUZI_PACING_TIME_SCALE__ === 'number'
        && globalThis.__YUZI_PACING_TIME_SCALE__ > 0
        ? globalThis.__YUZI_PACING_TIME_SCALE__
        : 1;

    const remainingWaitMs = Math.round(Math.max(600, targetInitialMs - apiElapsedMs) * speedScale);
    const typingPreMs = Math.round(
        (tier === 'instant' ? randomBetween(1100, 1800) : randomBetween(1800, 3200)) * speedScale,
    );
    const readWaitMs = Math.max(200, remainingWaitMs - typingPreMs);

    // Mark delivered (unread) first
    const curPresence = getConversationPresence(scopeId, conversationId);
    patchConversationPresence(scopeId, conversationId, {
        status: tier === 'busy' ? 'busy' : 'online',
        statusText: String(result.statusText || (tier === 'busy' ? '手头有点忙' : '在线 - 5G')).slice(0, 32),
        deliveredUpToSeq: Math.max(latestSelfSeq, curPresence.deliveredUpToSeq),
        deferred: null,
    });

    // Compute per-bubble reveal timestamps
    const now = Date.now();
    let cursorMs = now + readWaitMs + typingPreMs;
    const schedule = replyMessages.map((msg, idx) => {
        if (idx > 0) {
            const len = String(msg.content || '').length;
            const gap = Math.round(Math.min(2800, Math.max(1200, 1100 + len * 35)) * speedScale);
            cursorMs += gap;
        }
        const revealAt = cursorMs;
        if (msg?.messageId) hiddenMessageRevealAt.set(msgKey(scopeId, msg.messageId), revealAt);
        return { msg, revealAt };
    });

    // Phase 1 -> Read receipt + Typing starts
    scheduleTimer(scopeId, conversationId, readWaitMs, () => {
        patchConversationPresence(scopeId, conversationId, {
            status: 'online',
            statusText: '在线 - 5G',
            lastSeenTime: clockHHMM(storyTime),
            readUpToSeq: Math.max(latestSelfSeq, getConversationPresence(scopeId, conversationId).readUpToSeq),
        });
        liveTypingByConv.set(key, true);
        notifyPacingRender({ scopeId, conversationId, phase: 'typing' });
    });

    // Phase 2 -> Staggered bubble reveal
    schedule.forEach((item, idx) => {
        const delay = Math.max(0, item.revealAt - Date.now());
        scheduleTimer(scopeId, conversationId, delay, () => {
            if (item.msg?.messageId) hiddenMessageRevealAt.delete(msgKey(scopeId, item.msg.messageId));
            const isLast = idx === schedule.length - 1;
            if (isLast) {
                liveTypingByConv.delete(key);
                patchConversationPresence(scopeId, conversationId, {
                    status: 'online',
                    statusText: '在线 - 5G',
                    lastSeenTime: clockHHMM(storyTime),
                });
            }
            notifyPacingRender({ scopeId, conversationId, phase: isLast ? 'done' : 'bubble' });
        });
    });
}

/**
 * Called whenever the main SillyTavern story advances a turn (or via preview "推进 1 轮正文").
 * Wakes up any deferred offline contacts whose `unlockAtFloor <= currentFloor`.
 */
export async function processDeferredWakeupsOnStoryFloor(scopeId, facade, currentFloor = getCurrentStoryFloor()) {
    if (getGlobalUxSettings().pacingEnabled !== true) return [];
    const deferredList = listDeferredConversations(scopeId);
    if (!deferredList.length) return [];
    const woken = [];
    for (const item of deferredList) {
        const unlockFloor = Number(item.presence?.deferred?.unlockAtFloor || 0);
        if (currentFloor >= unlockFloor) {
            patchConversationPresence(scopeId, item.conversationId, {
                status: 'online',
                statusText: '刚刚上线',
                deferred: null,
            });
            woken.push(item.conversationId);
            try {
                await facade?.intent?.retryRequest?.({ conversationId: item.conversationId });
            } catch { /* ignore individual retry error */ }
        }
    }
    if (woken.length) notifyPacingRender({ scopeId, phase: 'story-wakeup', conversationIds: woken });
    return woken;
}

/**
 * Platform-authentic presence display rules (strictly matching real-world app conventions!).
 */
export function getPresenceUiForPlatform(platform, presence, { isTyping = false, defaultOnlineLabel = '在线 - 5G', pacingEnabled = getGlobalUxSettings().pacingEnabled } = {}) {
    if (!pacingEnabled) {
        if (platform === 'wechat' || platform === 'line' || platform === 'kakaotalk') {
            return { showHeaderSub: false, headerSub: '', titleOverride: '', dotColor: '' };
        }
        if (platform === 'whatsapp') {
            return { showHeaderSub: true, headerSub: '在线', titleOverride: '', dotColor: '#25D366' };
        }
        return { showHeaderSub: true, headerSub: defaultOnlineLabel, titleOverride: '', dotColor: '' };
    }
    const status = presence?.status || 'online';
    const text = presence?.statusText || '';
    if (platform === 'wechat') {
        // Real WeChat NEVER exposes online/offline; only swaps header title to "对方正在输入..."
        return {
            showHeaderSub: false,
            headerSub: '',
            titleOverride: isTyping ? '对方正在输入...' : '',
            dotColor: '',
        };
    }
    if (platform === 'line' || platform === 'kakaotalk') {
        // Real LINE & KakaoTalk do NOT show online/offline presence in chat header
        return {
            showHeaderSub: false,
            headerSub: '',
            titleOverride: '',
            dotColor: '',
        };
    }
    if (platform === 'whatsapp') {
        if (isTyping) {
            return { showHeaderSub: true, headerSub: '正在输入…', titleOverride: '', dotColor: '#25D366' };
        }
        if (presence?.deferred || status === 'offline' || status === 'busy' || status === 'away') {
            const seen = presence?.lastSeenTime ? `最后上线于 ${presence.lastSeenTime}` : (text || '离线');
            return { showHeaderSub: true, headerSub: seen, titleOverride: '', dotColor: '#8696A0' };
        }
        return { showHeaderSub: true, headerSub: '在线', titleOverride: '', dotColor: '#25D366' };
    }
    // QQ: rich presence dot + status label
    if (isTyping) {
        return { showHeaderSub: true, headerSub: '对方正在输入…', titleOverride: '', dotColor: '#22C55E' };
    }
    const dotMap = {
        online: '#22C55E',
        busy: '#EF4444',
        away: '#F59E0B',
        offline: '#9CA3AF',
    };
    const labelMap = {
        online: text || defaultOnlineLabel,
        busy: text || '忙碌中',
        away: text || '离开',
        offline: text || '离线',
    };
    return {
        showHeaderSub: true,
        headerSub: labelMap[status] || defaultOnlineLabel,
        titleOverride: '',
        dotColor: dotMap[status] || '#22C55E',
    };
}

/**
 * Precompute the highest sequence number among non-self messages so callers
 * rendering long message streams can check read receipts in O(1) per bubble.
 */
export function getLatestNonSelfMessageSequence(allMessages = []) {
    if (!Array.isArray(allMessages) || !allMessages.length) return Number.NEGATIVE_INFINITY;
    let maxSeq = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < allMessages.length; i += 1) {
        const m = allMessages[i];
        if (!m || m.senderType === 'self' || m.senderId === '__self__') continue;
        const s = Number(m.sequence || 0);
        if (Number.isFinite(s) && s > maxSeq) maxSeq = s;
    }
    return maxSeq;
}

/**
 * Platform-authentic read receipt state for user's own sent messages.
 * `allMessagesOrLatestNpcSeq` accepts either the full message array or a
 * precomputed number from `getLatestNonSelfMessageSequence()`.
 */
export function getSelfMessageReceiptState(platform, msg, presence, allMessagesOrLatestNpcSeq = []) {
    const ux = getGlobalUxSettings();
    const seq = Math.max(0, Math.trunc(Number(msg?.sequence) || 0));
    const latestNpcSeq = typeof allMessagesOrLatestNpcSeq === 'number'
        ? allMessagesOrLatestNpcSeq
        : getLatestNonSelfMessageSequence(allMessagesOrLatestNpcSeq);
    const hasLaterNpcReply = latestNpcSeq > seq;
    const isRead = !ux.pacingEnabled
        ? (hasLaterNpcReply || !presence?.deferred)
        : (hasLaterNpcReply || (seq > 0 && seq <= Number(presence?.readUpToSeq || 0)));
    const isOffline = Boolean(presence?.deferred) || presence?.status === 'offline';

    if (platform === 'line') {
        return { showReadLabel: isRead, label: isRead ? '已读' : '' };
    }
    if (platform === 'kakaotalk') {
        // Yellow "1" stays next to bubble while unread, vanishes the instant contact reads it!
        return { showUnreadOne: !isRead, unreadNumber: isRead ? '' : '1' };
    }
    if (platform === 'whatsapp') {
        if (isRead) return { ticks: 'double-blue' };
        if (isOffline) return { ticks: 'single-gray' };
        return { ticks: 'double-gray' };
    }
    return { none: true };
}

/**
 * 标记刚通过实时对话或音视频通话在线互动过，用于防止热聊中途或挂断通话后 5 秒突然被判离线失联。
 */
export function recordActiveOnlineTouch(scopeId, conversationId) {
    if (!scopeId || !conversationId) return;
    const ux = getGlobalUxSettings();
    if (ux.pacingEnabled !== true) return;
    const now = Date.now();
    const floor = getCurrentStoryFloor();
    liveChatTouchByConv.set(convKey(scopeId, conversationId), { at: now, floor });
    if (ux.liveStatusWorldbookEnabled === true) {
        patchConversationActivity(scopeId, conversationId, {
            deferredFloor: null,
            lastOnlineReplyAt: now,
            lastOnlineReplyFloor: floor,
        });
    }
}

/**
 * 判断当前会话是否处于“同一正文回合且刚在线互动过”的实时热聊保护窗口内。
 */
export function isInActiveLiveChat(scopeId, conversationId, nowMs = Date.now()) {
    if (!scopeId || !conversationId) return false;
    const ux = getGlobalUxSettings();
    if (ux.pacingEnabled !== true) return false;
    const minutes = Number.isFinite(Number(ux.liveChatWindowMinutes))
        ? Math.max(0, Math.min(60, Math.trunc(Number(ux.liveChatWindowMinutes))))
        : DEFAULT_ACTIVE_LIVE_CHAT_MINUTES;
    if (minutes <= 0) return false;
    const presence = getConversationPresence(scopeId, conversationId);
    if (presence?.deferred) return false;
    const mem = liveChatTouchByConv.get(convKey(scopeId, conversationId));
    let lastAt = Number(mem?.at) || 0;
    let lastFloor = Number.isInteger(mem?.floor) ? mem.floor : null;
    if ((!lastAt || lastFloor === null) && ux.liveStatusWorldbookEnabled === true) {
        const act = getConversationActivity(scopeId, conversationId);
        lastAt = Number(act.lastOnlineReplyAt) || 0;
        lastFloor = act.lastOnlineReplyFloor;
    }
    if (!lastAt || lastFloor === null) return false;
    const currentFloor = getCurrentStoryFloor();
    if (lastFloor !== currentFloor) return false;
    return (nowMs - lastAt) <= minutes * 60 * 1000;
}

export function buildRealisticPacingPromptRule(scopeId, conversationId) {
    if (getGlobalUxSettings().pacingEnabled !== true) return '';
    return isInActiveLiveChat(scopeId, conversationId)
        ? REALISTIC_PACING_ACTIVE_CHAT_RULE
        : REALISTIC_PACING_PROMPT_RULE;
}
