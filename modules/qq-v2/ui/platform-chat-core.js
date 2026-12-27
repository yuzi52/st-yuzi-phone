/**
 * Unified Shared Messaging Core for 微信 / LINE / WhatsApp / KakaoTalk.
 *
 * Reuses mainline QQ v2 & Settings primitives exclusively:
 * - `createMessageWindow` (true upward historical pagination + anchor-preserving infinite scroll)
 * - `createComposerBatchSubmitter` & `normalizeComposerSubmission` (batch send mode + zero `[object Object]`)
 * - `pacing-engine.js` & `ux-state-store.js` (offline silence, staggered bubble filtering, pin/mute prefs)
 * - `createRenderLeaseCoordinator` (bounded LRU Blob URL lease management)
 * - `mountPhoneTemporaryLayer` (full-screen temporary layer host + built-in media viewer)
 * - `createLazyLoader` (`../../utils/observers.js`) + 4-concurrency bounded queue for media library picker
 * - `writeToClipboard` (`../../utils/clipboard.js`)
 * - `pickQQVoice` (`../voice/picker.js`) for Fish Audio contact voice binding
 * - `showSettingsSheet` / `showSettingsOptionSheet` / `showSettingsActionSheet` / `showConfirmDialog`
 * - `createStickerUploadDialog` (`./sticker-upload-dialog.js`) & `pickImageFiles`
 * - `launchVoiceVideoCall` (`./call-overlay.js`) & `showChatMessagesToStory` / `openShowToStoryMultiPicker`
 */

import {
    QQ_PLATFORM_ID,
    normalizeMessagingPlatform,
    resolveMessagingPlatformLabel,
} from '../platforms.js';
import { createMessageWindow } from './message-window.js';
import { createComposerBatchSubmitter, normalizeComposerSubmission } from './composer.js';
import { createRenderLeaseCoordinator } from './render-lease-coordinator.js';
import {
    filterMessagesForPacing,
    isMessageHiddenByPacing,
    isPacingTyping,
    prepareOutgoingSend,
    revealConversationPacingNow,
    subscribePacingUpdates,
} from './pacing-engine.js';
import {
    getConvPrefs,
    hydrateUxScope,
    subscribeScopeUxState,
} from '../storage/ux-state-store.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { pickQQVoice } from '../voice/picker.js';
import { createStickerUploadDialog } from './sticker-upload-dialog.js';
import { buildImageGenButton } from './media-kit.js';
import { launchVoiceVideoCall, parseCallBubbleMessage } from './call-overlay.js';
import { openShowToStoryMultiPicker, showChatMessagesToStory } from './show-to-story.js';
import {
    getPhoneOverlayMountRoot,
    getPhoneTemporaryLayerHost,
    mountPhoneTemporaryLayer,
} from '../../phone-core/shell-temporary-layer-host.js';
import {
    showSettingsActionSheet,
    showSettingsOptionSheet,
    showSettingsSheet,
} from '../../settings-app/ui/settings-layer.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { writeToClipboard } from '../../utils/clipboard.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { createLazyLoader } from '../../utils/observers.js';

const SELF_ID = '__self__';

export const GROUP_MUTE_DURATIONS = Object.freeze([
    '10 分钟',
    '1 小时',
    '1 天',
    '7 天',
    '永久',
]);

const EDITABLE_MESSAGE_TYPES = new Set(['text', 'voice', 'image', 'video', 'sticker', 'transfer']);

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function unpackRawText(rawValue) {
    if (rawValue && typeof rawValue === 'object' && typeof rawValue.content === 'string') {
        return rawValue.content;
    }
    return rawValue;
}

function parseStoryTimeMs(value) {
    const raw = asText(value, 128);
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(raw);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4] || 0);
    const minute = Number(match[5] || 0);
    const time = Date.UTC(year, month - 1, day, hour, minute);
    const date = new Date(time);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        return null;
    }
    return time;
}

function parseKeywordsInput(raw) {
    const seen = new Set();
    return String(raw ?? '')
        .split(/[\n,，、;；]+/u)
        .map((item) => item.trim().slice(0, 160))
        .filter((item) => {
            if (!item) return false;
            const key = item.toLocaleLowerCase('zh-CN');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

function normalizeClassTokens(value) {
    if (Array.isArray(value)) return value.flatMap(normalizeClassTokens);
    return String(value ?? '')
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean);
}

function getDefaultOverlayContainer(container = null) {
    if (container) return getPhoneOverlayMountRoot(container) || container;
    if (typeof document !== 'undefined') {
        const candidate = document.querySelector('.phone-page') || document.body;
        return getPhoneOverlayMountRoot(candidate) || candidate;
    }
    return null;
}

function createBoundedTaskQueue(limit = 4) {
    const concurrency = Math.max(1, Math.trunc(Number(limit) || 1));
    const pending = [];
    let active = 0;
    let disposed = false;

    const drain = () => {
        while (!disposed && active < concurrency && pending.length > 0) {
            const task = pending.shift();
            active += 1;
            Promise.resolve()
                .then(task)
                .catch(() => {})
                .finally(() => {
                    active -= 1;
                    drain();
                });
        }
    };

    return Object.freeze({
        add(task) {
            if (disposed || typeof task !== 'function') return false;
            pending.push(task);
            drain();
            return true;
        },
        dispose() {
            disposed = true;
            pending.length = 0;
        },
    });
}

export async function copyTextToClipboard(text) {
    const value = String(text ?? '');
    if (!value) return false;
    try {
        const result = await writeToClipboard(value);
        return result !== false;
    } catch {
        return false;
    }
}

/**
 * 统一挂载手机外壳临时浮层（覆盖含 34px Home 区域在内的整屏）：
 * - 优先复用主线 `mountPhoneTemporaryLayer`
 * - 无外壳宿主时自动回落至 `getPhoneOverlayMountRoot(fallbackHost) || fallbackHost`
 * - 支持按需附加平台主题类（`layerClass`）、状态栏反色标记（`statusBarTone`）与 Esc 关闭
 * - 返回幂等 `close()` 清理函数
 */
export function mountPlatformTemporaryOverlay(element, {
    layerClass = '',
    fallbackHost = null,
    statusBarTone = '',
    closeOnEscape = true,
    onClose = null,
} = {}) {
    if (!element) return () => {};

    for (const token of normalizeClassTokens(layerClass)) {
        element.classList?.add(token);
    }

    const cleanTone = asText(statusBarTone, 32);
    if (cleanTone) {
        element.setAttribute?.('data-yuzi-phone-status-bar-tone', cleanTone);
    }

    let closed = false;
    let disposeHost = () => {};
    let removeKeydown = () => {};

    const finalize = () => {
        removeKeydown();
        removeKeydown = () => {};
        try {
            onClose?.();
        } catch { /* isolate close callback errors */ }
    };

    const close = () => {
        if (closed) return;
        closed = true;
        const releaseHost = disposeHost;
        disposeHost = () => {};
        releaseHost();
        finalize();
    };

    const handleExternalClose = () => {
        if (closed) return;
        closed = true;
        disposeHost = () => {};
        finalize();
    };

    if (getPhoneTemporaryLayerHost()) {
        disposeHost = mountPhoneTemporaryLayer(element, handleExternalClose);
    } else {
        const targetHost = getPhoneOverlayMountRoot(fallbackHost)
            || fallbackHost
            || (typeof document !== 'undefined' ? (document.querySelector('.phone-page') || document.body) : null);
        if (targetHost && typeof targetHost.appendChild === 'function') {
            targetHost.appendChild(element);
            disposeHost = () => {
                if (element.parentNode && typeof element.parentNode.removeChild === 'function') {
                    element.parentNode.removeChild(element);
                } else {
                    element.remove?.();
                }
            };
        }
    }

    if (closeOnEscape && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        const onKeyDown = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            close();
        };
        document.addEventListener('keydown', onKeyDown);
        removeKeydown = () => document.removeEventListener('keydown', onKeyDown);
    }

    return close;
}

function messageCopyText(message) {
    if (!message) return '';
    if (message.type === 'voice') {
        return parseQQVoiceText(message.content).displayText || asText(message.content);
    }
    if (message.type === 'transfer') {
        const tf = asObject(message.transfer);
        const amount = [asText(tf.amount), asText(tf.currency)].filter(Boolean).join(' ');
        const note = asText(tf.note);
        return [amount ? `转账 ${amount}` : '转账', note].filter(Boolean).join(' · ');
    }
    return stripCallIdSuffix(message.content);
}

// =========================================================================
// 1. Preview & Text Sanitization Helpers
// =========================================================================

/**
 * 剥离通话气泡中的内部 `|id:call_xxx` 后缀，避免泄露内部 ID 到 UI 列表或正文。
 */
export function stripCallIdSuffix(text) {
    const raw = String(text ?? '');
    if (!raw) return '';
    return raw.replace(/\s*\|\s*id:[a-zA-Z0-9_-]+(?=\])/gu, '').trim();
}

function formatMessagePreviewBody(msg) {
    if (!msg || typeof msg !== 'object') return '';
    const type = asText(msg.type, 32);
    if (type === 'voice') return '[语音]';
    if (type === 'image') return '[图片]';
    if (type === 'video') return '[视频]';
    if (type === 'sticker') return '[表情]';
    if (type === 'recalled') return '撤回了一条消息';
    if (type === 'transfer') {
        const note = asText(msg.transfer?.note, 80);
        return note ? `[转账] ${note}` : '[转账]';
    }
    const raw = asText(msg.content);
    const callInfo = parseCallBubbleMessage(raw);
    if (callInfo) return `[${callInfo.label} · ${callInfo.detail}]`;
    return stripCallIdSuffix(raw);
}

/**
 * 统一会话列表预览格式化：
 * - 自动过滤 pacing 尚未解锁的隐藏气泡（若正在输入则显示「对方正在输入…」）
 * - 自动剥离 `|id:call_xxx` 内部后缀
 * - 群聊自动拼接非自己发送者昵称前缀
 */
export function formatCleanPreview(conv, scopeId = '', { fallbackMessage = null } = {}) {
    const last = conv?.lastMessage;
    if (!last) return '';
    const resolvedScope = asText(scopeId, 512);
    if (resolvedScope && last.messageId && isMessageHiddenByPacing(resolvedScope, last.messageId)) {
        if (conv?.conversationId && isPacingTyping(resolvedScope, conv.conversationId)) {
            return '对方正在输入…';
        }
        if (fallbackMessage && (!fallbackMessage.messageId || !isMessageHiddenByPacing(resolvedScope, fallbackMessage.messageId))) {
            const fbBody = formatMessagePreviewBody(fallbackMessage);
            const fbPrefix = conv?.kind === 'group'
                && fallbackMessage.senderName
                && fallbackMessage.senderType !== 'self'
                && fallbackMessage.senderType !== 'system'
                ? `${fallbackMessage.senderName}: `
                : '';
            return fbBody ? `${fbPrefix}${fbBody}` : '';
        }
        return '';
    }
    const body = formatMessagePreviewBody(last);
    if (!body) return '';
    const prefix = conv?.kind === 'group'
        && last.senderName
        && last.senderType !== 'self'
        && last.senderType !== 'system'
        ? `${last.senderName}: `
        : '';
    return `${prefix}${body}`;
}

// =========================================================================
// 1.5. Unified Media & Sticker Render-Lease Cache
// =========================================================================

/**
 * 统一媒体与表情渲染租约缓存（微信 / LINE / WhatsApp / KakaoTalk 共享）：
 * - 底层复用主线 `createRenderLeaseCoordinator`（media / stickers 各 `cacheLimit: 48` 有界 LRU 淘汰）
 * - 并发请求自动去重，并支持滚动微任务提交或显式 `beginRenderPass()` / `commitRenderPass()`
 * - 严格按生命周期释放租约（LRU 淘汰 / dispose / invalidate / epoch 失效）
 * - `bindMediaImage` / `bindStickerImage` / `bindBackgroundImage` 绝不检查 `isConnected`，
 *   避免 DocumentFragment 预渲染期间同步命中或异步回写被静默丢弃导致的头像闪烁与空白表情格
 */
