import { normalizeMessagingPlatform } from '../platforms.js';

const PENDING_TARGET_TTL_MS = 12000;
const listeners = new Set();
let pendingTarget = null;

function isTargetValid(target) {
    return Boolean(target?.conversationId) && (Date.now() - target.createdAt) <= PENDING_TARGET_TTL_MS;
}

function normalizeTargetInput(input) {
    if (input && typeof input === 'object') {
        const conversationId = String(input.conversationId || '').trim();
        if (!conversationId) return null;
        return Object.freeze({
            platform: normalizeMessagingPlatform(input.platform),
            conversationId,
            createdAt: Date.now(),
        });
    }
    const conversationId = String(input || '').trim();
    if (!conversationId) return null;
    return Object.freeze({
        platform: normalizeMessagingPlatform('qq'),
        conversationId,
        createdAt: Date.now(),
    });
}

export function setPendingChatOpenTarget(input) {
    const normalized = normalizeTargetInput(input);
    if (!normalized) {
        pendingTarget = null;
        return false;
    }

    pendingTarget = normalized;
    for (const listener of [...listeners]) {
        try {
            if (listener(normalized) === true) {
                if (pendingTarget === normalized) pendingTarget = null;
                return true;
            }
        } catch {
            // A listener failure must not block notification routing.
        }
    }

    return false;
}

export function consumePendingChatOpenTarget(platform) {
    if (!isTargetValid(pendingTarget)) {
        pendingTarget = null;
        return '';
    }
    const normalizedPlatform = normalizeMessagingPlatform(platform);
    if (pendingTarget.platform !== normalizedPlatform) return '';
    const conversationId = pendingTarget.conversationId;
    pendingTarget = null;
    return conversationId;
}

export function subscribePendingChatOpenTarget(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
