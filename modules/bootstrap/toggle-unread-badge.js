import {
    createQQHomeUnreadProjection,
    formatQQHomeUnreadBadge,
    normalizeQQHomeUnreadTotal,
} from '../phone-home/qq-unread.js';
import {
    getQQV2Facade,
    subscribeQQV2ProactiveMessages,
} from '../qq-v2/runtime/default-runtime.js';
import { getGlobalUxSettings } from '../qq-v2/ui/client-store.js';
import { DOM_IDS } from './toggle-button.js';

const BOUNCE_CLASS = 'is-alert-bounce';
const BOUNCE_FALLBACK_MS = 720;

function sumAllPlatformUnread(byPlatform, fallbackTotal = 0) {
    if (!byPlatform || typeof byPlatform !== 'object') {
        return normalizeQQHomeUnreadTotal(fallbackTotal);
    }
    const explicitTotal = Number(byPlatform.total);
    const sum = ['qq', 'wechat', 'line', 'whatsapp', 'kakaotalk']
        .reduce((acc, key) => acc + normalizeQQHomeUnreadTotal(byPlatform[key]), 0);
    if (sum > 0) return sum;
    return Number.isFinite(explicitTotal) ? normalizeQQHomeUnreadTotal(explicitTotal) : normalizeQQHomeUnreadTotal(fallbackTotal);
}

/**
 * 更新悬浮球右上角的未读小红点，并在新消息到达时触发一次轻微弹跳提醒。
 */
export function applyPhoneToggleUnreadBadge(btn, total, { bounce = false } = {}) {
    if (!btn || typeof btn.querySelector !== 'function') return false;
    const count = normalizeQQHomeUnreadTotal(total);
    let badge = btn.querySelector('.yuzi-phone-toggle-badge');
    if (!badge && typeof btn.ownerDocument?.createElement === 'function') {
        badge = btn.ownerDocument.createElement('span');
        badge.className = 'yuzi-phone-toggle-badge';
        badge.setAttribute('aria-hidden', 'true');
        btn.appendChild(badge);
    }
    if (!badge) return false;

    const text = formatQQHomeUnreadBadge(count);
    if (count > 0 && text) {
        badge.textContent = text;
        badge.hidden = false;
        badge.setAttribute('data-yuzi-toggle-unread', String(count));
        btn.classList.add('has-unread');
        btn.setAttribute('data-yuzi-toggle-unread', String(count));
    } else {
        badge.textContent = '';
        badge.hidden = true;
        badge.removeAttribute('data-yuzi-toggle-unread');
        btn.classList.remove('has-unread');
        btn.removeAttribute('data-yuzi-toggle-unread');
    }

    if (bounce && count > 0) {
        btn.classList.remove(BOUNCE_CLASS);
        // Trigger reflow so consecutive notifications re-play the bounce smoothly
        void btn.offsetWidth;
        btn.classList.add(BOUNCE_CLASS);
        const clearBounce = () => {
            btn.classList.remove(BOUNCE_CLASS);
        };
        if (typeof btn.addEventListener === 'function') {
            btn.addEventListener('animationend', clearBounce, { once: true });
        }
        globalThis.setTimeout?.(clearBounce, BOUNCE_FALLBACK_MS);
    }
    return true;
}

/**
 * 订阅五端聊天未读总数与主动消息事件，驱动酒馆悬浮球小红点与弹跳动效。
 */
export function createPhoneToggleUnreadController(options = {}) {
    const getToggleButton = typeof options.getToggleButton === 'function'
        ? options.getToggleButton
        : () => (typeof document !== 'undefined' ? document.getElementById(DOM_IDS.toggle) : null);
    const getFacade = typeof options.getFacade === 'function'
        ? options.getFacade
        : getQQV2Facade;
    const subscribeProactive = typeof options.subscribeProactiveMessages === 'function'
        ? options.subscribeProactiveMessages
        : subscribeQQV2ProactiveMessages;

    let projection = null;
    let unsubscribeProactive = null;
    let started = false;
    let hasInitialSample = false;
    let lastTotal = 0;

    const syncButton = (nextTotal, forceBounce = false) => {
        const normalized = normalizeQQHomeUnreadTotal(nextTotal);
        const allowBounce = getGlobalUxSettings().dndMuted !== true;
        const shouldBounce = allowBounce && (forceBounce || (hasInitialSample && normalized > lastTotal));
        lastTotal = normalized;
        hasInitialSample = true;
        const btn = getToggleButton();
        if (btn) applyPhoneToggleUnreadBadge(btn, normalized, { bounce: shouldBounce });
    };

    const start = () => {
        if (started) return refresh();
        started = true;
        hasInitialSample = false;
        lastTotal = 0;
        const facade = getFacade();
        if (facade) {
            projection = createQQHomeUnreadProjection({
                facade,
                onChange: (qqCount, byPlatform) => {
                    syncButton(sumAllPlatformUnread(byPlatform, qqCount), false);
                },
            });
            void projection.start();
        }
        if (typeof subscribeProactive === 'function') {
            unsubscribeProactive = subscribeProactive(() => {
                void projection?.refresh?.();
                const btn = getToggleButton();
                if (btn && lastTotal > 0 && getGlobalUxSettings().dndMuted !== true) {
                    applyPhoneToggleUnreadBadge(btn, lastTotal, { bounce: true });
                }
            });
        }
        return true;
    };

    const refresh = () => {
        if (!started) return false;
        return projection?.refresh?.() ?? false;
    };

    const stop = () => {
        started = false;
        hasInitialSample = false;
        lastTotal = 0;
        if (typeof unsubscribeProactive === 'function') {
            try { unsubscribeProactive(); } catch {}
            unsubscribeProactive = null;
        }
        if (projection) {
            try { projection.destroy(); } catch {}
            projection = null;
        }
        const btn = getToggleButton();
        if (btn) applyPhoneToggleUnreadBadge(btn, 0, { bounce: false });
    };

    return Object.freeze({
        start,
        refresh,
        stop,
        getTotal: () => lastTotal,
    });
}