export function createPlatformMediaCache(facade) {
    let disposed = false;
    let stickerEpoch = 0;
    const elementTokens = new WeakMap();
    const trackedMediaKeys = new Set();
    const trackedStickerKeys = new Set();

    const releaseMediaLease = (leaseId) => {
        const cleanLease = asText(leaseId, 256);
        if (!cleanLease) return;
        try {
            const out = facade?.intent?.releaseMediaRender?.({ leaseId: cleanLease });
            if (out && typeof out.catch === 'function') out.catch(() => {});
        } catch { /* ignore */ }
    };

    const releaseStickerLease = (leaseId) => {
        const cleanLease = asText(leaseId, 256);
        if (!cleanLease) return;
        try {
            const out = facade?.intent?.releaseStickerRender?.({ leaseId: cleanLease });
            if (out && typeof out.catch === 'function') out.catch(() => {});
        } catch { /* ignore */ }
    };

    const mediaCoordinator = createRenderLeaseCoordinator({
        cacheLimit: 48,
        acquire: async (assetId) => {
            if (disposed || typeof facade?.query?.mediaRender !== 'function') return null;
            try {
                const res = await facade.query.mediaRender({ assetId });
                const leaseId = asText(res?.render?.leaseId, 256);
                const url = asText(res?.render?.url, 4096);
                if (disposed || !res?.ok || !url) {
                    if (leaseId) releaseMediaLease(leaseId);
                    return null;
                }
                return { url, leaseId };
            } catch {
                return null;
            }
        },
        release: (render) => {
            if (render?.leaseId) releaseMediaLease(render.leaseId);
        },
    });

    const stickerCoordinator = createRenderLeaseCoordinator({
        cacheLimit: 48,
        acquire: async (stickerId) => {
            if (disposed || typeof facade?.query?.stickerRender !== 'function') return null;
            const epoch = stickerEpoch;
            try {
                const res = await facade.query.stickerRender({ stickerId });
                const leaseId = asText(res?.render?.leaseId, 256);
                const url = asText(res?.render?.url, 4096);
                if (disposed || epoch !== stickerEpoch || !res?.ok || !url) {
                    if (leaseId) releaseStickerLease(leaseId);
                    return null;
                }
                return { url, leaseId };
            } catch {
                return null;
            }
        },
        release: (render) => {
            if (render?.leaseId) releaseStickerLease(render.leaseId);
        },
    });

    let explicitMediaSession = null;
    let explicitStickerSession = null;
    let rollingMediaSession = null;
    let rollingStickerSession = null;
    let mediaCommitScheduled = false;
    let stickerCommitScheduled = false;

    const scheduleMicrotask = typeof queueMicrotask === 'function'
        ? queueMicrotask
        : (fn) => Promise.resolve().then(fn);

    const commitRollingMedia = () => {
        mediaCommitScheduled = false;
        if (!rollingMediaSession) return;
        const session = rollingMediaSession;
        rollingMediaSession = null;
        void session.commit().catch(() => {});
    };

    const commitRollingStickers = () => {
        stickerCommitScheduled = false;
        if (!rollingStickerSession) return;
        const session = rollingStickerSession;
        rollingStickerSession = null;
        void session.commit().catch(() => {});
    };

    const getMediaSession = () => {
        if (disposed) return null;
        if (explicitMediaSession) return explicitMediaSession;
        if (!rollingMediaSession) {
            rollingMediaSession = mediaCoordinator.begin();
            if (!mediaCommitScheduled) {
                mediaCommitScheduled = true;
                scheduleMicrotask(commitRollingMedia);
            }
        }
        return rollingMediaSession;
    };

    const getStickerSession = () => {
        if (disposed) return null;
        if (explicitStickerSession) return explicitStickerSession;
        if (!rollingStickerSession) {
            rollingStickerSession = stickerCoordinator.begin();
            if (!stickerCommitScheduled) {
                stickerCommitScheduled = true;
                scheduleMicrotask(commitRollingStickers);
            }
        }
        return rollingStickerSession;
    };

    const beginRenderPass = () => {
        if (disposed) return;
        commitRollingMedia();
        commitRollingStickers();
        if (explicitMediaSession) {
            const prev = explicitMediaSession;
            explicitMediaSession = null;
            void prev.commit().catch(() => {});
        }
        if (explicitStickerSession) {
            const prev = explicitStickerSession;
            explicitStickerSession = null;
            void prev.commit().catch(() => {});
        }
        explicitMediaSession = mediaCoordinator.begin();
        explicitStickerSession = stickerCoordinator.begin();
    };

    const commitRenderPass = () => {
        if (disposed) return;
        if (explicitMediaSession) {
            const prev = explicitMediaSession;
            explicitMediaSession = null;
            void prev.commit().catch(() => {});
        }
        if (explicitStickerSession) {
            const prev = explicitStickerSession;
            explicitStickerSession = null;
            void prev.commit().catch(() => {});
        }
    };

    const peekMedia = (assetId) => {
        if (disposed) return '';
        const key = asText(assetId, 256);
        if (!key) return '';
        const session = getMediaSession();
        return asText(session?.peek(key)?.url, 4096);
    };

    const loadMedia = (assetId) => {
        const key = asText(assetId, 256);
        if (!key || disposed) return Promise.resolve('');
        const session = getMediaSession();
        if (!session) return Promise.resolve('');
        trackedMediaKeys.add(key);
        return Promise.resolve(session.load(key))
            .then((render) => (disposed ? '' : asText(render?.url, 4096)))
            .catch(() => '');
    };

    const peekSticker = (stickerId) => {
        if (disposed) return '';
        const key = asText(stickerId, 256);
        if (!key) return '';
        const session = getStickerSession();
        return asText(session?.peek(key)?.url, 4096);
    };

    const loadSticker = (stickerId) => {
        const key = asText(stickerId, 256);
        if (!key || disposed) return Promise.resolve('');
        const session = getStickerSession();
        if (!session) return Promise.resolve('');
        const epoch = stickerEpoch;
        trackedStickerKeys.add(key);
        return Promise.resolve(session.load(key))
            .then((render) => ((disposed || epoch !== stickerEpoch) ? '' : asText(render?.url, 4096)))
            .catch(() => '');
    };

    const invalidateStickers = () => {
        stickerEpoch += 1;
        const keys = [...trackedStickerKeys];
        trackedStickerKeys.clear();
        if (keys.length) {
            void stickerCoordinator.invalidate(keys).catch(() => {});
        }
    };

    const invalidateMedia = (assetId = '') => {
        const key = asText(assetId, 256);
        if (key) {
            trackedMediaKeys.delete(key);
            void mediaCoordinator.invalidate([key]).catch(() => {});
            return;
        }
        const keys = [...trackedMediaKeys];
        trackedMediaKeys.clear();
        if (keys.length) {
            void mediaCoordinator.invalidate(keys).catch(() => {});
        }
    };

    const nextElementToken = (el) => {
        const token = (elementTokens.get(el) || 0) + 1;
        elementTokens.set(el, token);
        return token;
    };

    const bindMediaImage = (containerEl, {
        assetId = '',
        directUrl = '',
        imgClass = '',
        alt = '',
        onLoaded = null,
    } = {}) => {
        if (!containerEl || disposed) return;
        const token = nextElementToken(containerEl);
        const fallbackNodes = Array.from(containerEl.childNodes || []);
        const cleanClass = asText(imgClass, 256);
        const altText = String(alt ?? '');
        const key = asText(assetId, 256);
        const fallbackUrl = asText(directUrl, 2048);

        const mountImg = (url, allowFallbackUrl = false) => {
            if (!url || disposed || !containerEl || elementTokens.get(containerEl) !== token) return;
            const img = document.createElement('img');
            if (cleanClass) img.className = cleanClass;
            img.alt = altText;
            img.decoding = 'async';
            img.onerror = () => {
                if (disposed || !containerEl || elementTokens.get(containerEl) !== token) return;
                if (allowFallbackUrl && fallbackUrl && fallbackUrl !== url) {
                    mountImg(fallbackUrl, false);
                    return;
                }
                if (fallbackNodes.length) containerEl.replaceChildren(...fallbackNodes);
                else img.remove();
            };
            img.src = url;
            containerEl.replaceChildren(img);
            if (typeof onLoaded === 'function') onLoaded(img, url);
        };

        if (key) {
            const cached = peekMedia(key);
            if (cached) {
                mountImg(cached, true);
                return;
            }
            void loadMedia(key).then((url) => {
                if (disposed || elementTokens.get(containerEl) !== token) return;
                if (url) mountImg(url, true);
                else if (fallbackUrl) mountImg(fallbackUrl, false);
            });
            return;
        }

        if (fallbackUrl) {
            mountImg(fallbackUrl, false);
        }
    };

    const bindStickerImage = (containerEl, {
        stickerId = '',
        imgClass = '',
        alt = '',
        onLoaded = null,
    } = {}) => {
        if (!containerEl || disposed) return;
        const token = nextElementToken(containerEl);
        const fallbackNodes = Array.from(containerEl.childNodes || []);
        const cleanClass = asText(imgClass, 256);
        const altText = String(alt ?? '');
        const key = asText(stickerId, 256);
        if (!key) return;

        const mountImg = (url) => {
            if (!url || disposed || !containerEl || elementTokens.get(containerEl) !== token) return;
            const img = document.createElement('img');
            if (cleanClass) img.className = cleanClass;
            img.alt = altText;
            img.decoding = 'async';
            img.onerror = () => {
                if (disposed || !containerEl || elementTokens.get(containerEl) !== token) return;
                if (fallbackNodes.length) containerEl.replaceChildren(...fallbackNodes);
                else img.remove();
            };
            img.src = url;
            containerEl.replaceChildren(img);
            if (typeof onLoaded === 'function') onLoaded(img, url);
        };

        const cached = peekSticker(key);
        if (cached) {
            mountImg(cached);
            return;
        }
        void loadSticker(key).then((url) => {
            if (disposed || !url || elementTokens.get(containerEl) !== token) return;
            mountImg(url);
        });
    };

    const bindBackgroundImage = (targetEl, assetId, { onLoaded = null } = {}) => {
        if (!targetEl || disposed) return;
        const token = nextElementToken(targetEl);
        const key = asText(assetId, 256);
        if (!key) return;

        const applyUrl = (url) => {
            if (!url || disposed || !targetEl || elementTokens.get(targetEl) !== token) return;
            if (String(targetEl.tagName || '').toUpperCase() === 'IMG') {
                targetEl.decoding = 'async';
                targetEl.src = url;
            } else if (targetEl.style) {
                targetEl.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
            }
            if (typeof onLoaded === 'function') onLoaded(targetEl, url);
        };

        const cached = peekMedia(key);
        if (cached) {
            applyUrl(cached);
            return;
        }
        void loadMedia(key).then((url) => {
            if (disposed || !url || elementTokens.get(targetEl) !== token) return;
            applyUrl(url);
        });
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        stickerEpoch += 1;
        rollingMediaSession = null;
        rollingStickerSession = null;
        explicitMediaSession = null;
        explicitStickerSession = null;
        trackedMediaKeys.clear();
        trackedStickerKeys.clear();
        void mediaCoordinator.dispose().catch(() => {});
        void stickerCoordinator.dispose().catch(() => {});
    };

    return Object.freeze({
        peekMedia,
        loadMedia,
        peekSticker,
        loadSticker,
        invalidateStickers,
        invalidateMedia,
        bindMediaImage,
        bindStickerImage,
        bindBackgroundImage,
        beginRenderPass,
        commitRenderPass,
        dispose,
    });
}

// =========================================================================
// 2. Unified Platform Session Controller
// =========================================================================

