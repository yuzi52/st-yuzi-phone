/**
 * Live Phone Status + Anti-Omniscience Worldbook Builder & Per-Conversation Read/Unread Divider.
 *
 * Design guarantees (0 extra API cost, deterministic pure functions):
 * 1. Blue-light constant 3-rule header (Anti-omniscience + Anti-hijack + No-repeat-vibration)
 *    protects ALL 5 messaging apps in a single shared Worldbook entry.
 * 2. Floor-delta lifecycle (`delta = Math.max(0, currentFloor - eventFloor)`):
 *    - `delta === 0` (exact turn arrived, not DND, not muted, no >=12h time jump): `【新震动】` (1 turn only!)
 *    - `1 <= delta <= quietTurns`: `【静默未读】` (strictly forbids vibration/ring descriptions)
 *    - `delta > quietTurns`: omitted from live status overview (0 Token bloat)
 *    - Non-destructive formula survives SillyTavern Swipe / Regenerate / Delete-floor rollback cleanly.
 * 3. Overview NEVER leaks chat message bodies (lock-screen perspective only: app + sender + count),
 *    preserving green-light Token savings and preventing bystander mind-reading.
 * 4. Platform-authentic read receipts: LINE / WhatsApp / KakaoTalk expose read receipts; 微信 / QQ do not.
 *    Group chats never trigger "已读未回" unless someone explicitly `@user` / `@all`.
 */

import { asText } from '../../utils/value-coercion.js';
import {
    KAKAOTALK_PLATFORM_ID,
    LINE_PLATFORM_ID,
    normalizeMessagingPlatform,
    resolveMessagingPlatformLabel,
    WHATSAPP_PLATFORM_ID,
} from '../platforms.js';

const SELF_ID = '__self__';
const READ_RECEIPT_PLATFORMS = new Set([LINE_PLATFORM_ID, WHATSAPP_PLATFORM_ID, KAKAOTALK_PLATFORM_ID]);
const MAX_OVERVIEW_STATUS_ROWS = 3;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

export const UNREAD_DIVIDER_LINE = '--- 以上消息主角已读；以下为尚未查看的新消息（主角尚不知晓内容） ---';

function parseClockTimestampMs(storyTime) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(asText(storyTime, 64));
    if (!m) return null;
    const ms = Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4] || 0),
        Number(m[5] || 0),
    );
    return Number.isFinite(ms) ? ms : null;
}

function hasLargeStoryTimeJump(arrivedStoryTime, currentStoryTime) {
    const a = parseClockTimestampMs(arrivedStoryTime);
    const b = parseClockTimestampMs(currentStoryTime);
    if (a === null || b === null) return false;
    return Math.abs(b - a) >= TWELVE_HOURS_MS;
}

function isSelfMessage(msg) {
    return msg?.senderType === 'self' || msg?.senderId === SELF_ID;
}

function isNpcMessage(msg) {
    return Boolean(msg) && !isSelfMessage(msg) && msg.senderType !== 'system' && msg.senderId !== '__system__';
}

export function platformHasReadReceipts(platform) {
    return READ_RECEIPT_PLATFORMS.has(normalizeMessagingPlatform(platform));
}

