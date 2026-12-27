import {
    createQQHomeUnreadProjection,
    formatQQHomeUnreadBadge,
    normalizeQQHomeUnreadTotal,
} from '../phone-home/qq-unread.js';
import {
    getConvPrefs,
    getGlobalUxSettings,
} from '../qq-v2/storage/ux-state-store.js';

const BOUNCE_CLASS = 'is-alert-bounce';
const BOUNCE_FALLBACK_MS = 700;

function normalizeText(value) {
    return String(value ?? '').trim();
}

async function resolveScopeId(facade) {
    const query = facade?.query;
    const readContext = typeof query?.currentContext === 'function' ? query.currentContext : query?.bootstrap;
    if (typeof readContext !== 'function') return '';
    try {
        const snapshot = await readContext.call(query);
        return snapshot?.ok === true ? normalizeText(snapshot?.context?.scopeId) : '';
    } catch {
        return '';
    }
}

export function createPhoneToggleUnreadController({
    getToggleButton = () => null,
    isPhoneVisible = () => false,
    getFacade = () => null,
    subscribeProactiveMessages = () => () => {},
} = {}) {
    let active = false;
    let projection = null;
    let unsubscribeProactive = null;
    let lastTotal = 0;
    let suppressBounce = false;
    let syncVersion = 0;
    let cancelBounce = () => {};

    const readAllPlatformsTotal = () => (
        typeof projection?.getAllTotal === 'function'
            ? projection.getAllTotal()
            : (projection?.getTotal?.() ?? 0)
    );

    const paintBadge = (total, { allowBounce = false } = {}) => {
        const normalized = normalizeQQHomeUnreadTotal(total);
        const shouldBounce = allowBounce
            && !suppressBounce
            && normalized > lastTotal
            && !isPhoneVisible()
            && getGlobalUxSettings().dndMuted !== true;
        lastTotal = normalized;

        const btn = getToggleButton();
        if (!(btn instanceof HTMLElement)) return;
        const badge = btn.querySelector('.yuzi-phone-toggle-badge');
        const label = formatQQHomeUnreadBadge(normalized);

        if (badge instanceof HTMLElement) {
            badge.textContent = label;
            badge.hidden = !label;
        }
        btn.classList.toggle('has-unread', Boolean(label));

        if (!shouldBounce) return;

        cancelBounce();
        btn.classList.remove(BOUNCE_CLASS);
        void btn.offsetWidth;
        btn.classList.add(BOUNCE_CLASS);

        const cleanup = () => {
            btn.classList.remove(BOUNCE_CLASS);
            btn.removeEventListener('animationend', cleanup);
            globalThis.clearTimeout(timerId);
            if (cancelBounce === cleanup) cancelBounce = () => {};
        };
        const timerId = globalThis.setTimeout(cleanup, BOUNCE_FALLBACK_MS);
        btn.addEventListener('animationend', cleanup, { once: true });
        cancelBounce = cleanup;
    };

    const clearBadge = () => {
        cancelBounce();
        const btn = getToggleButton();
        if (!(btn instanceof HTMLElement)) return;
        btn.classList.remove('has-unread', BOUNCE_CLASS);
        const badge = btn.querySelector('.yuzi-phone-toggle-badge');
        if (badge instanceof HTMLElement) {
            badge.textContent = '';
            badge.hidden = true;
        }
    };

    const runSilentSync = async (task) => {
        const version = ++syncVersion;
        suppressBounce = true;
        try {
            return await task();
        } finally {
            if (version === syncVersion) {
                suppressBounce = false;
                if (active && projection) {
                    paintBadge(readAllPlatformsTotal(), { allowBounce: false });
                }
            }
        }
    };

    return Object.freeze({
        start() {
            if (active) return true;
            const facade = getFacade();
            if (!facade) return false;
            active = true;
            lastTotal = 0;

            projection = createQQHomeUnreadProjection({
                facade,
                onChange: (qqTotal, counts, meta) => {
                    if (!active) return;
                    const nextTotal = counts && typeof counts === 'object' && Object.hasOwn(counts, 'total')
                        ? counts.total
                        : qqTotal;
                    paintBadge(nextTotal, { allowBounce: meta?.silent !== true });
                },
            });
            unsubscribeProactive = subscribeProactiveMessages(async (event) => {
                if (!active || !projection) return;
                const convIds = Array.isArray(event?.conversationIds)
                    ? event.conversationIds.map(normalizeText).filter(Boolean)
                    : [];
                const eventScopeId = normalizeText(event?.scopeId)
                    || normalizeText(projection.getScopeId?.())
                    || (await resolveScopeId(getFacade() || facade));
                if (!active || !projection) return;
                const hasUnmutedIncoming = convIds.length === 0
                    ? true
                    : convIds.some((cid) => !eventScopeId || getConvPrefs(eventScopeId, cid).muted !== true);
                if (!hasUnmutedIncoming) {
                    void runSilentSync(() => projection?.refresh?.());
                    return;
                }
                void projection.refresh();
            });
            void runSilentSync(() => projection?.start?.());
            return true;
        },
        refresh() {
            if (!active || !projection) return Promise.resolve(false);
            return runSilentSync(() => projection.refresh());
        },
        stop() {
            if (!active) {
                clearBadge();
                return false;
            }
            active = false;
            syncVersion += 1;
            suppressBounce = false;
            lastTotal = 0;
            const currentProjection = projection;
            projection = null;
            currentProjection?.destroy();
            const currentUnsubscribe = unsubscribeProactive;
            unsubscribeProactive = null;
            try { currentUnsubscribe?.(); } catch {}
            clearBadge();
            return true;
        },
        isActive: () => active,
    });
}