export function createPlatformSessionController({
    facade,
    platform = 'wechat',
    onRefresh = null,
} = {}) {
    const normalizedPlatform = normalizeMessagingPlatform(platform);
    let disposed = false;
    let currentScopeId = '';
    let currentGlobalSettings = Object.freeze({
        sendButtonEnabled: false,
        worldbook: Object.freeze({ enabled: false }),
    });
    let unsubFacade = null;
    let unsubScopeUx = null;

    const triggerRefresh = (event) => {
        if (disposed) return;
        try {
            onRefresh?.(event);
        } catch { /* isolate UI refresh callbacks */ }
    };

    const messageWindow = createMessageWindow({
        query: (input) => facade.query.messages(input),
        canRead: () => !disposed,
    });

    if (typeof facade?.subscribe === 'function') {
        Promise.resolve(facade.subscribe((event) => {
            triggerRefresh({ source: 'facade', ...asObject(event) });
        })).then((unsub) => {
            if (disposed) {
                if (typeof unsub === 'function') unsub();
            } else {
                unsubFacade = typeof unsub === 'function' ? unsub : null;
            }
        }).catch(() => {});
    }

    const unsubPacing = subscribePacingUpdates((payload) => {
        if (disposed) return;
        if (currentScopeId && payload?.scopeId && payload.scopeId !== currentScopeId) return;
        triggerRefresh({ source: 'pacing', ...asObject(payload) });
    });

    const syncScopeSubscription = (nextScopeId) => {
        const clean = asText(nextScopeId, 512);
        if (!clean || clean === currentScopeId) return;
        if (typeof unsubScopeUx === 'function') {
            unsubScopeUx();
            unsubScopeUx = null;
        }
        currentScopeId = clean;
        void hydrateUxScope(clean).catch(() => {});
        unsubScopeUx = subscribeScopeUxState(clean, (payload) => {
            if (disposed) return;
            triggerRefresh({ source: 'ux-state', ...asObject(payload) });
        });
    };

    const resolveEffectiveSilent = (cid, explicitSilent) => {
        const pacing = prepareOutgoingSend(currentScopeId, cid, { isPoke: false, forceWake: false });
        const batchMode = currentGlobalSettings?.sendButtonEnabled === true;
        const silent = explicitSilent === true
            || pacing.silent === true
            || (explicitSilent !== false && batchMode);
        return { silent, deferred: pacing.deferred };
    };

    const loadState = async () => {
        const [bootstrapRes, convsRes, profileRes, unreadPlatformRes] = await Promise.all([
            typeof facade?.query?.bootstrap === 'function'
                ? facade.query.bootstrap()
                : Promise.resolve({ ok: false }),
            typeof facade?.query?.conversations === 'function'
                ? facade.query.conversations()
                : Promise.resolve({ ok: false, conversations: [] }),
            typeof facade?.query?.currentProfile === 'function'
                ? facade.query.currentProfile()
                : Promise.resolve({ ok: false, profile: {} }),
            typeof facade?.query?.unreadByPlatform === 'function'
                ? facade.query.unreadByPlatform()
                : Promise.resolve(null),
        ]);

        const context = asObject(bootstrapRes?.context);
        const scopeId = asText(context.scopeId, 512);
        if (scopeId) syncScopeSubscription(scopeId);

        let globalSettings = bootstrapRes?.globalSettings || null;
        if (!globalSettings && typeof facade?.query?.globalSettings === 'function') {
            const gs = await facade.query.globalSettings();
            globalSettings = gs?.settings || null;
        }
        currentGlobalSettings = globalSettings || Object.freeze({
            sendButtonEnabled: false,
            worldbook: Object.freeze({ enabled: false }),
        });

        const platformConversations = asArray(convsRes?.conversations)
            .filter((conv) => normalizeMessagingPlatform(conv?.platform) === normalizedPlatform);

        const indexed = platformConversations.map((conv, index) => ({
            conv,
            index,
            pinned: scopeId ? getConvPrefs(scopeId, conv.conversationId).pinned : false,
            timeMs: parseStoryTimeMs(conv?.lastMessage?.storyTime),
        }));

        indexed.sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            if (a.timeMs !== null && b.timeMs !== null && a.timeMs !== b.timeMs) {
                return b.timeMs - a.timeMs;
            }
            if (a.timeMs !== null && b.timeMs === null) return -1;
            if (a.timeMs === null && b.timeMs !== null) return 1;
            return a.index - b.index;
        });

        const conversations = indexed.map((entry) => entry.conv);
        const allFriends = platformConversations.filter((conv) => (
            conv?.kind === 'private'
            && !conv?.assistantCharacterId
            && (conv?.status === 'active' || conv?.status === 'contact')
        ));

        const unreadFromFacade = unreadPlatformRes?.ok
            ? unreadPlatformRes?.unread?.byPlatform?.[normalizedPlatform]
            : undefined;
        const unreadTotal = Number.isFinite(Number(unreadFromFacade))
            ? Math.max(0, Math.trunc(Number(unreadFromFacade)))
            : conversations.reduce((sum, c) => sum + Math.max(0, Math.trunc(Number(c?.unreadCount) || 0)), 0);

        return Object.freeze({
            ok: bootstrapRes?.ok !== false,
            platform: normalizedPlatform,
            scopeId,
            context,
            bootstrap: bootstrapRes,
            conversations,
            allFriends,
            globalSettings: currentGlobalSettings,
            currentProfile: asObject(profileRes?.profile),
            unreadTotal,
        });
    };

    const loadMessages = (cid, { prepend = false, retain = false } = {}) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return Promise.resolve(null);
        return messageWindow.load(cleanId, { prepend: prepend === true, retain: retain === true });
    };

    const getPage = (cid) => messageWindow.get(asText(cid, 256));

    const getVisibleMessages = (cid) => {
        const items = getPage(cid).items;
        return currentScopeId ? filterMessagesForPacing(currentScopeId, items) : items;
    };

    const resetMessages = (cid = '') => {
        const cleanId = asText(cid, 256);
        if (cleanId) messageWindow.reset(cleanId);
        else messageWindow.clear();
    };

    const bindInfiniteScrollTop = (streamEl, cid, onLoaded = null, { threshold = 48 } = {}) => {
        const cleanId = asText(cid, 256);
        if (!streamEl || typeof streamEl.addEventListener !== 'function' || !cleanId) {
            return () => {};
        }
        let loadingOlder = false;
        const onScroll = async () => {
            if (disposed || loadingOlder) return;
            if (Number(streamEl.scrollTop) > threshold) return;
            const currentPage = messageWindow.get(cleanId);
            if (!currentPage?.hasMore || !Number.isInteger(currentPage.nextBeforeSequence)) return;

            loadingOlder = true;
            const prevScrollHeight = Number(streamEl.scrollHeight) || 0;
            const prevScrollTop = Number(streamEl.scrollTop) || 0;
            const prevCount = currentPage.items.length;
            try {
                const nextPage = await messageWindow.load(cleanId, { prepend: true });
                if (disposed || !nextPage || nextPage.items.length <= prevCount) return;
                const restoreScrollAnchor = () => {
                    const nextScrollHeight = Number(streamEl.scrollHeight) || 0;
                    const delta = nextScrollHeight - prevScrollHeight;
                    if (delta > 0) {
                        streamEl.scrollTop = prevScrollTop + delta;
                    }
                };
                await onLoaded?.(nextPage, {
                    prevScrollHeight,
                    prevScrollTop,
                    addedCount: nextPage.items.length - prevCount,
                    restoreScrollAnchor,
                });
                restoreScrollAnchor();
            } catch { /* isolate transient load error */ } finally {
                loadingOlder = false;
            }
        };
        streamEl.addEventListener('scroll', onScroll, { passive: true });
        return () => {
            streamEl.removeEventListener('scroll', onScroll);
        };
    };

    const sendText = async (cid, rawText, {
        quoteMessageId = '',
        silent,
        isGroup = false,
        mentionIds = [],
        mentionAll = false,
    } = {}) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        const submission = normalizeComposerSubmission(unpackRawText(rawText));
        if (!submission.ok) return submission;

        const { silent: effectiveSilent } = resolveEffectiveSilent(cleanId, silent);
        const cleanQuoteId = asText(quoteMessageId, 256);
        const cleanMentions = isGroup
            ? [...new Set(asArray(mentionIds).map((id) => asText(id, 256)).filter(Boolean))]
            : [];
        return facade.intent.sendMessage({
            conversationId: cleanId,
            silent: effectiveSilent,
            message: {
                type: 'text',
                content: submission.content,
                ...(cleanQuoteId ? { quoteMessageId: cleanQuoteId } : {}),
                ...(cleanMentions.length ? { mentionIds: cleanMentions } : {}),
                ...(isGroup && mentionAll === true ? { mentionAll: true } : {}),
            },
        });
    };

    const sendVoice = async (cid, content, { silent, isGroup = false } = {}) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        const submission = normalizeComposerSubmission(unpackRawText(content));
        if (!submission.ok) return submission;

        const { silent: effectiveSilent } = resolveEffectiveSilent(cleanId, silent);
        return facade.intent.sendMessage({
            conversationId: cleanId,
            silent: effectiveSilent,
            message: {
                type: 'voice',
                content: submission.content,
                ...(isGroup ? {} : {}),
            },
        });
    };

    const sendImage = async (cid, description, { assetId = '', silent, isGroup = false } = {}) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        const cleanAssetId = asText(assetId, 256);
        const submission = normalizeComposerSubmission(unpackRawText(description));
        if (!submission.ok && !cleanAssetId) return submission;

        const { silent: effectiveSilent } = resolveEffectiveSilent(cleanId, silent);
        return facade.intent.sendMessage({
            conversationId: cleanId,
            silent: effectiveSilent,
            message: {
                type: 'image',
                content: submission.ok ? submission.content : '[图片]',
                ...(cleanAssetId ? { assetId: cleanAssetId } : {}),
                ...(isGroup ? {} : {}),
            },
        });
    };

    const sendVideo = async (cid, description, { silent, isGroup = false } = {}) => {
        const cleanId = asText(cid, 256);
        if (!cleanId) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        const submission = normalizeComposerSubmission(unpackRawText(description));
        if (!submission.ok) return submission;

        const { silent: effectiveSilent } = resolveEffectiveSilent(cleanId, silent);
        return facade.intent.sendMessage({
            conversationId: cleanId,
            silent: effectiveSilent,
            message: {
                type: 'video',
                content: submission.content,
                ...(isGroup ? {} : {}),
            },
        });
    };

    const sendSticker = async (cid, stickerId, { description = '', content = '', silent, isGroup = false } = {}) => {
        const cleanId = asText(cid, 256);
        const cleanStickerId = asText(stickerId, 256);
        if (!cleanId) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        if (!cleanStickerId) return Object.freeze({ ok: false, status: 'invalid', reason: 'sticker-required' });

        const rawLabel = unpackRawText(description || content);
        const label = asText(rawLabel, 1000) || '[表情]';
        const { silent: effectiveSilent } = resolveEffectiveSilent(cleanId, silent);
        return facade.intent.sendMessage({
            conversationId: cleanId,
            silent: effectiveSilent,
            message: {
                type: 'sticker',
                stickerId: cleanStickerId,
                content: label,
                ...(isGroup ? {} : {}),
            },
        });
    };

    const sendTransfer = async (cid, {
        amount = '',
        currency = '人民币',
        note = '',
        recipientId = '',
        silent,
        isGroup = false,
    } = {}) => {
        const cleanId = asText(cid, 256);
        const cleanAmount = asText(amount, 64);
        const cleanCurrency = asText(currency, 32) || '人民币';
        const cleanNote = asText(note, 500);
        const cleanRecipientId = asText(recipientId, 256);
        if (!cleanId) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        if (!cleanAmount) return Object.freeze({ ok: false, status: 'invalid', reason: 'amount-required' });
        if (isGroup && !cleanRecipientId) {
            return Object.freeze({ ok: false, status: 'invalid', reason: 'transfer-recipient-required' });
        }

        const { silent: effectiveSilent } = resolveEffectiveSilent(cleanId, silent);
        return facade.intent.sendMessage({
            conversationId: cleanId,
            silent: effectiveSilent,
            message: {
                type: 'transfer',
                content: cleanNote || cleanAmount,
                transfer: {
                    amount: cleanAmount,
                    currency: cleanCurrency,
                    note: cleanNote,
                    status: 'pending',
                    ...(cleanRecipientId ? { recipientId: cleanRecipientId } : {}),
                },
            },
        });
    };

    const handleTransfer = async (cid, messageId, action) => {
        const cleanCid = asText(cid, 256);
        const cleanMid = asText(messageId, 256);
        const rawAction = asText(action, 32).toLowerCase();
        const normalizedAction = rawAction === 'accept'
            ? 'accept'
            : (rawAction === 'reject' || rawAction === 'return' || rawAction === 'decline')
                ? 'return'
                : '';
        if (!cleanCid) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        if (!cleanMid) return Object.freeze({ ok: false, status: 'invalid', reason: 'message-required' });
        if (!normalizedAction) {
            return Object.freeze({ ok: false, status: 'invalid', reason: 'transfer-action-invalid' });
        }

        const res = await facade.intent.handleIncomingTransfer({
            conversationId: cleanCid,
            messageId: cleanMid,
            action: normalizedAction,
        });
        if (res?.ok !== true) {
            return Object.freeze({
                ok: false,
                status: asText(res?.status, 32) || 'failed',
                ...(res?.reason ? { reason: res.reason } : {}),
                error: res?.error || Object.freeze({ code: 'transfer_failed', message: '转账处理失败' }),
            });
        }
        return res;
    };

    const editMessage = async (cid, messageId, nextContent) => {
        const cleanCid = asText(cid, 256);
        const cleanMid = asText(messageId, 256);
        if (!cleanCid || !cleanMid) {
            return Object.freeze({ ok: false, status: 'invalid', reason: 'message-required' });
        }
        const unpacked = unpackRawText(nextContent);
        const content = typeof unpacked === 'string' ? unpacked : String(unpacked ?? '');
        return facade.intent.editMessage({
            conversationId: cleanCid,
            messageId: cleanMid,
            content,
        });
    };

    const recallMessage = async (cid, messageId) => {
        const cleanCid = asText(cid, 256);
        const cleanMid = asText(messageId, 256);
        if (!cleanCid || !cleanMid) {
            return Object.freeze({ ok: false, status: 'invalid', reason: 'message-required' });
        }
        return facade.intent.recallMessage({
            conversationId: cleanCid,
            messageId: cleanMid,
        });
    };

    const deleteMessages = async (cid, messageIds) => {
        const cleanCid = asText(cid, 256);
        const ids = Array.isArray(messageIds)
            ? [...new Set(messageIds.map((id) => asText(id, 256)).filter(Boolean))]
            : [asText(messageIds, 256)].filter(Boolean);
        if (!cleanCid) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        if (!ids.length) return Object.freeze({ ok: false, status: 'invalid', reason: 'messages-required' });
        return facade.intent.deleteMessages({
            conversationId: cleanCid,
            messageIds: ids,
        });
    };

    const stopGeneration = async (cid) => {
        const cleanCid = asText(cid, 256);
        if (!cleanCid) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        if (typeof facade?.intent?.cancelManualRequest === 'function') {
            return facade.intent.cancelManualRequest({ conversationId: cleanCid });
        }
        if (typeof facade?.intent?.stopGeneration === 'function') {
            return facade.intent.stopGeneration({ conversationId: cleanCid });
        }
        return Object.freeze({ ok: false, status: 'unavailable', reason: 'cancelManualRequest-unavailable' });
    };

    const retryRequest = async (cid) => {
        const cleanCid = asText(cid, 256);
        if (!cleanCid) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
        if (currentScopeId) {
            revealConversationPacingNow(currentScopeId, cleanCid);
            prepareOutgoingSend(currentScopeId, cleanCid, { forceWake: true });
        }
        return facade.intent.retryRequest({
            conversationId: cleanCid,
            ...(currentScopeId ? { scopeId: currentScopeId } : {}),
        });
    };

    const createBatchSubmitter = (boundCid = '', {
        getQuoteMessageId = null,
        getSendOptions = null,
        onDraftSaved = null,
    } = {}) => {
        const runner = createComposerBatchSubmitter({
            facade,
            isCurrent: () => !disposed,
            submitDraft: async (targetCid, contentStr) => {
                const extra = typeof getSendOptions === 'function' ? asObject(getSendOptions(targetCid, contentStr)) : {};
                const quoteMessageId = typeof getQuoteMessageId === 'function'
                    ? asText(getQuoteMessageId(targetCid), 256)
                    : asText(extra.quoteMessageId, 256);
                const res = await sendText(targetCid, contentStr, {
                    ...extra,
                    quoteMessageId,
                    silent: true,
                });
                if (res?.ok) {
                    onDraftSaved?.(targetCid, res);
                    return true;
                }
                return false;
            },
        });

        const cleanBoundCid = asText(boundCid, 256);
        if (cleanBoundCid) {
            return async (rawText = '') => {
                if (currentScopeId) {
                    prepareOutgoingSend(currentScopeId, cleanBoundCid, { forceWake: true });
                }
                const unpacked = unpackRawText(rawText);
                return runner(cleanBoundCid, typeof unpacked === 'string' ? unpacked : '');
            };
        }
        return async (targetCid, rawText = '') => {
            const cleanTarget = asText(targetCid, 256);
            if (!cleanTarget) return Object.freeze({ ok: false, status: 'invalid', reason: 'conversation-required' });
            if (currentScopeId) {
                prepareOutgoingSend(currentScopeId, cleanTarget, { forceWake: true });
            }
            const unpacked = unpackRawText(rawText);
            return runner(cleanTarget, typeof unpacked === 'string' ? unpacked : '');
        };
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        if (typeof unsubFacade === 'function') {
            unsubFacade();
            unsubFacade = null;
        }
        if (typeof unsubScopeUx === 'function') {
            unsubScopeUx();
            unsubScopeUx = null;
        }
        unsubPacing();
        messageWindow.clear();
    };

    return Object.freeze({
        platform: normalizedPlatform,
        loadState,
        loadMessages,
        getPage,
        getVisibleMessages,
        resetMessages,
        bindInfiniteScrollTop,
        stripCallIdSuffix,
        formatCleanPreview,
        createBatchSubmitter,
        isBatchSendMode: () => currentGlobalSettings?.sendButtonEnabled === true,
        getScopeId: () => currentScopeId,
        getGlobalSettings: () => currentGlobalSettings,
        sendText,
        sendVoice,
        sendImage,
        sendVideo,
        sendSticker,
        sendTransfer,
        handleTransfer,
        editMessage,
        recallMessage,
        deleteMessages,
        stopGeneration,
        retryRequest,
        dispose,
    });
}

