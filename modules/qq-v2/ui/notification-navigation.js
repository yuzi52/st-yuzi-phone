import { normalizeMessagingPlatform } from '../platforms.js';

const INTENT_TTL_MS = 12000;

let pendingTarget = null;
const listeners = new Set();

function isFresh(target) {
    return Boolean(target && target.conversationId && (Date.now() - target.createdAt) <= INTENT_TTL_MS);
}

/**
 * 记录一条由消息通知弹窗触发的一次性会话跳转目标（点击弹窗直达对应聊天室）。
 */
export function setPendingChatOpenTarget({ platform = 'qq', conversationId = '' } = {}) {
    const cid = String(conversationId || '').trim();
    if (!cid) {
        pendingTarget = null;
        return null;
    }
    const normalized = Object.freeze({
        platform: normalizeMessagingPlatform(platform),
        conversationId: cid,
        createdAt: Date.now(),
    });
    pendingTarget = normalized;
    for (const listener of [...listeners]) {
        try {
            if (listener(normalized) === true) {
                pendingTarget = null;
                break;
            }
        } catch { /* isolate UI listeners */ }
    }
    return normalized;
}

/**
 * 消费当前平台待跳转的会话 ID（一次性生效，过期自动丢弃）。
 */
export function consumePendingChatOpenTarget(platform) {
    if (!isFresh(pendingTarget)) {
        pendingTarget = null;
        return '';
    }
    const normalized = normalizeMessagingPlatform(platform);
    if (pendingTarget.platform !== normalized) return '';
    const cid = pendingTarget.conversationId;
    pendingTarget = null;
    return cid;
}

/**
 * 在聊天 App 已挂载状态下监听通知直达指令；listener 返回 true 表示已处理并消费。
 */
export function subscribePendingChatOpenTarget(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
}