export function formatDurationMMSS(sec) {
    const total = Math.max(0, Math.trunc(Number(sec) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 计算单个会话在世界书聊天条目内的精确「会话状态」行与「已读/未读分界线」插入位置。
 * 仅在 `liveStatusEnabled === true` 时返回增强状态；关闭时返回空对象以保持 100% 原版字节兼容。
 */
export function buildConversationStatusMeta({
    conversation,
    messages = [],
    presence = null,
    liveStatusEnabled = false,
    pacingEnabled = false,
} = {}) {
    if (!liveStatusEnabled || !conversation || !Array.isArray(messages) || messages.length === 0) {
        return { statusLine: '', unreadDividerIndex: -1, unreadSliceCount: 0 };
    }
    const platform = normalizeMessagingPlatform(conversation.platform);
    const platformLabel = resolveMessagingPlatformLabel(platform);
    const isGroup = conversation.kind === 'group';
    const rawUnread = Math.max(0, Math.trunc(Number(conversation.unreadCount) || 0));

    // 1. Unread incoming messages -> find exact contiguous trailing incoming slice (never crosses a self message)
    if (rawUnread > 0) {
        let count = 0;
        let firstUnreadIdx = -1;
        for (let i = messages.length - 1; i >= 0 && count < rawUnread; i -= 1) {
            const msg = messages[i];
            if (isSelfMessage(msg)) break;
            if (isNpcMessage(msg)) {
                firstUnreadIdx = i;
                count += 1;
            }
        }
        if (count > 0 && firstUnreadIdx >= 0) {
            const hasReadAbove = firstUnreadIdx > 0;
            const statusLine = hasReadAbove
                ? `会话状态：分界线以上均已读；以下最新 ${count} 条尚未查看（未读，主角尚不知晓分界线下内容）`
                : `会话状态：以下最新 ${count} 条均尚未查看（未读，主角尚不知晓内容）`;
            return {
                statusLine,
                unreadDividerIndex: hasReadAbove ? firstUnreadIdx : -1,
                unreadSliceCount: count,
            };
        }
    }

    // 2. All viewed (`unreadCount === 0`) — inspect last visible non-system message
    let lastMsg = null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (m && m.senderType !== 'system' && m.senderId !== '__system__') {
            lastMsg = m;
            break;
        }
    }
    if (!lastMsg) {
        return { statusLine: '', unreadDividerIndex: -1, unreadSliceCount: 0 };
    }

    if (isNpcMessage(lastMsg)) {
        if (isGroup) {
            const mentionsSelf = Array.isArray(lastMsg.mentionIds) && lastMsg.mentionIds.includes(SELF_ID);
            const mentionsAll = lastMsg.mentionAll === true;
            if (mentionsSelf || mentionsAll) {
                return {
                    statusLine: '会话状态：群内最新消息曾 @ 主角，主角已查看但尚未回复',
                    unreadDividerIndex: -1,
                    unreadSliceCount: 0,
                };
            }
            return { statusLine: '', unreadDividerIndex: -1, unreadSliceCount: 0 };
        }
        const statusLine = platformHasReadReceipts(platform)
            ? `会话状态：全部消息已查看，主角尚未回复最新消息（对方在 ${platformLabel} 上能看到「已读」标记）`
            : '会话状态：全部消息已查看，主角尚未回复最新消息（对方看不到是否已读，只知道你尚未回复）';
        return { statusLine, unreadDividerIndex: -1, unreadSliceCount: 0 };
    }

    if (pacingEnabled && isSelfMessage(lastMsg) && presence?.deferred) {
        return {
            statusLine: '会话状态：主角刚发出最新留言，对方忙碌中尚未查看',
            unreadDividerIndex: -1,
            unreadSliceCount: 0,
        };
    }

    return { statusLine: '', unreadDividerIndex: -1, unreadSliceCount: 0 };
}

/**
 * 构建独立总览世界书条目：`【玉子手机 · 实时状态与信息隔离】`。
 * - 只要开启了「实时状态与防全知规则」且至少启用了聊天或动态世界书同步，上半段 [规则] 每一轮蓝灯常驻。
 * - 下半段 [此刻状态] 按楼层差 Δ 自动降级、自动过期、硬封顶，绝不抢戏、绝不剧透聊天内容。
 */
export function buildLiveStatusWorldbookContent({
    conversations = [],
    presenceByConv = {},
    activityByConv = {},
    convPrefsByConv = {},
    callRecords = [],
    currentFloor = 0,
    currentStoryTime = '',
    quietTurns = 3,
    dndMuted = false,
    pacingEnabled = false,
    userChatEnabled = false,
    fallbackChannelName = 'QQ',
} = {}) {
    const floorNow = Math.max(0, Math.trunc(Number(currentFloor) || 0));
    const maxQuiet = Math.max(1, Math.min(20, Math.trunc(Number(quietTurns) || 3)));

    const lines = [
        '<yuzi>',
        '【玉子手机 · 实时状态与信息隔离】',
        '[规则]',
        '1. 信息隔离：手机内所有私聊、群聊、通话及动态内容仅主角与当事角色知晓；除锁屏亮屏时身旁人偶然瞥见软件名与发件人、或主角主动展示屏幕/对方偷看手机外，其他在场角色绝不可读心或凭空知情。',
        '2. 严禁抢戏：手机仅为现实配角道具；当前若是紧张冲突、亲密戏或关键对话，可直接忽略手机，严禁强行打断主线。',
        '3. 严禁复读震动：仅标有【新震动】的条目允许在本轮顺带轻描一次手机微震或锁屏亮起；标有【静默】的条目严禁再写震动、响铃或弹窗。',
    ];

    const statusRows = [];
    const activeConvs = (Array.isArray(conversations) ? conversations : [])
        .filter((c) => c && !c.assistantCharacterId && c.status === 'active');

    // Prioritize: (1) fresh unread (delta=0), (2) quiet unread, (3) read-unreplied, (4) deferred outgoing
    const candidates = [];
    const recentChats = [];
    for (const conv of activeConvs) {
        const cid = asText(conv.conversationId, 256);
        if (!cid) continue;
        const platform = normalizeMessagingPlatform(conv.platform);
        const pfLabel = resolveMessagingPlatformLabel(platform, fallbackChannelName);
        const title = asText(conv.title || conv.formalName, 120) || '联系人';
        const isGroup = conv.kind === 'group';
        const act = activityByConv?.[cid] || {};
        const presence = presenceByConv?.[cid] || {};
        const prefs = convPrefsByConv?.[cid] || {};
        const isMuted = prefs.muted === true;
        const unread = Math.max(0, Math.trunc(Number(conv.unreadCount) || 0));

        const sentThisFloor = userChatEnabled === true && Number.isFinite(act.userChatFloor) && act.userChatFloor === floorNow
            ? Math.max(0, Math.trunc(Number(act.userChatSentCount) || 0))
            : 0;
        if (sentThisFloor > 0) {
            recentChats.push({
                target: isGroup ? `在${pfLabel}群「${title}」` : `在${pfLabel}与「${title}」`,
                sentCount: sentThisFloor,
                replyCount: Math.max(0, Math.trunc(Number(act.userChatReplyCount) || 0)),
                usedVoice: act.userChatUsedVoice === true,
            });
        }

        if (unread > 0) {
            // Legacy unread messages without an arrival floor must NEVER buzz forever;
            // their per-conversation Worldbook entry still preserves the exact read/unread divider.
            if (!Number.isFinite(act.arrivedFloor)) continue;
            const arrivedFloor = act.arrivedFloor;
            const delta = Math.max(0, floorNow - arrivedFloor);
            if (delta > maxQuiet) continue;
            const timeJumped = hasLargeStoryTimeJump(act.arrivedStoryTime, currentStoryTime);
            const isFreshBuzz = delta === 0 && !dndMuted && !isMuted && !timeJumped;
            const targetDesc = isGroup ? `${pfLabel}群「${title}」` : `${pfLabel}「${title}」`;
            const lockHint = isGroup ? `${pfLabel} · ${title}` : `${pfLabel} · ${title}`;
            candidates.push({
                priority: isFreshBuzz ? 1 : 2,
                recency: arrivedFloor,
                line: isFreshBuzz
                    ? `- 【新震动】${targetDesc}刚发来 ${unread} 条未读（锁屏仅见“${lockHint}”，内容未查看）`
                    : `- 【静默未读】${targetDesc}有 ${unread} 条未读（早已收到、主角暂未查看；禁止再描写手机震动或亮屏）`,
            });
            continue;
        }

        if (pacingEnabled && presence?.deferred) {
            const defFloor = Number.isFinite(act.deferredFloor)
                ? act.deferredFloor
                : (Number.isFinite(presence.deferred.createdAtFloor)
                    ? presence.deferred.createdAtFloor
                    : (Number.isFinite(presence.deferred.createdFloor) ? presence.deferred.createdFloor : floorNow));
            const delta = Math.max(0, floorNow - defFloor);
            if (delta <= maxQuiet) {
                candidates.push({
                    priority: 4,
                    recency: defFloor,
                    line: `- 【静默·待对方查看】主角刚在 ${pfLabel} 给「${title}」留了言，对方忙碌中尚未看手机`,
                });
            }
            continue;
        }

        if (sentThisFloor === 0 && Number.isFinite(act.readUnrepliedFloor)) {
            const delta = Math.max(0, floorNow - act.readUnrepliedFloor);
            if (delta <= maxQuiet) {
                if (isGroup) {
                    if (act.readUnrepliedMentionedSelf) {
                        candidates.push({
                            priority: 3,
                            recency: act.readUnrepliedFloor,
                            line: `- 【静默·群内被@未回】${pfLabel}群「${title}」有人 @ 了主角，主角已查看但尚未回复（禁止描写震动）`,
                        });
                    }
                } else {
                    const receiptHint = platformHasReadReceipts(platform)
                        ? '对方能看到「已读」标记；禁止描写震动，仅当正文遇见本人时对方可自然流露在意'
                        : '对方看不到是否已读，只知道尚未回复；禁止描写震动';
                    candidates.push({
                        priority: 3,
                        recency: act.readUnrepliedFloor,
                        line: `- 【静默·已读未回】${pfLabel}「${title}」的消息主角已查看但未回复（${receiptHint}）`,
                    });
                }
            }
        }
    }

    candidates
        .sort((a, b) => (a.priority - b.priority) || (b.recency - a.recency))
        .slice(0, MAX_OVERVIEW_STATUS_ROWS)
        .forEach((item) => statusRows.push(item.line));

    if (recentChats.length > 0) {
        const topChats = recentChats.slice(0, 2);
        const anyVoice = recentChats.some((c) => c.usedVoice);
        const totalMsgs = recentChats.reduce((sum, c) => sum + c.sentCount + c.replyCount, 0);
        const anyReply = recentChats.some((c) => c.replyCount > 0);
        const actionDesc = anyVoice
            ? '低头看手机并曾对着手机发过语音'
            : (totalMsgs >= 3 || anyReply ? '低头用手机打字聊了一会儿' : '低头用手机打字发了消息');
        const targetList = `${topChats.map((c) => c.target).join('、')}${recentChats.length > 2 ? '等处' : ''}发了消息`;
        statusRows.unshift(
            `- 【刚刚使用手机】就在刚才的间隙里，主角曾${actionDesc}（${targetList}；对象仅用于区分是否在场本人——若非在场本人，旁人绝不可读心知晓聊天对象与具体内容，仅能看见主角低头使用手机的举动；在场角色是否对此产生反应全凭当下气氛与性格，严禁生硬套话或打断主线）`,
        );
    }

    // Most recent ended or missed call within delta <= 1 (1–2 turns right after hangup)
    const latestCall = (Array.isArray(callRecords) ? callRecords : []).find((rec) => {
        if (!rec || !['answered', 'missed', 'rejected'].includes(rec.status)) return false;
        const callFloor = (rec.storyFloor !== null && rec.storyFloor !== undefined && Number.isFinite(Number(rec.storyFloor)))
            ? Math.max(0, Math.trunc(Number(rec.storyFloor)))
            : null;
        if (callFloor === null) return false;
        const delta = Math.max(0, floorNow - callFloor);
        return delta <= 1;
    });
    if (latestCall) {
        const pfLabel = resolveMessagingPlatformLabel(latestCall.platform, fallbackChannelName);
        const modeLabel = latestCall.mode === 'video' ? '视频通话' : '语音通话';
        if (latestCall.status === 'answered') {
            const dur = formatDurationMMSS(latestCall.durationSec);
            const summaryParts = (latestCall.transcript || [])
                .slice(-2)
                .map((line) => `${line.isSelf ? '主角' : (line.sender || latestCall.contactName)}：${asText(line.text, 40)}`)
                .filter(Boolean);
            const summary = summaryParts.length ? `（纪要：${summaryParts.join(' / ')}）` : '';
            statusRows.push(`- 【静默·刚结束通话】刚与「${asText(latestCall.contactName, 80)}」结束 ${pfLabel} ${modeLabel} ${dur}${summary}`);
        } else {
            statusRows.push(`- 【静默·刚拨出未接通话】刚在 ${pfLabel} 给「${asText(latestCall.contactName, 80)}」拨打${modeLabel}但未接听`);
        }
    }

    if (dndMuted || statusRows.length > 0) {
        lines.push('', '[此刻状态]');
        if (dndMuted) {
            lines.push('- 手机当前处于勿扰静音收纳状态（严禁描写震动、响铃或亮屏）');
        }
        lines.push(...statusRows);
    }

    lines.push('</yuzi>');
    return lines.join('\n');
}