// =========================================================================
// 3. Unified Gesture Utility: Long-Press + Desktop Context Menu
// =========================================================================

/**
 * 气泡长按与右键手势绑定：
 * - 单击绝不触发菜单！
 * - 仅真实长按（>= delayMs 且移动距离 <= moveTolerance）或桌面右键（contextmenu）触发 onTrigger(event)
 * - 长按触发后自动屏蔽紧接着的一次 click 冒泡与重复 contextmenu
 */
export function bindBubbleLongPress(el, onTrigger, {
    delayMs = 420,
    moveTolerance = 8,
} = {}) {
    if (!el || typeof el.addEventListener !== 'function' || typeof onTrigger !== 'function') {
        return () => {};
    }

    const holdMs = Math.max(120, Number(delayMs) || 420);
    const maxMove = Math.max(0, Number(moveTolerance) || 8);
    let timer = null;
    let activePointer = null;
    let suppressClickUntil = 0;

    const clearTimer = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        activePointer = null;
    };

    const onPointerDown = (event) => {
        if (event.isPrimary === false) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        clearTimer();
        activePointer = {
            pointerId: event.pointerId,
            startX: Number(event.clientX) || 0,
            startY: Number(event.clientY) || 0,
        };
        timer = setTimeout(() => {
            timer = null;
            activePointer = null;
            suppressClickUntil = Date.now() + 650;
            onTrigger(event);
        }, holdMs);
    };

    const onPointerMove = (event) => {
        if (!activePointer || event.pointerId !== activePointer.pointerId) return;
        const dx = (Number(event.clientX) || 0) - activePointer.startX;
        const dy = (Number(event.clientY) || 0) - activePointer.startY;
        if (Math.hypot(dx, dy) > maxMove) {
            clearTimer();
        }
    };

    const onPointerEnd = (event) => {
        if (activePointer && event.pointerId !== activePointer.pointerId) return;
        clearTimer();
    };

    const onClickCapture = (event) => {
        if (Date.now() < suppressClickUntil) {
            suppressClickUntil = 0;
            event.preventDefault();
            event.stopPropagation();
        }
    };

    const onContextMenu = (event) => {
        event.preventDefault();
        event.stopPropagation();
        clearTimer();
        if (Date.now() < suppressClickUntil) {
            return;
        }
        onTrigger(event);
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove, { passive: true });
    el.addEventListener('pointerup', onPointerEnd);
    el.addEventListener('pointercancel', onPointerEnd);
    el.addEventListener('pointerleave', onPointerEnd);
    el.addEventListener('click', onClickCapture, true);
    el.addEventListener('contextmenu', onContextMenu);

    return () => {
        clearTimer();
        el.removeEventListener('pointerdown', onPointerDown);
        el.removeEventListener('pointermove', onPointerMove);
        el.removeEventListener('pointerup', onPointerEnd);
        el.removeEventListener('pointercancel', onPointerEnd);
        el.removeEventListener('pointerleave', onPointerEnd);
        el.removeEventListener('click', onClickCapture, true);
        el.removeEventListener('contextmenu', onContextMenu);
    };
}

// =========================================================================
// 4. Unified Native Sheets & Full QQ Feature Parity
// =========================================================================

/**
 * 复用主线 `pickQQVoice` + `facade.intent.updatePersonVoice` 为联系人绑定 Fish Audio 音色。
 */
export async function openPlatformContactVoicePicker({
    facade,
    personId,
    currentVoiceId = '',
    currentVoice = null,
    runtime = null,
    onUpdated = null,
    onToast = null,
} = {}) {
    const cleanPersonId = asText(personId, 256);
    if (!cleanPersonId) {
        onToast?.('未找到联系人信息', true);
        return null;
    }
    try {
        return await pickQQVoice({
            facade,
            value: asText(currentVoiceId, 256),
            voice: currentVoice,
            runtime,
            onSelect: async (nextVoiceId) => {
                const res = await facade.intent.updatePersonVoice({
                    personId: cleanPersonId,
                    voiceId: asText(nextVoiceId, 256),
                });
                if (!res?.ok) {
                    onToast?.(res?.error?.message || '角色音色更新失败', true);
                    return;
                }
                onToast?.(nextVoiceId ? '已更新角色音色' : '已清除角色音色', false);
                await onUpdated?.(res.person, asText(nextVoiceId, 256));
            },
        });
    } catch (error) {
        onToast?.(error?.message || '读取音色仓库失败', true);
        return null;
    }
}

/**
 * 完整 5 项单会话世界书配置面板（改了即刻保存 via `facade.intent.setConversationInjection`）：
 * ① 启用会话世界书注入
 * ② 使用本会话灯色
 * ③ 灯色（蓝灯 / 绿灯）
 * ④ 使用本会话深度 + 深度数值
 * ⑤ 本会话关键词
 */
export function openPlatformWorldbookSheet({
    facade,
    conversation,
    globalWorldbookEnabled = false,
    runtime = null,
    container = null,
    onUpdated = null,
    onToast = null,
} = {}) {
    const cid = asText(conversation?.conversationId, 256);
    if (!cid) return null;

    const inj = asObject(conversation?.injection);
    const state = {
        enabled: inj.enabled === true,
        useConversationLight: inj.useConversationLight === true,
        light: inj.light === 'green' ? 'green' : 'blue',
        useConversationDepth: inj.useConversationDepth === true,
        depth: Number.isInteger(Number(inj.depth)) && Number(inj.depth) >= 0 ? Number(inj.depth) : 999,
        keywords: asArray(inj.keywords).join('、'),
    };

    const bodyHtml = `
        <h3 class="phone-ios-group-header">会话世界书注入</h3>
        <div class="phone-ios-group">
            <label class="phone-ios-row${globalWorldbookEnabled ? '' : ' is-disabled'}">
                <span class="phone-ios-row-label">
                    <span class="phone-ios-row-title">启用会话世界书注入</span>
                    <span class="phone-ios-row-sub">将该会话的聊天摘要同步至世界书条目</span>
                </span>
                <span class="phone-ios-switch">
                    <input type="checkbox" data-wb-field="enabled"${state.enabled ? ' checked' : ''}${globalWorldbookEnabled ? '' : ' disabled'} />
                    <span class="phone-ios-switch-track"></span>
                </span>
            </label>
        </div>
        ${globalWorldbookEnabled ? '' : '<p class="phone-ios-group-footer">全局世界书注入未开启，请先在「设置 → 世界书注入」中打开总开关。</p>'}

        <h3 class="phone-ios-group-header">本会话灯色与关键词</h3>
        <div class="phone-ios-group">
            <label class="phone-ios-row">
                <span class="phone-ios-row-label">使用本会话灯色</span>
                <span class="phone-ios-switch">
                    <input type="checkbox" data-wb-field="useConversationLight"${state.useConversationLight ? ' checked' : ''} />
                    <span class="phone-ios-switch-track"></span>
                </span>
            </label>
            <div class="phone-ios-row" data-wb-row="light">
                <span class="phone-ios-row-label">灯色</span>
                <div class="phone-ios-seg" role="group" aria-label="灯色" data-wb-light-seg="1">
                    <button type="button" class="phone-ios-seg-item" data-wb-light="blue" aria-pressed="${state.light === 'blue' ? 'true' : 'false'}">蓝灯</button>
                    <button type="button" class="phone-ios-seg-item" data-wb-light="green" aria-pressed="${state.light === 'green' ? 'true' : 'false'}">绿灯</button>
                </div>
            </div>
            <label class="phone-ios-row is-block" data-wb-row="keywords">
                <span class="phone-ios-field-label">本会话关键词（绿灯生效，顿号或逗号分隔）</span>
                <input type="text" class="phone-ios-field" data-wb-field="keywords" value="${escapeHtmlAttr(state.keywords)}" placeholder="例：咖啡馆、约定、秘密" />
            </label>
        </div>

        <h3 class="phone-ios-group-header">本会话深度</h3>
        <div class="phone-ios-group">
            <label class="phone-ios-row">
                <span class="phone-ios-row-label">使用本会话深度</span>
                <span class="phone-ios-switch">
                    <input type="checkbox" data-wb-field="useConversationDepth"${state.useConversationDepth ? ' checked' : ''} />
                    <span class="phone-ios-switch-track"></span>
                </span>
            </label>
            <label class="phone-ios-row" data-wb-row="depth">
                <span class="phone-ios-row-label">深度数值</span>
                <input type="number" class="phone-ios-inline-input" data-wb-field="depth" min="0" step="1" value="${escapeHtmlAttr(String(state.depth))}" />
            </label>
        </div>
        <p class="phone-ios-group-footer" data-wb-status="1" role="status" aria-live="polite"></p>
    `;

    const sheet = showSettingsSheet({
        title: '单会话世界书配置',
        subtitle: asText(conversation?.title || conversation?.formalName, 80),
        doneText: '完成',
        className: 'phone-settings-page',
        bodyHtml,
        container,
        runtime,
    });
    if (!sheet) return null;

    const enabledEl = sheet.overlay.querySelector('[data-wb-field="enabled"]');
    const useLightEl = sheet.overlay.querySelector('[data-wb-field="useConversationLight"]');
    const lightRowEl = sheet.overlay.querySelector('[data-wb-row="light"]');
    const lightButtons = [...sheet.overlay.querySelectorAll('[data-wb-light]')];
    const useDepthEl = sheet.overlay.querySelector('[data-wb-field="useConversationDepth"]');
    const depthRowEl = sheet.overlay.querySelector('[data-wb-row="depth"]');
    const depthEl = sheet.overlay.querySelector('[data-wb-field="depth"]');
    const keywordsEl = sheet.overlay.querySelector('[data-wb-field="keywords"]');
    const statusEl = sheet.overlay.querySelector('[data-wb-status="1"]');

    const syncDisabled = () => {
        const localLight = useLightEl?.checked === true;
        const localDepth = useDepthEl?.checked === true;
        lightRowEl?.classList.toggle('is-disabled', !localLight);
        lightButtons.forEach((btn) => {
            btn.disabled = !localLight;
            btn.setAttribute('aria-pressed', String(btn.getAttribute('data-wb-light') === state.light));
        });
        depthRowEl?.classList.toggle('is-disabled', !localDepth);
        if (depthEl) depthEl.disabled = !localDepth;
    };

    const persist = async () => {
        const nextDepth = Number(depthEl?.value);
        if (!Number.isInteger(nextDepth) || nextDepth < 0) {
            if (statusEl) statusEl.textContent = '深度必须是大于等于 0 的整数';
            return;
        }
        state.enabled = enabledEl?.checked === true;
        state.useConversationLight = useLightEl?.checked === true;
        state.useConversationDepth = useDepthEl?.checked === true;
        state.depth = nextDepth;
        state.keywords = String(keywordsEl?.value ?? '');
        if (statusEl) statusEl.textContent = '保存中…';

        try {
            const res = await facade.intent.setConversationInjection({
                conversationId: cid,
                injection: {
                    enabled: state.enabled,
                    useConversationLight: state.useConversationLight,
                    useConversationDepth: state.useConversationDepth,
                    light: state.light,
                    depth: state.depth,
                    keywords: parseKeywordsInput(state.keywords),
                },
            });
            if (!res?.ok) {
                const msg = res?.error?.message || '世界书配置保存失败';
                if (statusEl) statusEl.textContent = msg;
                onToast?.(msg, true);
                return;
            }
            if (statusEl) statusEl.textContent = '已自动保存';
            await onUpdated?.(res.injection);
        } catch (error) {
            const msg = error?.message || '世界书配置保存失败';
            if (statusEl) statusEl.textContent = msg;
            onToast?.(msg, true);
        }
    };

    [enabledEl, useLightEl, useDepthEl, depthEl, keywordsEl].forEach((input) => {
        sheet.bind(input, 'change', () => {
            syncDisabled();
            void persist();
        });
    });

    lightButtons.forEach((btn) => {
        sheet.bind(btn, 'click', () => {
            if (btn.disabled) return;
            const nextLight = btn.getAttribute('data-wb-light') === 'green' ? 'green' : 'blue';
            if (state.light === nextLight) return;
            state.light = nextLight;
            syncDisabled();
            void persist();
        });
    });

    syncDisabled();
    return sheet;
}

