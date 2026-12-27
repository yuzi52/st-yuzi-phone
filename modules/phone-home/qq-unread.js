import { normalizeMessagingPlatform } from '../qq-v2/platforms.js';
import {
    getConvPrefs,
    subscribeScopeUxState,
} from '../qq-v2/storage/ux-state-store.js';

export const HOME_QQ_UNREAD_PROJECTION_KEY = '__yuziHomeQQUnreadProjection';

function asScopeId(value) {
    return String(value ?? '').trim();
}

function createEmptyPlatformCounts() {
    return { qq: 0, wechat: 0, line: 0, whatsapp: 0, kakaotalk: 0 };
}

export function normalizeQQHomeUnreadTotal(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
}

export function formatQQHomeUnreadBadge(total) {
    const normalized = normalizeQQHomeUnreadTotal(total);
    if (normalized === 0) return '';
    return normalized > 99 ? '99+' : String(normalized);
}

function extractScopeId(snapshot) {
    if (snapshot?.ok !== true) return '';
    return asScopeId(snapshot?.context?.scopeId);
}

function extractUnreadCounts(result) {
    if (result?.ok !== true) return null;
    const total = normalizeQQHomeUnreadTotal(result?.unread?.total);
    const byPlatform = result?.unread?.byPlatform && typeof result.unread.byPlatform === 'object'
        ? {
            qq: normalizeQQHomeUnreadTotal(result.unread.byPlatform.qq),
            wechat: normalizeQQHomeUnreadTotal(result.unread.byPlatform.wechat),
            line: normalizeQQHomeUnreadTotal(result.unread.byPlatform.line),
            whatsapp: normalizeQQHomeUnreadTotal(result.unread.byPlatform.whatsapp),
            kakaotalk: normalizeQQHomeUnreadTotal(result.unread.byPlatform.kakaotalk),
        }
        : { qq: total, wechat: 0, line: 0, whatsapp: 0, kakaotalk: 0 };
    return { total, byPlatform };
}

async function readScopedUnreadCounts(facade, scopeId) {
    const query = facade?.query;
    if (!query || typeof query !== 'object') return null;

    const hasConversations = typeof query.conversations === 'function';
    const hasUnread = typeof query.unread === 'function';

    if (hasConversations || hasUnread) {
        const [convRes, unreadRes] = await Promise.all([
            hasConversations ? Promise.resolve().then(() => query.conversations()).catch(() => null) : Promise.resolve(null),
            hasUnread ? Promise.resolve().then(() => query.unread()).catch(() => null) : Promise.resolve(null),
        ]);

        const conversations = convRes?.ok === true && Array.isArray(convRes.conversations)
            ? convRes.conversations
            : null;
        const byConversationId = unreadRes?.ok === true
            && unreadRes.unread?.byConversationId
            && typeof unreadRes.unread.byConversationId === 'object'
            && !Array.isArray(unreadRes.unread.byConversationId)
            ? unreadRes.unread.byConversationId
            : null;
        const rawUnreadTotal = unreadRes?.ok === true
            ? normalizeQQHomeUnreadTotal(unreadRes.unread?.total)
            : null;

        if (byConversationId && (Object.keys(byConversationId).length > 0 || rawUnreadTotal === 0)) {
            const platformById = new Map();
            if (conversations) {
                for (const conv of conversations) {
                    const cid = asScopeId(conv?.conversationId);
                    if (!cid) continue;
                    platformById.set(cid, normalizeMessagingPlatform(conv?.platform));
                }
            }
            const byPlatform = createEmptyPlatformCounts();
            let total = 0;
            for (const [rawId, rawCount] of Object.entries(byConversationId)) {
                const cid = asScopeId(rawId);
                if (!cid) continue;
                if (scopeId && getConvPrefs(scopeId, cid).muted === true) continue;
                const count = normalizeQQHomeUnreadTotal(rawCount);
                const platform = platformById.get(cid) || 'qq';
                byPlatform[platform] = (byPlatform[platform] || 0) + count;
                total += count;
            }
            return { total, byPlatform };
        }

        if (conversations) {
            const byPlatform = createEmptyPlatformCounts();
            let total = 0;
            for (const conv of conversations) {
                const cid = asScopeId(conv?.conversationId);
                if (cid && scopeId && getConvPrefs(scopeId, cid).muted === true) continue;
                const count = normalizeQQHomeUnreadTotal(conv?.unreadCount);
                const platform = normalizeMessagingPlatform(conv?.platform);
                byPlatform[platform] = (byPlatform[platform] || 0) + count;
                total += count;
            }
            return { total, byPlatform };
        }

        if (unreadRes?.ok === true) {
            return extractUnreadCounts(unreadRes);
        }
    }

    if (typeof query.unreadByPlatform === 'function') {
        try {
            return extractUnreadCounts(await query.unreadByPlatform());
        } catch {
            return null;
        }
    }

    return null;
}

