import { MESSAGING_PLATFORMS, normalizeMessagingPlatform } from '../qq-v2/platforms.js';
import {
    getConvPrefs,
    subscribeScopeUxState,
} from '../qq-v2/storage/ux-state-store.js';

export const HOME_QQ_UNREAD_PROJECTION_KEY = '__yuziHomeQQUnreadProjection';

function asScopeId(value) {
    return String(value ?? '').trim();
}

function normalizedPlatformCounts(counts, fallbackTotal = 0) {
    return Object.fromEntries(MESSAGING_PLATFORMS.map(({ id }) => [
        id, counts ? normalizeQQHomeUnreadTotal(counts[id]) : id === 'qq' ? fallbackTotal : 0,
    ]));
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
    const counts = result.unread?.byPlatform;
    return { total, byPlatform: normalizedPlatformCounts(typeof counts === 'object' ? counts : null, total) };
}

async function readScopedUnreadCounts(facade, scopeId) {
    const query = facade?.query;
    if (!query || typeof query !== 'object') return null;

    const result = await Promise.resolve().then(() => query.unread?.({ includePlatforms: true })).catch(() => null);
    const unread = result?.ok === true ? result.unread : null;
    const counts = unread?.byConversationId;
    const entries = counts && typeof counts === 'object' && !Array.isArray(counts) ? Object.entries(counts) : null;
    const hasCounts = entries && (entries.length || !normalizeQQHomeUnreadTotal(unread.total));

    // 旧门面可能只返回未读数，缺平台时才补查列表。
    let conversations = null;
    if (!hasCounts || (entries.length && !unread.platformById)) {
        const list = await Promise.resolve().then(() => query.conversations?.()).catch(() => null);
        if (list?.ok === true && Array.isArray(list.conversations)) conversations = list.conversations;
    }
    if (hasCounts || conversations) {
        const byPlatform = normalizedPlatformCounts();
        let total = 0;
        const add = (id, platform, value) => {
            const count = normalizeQQHomeUnreadTotal(value);
            if (!count || (id && scopeId && getConvPrefs(scopeId, id).muted)) return;
            byPlatform[normalizeMessagingPlatform(platform)] += count;
            total += count;
        };
        if (hasCounts) {
            const platforms = unread.platformById ?? Object.fromEntries((conversations || []).map(c => [asScopeId(c?.conversationId), c?.platform]));
            for (const [rawId, count] of entries) {
                const id = asScopeId(rawId);
                if (id) add(id, platforms[id], count);
            }
        } else {
            for (const c of conversations) add(asScopeId(c?.conversationId), c?.platform, c?.unreadCount);
        }
        return { total, byPlatform };
    }
    if (result?.ok === true) return extractUnreadCounts(result);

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
    let byPlatform = normalizedPlatformCounts();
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
        const normalizedPlatform = normalizedPlatformCounts(nextByPlatform, normalizedTotal);
        if (total === normalizedTotal
            && MESSAGING_PLATFORMS.every(({ id }) => byPlatform[id] === normalizedPlatform[id])) return false;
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
        if (changed) setCounts(0, null, { silent: true });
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
            return refresh('', { silent: true });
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