/**
 * 完整 QQ 级群聊管理面板：
 * - 改群名 (`rename`)
 * - 拉同平台好友入群 (`add`)
 * - 成员列表（群主 / 管理员 / 禁言状态标签）
 * - 点击成员弹 `showSettingsActionSheet`：设/撤管理员 (`appoint-admin` / `revoke-admin`)、
 *   禁言 10 分钟 / 1 小时 / 1 天 / 7 天 / 永久 (`mute`)、解除禁言 (`unmute`)、
 *   移出群聊 (`kick`)、转让群主 (`transfer-owner`)
 * - 退出群聊 (`leave`) / 群主解散群聊 (`dissolve`) 确认
 */
export function openPlatformGroupManageSheet({
    facade,
    conversation,
    samePlatformFriends = [],
    runtime = null,
    container = null,
    onUpdated = null,
    onLeft = null,
    onToast = null,
} = {}) {
    const cid = asText(conversation?.conversationId, 256);
    const group = conversation?.group;
    if (!cid || conversation?.kind !== 'group' || !group?.groupId) {
        onToast?.('当前会话不是有效群聊', true);
        return null;
    }

    const groupId = group.groupId;
    const isActive = group.status === 'active' && group.selfExited !== true;
    const isOwner = group.selfRole === 'owner' || group.ownerId === SELF_ID;
    const isAdmin = group.selfRole === 'admin' || asArray(group.adminIds).includes(SELF_ID);
    const isManager = isActive && (isOwner || isAdmin);
    const adminSet = new Set(asArray(group.adminIds));
    const memberIdSet = new Set(asArray(group.memberIds));
    const mutes = asObject(group.mutes);

    const members = asArray(group.members).length > 0
        ? group.members
        : asArray(group.memberIds).map((id) => ({ personId: id, formalName: id }));

    const groupPlatform = normalizeMessagingPlatform(conversation?.platform);
    const addableFriends = asArray(samePlatformFriends).filter((friend) => {
        const pid = asText(friend?.personId, 256);
        return pid
            && !friend?.assistantCharacterId
            && normalizeMessagingPlatform(friend?.platform) === groupPlatform
            && !memberIdSet.has(pid);
    });

    const reopenRefreshed = async () => {
        try {
            const refreshed = await facade.query.conversation({ conversationId: cid });
            if (refreshed?.ok && refreshed.conversation) {
                await onUpdated?.(refreshed.conversation);
                openPlatformGroupManageSheet({
                    facade,
                    conversation: refreshed.conversation,
                    samePlatformFriends,
                    runtime,
                    container,
                    onUpdated,
                    onLeft,
                    onToast,
                });
                return;
            }
        } catch { /* ignore */ }
        await onUpdated?.(null);
    };

    const selfRoleBadge = isOwner
        ? '<span class="phone-ios-badge">群主</span>'
        : isAdmin
            ? '<span class="phone-ios-badge">管理员</span>'
            : '<span class="phone-ios-badge is-muted">成员</span>';
    const selfMuteBadge = group.selfMuted
        ? '<span class="phone-ios-badge is-danger">禁言中</span>'
        : '';

    const memberRowsHtml = members.map((member, index) => {
        const pid = asText(member?.personId, 256);
        const name = asText(member?.formalName, 120) || pid || '群成员';
        const role = group.ownerId === pid ? 'owner' : (adminSet.has(pid) ? 'admin' : 'member');
        const muteUntil = asText(mutes[pid], 128);
        const roleBadge = role === 'owner'
            ? '<span class="phone-ios-badge">群主</span>'
            : role === 'admin'
                ? '<span class="phone-ios-badge">管理员</span>'
                : '';
        const muteBadge = muteUntil
            ? '<span class="phone-ios-badge is-danger">禁言中</span>'
            : '';
        const subText = muteUntil
            ? (muteUntil === 'permanent' ? '永久禁言中' : `禁言至 ${muteUntil}`)
            : '';
        const canManage = isActive && ((isOwner && pid !== SELF_ID) || (isAdmin && role === 'member'));
        return `
            <button type="button" class="phone-ios-row${canManage ? ' is-tappable' : ''}" data-grp-member-index="${index}" data-grp-member-id="${escapeHtmlAttr(pid)}">
                <span class="phone-ios-row-label">
                    <span>${escapeHtml(name)}${roleBadge}${muteBadge}</span>
                    ${subText ? `<span class="phone-ios-row-sub">${escapeHtml(subText)}</span>` : ''}
                </span>
                ${canManage ? '<span class="phone-ios-row-chevron" aria-hidden="true">›</span>' : ''}
            </button>
        `;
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
            ${isManager ? `
                <button type="button" class="phone-ios-row is-tappable" data-grp-add-member="1">
                    <span class="phone-ios-row-label">拉同平台好友入群</span>
                    <span class="phone-ios-row-value">
                        <span class="phone-ios-row-value-text">${addableFriends.length > 0 ? `可邀 ${addableFriends.length} 人` : '暂无可邀好友'}</span>
                        <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
                    </span>
                </button>
            ` : ''}
        </div>

        <h3 class="phone-ios-group-header">群成员（${members.length + (group.selfExited ? 0 : 1)} 人）</h3>
        <div class="phone-ios-group is-scrollable">
            ${group.selfExited ? '' : `
                <div class="phone-ios-row">
                    <span class="phone-ios-row-label">我${selfRoleBadge}${selfMuteBadge}</span>
                </div>
            `}
            ${memberRowsHtml}
        </div>

        ${isActive ? `
            <div class="phone-ios-group">
                <button type="button" class="phone-ios-row is-action is-danger" data-grp-lifecycle="1">${escapeHtml(lifecycleLabel)}</button>
            </div>
        ` : '<p class="phone-ios-group-footer">该群聊当前为只读状态。</p>'}
    `;

    const sheet = showSettingsSheet({
        title: '群聊管理',
        subtitle: group.name || '',
        doneText: '完成',
        className: 'phone-settings-page',
        bodyHtml,
        container,
        runtime,
    });
    if (!sheet) return null;

    const nameInput = sheet.overlay.querySelector('[data-grp-name-input="1"]');
    const nameSaveBtn = sheet.overlay.querySelector('[data-grp-name-save="1"]');
    const addMemberBtn = sheet.overlay.querySelector('[data-grp-add-member="1"]');
    const lifecycleBtn = sheet.overlay.querySelector('[data-grp-lifecycle="1"]');

    const runGroupAction = async (payload, successMsg = '') => {
        try {
            const res = await facade.intent.manageGroup({
                groupId,
                ...payload,
            });
            if (!res?.ok) {
                onToast?.(res?.error?.message || '群管理操作失败', true);
                return null;
            }
            if (successMsg) onToast?.(successMsg, false);
            return res;
        } catch (error) {
            onToast?.(error?.message || '群管理操作失败', true);
            return null;
        }
    };

    if (nameSaveBtn && nameInput) {
        const doRename = async () => {
            const nextName = asText(nameInput.value, 120);
            if (!nextName) {
                onToast?.('群名称不能为空', true);
                return;
            }
            if (nextName === asText(group.name, 120)) return;
            nameSaveBtn.disabled = true;
            const res = await runGroupAction({ action: 'rename', value: nextName }, '群名称已修改');
            nameSaveBtn.disabled = false;
            if (res?.ok) {
                sheet.close();
                await reopenRefreshed();
            }
        };
        sheet.bind(nameSaveBtn, 'click', () => { void doRename(); });
        sheet.bind(nameInput, 'keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                void doRename();
            }
        });
    }

    if (addMemberBtn) {
        sheet.bind(addMemberBtn, 'click', () => {
            if (!addableFriends.length) {
                onToast?.('本平台暂无可添加的好友（需先加为本平台好友）', true);
                return;
            }
            sheet.close();
            showSettingsOptionSheet({
                title: '拉同平台好友入群',
                subtitle: '仅可邀请同一通讯软件中的现有好友',
                groups: [{
                    options: addableFriends.map((friend) => ({
                        value: friend.personId,
                        label: asText(friend.title || friend.formalName, 120) || friend.personId,
                        sub: friend.remark && friend.formalName && friend.remark !== friend.formalName
                            ? friend.formalName
                            : '',
                    })),
                }],
                runtime,
                onSelect: async (personId) => {
                    const res = await runGroupAction(
                        { action: 'add', targetPersonId: personId },
                        '已邀请好友入群',
                    );
                    if (res?.ok) await reopenRefreshed();
                },
            });
        });
    }

    sheet.overlay.querySelectorAll('[data-grp-member-index]').forEach((rowBtn) => {
        sheet.bind(rowBtn, 'click', () => {
            const idx = Number(rowBtn.getAttribute('data-grp-member-index'));
            const member = members[idx];
            if (!member?.personId) return;
            const pid = member.personId;
            const name = asText(member.formalName, 120) || pid;
            const role = group.ownerId === pid ? 'owner' : (adminSet.has(pid) ? 'admin' : 'member');
            const isMutedTarget = Boolean(mutes[pid]);
            const canManage = isActive && ((isOwner && pid !== SELF_ID) || (isAdmin && role === 'member'));
            if (!canManage) {
                if (isActive) onToast?.('当前群身份没有管理该成员的权限');
                return;
            }

            const actions = [];
            if (isOwner) {
                actions.push({
                    label: role === 'admin' ? '取消管理员' : '设为管理员',
                    onSelect: async () => {
                        const action = role === 'admin' ? 'revoke-admin' : 'appoint-admin';
                        const res = await runGroupAction(
                            { action, targetPersonId: pid },
                            role === 'admin' ? `已取消 ${name} 的管理员` : `已将 ${name} 设为管理员`,
                        );
                        if (res?.ok) await reopenRefreshed();
                    },
                });
            }
            if (isMutedTarget) {
                actions.push({
                    label: '解除禁言',
                    onSelect: async () => {
                        const res = await runGroupAction(
                            { action: 'unmute', targetPersonId: pid },
                            `已解除 ${name} 的禁言`,
                        );
                        if (res?.ok) await reopenRefreshed();
                    },
                });
            } else {
                actions.push({
                    label: '禁言成员',
                    onSelect: () => {
                        showSettingsOptionSheet({
                            title: `禁言 ${name}`,
                            subtitle: '选择禁言时长',
                            groups: [{
                                options: GROUP_MUTE_DURATIONS.map((dur) => ({
                                    value: dur,
                                    label: dur,
                                })),
                            }],
                            runtime,
                            onSelect: async (duration) => {
                                const res = await runGroupAction(
                                    { action: 'mute', targetPersonId: pid, duration },
                                    `已将 ${name} 禁言 ${duration}`,
                                );
                                if (res?.ok) await reopenRefreshed();
                            },
                        });
                    },
                });
            }
            if (isOwner) {
                actions.push({
                    label: '转让群主',
                    onSelect: () => {
                        const mountRoot = getDefaultOverlayContainer(container);
                        if (!mountRoot) return;
                        showConfirmDialog(
                            mountRoot,
                            '转让群主',
                            `确定将群主转让给「${name}」吗？转让后你将变为普通群成员。`,
                            async () => {
                                const res = await runGroupAction(
                                    { action: 'transfer-owner', targetPersonId: pid },
                                    `已将群主转让给 ${name}`,
                                );
                                if (res?.ok) await reopenRefreshed();
                            },
                            '确认转让',
                            '取消',
                            runtime,
                        );
                    },
                });
            }
            actions.push({
                label: '移出群聊',
                danger: true,
                onSelect: () => {
                    const mountRoot = getDefaultOverlayContainer(container);
                    if (!mountRoot) return;
                    showConfirmDialog(
                        mountRoot,
                        '移出群聊',
                        `确定将「${name}」移出群聊吗？`,
                        async () => {
                            const res = await runGroupAction(
                                { action: 'kick', targetPersonId: pid },
                                `已将 ${name} 移出群聊`,
                            );
                            if (res?.ok) await reopenRefreshed();
                        },
                        '移出',
                        '取消',
                        runtime,
                    );
                },
            });

            sheet.close();
            showSettingsActionSheet({
                title: `管理成员 · ${name}`,
                actions,
                runtime,
            });
        });
    });

    if (lifecycleBtn) {
        sheet.bind(lifecycleBtn, 'click', () => {
            const action = isOwner ? 'dissolve' : 'leave';
            const title = isOwner ? '解散群聊' : '退出群聊';
            const message = isOwner
                ? '解散后所有成员都不能继续发言，历史消息仍会保留。如需保留群聊，请先将群主转让给其他成员。'
                : '退出后你将无法继续发言，但仍可查看历史消息。';
            const mountRoot = getDefaultOverlayContainer(container);
            if (!mountRoot) return;
            sheet.close();
            showConfirmDialog(
                mountRoot,
                title,
                message,
                async () => {
                    const res = await runGroupAction({ action }, isOwner ? '已解散群聊' : '已退出群聊');
                    if (res?.ok) {
                        await onUpdated?.(res.group);
                        await onLeft?.(res.group, action);
                    }
                },
                title,
                '取消',
                runtime,
            );
        });
    }

    return sheet;
}

/**
 * 统一消息编辑面板：支持编辑 text / voice / image / video（及 transfer 备注 / sticker 描述）。
 */
export function openPlatformEditMessageSheet({
    facade,
    conversation,
    message,
    runtime = null,
    container = null,
    onUpdated = null,
    onToast = null,
} = {}) {
    const cid = asText(conversation?.conversationId, 256);
    const mid = asText(message?.messageId, 256);
    const msgType = asText(message?.type, 32) || 'text';
    if (!cid || !mid || message?.senderType === 'system' || !EDITABLE_MESSAGE_TYPES.has(msgType)) {
        onToast?.('该消息类型不支持编辑', true);
        return null;
    }

    const isTransfer = msgType === 'transfer';
    const initialValue = isTransfer ? String(message?.transfer?.note ?? '') : String(message?.content ?? '');
    const fieldLabelMap = {
        text: '消息正文',
        voice: '语音台词',
        image: '图片画面描述',
        video: '视频画面描述',
        sticker: '表情描述',
        transfer: '转账备注',
    };

    const bodyHtml = `
        <div class="phone-ios-group">
            <label class="phone-ios-row is-block">
                <span class="phone-ios-field-label">${escapeHtml(fieldLabelMap[msgType] || '消息内容')}</span>
                <textarea class="phone-ios-field" rows="4" data-edit-msg-input="1" maxlength="12000">${escapeHtml(initialValue)}</textarea>
            </label>
        </div>
        <div class="phone-ios-group">
            <button type="button" class="phone-ios-row is-action" data-edit-msg-save="1">保存修改</button>
        </div>
        <p class="phone-ios-group-footer" data-edit-msg-error="1" role="alert"></p>
    `;

    let saving = false;
    let triggerSave = null;
    const sheet = showSettingsSheet({
        title: isTransfer ? '编辑转账备注' : '编辑消息',
        doneText: '保存',
        className: 'phone-settings-page',
        bodyHtml,
        container,
        runtime,
        onDone: () => {
            void triggerSave?.();
            return false;
        },
    });
    if (!sheet) return null;

    const inputEl = sheet.overlay.querySelector('[data-edit-msg-input="1"]');
    const saveBtn = sheet.overlay.querySelector('[data-edit-msg-save="1"]');
    const errorEl = sheet.overlay.querySelector('[data-edit-msg-error="1"]');

    const syncSaveBtn = () => {
        if (!saveBtn || !inputEl) return;
        saveBtn.disabled = saving || (!isTransfer && !String(inputEl.value || '').trim());
    };

    triggerSave = async () => {
        if (saving || !inputEl) return;
        const nextContent = String(inputEl.value ?? '');
        if (!isTransfer && !nextContent.trim()) {
            if (errorEl) errorEl.textContent = '消息内容不能为空';
            return;
        }
        saving = true;
        inputEl.disabled = true;
        if (errorEl) errorEl.textContent = '';
        syncSaveBtn();
        try {
            const res = await facade.intent.editMessage({
                conversationId: cid,
                messageId: mid,
                content: nextContent,
            });
            if (!res?.ok) {
                throw new Error(res?.error?.message || '消息保存失败');
            }
            onToast?.('消息已更新', false);
            sheet.close();
            await onUpdated?.(res.result?.message);
        } catch (error) {
            saving = false;
            inputEl.disabled = false;
            if (errorEl) errorEl.textContent = error?.message || '消息保存失败';
            onToast?.(error?.message || '消息保存失败', true);
            syncSaveBtn();
        }
    };

    sheet.bind(inputEl, 'input', syncSaveBtn);
    sheet.bind(saveBtn, 'click', () => { void triggerSave(); });
    syncSaveBtn();
    setTimeout(() => inputEl?.focus?.(), 60);
    return sheet;
}

/**
 * 自定义表情包面板：
 * - 读取 `facade.query.stickers()` 展示真实自定义表情包（并妥善管理渲染租约释放）
 * - 点击发送表情
 * - 支持上传新表情（复用主线 `createStickerUploadDialog`）
 * - 支持管理删除表情（`facade.intent.deleteSticker`）
 */
export async function openPlatformStickerSheet({
    facade,
    conversationId = '',
    runtime = null,
    container = null,
    onSendSticker = null,
    onChanged = null,
    onToast = null,
} = {}) {
    let stickers = [];
    try {
        const res = await facade.query.stickers();
        if (!res?.ok) throw new Error(res?.error?.message || '读取表情包失败');
        stickers = asArray(res.stickers);
    } catch (error) {
        onToast?.(error?.message || '读取表情包失败', true);
        return null;
    }

    const activeLeaseIds = new Set();
    let closed = false;
    let manageMode = false;

    const notifyChanged = () => {
        try {
            const out = onChanged?.();
            if (out && typeof out.catch === 'function') out.catch(() => {});
        } catch { /* isolate callback errors */ }
    };

    const releaseAllLeases = () => {
        closed = true;
        for (const leaseId of activeLeaseIds) {
            void facade?.intent?.releaseStickerRender?.({ leaseId });
        }
        activeLeaseIds.clear();
    };

    const gridHtml = stickers.length > 0
        ? stickers.map((sticker, idx) => `
            <button type="button" class="phone-ios-icon-cell" data-stk-index="${idx}" data-stk-id="${escapeHtmlAttr(sticker.stickerId)}" title="${escapeHtmlAttr(sticker.description || '表情')}">
                <span class="phone-ios-icon-cell-art" data-stk-art="${escapeHtmlAttr(sticker.stickerId)}">…</span>
                <span class="phone-ios-icon-cell-label">${escapeHtml(sticker.description || '表情')}</span>
            </button>
        `).join('')
        : '<div class="phone-ios-row phone-ios-row-empty">暂无自定义表情，点击上方「上传新表情」添加</div>';

    const bodyHtml = `
        <div class="phone-ios-group">
            <div class="phone-ios-row">
                <span class="phone-ios-row-label">自定义表情（${stickers.length}）</span>
                <div class="phone-ios-row-actions">
                    <button type="button" class="phone-ios-mini-btn" data-stk-upload="1">上传新表情</button>
                    ${stickers.length > 0 ? '<button type="button" class="phone-ios-mini-btn is-danger" data-stk-manage="1">管理</button>' : ''}
                </div>
            </div>
        </div>
        <div class="phone-ios-group is-scrollable">
            <div class="phone-ios-icon-grid" data-stk-grid="1">
                ${gridHtml}
            </div>
        </div>
    `;

    const sheet = showSettingsSheet({
        title: '表情包',
        subtitle: '点击表情直接发送',
        doneText: '完成',
        className: 'phone-settings-page yuzi-pf-sticker-sheet',
        bodyHtml,
        container,
        runtime,
        onClose: releaseAllLeases,
    });
    if (!sheet) return null;

    const reopenSelf = () => {
        void openPlatformStickerSheet({
            facade,
            conversationId,
            runtime,
            container,
            onSendSticker,
            onChanged,
            onToast,
        });
    };

    // Hydrate sticker preview images via facade stickerRender with safe lease tracking
    stickers.forEach((sticker) => {
        const sid = asText(sticker?.stickerId, 256);
        if (!sid || typeof facade?.query?.stickerRender !== 'function') return;
        const escSid = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(sid)
            : sid.replace(/["\\]/g, '\\$&');
        const fallbackText = asText(sticker?.description, 120) || '表情';
        void facade.query.stickerRender({ stickerId: sid }).then((rendered) => {
            const leaseId = asText(rendered?.render?.leaseId, 256);
            if (closed) {
                if (leaseId) void facade?.intent?.releaseStickerRender?.({ leaseId });
                return;
            }
            const artSlot = sheet.overlay.querySelector(`[data-stk-art="${escSid}"]`);
            if (!rendered?.ok || !rendered?.render?.url) {
                if (leaseId) void facade?.intent?.releaseStickerRender?.({ leaseId });
                if (artSlot) artSlot.textContent = fallbackText;
                return;
            }
            if (leaseId) activeLeaseIds.add(leaseId);
            if (!artSlot) return;
            const img = document.createElement('img');
            img.className = 'yuzi-pf-sticker-img';
            img.decoding = 'async';
            img.alt = asText(sticker?.description, 120);
            img.onerror = () => {
                if (closed) return;
                artSlot.textContent = fallbackText;
            };
            img.src = rendered.render.url;
            artSlot.replaceChildren(img);
        }).catch(() => {
            if (closed) return;
            const artSlot = sheet.overlay.querySelector(`[data-stk-art="${escSid}"]`);
            if (artSlot) artSlot.textContent = fallbackText;
        });
    });

    const uploadBtn = sheet.overlay.querySelector('[data-stk-upload="1"]');
    const manageBtn = sheet.overlay.querySelector('[data-stk-manage="1"]');
    const subtitleEl = sheet.overlay.querySelector('.phone-ios-sheet-subtitle');

    if (uploadBtn) {
        sheet.bind(uploadBtn, 'click', () => {
            pickImageFiles((files) => {
                if (!files?.length) return;
                sheet.close();
                let uploadSheet = null;
                const dialog = createStickerUploadDialog({
                    files,
                    close: () => uploadSheet?.close?.(),
                    save: (items) => facade.intent.saveStickers({ stickers: items }),
                    onSaved: () => {
                        onToast?.('表情上传成功', false);
                        notifyChanged();
                        reopenSelf();
                    },
                });
                uploadSheet = showSettingsSheet({
                    title: files.length === 1 ? '添加表情' : `添加 ${files.length} 个表情`,
                    doneText: '关闭',
                    className: 'phone-settings-page yuzi-qq-settings-layer',
                    container,
                    runtime,
                    onClose: () => dialog.dispose(),
                });
                const body = uploadSheet?.overlay?.querySelector('.phone-ios-sheet-body');
                if (body) {
                    dialog.content.querySelectorAll('input, textarea, select').forEach((field) => {
                        if (field.tagName === 'INPUT' && ['checkbox', 'radio', 'hidden', 'file', 'range'].includes(field.type)) {
                            return;
                        }
                        field.classList.add('phone-ios-field');
                    });
                    const actionBar = document.createElement('div');
                    actionBar.className = 'phone-ios-row-actions';
                    actionBar.style.marginTop = '12px';
                    actionBar.style.justifyContent = 'flex-end';
                    actionBar.append(...dialog.actions);
                    body.append(dialog.content, actionBar);
                    dialog.focus();
                } else {
                    dialog.dispose();
                }
            }, {
                maxSizeMB: 8,
                runtime,
                onError: (msg) => onToast?.(msg || '选择图片失败', true),
            });
        });
    }

    if (manageBtn) {
        sheet.bind(manageBtn, 'click', () => {
            manageMode = !manageMode;
            manageBtn.textContent = manageMode ? '退出管理' : '管理';
            if (subtitleEl) {
                subtitleEl.textContent = manageMode ? '点击表情将其删除' : '点击表情直接发送';
            }
            sheet.overlay.querySelectorAll('[data-stk-index]').forEach((cell) => {
                cell.classList.toggle('is-custom', manageMode);
            });
        });
    }

    sheet.overlay.querySelectorAll('[data-stk-index]').forEach((cell) => {
        sheet.bind(cell, 'click', async () => {
            const idx = Number(cell.getAttribute('data-stk-index'));
            const sticker = stickers[idx];
            if (!sticker?.stickerId) return;

            if (manageMode) {
                const mountRoot = getDefaultOverlayContainer(container);
                if (!mountRoot) return;
                showConfirmDialog(
                    mountRoot,
                    '删除表情',
                    `确定删除表情「${sticker.description || '未命名'}」吗？`,
                    async () => {
                        const res = await facade.intent.deleteSticker({ stickerId: sticker.stickerId });
                        if (!res?.ok) {
                            onToast?.(res?.error?.message || '删除表情失败', true);
                            return;
                        }
                        onToast?.('已删除表情', false);
                        notifyChanged();
                        sheet.close();
                        reopenSelf();
                    },
                    '删除',
                    '取消',
                    runtime,
                );
                return;
            }

            sheet.close();
            if (typeof onSendSticker === 'function') {
                await onSendSticker(sticker);
            } else if (conversationId) {
                const res = await facade.intent.sendMessage({
                    conversationId,
                    message: {
                        type: 'sticker',
                        stickerId: sticker.stickerId,
                        content: sticker.description || '[表情]',
                    },
                });
                if (!res?.ok) onToast?.(res?.error?.message || '发送表情失败', true);
            }
        });
    });

    return sheet;
}

/**
 * 捕获可滚动页面容器当前的滚动位置与可见动态锚点，
 * 用于重新渲染（如生成/重生成配图、点赞、评论）后稳住视口不回顶。
 */
export function captureScrollAnchor(scrollEl) {
    if (!scrollEl) return null;
    const scrollTop = Math.max(0, Number(scrollEl.scrollTop) || 0);
    let anchorPostId = '';
    let anchorOffsetTop = 0;

    if (typeof scrollEl.getBoundingClientRect === 'function') {
        const containerRect = scrollEl.getBoundingClientRect();
        let targetCard = scrollEl.querySelector?.('[data-ux-post-id][data-ux-active-card="1"]') || null;
        if (!targetCard && typeof document !== 'undefined' && document.activeElement && scrollEl.contains(document.activeElement)) {
            targetCard = document.activeElement.closest?.('[data-ux-post-id]') || null;
        }
        if (!targetCard && scrollTop > 0) {
            const cards = scrollEl.querySelectorAll?.('[data-ux-post-id]');
            if (cards?.length) {
                for (const card of cards) {
                    const r = card.getBoundingClientRect();
                    if (r.bottom > containerRect.top + 8) {
                        targetCard = card;
                        break;
                    }
                }
            }
        }
        if (targetCard) {
            const pid = asText(targetCard.getAttribute?.('data-ux-post-id'), 128);
            if (pid) {
                anchorPostId = pid;
                anchorOffsetTop = targetCard.getBoundingClientRect().top - containerRect.top;
            }
        }
    }

    return { scrollTop, anchorPostId, anchorOffsetTop };
}

/**
 * 恢复可滚动容器的滚动位置（含异步图片解码完成后的二次校准，用户主动滚动时立即让权）。
 */
export function restoreScrollAnchor(scrollEl, snapshot) {
    if (!scrollEl || !snapshot) return;
    const targetTop = Math.max(0, Number(snapshot.scrollTop) || 0);
    const anchorPostId = asText(snapshot.anchorPostId, 128);
    const anchorOffsetTop = Number(snapshot.anchorOffsetTop);

    const applyOnce = () => {
        if (!scrollEl.isConnected) return;
        if (anchorPostId && Number.isFinite(anchorOffsetTop) && typeof scrollEl.getBoundingClientRect === 'function') {
            const escId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(anchorPostId)
                : anchorPostId.replace(/["\\]/g, '\\$&');
            const card = scrollEl.querySelector(`[data-ux-post-id="${escId}"]`);
            if (card) {
                const delta = (card.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top) - anchorOffsetTop;
                if (Math.abs(delta) > 0.5) {
                    scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + delta);
                }
                return;
            }
        }
        scrollEl.scrollTop = targetTop;
    };

    scrollEl.scrollTop = targetTop;
    applyOnce();

    if (typeof window === 'undefined') return;
    let userInteracted = false;
    const cleanups = [];
    const cancel = () => {
        if (userInteracted) return;
        userInteracted = true;
        while (cleanups.length) {
            try { cleanups.pop()(); } catch { /* ignore */ }
        }
    };
    for (const evt of ['wheel', 'touchstart', 'pointerdown']) {
        scrollEl.addEventListener(evt, cancel, { passive: true, once: true });
        cleanups.push(() => scrollEl.removeEventListener(evt, cancel));
    }

    const reapply = () => {
        if (userInteracted || !scrollEl.isConnected) {
            cancel();
            return;
        }
        applyOnce();
    };

    if (typeof requestAnimationFrame === 'function') {
        const raf1 = requestAnimationFrame(() => {
            reapply();
            const raf2 = requestAnimationFrame(reapply);
            cleanups.push(() => cancelAnimationFrame(raf2));
        });
        cleanups.push(() => cancelAnimationFrame(raf1));
    }

    const imgs = scrollEl.querySelectorAll?.('img');
    if (imgs?.length) {
        imgs.forEach((img) => {
            if (img.complete) return;
            img.addEventListener('load', reapply, { once: true });
            img.addEventListener('error', reapply, { once: true });
            cleanups.push(() => {
                img.removeEventListener('load', reapply);
                img.removeEventListener('error', reapply);
            });
        });
    }

    const timer = setTimeout(cancel, 1200);
    cleanups.push(() => clearTimeout(timer));
}

/**
 * 全屏图片 / 视频查看器（带安全区右上角关闭按钮，轻触图片、黑底、× 或按 Esc 均可直接返回）。
 */
export function openPlatformMediaViewer({
    type = '',
    kind = '',
    title = '',
    caption = '',
    message = null,
    url = '',
    imageGenController = null,
    conversationId = '',
    runtime = null,
    container = null,
    fallbackHost = null,
    onRegenerated = null,
    onToast = null,
} = {}) {
    const mediaType = asText(kind, 16) || asText(type, 16) || (message?.type === 'video' ? 'video' : 'image');
    const isVideo = mediaType === 'video';
    let currentUrl = asText(url, 4096) || asText(message?.generatedImagePath, 4096);
    const captionText = asText(title, 4000) || asText(caption, 4000) || asText(message?.content, 4000);

    if (typeof document === 'undefined') return null;

    const viewer = document.createElement('div');
    viewer.className = 'yuzi-pf-media-viewer';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');
    viewer.setAttribute('aria-label', isVideo ? '视频查看' : '图片查看');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'yuzi-pf-media-viewer-close';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.setAttribute('data-pf-media-close', '1');
    closeBtn.textContent = '×';
    viewer.append(closeBtn);

    let mediaEl = null;
    if (isVideo && currentUrl) {
        const video = document.createElement('video');
        video.className = 'yuzi-pf-media-viewer-video';
        video.controls = true;
        video.playsInline = true;
        video.src = currentUrl;
        video.addEventListener('click', (event) => event.stopPropagation());
        mediaEl = video;
        viewer.append(video);
    } else if (!isVideo && currentUrl) {
        const img = document.createElement('img');
        img.className = 'yuzi-pf-media-viewer-img';
        img.src = currentUrl;
        img.alt = captionText || '图片预览';
        img.decoding = 'async';
        mediaEl = img;
        viewer.append(img);
    }

    const displayCaption = captionText || (!currentUrl ? (isVideo ? '暂无视频画面描述' : '暂未生成图片画面') : '');
    let captionEl = null;
    if (displayCaption) {
        captionEl = document.createElement('div');
        captionEl.className = 'yuzi-pf-media-viewer-caption';
        captionEl.textContent = displayCaption;
        captionEl.addEventListener('click', (event) => event.stopPropagation());
        viewer.append(captionEl);
    }

    let closed = false;
    let unregisterRuntime = () => {};
    const close = mountPlatformTemporaryOverlay(viewer, {
        fallbackHost: fallbackHost || container || null,
        statusBarTone: 'light',
        closeOnEscape: true,
        onClose: () => {
            closed = true;
            unregisterRuntime();
            unregisterRuntime = () => {};
        },
    });
    unregisterRuntime = runtime?.registerCleanup?.(close) || (() => {});

    closeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        close();
    });
    viewer.addEventListener('click', (event) => {
        if (event.target === viewer || (!isVideo && event.target === mediaEl)) {
            close();
        }
    });

    if (!isVideo && imageGenController?.isEnabled?.() && conversationId && message?.messageId) {
        const actionsSlot = document.createElement('div');
        actionsSlot.addEventListener('click', (event) => event.stopPropagation());
        viewer.append(actionsSlot);

        const renderGenButton = () => {
            if (closed) return;
            const btn = buildImageGenButton({
                hasImage: Boolean(currentUrl),
                loading: imageGenController.isLoading(message.messageId),
                label: currentUrl ? '🔄 重新生图' : '✨ AI 生成图片',
                onClick: async () => {
                    renderGenButton();
                    const res = await imageGenController.generateMessageImage({
                        conversationId,
                        messageId: message.messageId,
                    });
                    const nextPath = asText(res?.result?.message?.generatedImagePath, 4096);
                    if (!closed && res?.ok && nextPath) {
                        currentUrl = nextPath;
                        const nextImg = document.createElement('img');
                        nextImg.className = 'yuzi-pf-media-viewer-img';
                        nextImg.src = currentUrl;
                        nextImg.alt = captionText || '图片预览';
                        nextImg.decoding = 'async';
                        if (mediaEl?.parentNode) {
                            mediaEl.replaceWith(nextImg);
                        } else if (captionEl?.parentNode) {
                            captionEl.before(nextImg);
                        } else {
                            actionsSlot.before(nextImg);
                        }
                        mediaEl = nextImg;
                        if (captionEl && !captionText) {
                            captionEl.remove();
                            captionEl = null;
                        }
                        await onRegenerated?.(res.result);
                    } else if (!res?.ok && res?.error?.message) {
                        onToast?.(res.error.message, true);
                    }
                    renderGenButton();
                },
            });
            actionsSlot.replaceChildren(btn);
        };
        renderGenButton();
    }

    return close;
}

/**
 * 共享图片资料库懒加载选择器（微信 / LINE / WhatsApp / KakaoTalk 复用）：
 * - 复用主线 `createLazyLoader` + 4 并发有界任务队列，仅对滚动进入视口附近的缩略图解码
 * - 挂载至 `mountPlatformTemporaryOverlay`，覆盖含 Home 区域在内的整屏并保留调用方 App 皮肤类名
 * - 关闭时立即断开观察器并清空待执行队列
 */
export async function openPlatformMediaLibraryPicker({
    facade,
    mediaCache = null,
    library = 'avatar',
    title = '从图片资料选择',
    layerClass = '',
    dialogClass = '',
    gridClass = '',
    itemClass = '',
    cancelClass = '',
    selectedAssetId = '',
    cancelText = '取消',
    fallbackHost = null,
    onSelect = null,
    onToast = null,
} = {}) {
    if (typeof facade?.query?.imageLibrary !== 'function') {
        onToast?.('当前环境未启用图片资料库', true);
        return null;
    }

    let assets = [];
    try {
        const res = await facade.query.imageLibrary({ library });
        assets = res?.ok ? asArray(res.assets) : [];
    } catch (error) {
        onToast?.(error?.message || '读取图片资料库失败', true);
        return null;
    }

    if (!assets.length) {
        const emptyMessage = library === 'avatar'
            ? '图片资料库暂无头像，请先从相册上传'
            : library === 'profile-background'
                ? '图片资料库暂无封面图，请先从相册上传'
                : '图片资料库暂无聊天背景，请先从相册上传';
        onToast?.(emptyMessage, false);
        return null;
    }

    if (typeof document === 'undefined') return null;

    const cleanDialogClass = asText(dialogClass, 256);
    const baseDialogClass = cleanDialogClass.split(/\s+/)[0] || '';
    const cleanSelected = asText(selectedAssetId, 256);
    const resolvedTitle = asText(title, 120) || '从图片资料选择';
    const resolvedGridClass = asText(gridClass, 256) || 'yuzi-pf-sticker-grid';
    const resolvedItemClass = asText(itemClass, 256) || 'yuzi-pf-sticker-cell';
    const resolvedCancelClass = asText(cancelClass, 256)
        || (baseDialogClass ? `${baseDialogClass}-btn` : 'yuzi-ux-btn');

    const backdrop = document.createElement('div');
    backdrop.className = 'yuzi-ux-modal-backdrop';
    backdrop.setAttribute('data-pf-media-library-picker', '1');

    const dialog = document.createElement('div');
    dialog.className = cleanDialogClass || 'yuzi-ux-modal-card';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', resolvedTitle);

    const body = document.createElement('div');
    body.className = baseDialogClass ? `${baseDialogClass}-body` : 'yuzi-ux-modal-body';

    const heading = document.createElement('h3');
    heading.className = baseDialogClass ? `${baseDialogClass}-title` : 'yuzi-ux-modal-title';
    heading.textContent = resolvedTitle;

    const grid = document.createElement('div');
    grid.className = resolvedGridClass;
    grid.setAttribute('data-pf-media-library-grid', '1');

    const actions = document.createElement('div');
    actions.className = baseDialogClass ? `${baseDialogClass}-actions` : 'yuzi-ux-modal-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = resolvedCancelClass;
    cancelBtn.textContent = asText(cancelText, 32) || '取消';
    if (baseDialogClass) {
        cancelBtn.style.gridColumn = '1 / -1';
    }

    actions.append(cancelBtn);
    body.append(heading, grid);
    dialog.append(body, actions);
    backdrop.append(dialog);

    let closed = false;
    const loadQueue = createBoundedTaskQueue(4);
    const lazyTasks = new WeakMap();
    const fallbackLeaseIds = new Set();

    const releaseFallbackLeases = () => {
        for (const leaseId of fallbackLeaseIds) {
            try {
                const out = facade?.intent?.releaseMediaRender?.({ leaseId });
                if (out && typeof out.catch === 'function') out.catch(() => {});
            } catch { /* ignore */ }
        }
        fallbackLeaseIds.clear();
    };

    const loadAssetUrl = async (assetId) => {
        if (mediaCache && typeof mediaCache.loadMedia === 'function') {
            return mediaCache.loadMedia(assetId);
        }
        if (typeof facade?.query?.mediaRender !== 'function') return '';
        try {
            const rendered = await facade.query.mediaRender({ assetId });
            const leaseId = asText(rendered?.render?.leaseId, 256);
            const url = asText(rendered?.render?.url, 4096);
            if (closed || !rendered?.ok || !url) {
                if (leaseId) {
                    const out = facade?.intent?.releaseMediaRender?.({ leaseId });
                    if (out && typeof out.catch === 'function') out.catch(() => {});
                }
                return '';
            }
            if (leaseId) fallbackLeaseIds.add(leaseId);
            return url;
        } catch {
            return '';
        }
    };

    const lazyLoader = typeof window !== 'undefined'
        ? createLazyLoader((element) => {
            const task = lazyTasks.get(element);
            lazyTasks.delete(element);
            if (task) loadQueue.add(task);
        }, {
            root: grid,
            rootMargin: '140px 0px',
            threshold: 0.01,
        })
        : {
            observe: (element) => {
                const task = lazyTasks.get(element);
                lazyTasks.delete(element);
                if (task) loadQueue.add(task);
            },
            unobserve: () => {},
            disconnect: () => {},
        };

    const close = mountPlatformTemporaryOverlay(backdrop, {
        layerClass,
        fallbackHost,
        closeOnEscape: true,
        onClose: () => {
            closed = true;
            lazyLoader.disconnect();
            loadQueue.dispose();
            releaseFallbackLeases();
        },
    });

    cancelBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) close();
    });

    assets.forEach((asset) => {
        const assetId = asText(asset?.assetId, 256);
        if (!assetId) return;
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `${resolvedItemClass}${cleanSelected && assetId === cleanSelected ? ' is-selected' : ''}`;
        item.setAttribute('data-pf-library-asset', assetId);
        if (cleanSelected && assetId === cleanSelected) {
            item.setAttribute('aria-pressed', 'true');
        }
        item.addEventListener('click', () => {
            close();
            void Promise.resolve(onSelect?.(assetId, asset)).catch(() => {});
        });
        grid.append(item);

        lazyTasks.set(item, async () => {
            if (closed || !item.isConnected) return;
            const url = await loadAssetUrl(assetId);
            if (closed || !url || !item.isConnected) return;
            const img = document.createElement('img');
            img.alt = asText(asset?.name, 120);
            img.decoding = 'async';
            img.src = url;
            item.replaceChildren(img);
            try {
                await img.decode?.();
            } catch { /* ignore decode rejection */ }
        });
        lazyLoader.observe(item);
    });

    return close;
}

/**
 * 封装 `launchVoiceVideoCall` 发起语音 / 视频通话，统一返回 `{ dispose }` 句柄。
 */
export function openPlatformCall({
    facade,
    scopeId = '',
    platform = 'wechat',
    conversation,
    hostEl,
    mode = 'voice',
    selfName = '我',
    storyTime = '',
    renderAvatar = null,
    onFinished = null,
    onToast = null,
} = {}) {
    if (!conversation?.conversationId) {
        onToast?.('未选择通话会话', true);
        return { dispose() {} };
    }
    if (conversation.kind === 'group') {
        onToast?.('群聊暂不支持发起单人通话', true);
        return { dispose() {} };
    }
    const targetHost = hostEl || getDefaultOverlayContainer(null);
    if (!targetHost && !getPhoneTemporaryLayerHost()) {
        onToast?.('当前界面无法打开通话浮层', true);
        return { dispose() {} };
    }

    let avatarNode = null;
    if (typeof renderAvatar === 'function') {
        try {
            avatarNode = renderAvatar(conversation, { selfName }) || null;
        } catch {
            avatarNode = null;
        }
    }

    const handle = launchVoiceVideoCall({
        hostEl: targetHost,
        platform: normalizeMessagingPlatform(platform),
        scopeId: asText(scopeId, 512) || asText(conversation?.scopeId, 512),
        conversation,
        mode: mode === 'video' ? 'video' : 'voice',
        avatarNode,
        facade,
        storyTime: asText(storyTime, 128) || asText(conversation?.lastMessage?.storyTime, 128),
        onFinished: (record) => {
            void onFinished?.(record);
        },
    });
    return handle || { dispose() {} };
}

/**
 * 统一长按消息操作单（基于主线 `showSettingsActionSheet`）：
 * 回复/引用、复制、编辑、撤回、给正文角色看、多选给正文看、平台附加项、删除。
 */
export function openPlatformMessageActionSheet({
    facade,
    scopeId = '',
    platform = 'wechat',
    conversation,
    message,
    allMessages = [],
    selfName = '我',
    resolvePersonName = null,
    runtime = null,
    container = null,
    onReply = null,
    onUpdated = null,
    onToast = null,
    extraActions = [],
} = {}) {
    const cid = asText(conversation?.conversationId, 256);
    const mid = asText(message?.messageId, 256);
    if (!cid || !mid) return null;

    const resolvedScope = asText(scopeId, 512) || asText(conversation?.scopeId, 512);
    const msgType = asText(message?.type, 32) || 'text';
    const isSystem = message?.senderType === 'system' || message?.senderId === '__system__' || msgType === 'system';
    const isRecalled = msgType === 'recalled';
    const isSelf = message?.senderType === 'self' || message?.senderId === SELF_ID;
    const isEditable = !isSystem && !isRecalled && EDITABLE_MESSAGE_TYPES.has(msgType);

    const actions = [];

    if (!isSystem && !isRecalled && typeof onReply === 'function') {
        actions.push({
            label: '回复 / 引用',
            onSelect: () => { onReply(message); },
        });
    }

    if (!isRecalled) {
        actions.push({
            label: '复制内容',
            onSelect: async () => {
                const text = messageCopyText(message);
                if (!text) {
                    onToast?.('该消息无可复制文字', true);
                    return;
                }
                const ok = await copyTextToClipboard(text);
                onToast?.(ok ? '已复制' : '复制失败', !ok);
            },
        });
    }

    if (isEditable) {
        actions.push({
            label: msgType === 'transfer' ? '编辑转账备注' : '编辑消息',
            onSelect: () => {
                openPlatformEditMessageSheet({
                    facade,
                    conversation,
                    message,
                    runtime,
                    container,
                    onUpdated: (updatedMsg) => onUpdated?.({ reason: 'message-edited', message: updatedMsg }),
                    onToast,
                });
            },
        });
    }

    if (isSelf && !isSystem && !isRecalled) {
        actions.push({
            label: '撤回消息',
            onSelect: async () => {
                try {
                    const res = await facade.intent.recallMessage({
                        conversationId: cid,
                        messageId: mid,
                    });
                    if (!res?.ok) {
                        onToast?.(res?.error?.message || '撤回失败', true);
                        return;
                    }
                    onToast?.('已撤回消息', false);
                    await onUpdated?.({ reason: 'message-recalled', result: res.result });
                } catch (error) {
                    onToast?.(error?.message || '撤回失败', true);
                }
            },
        });
    }

    if (!isSystem && !isRecalled) {
        actions.push({
            label: '给正文角色看',
            onSelect: async () => {
                await showChatMessagesToStory({
                    platform,
                    conversation,
                    messages: [message],
                    selfName,
                    scopeId: resolvedScope,
                    resolvePersonName,
                    onToast,
                });
            },
        });
    }

    if (asArray(allMessages).length > 0 && !isSystem && !isRecalled) {
        actions.push({
            label: '多选给正文看',
            onSelect: () => {
                openShowToStoryMultiPicker({
                    platform,
                    conversation,
                    allMessages,
                    initialMessageId: mid,
                    selfName,
                    scopeId: resolvedScope,
                    resolvePersonName,
                    runtime,
                    container,
                    onToast,
                });
            },
        });
    }

    for (const extra of asArray(extraActions)) {
        if (extra && extra.label && typeof extra.onSelect === 'function') {
            actions.push({
                label: String(extra.label),
                danger: extra.danger === true,
                onSelect: () => extra.onSelect(message),
            });
        }
    }

    actions.push({
        label: '删除消息',
        danger: true,
        onSelect: () => {
            const mountRoot = getDefaultOverlayContainer(container);
            if (!mountRoot) return;
            showConfirmDialog(
                mountRoot,
                '删除消息',
                '确定删除这条消息吗？删除后无法恢复。',
                async () => {
                    try {
                        const res = await facade.intent.deleteMessages({
                            conversationId: cid,
                            messageIds: [mid],
                        });
                        if (!res?.ok) {
                            onToast?.(res?.error?.message || '删除消息失败', true);
                            return;
                        }
                        onToast?.('已删除消息', false);
                        await onUpdated?.({ reason: 'messages-deleted', messageIds: [mid], result: res.result });
                    } catch (error) {
                        onToast?.(error?.message || '删除消息失败', true);
                    }
                },
                '删除',
                '取消',
                runtime,
            );
        },
    });

    const preview = messageCopyText(message).slice(0, 32);
    return showSettingsActionSheet({
        title: preview ? `消息操作 · “${preview}${messageCopyText(message).length > 32 ? '…' : ''}”` : '消息操作',
        className: 'phone-settings-page yuzi-pf-action-sheet-layer',
        actions,
        runtime,
    });
}

/**
 * 跨平台重复联系人守卫与迁移确认（Option A）：
 * - 新联系人或同平台联系人：直接调用 `facade.intent.createPrivateConversation`
 * - 若同名私聊联系人已存在于其他通讯软件：绝不静默抢占，弹出 `showConfirmDialog` 确认是否迁移；
 *   用户取消则保持原状，用户确认后按需恢复好友状态并迁移 `platform`。
 */
export async function addOrMigratePrivateContact({
    facade,
    name,
    targetPlatform = QQ_PLATFORM_ID,
    container = null,
    onToast = null,
} = {}) {
    const cleanName = asText(name, 256);
    const target = normalizeMessagingPlatform(targetPlatform);
    if (!cleanName) {
        return {
            ok: false,
            reason: 'empty',
            error: { message: '请输入联系人姓名' },
        };
    }

    let existing = null;
    if (typeof facade?.query?.conversations === 'function') {
        try {
            const listRes = await facade.query.conversations();
            if (listRes?.ok !== false) {
                existing = asArray(listRes?.conversations).find((c) => (
                    c?.kind === 'private'
                    && !c?.assistantCharacterId
                    && asText(c?.formalName, 256) === cleanName
                )) || null;
            }
        } catch {
            existing = null;
        }
    }

    if (existing && normalizeMessagingPlatform(existing.platform) !== target) {
        const otherPlatform = normalizeMessagingPlatform(existing.platform);
        const otherLabel = resolveMessagingPlatformLabel(otherPlatform);
        const targetLabel = resolveMessagingPlatformLabel(target);
        const shellHost = getPhoneTemporaryLayerHost();
        const mountRoot = (shellHost && (!container || shellHost.parentElement?.contains?.(container)))
            ? shellHost
            : getDefaultOverlayContainer(container);

        if (!mountRoot) {
            onToast?.(`联系人已在${otherLabel}，当前无法打开迁移确认框`, true);
            return { ok: false, cancelled: true, existingPlatform: otherPlatform };
        }

        const confirmed = await new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            try {
                showConfirmDialog(
                    mountRoot,
                    `联系人已在${otherLabel}`,
                    `“${cleanName}”目前是 ${otherLabel} 好友，是否将 ta 迁移到 ${targetLabel}？（迁移后将从 ${otherLabel} 列表移出，原有聊天记录保留）`,
                    () => finish(true),
                    `迁移到${targetLabel}`,
                    '取消',
                    null,
                    { onCancel: () => finish(false) },
                );
            } catch {
                finish(false);
            }
        });

        if (!confirmed) {
            return { ok: false, cancelled: true, existingPlatform: otherPlatform };
        }

        if (existing.status === 'removed' || existing.status === 'readonly' || existing.status === 'contact') {
            const restoreRes = await facade?.intent?.createPrivateConversation?.({
                name: existing.formalName || cleanName,
                platform: target,
            });
            if (restoreRes && !restoreRes.ok) {
                return restoreRes;
            }
        }

        const moveRes = await facade?.intent?.updateConversationPlatform?.({
            conversationId: existing.conversationId,
            platform: target,
        });
        if (moveRes && !moveRes.ok) {
            return moveRes;
        }

        return {
            ok: true,
            migrated: true,
            created: false,
            fromPlatform: otherPlatform,
            conversation: moveRes?.result?.conversation
                || moveRes?.conversation
                || { ...existing, platform: target },
        };
    }

    const res = await facade?.intent?.createPrivateConversation?.({
        name: cleanName,
        platform: target,
    });
    if (!res?.ok) {
        return res || { ok: false, error: { message: '添加联系人失败' } };
    }

    return {
        ok: true,
        migrated: false,
        created: res.result?.created !== false,
        conversation: res.result?.conversation || res.conversation,
    };
}