/**
 * Keeps the home messaging icons aligned with Facade-owned unread state while
 * excluding muted conversations (`getConvPrefs(scopeId, cid).muted === true`).
 * Each read verifies its scope after completion so an old chat cannot paint a new home.
 */
export function createQQHomeUnreadProjection({ facade, onChange, onDestroy } = {}) {
    let disposed = false;
    let started = false;
    let activeScopeId = '';
    let subscribedScopeId = '';
    let total = 0;
    let byPlatform = createEmptyPlatformCounts();
    let unsubscribe = null;
    let unsubscribeScopeUx = null;
    let readVersion = 0;
    let subscriptionVersion = 0;
    let changeListener = typeof onChange === 'function' ? onChange : null;

    const isActive = () => !disposed;

    const notify = (meta = {}) => {
        try {
            changeListener?.(byPlatform.qq, { ...byPlatform, total }, meta);
        } catch {
            // A home repaint failure cannot break QQ runtime notifications.
        }
    };

    const setCounts = (nextTotal, nextByPlatform = null, meta = {}) => {
        const normalizedTotal = normalizeQQHomeUnreadTotal(nextTotal);
        const normalizedPlatform = nextByPlatform
            ? {
                qq: normalizeQQHomeUnreadTotal(nextByPlatform.qq),
                wechat: normalizeQQHomeUnreadTotal(nextByPlatform.wechat),
                line: normalizeQQHomeUnreadTotal(nextByPlatform.line),
                whatsapp: normalizeQQHomeUnreadTotal(nextByPlatform.whatsapp),
                kakaotalk: normalizeQQHomeUnreadTotal(nextByPlatform.kakaotalk),
            }
            : { qq: normalizedTotal, wechat: 0, line: 0, whatsapp: 0, kakaotalk: 0 };
        if (total === normalizedTotal
            && byPlatform.qq === normalizedPlatform.qq
            && byPlatform.wechat === normalizedPlatform.wechat
            && byPlatform.line === normalizedPlatform.line
            && byPlatform.whatsapp === normalizedPlatform.whatsapp
            && byPlatform.kakaotalk === normalizedPlatform.kakaotalk) return false;
        total = normalizedTotal;
        byPlatform = normalizedPlatform;
        notify(meta);
        return true;
    };

    const resolveScope = async () => {
        const query = facade?.query;
        const readContext = typeof query?.currentContext === 'function' ? query.currentContext : query?.bootstrap;
        if (typeof readContext !== 'function') return '';
        try {
            return extractScopeId(await readContext.call(query));
        } catch {
            return '';
        }
    };

    const clearSubscription = () => {
        const currentUnsubscribe = unsubscribe;
        unsubscribe = null;
        const currentUnsubscribeScopeUx = unsubscribeScopeUx;
        unsubscribeScopeUx = null;
        subscribedScopeId = '';
        if (typeof currentUnsubscribe === 'function') {
            try {
                currentUnsubscribe();
            } catch {
                // Subscription cleanup is best-effort.
            }
        }
        if (typeof currentUnsubscribeScopeUx === 'function') {
            try {
                currentUnsubscribeScopeUx();
            } catch {
                // Subscription cleanup is best-effort.
            }
        }
    };

    const bindSubscription = async (scopeId) => {
        const normalizedScopeId = asScopeId(scopeId);
        const version = ++subscriptionVersion;
        clearSubscription();
        if (!isActive() || !normalizedScopeId) return false;

        unsubscribeScopeUx = subscribeScopeUxState(normalizedScopeId, ({ reason }) => {
            if (!isActive() || activeScopeId !== normalizedScopeId) return;
            if (reason === 'conv-prefs' || reason === 'hydrate' || reason === 'delete') {
                void refresh(normalizedScopeId, { silent: true });
            }
        });

        if (typeof facade?.subscribe === 'function') {
            let nextUnsubscribe = null;
            try {
                nextUnsubscribe = await facade.subscribe((event) => {
                    if (!isActive() || asScopeId(event?.scopeId) !== activeScopeId) return;
                    void refresh(activeScopeId);
                });
            } catch {
                nextUnsubscribe = null;
            }

            if (!isActive() || version !== subscriptionVersion || activeScopeId !== normalizedScopeId) {
                try {
                    nextUnsubscribe?.();
                } catch {
                    // A late Facade subscription is simply discarded.
                }
                return false;
            }

            unsubscribe = typeof nextUnsubscribe === 'function' ? nextUnsubscribe : null;
        }

        subscribedScopeId = normalizedScopeId;
        return true;
    };

    const switchScope = async (nextScopeId) => {
        const normalizedScopeId = asScopeId(nextScopeId);
        const changed = activeScopeId !== normalizedScopeId;
        activeScopeId = normalizedScopeId;
        if (changed) setCounts(0, createEmptyPlatformCounts(), { silent: true });
        if (subscribedScopeId !== normalizedScopeId) {
            await bindSubscription(normalizedScopeId);
        }
        return Boolean(normalizedScopeId);
    };

    const refresh = async (expectedScopeId = '', { silent = false } = {}) => {
        if (!isActive()) return false;
        const version = ++readVersion;
        const expected = asScopeId(expectedScopeId);
        const beforeScopeId = await resolveScope();
        if (!isActive() || version !== readVersion) return false;

        if (!beforeScopeId) {
            await switchScope('');
            return false;
        }

        if (beforeScopeId !== activeScopeId || (expected && beforeScopeId !== expected)) {
            await switchScope(beforeScopeId);
            if (!isActive() || version !== readVersion) return false;
        }

        const nextCounts = await readScopedUnreadCounts(facade, beforeScopeId);

        const afterScopeId = await resolveScope();
        if (!isActive() || version !== readVersion) return false;
        if (afterScopeId !== beforeScopeId) {
            await switchScope(afterScopeId);
            if (isActive() && afterScopeId) void refresh(afterScopeId, { silent });
            return false;
        }

        if (nextCounts === null) return false;
        setCounts(nextCounts.total, nextCounts.byPlatform, { silent });
        return true;
    };

    return Object.freeze({
        async start() {
            if (disposed) return false;
            if (started) return refresh(activeScopeId);
            started = true;
            const initialScopeId = await resolveScope();
            if (!isActive() || !initialScopeId) return false;
            await switchScope(initialScopeId);
            return refresh(initialScopeId, { silent: true });
        },
        refresh,
        getTotal: () => byPlatform.qq,
        getAllTotal: () => total,
        getPlatformTotal: (platform) => normalizeQQHomeUnreadTotal(byPlatform?.[platform]),
        getByPlatform: () => ({ ...byPlatform }),
        getScopeId: () => activeScopeId,
        isDisposed: () => disposed,
        setOnChange(nextOnChange) {
            changeListener = typeof nextOnChange === 'function' ? nextOnChange : null;
            if (isActive() && changeListener) notify({ silent: true });
        },
        destroy() {
            if (disposed) return;
            disposed = true;
            readVersion += 1;
            subscriptionVersion += 1;
            clearSubscription();
            try {
                onDestroy?.();
            } catch {
                // Host cleanup must never throw during route disposal.
            }
        },
    });
}

export function ensureQQHomeUnreadProjection({ container, facade, runtime, onChange } = {}) {
    if (!container || typeof container !== 'object') return null;
    const host = /** @type {Record<string, unknown>} */ (container);
    const existing = host[HOME_QQ_UNREAD_PROJECTION_KEY];
    if (existing && typeof existing.isDisposed === 'function' && !existing.isDisposed()) {
        existing.setOnChange?.(onChange);
        return existing;
    }

    const projection = createQQHomeUnreadProjection({
        facade,
        onChange,
        onDestroy: () => {
            if (host[HOME_QQ_UNREAD_PROJECTION_KEY] === projection) {
                delete host[HOME_QQ_UNREAD_PROJECTION_KEY];
            }
        },
    });
    host[HOME_QQ_UNREAD_PROJECTION_KEY] = projection;
    runtime?.registerCleanup?.(() => projection.destroy());
    void projection.start();
    return projection;
}
