import { t } from '../../i18n/index.js';
import { TABLE_POPUP_MODEL_ID } from '../settings.js';
import {
    getMessagingPlatformDefinition,
    normalizeMessagingPlatform,
    QQ_PLATFORM_ID,
    resolveMessagingPlatformLabel,
} from '../../qq-v2/platforms.js';
import {
    getQQV2Facade,
    subscribeQQV2ProactiveMessages,
} from '../../qq-v2/runtime/default-runtime.js';
import {
    getConvPrefs,
    getGlobalUxSettings,
} from '../../qq-v2/storage/ux-state-store.js';

export const QQ_FULLSCREEN_OVERLAY_SOURCE_KEY = 'qq';
export const QQ_FULLSCREEN_OVERLAY_SOURCE_ID = 'qq';

function normalizeText(value) {
    return String(value ?? '').trim();
}

function toUnitRandom(random) {
    const value = Number(random());
    return Number.isFinite(value)
        ? Math.max(0, Math.min(1 - Number.EPSILON, value))
        : 0;
}

function toSourceEvent(conversation) {
    const conversationId = normalizeText(conversation?.conversationId);
    const senderName = normalizeText(conversation?.title || conversation?.formalName);
    const conversationKind = conversation?.kind === 'group' ? 'group' : 'private';
    if (!conversationId
        || !senderName
        || (conversation?.status && conversation.status !== 'active')
        || (conversationKind === 'group' && conversation?.group?.selfExited === true)) {
        return null;
    }
    const rawPlatform = normalizeText(conversation?.platform);
    const platform = rawPlatform ? normalizeMessagingPlatform(rawPlatform) : '';
    const platformAvatarId = platform
        ? normalizeText(conversation?.platformAvatars?.[platform])
        : '';
    const resolvedAvatarId = conversationKind === 'group'
        ? ''
        : (platformAvatarId || normalizeText(conversation?.avatarAssetId));
    return Object.freeze({
        conversationId,
        conversationKind,
        senderName,
        avatarAssetId: resolvedAvatarId,
        ...(platform ? { platform } : {}),
        ...(conversationKind !== 'group' && conversation?.avatarFrameAssetId ? { avatarFrameAssetId: normalizeText(conversation.avatarFrameAssetId) } : {}),
    });
}

export function createQQFullscreenOverlaySourceAdapter(options = {}) {
    const getFacade = typeof options.getFacade === 'function' ? options.getFacade : getQQV2Facade;
    const subscribeProactiveMessages = typeof options.subscribeProactiveMessages === 'function'
        ? options.subscribeProactiveMessages
        : subscribeQQV2ProactiveMessages;
    const random = typeof options.random === 'function' ? options.random : Math.random;

    const listConversations = async () => {
        const result = await getFacade()?.query?.conversations?.();
        return result?.ok === true && Array.isArray(result.conversations)
            ? result.conversations
            : [];
    };

    const resolveScopeId = async (eventScopeId = '') => {
        const direct = normalizeText(eventScopeId);
        if (direct) return direct;
        const query = getFacade()?.query;
        const readContext = typeof query?.currentContext === 'function' ? query.currentContext : query?.bootstrap;
        if (typeof readContext !== 'function') return '';
        try {
            const snapshot = await readContext.call(query);
            return snapshot?.ok === true ? normalizeText(snapshot?.context?.scopeId) : '';
        } catch {
            return '';
        }
    };

    return Object.freeze({
        id: QQ_FULLSCREEN_OVERLAY_SOURCE_ID,
        modelId: TABLE_POPUP_MODEL_ID,
        modelIds: Object.freeze([TABLE_POPUP_MODEL_ID]),
        defaultEnabled: true,
        matches(context) {
            return context?.sourceKind === QQ_FULLSCREEN_OVERLAY_SOURCE_ID;
        },
        getSignature() {
            return QQ_FULLSCREEN_OVERLAY_SOURCE_ID;
        },
        readEvents(context) {
            const seen = new Set();
            const contextScopeId = normalizeText(context?.scopeId);
            return Object.freeze((Array.isArray(context?.events) ? context.events : [])
                .map((event) => {
                    const senderName = normalizeText(event?.senderName);
                    const conversationId = normalizeText(event?.conversationId);
                    const eventScopeId = normalizeText(event?.scopeId) || contextScopeId;
                    if (conversationId && eventScopeId && getConvPrefs(eventScopeId, conversationId).muted === true) {
                        return null;
                    }
                    const identity = conversationId || senderName;
                    if (!senderName || !identity || seen.has(identity)) return null;
                    seen.add(identity);
                    const group = event?.conversationKind === 'group';
                    const rawPlatform = normalizeText(event?.platform);
                    const platform = rawPlatform ? normalizeMessagingPlatform(rawPlatform) : '';
                    const platformLabel = platform ? resolveMessagingPlatformLabel(platform) : '';
                    const route = platform ? getMessagingPlatformDefinition(platform).route : '';
                    const baseText = group ? t`${senderName}发送了1条消息` : t`${senderName}给你发了1条消息`;
                    const showPlatformPrefix = Boolean(platform && platform !== QQ_PLATFORM_ID && platformLabel);
                    return Object.freeze({
                        kind: 'message-notification',
                        sourceId: QQ_FULLSCREEN_OVERLAY_SOURCE_ID,
                        sheetKey: QQ_FULLSCREEN_OVERLAY_SOURCE_KEY,
                        ...(conversationId ? { conversationId } : {}),
                        senderName,
                        avatarAssetId: normalizeText(event?.avatarAssetId),
                        ...(!group && event?.avatarFrameAssetId ? { avatarFrameAssetId: normalizeText(event.avatarFrameAssetId) } : {}),
                        ...(platform ? {
                            platform,
                            platformLabel,
                            route,
                        } : {}),
                        text: showPlatformPrefix ? `[${platformLabel}] ${baseText}` : baseText,
                    });
                })
                .filter(Boolean));
        },
        async readTestEvents() {
            const conversations = (await listConversations())
                .map(toSourceEvent)
                .filter(Boolean);
            if (conversations.length === 0) return [];
            return [conversations[Math.floor(toUnitRandom(random) * conversations.length)]];
        },
        subscribe(listener) {
            if (typeof listener !== 'function') return () => {};
            return subscribeProactiveMessages(async (event) => {
                if (getGlobalUxSettings().dndMuted === true) return;
                const scopeId = await resolveScopeId(event?.scopeId);
                const requestedIds = [...new Set((Array.isArray(event?.conversationIds)
                    ? event.conversationIds
                    : [])
                    .map(normalizeText)
                    .filter((cid) => Boolean(cid) && (!scopeId || getConvPrefs(scopeId, cid).muted !== true)))];
                if (requestedIds.length === 0) return;
                const conversationById = new Map((await listConversations())
                    .map(toSourceEvent)
                    .filter(Boolean)
                    .map(item => [item.conversationId, item]));
                const events = requestedIds
                    .map(conversationId => conversationById.get(conversationId))
                    .filter(Boolean);
                if (events.length > 0) await listener(events);
            });
        },
    });
}
