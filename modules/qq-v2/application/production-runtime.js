import { t } from '../../i18n/index.js';
import { createQQV2Facade } from './facade.js';
import { normalizeMessagingPlatform, QQ_PLATFORM_ID, resolveMessagingPlatformLabel } from '../platforms.js';
import {
    attachUxStateStore, deleteUxScopeState, getConvPrefs, getConversationActivity, getConversationPresence, getCurrentStoryFloor,
    getGlobalUxSettings, hydrateUxScope, listSocialPosts, patchConversationActivity,
    summarizeCallRecordById,
} from '../storage/ux-state-store.js';
import { applyReplyPacingResult, buildRealisticPacingPromptRule, prepareOutgoingSend, recordActiveOnlineTouch } from '../ui/pacing-engine.js';
import { playPlatformNotificationChime } from '../ui/sound-effects.js';
import { SOCIAL_FEED_SUPPORTED_PLATFORMS, buildChatPromptSocialFeedContext } from '../prompt/social-feed-prompt.js';
import { getDB } from '../../phone-core/db-bridge.js';
import { createQQV2DatabaseCurrentApiPreset, isQQV2DatabaseCurrentApiPresetId } from '../database-current-api.js';
import { createQQV2GlobalRuntimeSettings, pickProactivePatchFields } from './global-runtime-settings.js';
import { createVoiceRuntime } from './voice-runtime.js';
import { createAuxiliaryWorldbookSync } from './runtime-auxiliary-worldbook.js';
import { createProactiveStoryScheduler } from './runtime-proactive-scheduler.js';
import { createCallAndSocialService } from './runtime-call-social.js';
import { createRuntimeMediaPipeline } from './runtime-media-pipeline.js';
import { createQQV2Repository } from '../domain/repository.js';
import { createQQV2ActionService } from '../protocol/action-service.js';
import { parseQQV2Response, validateQQV2ActionBatch } from '../protocol/xml.js';
import { createQQV2ProactiveService } from '../proactive/service.js';
import { buildManualQQV2Request, buildQQV2GroupMemorySections, buildQQV2PrivateMemorySections, buildQQV2StoryContext } from '../prompt/materializer.js';
import { buildQQV2StickerCatalog } from '../prompt/sticker-catalog.js';
import { formatQQHistory } from '../prompt/history.js';
import { createQQV2RequestService } from '../request/service.js';
import { createSillyTavernQQV2Backend } from '../request/backend-proxy.js';
import { createQQV2BackendRouter, createQQV2DatabaseCurrentApiBackend } from '../request/database-current-api-backend.js';
import { createQQContactPackService } from '../resources/contact-pack.js';
import { createQQImageLibraryPackService } from '../resources/image-library-pack.js';
import { createQQDefaultImageLibraryInstaller } from '../resources/default-image-library.js';
import { createQQV2ResourceService } from '../resources/service.js';
import { createIndexedDbQQV2StateStore, createQQV2SharedResourceStorage } from '../storage/state-store.js';
import { qqFailureLog } from '../request/failure-log.js';
import { createQQV2Runtime } from '../runtime/runtime.js';
import { createQQV2SillyTavernWorldbookGateway } from '../worldbook/st-gateway.js';
import { createQQV2WorldbookProjectionService } from '../worldbook/projection-service.js';
import { formatQQV2MessageSemantic } from '../domain/message-semantics.js';
import { createHostChatDeletedFact, resolveDeletedQQV2Scope } from '../host/lifecycle.js';
import { observeFinalPromptForViewer } from '../../integration/final-prompt-viewer-bridge.js';
import { createWorldbookContextResolver } from '../../worldbook-reading/context-resolver.js';
import { buildImagePromptTranslationMessages, createImagePromptTranslationService } from '../../image-generation/prompt-translation-service.js';
import { sillyTavernWorldbookReadingCatalog } from '../../worldbook-reading/st-catalog-adapter.js';
import { sillyTavernWorldbookReadingRuntimes } from '../../worldbook-reading/st-runtime-adapter.js';
import { createQQV2RenderLeaseManager } from './render-leases.js';
import {
    BUILT_IN_PROMPT_PRESET_BY_SETTING, SELF_ID, asArray, asObject, asText, buildGroupIdentity,
    buildPrivateIdentity, cloneGlobalSettings, cloneModelLoadDraft, codedError,
    conversationDeletingError, createMessageReferences,
    createPersonReferences, currentContext, defaultGlobalSettings, hasOwn,
    normalizeEnabledPlatforms, pickKnownWorldbookSettings, pickOwnKeys, privateOnlyError,
    readConversationHistories, resolveConversationFacts, resolveHeaders, runtimeSettingsPatch, safeRead,
    safeReadAsync, truncateConversationHistory, uniqueIds, voiceBindingsForRead,
} from './runtime-helpers.js';

const WORLDBOOK_CONVERSATION_SCAN_LIMIT = 3;
const CALL_SUMMARY_MESSAGE_RE = /^\[(?:语音通话|视频通话)\s*·[^\]]*\|id:call_/;

function formatWorldbookHistory(messages, peopleById, { limit = WORLDBOOK_CONVERSATION_SCAN_LIMIT } = {}) {
    const source = asArray(messages);
    if (source.length === 0) return [];
    const maxCount = limit === null || limit === Infinity
        ? source.length
        : (Number.isInteger(limit) && limit >= 0 ? limit : WORLDBOOK_CONVERSATION_SCAN_LIMIT);
    if (maxCount === 0) return [];
    const resolvePersonName = (personId) => {
        const person = peopleById instanceof Map ? peopleById.get(personId) : asObject(peopleById)[personId];
        return typeof person === 'string' ? person : person?.formalName;
    };
    const recent = [];
    for (let index = source.length - 1; index >= 0 && recent.length < maxCount; index -= 1) {
        const message = source[index];
        if (!message || typeof message !== 'object' || message.deleted === true || message.isDeleted === true || message.deletedAt) {
            continue;
        }
        const content = formatQQV2MessageSemantic(message, { resolvePersonName });
        if (!asText(content)) continue;
        recent.push({ ...message, content });
    }
    return recent.reverse();
}

function insertSystemMessage(messages, content) {
    if (!content) return;
    messages.splice(Math.max(0, messages.length - 1), 0, Object.freeze({ role: 'system', content }));
}

const mergeWorldbookSettings = (sharedWb, localWb) => ({
    ...asObject(sharedWb),
    bookName: asText(localWb?.bookName, 256),
    channelName: asText(localWb?.channelName, 64) || 'QQ',
});

const buildStoryContextForSettings = (storyMessages, settings) => buildQQV2StoryContext(
    storyMessages,
    settings.hostContextTurns,
    { extractTag: settings.hostContextExtractTag, excludeTags: settings.hostContextExcludeTags },
);

const recordIncomingReplyActivity = (scopeId, cid, { isOpen, floor, storyTime, mentionedSelf = false, extra = null }) => {
    patchConversationActivity(scopeId, cid, {
        ...(isOpen
            ? { readUnrepliedFloor: floor, readUnrepliedMentionedSelf: mentionedSelf }
            : { arrivedFloor: floor, arrivedStoryTime: storyTime, readUnrepliedFloor: null }),
        deferredFloor: null,
        ...extra,
    });
};

const buildUserChatActivityPatch = (scopeId, cid, { floor, message = null, replyCount = 0 } = {}) => {
    const act = getConversationActivity(scopeId, cid);
    if (replyCount > 0) {
        return act.userChatFloor === floor && act.userChatSentCount > 0
            ? { userChatReplyCount: act.userChatReplyCount + replyCount }
            : null;
    }
    const isVoice = message?.type === 'voice';
    return act.userChatFloor === floor
        ? { userChatSentCount: act.userChatSentCount + 1, userChatUsedVoice: act.userChatUsedVoice || isVoice }
        : { userChatFloor: floor, userChatSentCount: 1, userChatReplyCount: 0, userChatUsedVoice: isVoice };
};

const tryPlayNotificationChime = (scopeId, cid, conversation) => Boolean(
    conversation && playPlatformNotificationChime(conversation.platform, { conversationMuted: getConvPrefs(scopeId, cid).muted === true }),
);

/**
 * The production composition root. It is the only place where QQ v2 joins
 * the host, persistence, request pipeline, worldbook services and the UI
 * facade. Domain modules remain independently testable through their seams.
 */
export function createQQV2ProductionRuntime(options = {}) {
    const host = options.host;
    if (!host || typeof host.readScope !== 'function') {
        throw new TypeError(t('QQ v2 production runtime 需要有效的 host adapter'));
    }

    let lifecycle = null;
    let destroyed = false;
    const isDestroyed = () => destroyed || lifecycle?.getStatus?.().phase === 'destroyed';
    const captureScopeSession = (expectedScopeId) => lifecycle?.captureScopeSession?.(expectedScopeId) || null;
    const runHostMutation = (operation) => lifecycle.runHostMutation(operation);
    const currentScopeId = () => asText(captureScopeSession()?.scopeId, 512);
    const scopeSessionIsCurrent = (scopeSession) => {
        try { return scopeSession?.isCurrent?.() === true && scopeSession.signal?.aborted !== true; }
        catch { return false; }
    };
    const scopeSessionIsReady = (scopeSession) => scopeSessionIsCurrent(scopeSession) && scopeSession?.isReady?.() === true;
    const scopeInactiveError = () => codedError(t('QQ 作用域已切换，当前操作已取消'), 'scope_inactive');
    const assertReadyScopeSession = (scopeSession) => {
        if (scopeSessionIsReady(scopeSession)) return scopeSession;
        throw scopeInactiveError();
    };
    const captureReadyScopeSession = (expectedScopeId) => assertReadyScopeSession(captureScopeSession(expectedScopeId));
    const assertOptionalCurrentScopeSession = (scopeSession) => {
        if (!scopeSession || scopeSessionIsCurrent(scopeSession)) return scopeSession;
        throw scopeInactiveError();
    };

    const stateStore = options.stateStore || createIndexedDbQQV2StateStore(options);
    attachUxStateStore(stateStore);
    const sharedStorage = options.sharedStorage || createQQV2SharedResourceStorage({ stateStore });
    const repository = options.repository || createQQV2Repository({ stateStore });
    const globalRuntimeSettings = options.globalRuntimeSettings || createQQV2GlobalRuntimeSettings({ stateStore });
    const imageLibraryPacks = options.imageLibraryPacks || createQQImageLibraryPackService({ stateStore });
    const defaultImageLibrary = options.defaultImageLibrary || createQQDefaultImageLibraryInstaller({
        stateStore,
        fetchImpl: options.fetchImpl || (typeof window === 'undefined' ? null : globalThis.fetch?.bind(globalThis)),
    });
    const getDatabaseApi = typeof options.getDatabaseApi === 'function' ? options.getDatabaseApi : () => safeRead(getDB, null);
    const resources = options.resources || createQQV2ResourceService({
        storage: sharedStorage,
        readMedia: (key) => stateStore.readMedia(key),
        cryptoApi: options.cryptoApi,
    });
    const contactPacks = options.contactPacks || createQQContactPackService({
        repository,
        listVoiceEntries: () => resources.listVoiceEntries?.() || [],
    });
    const primaryBackend = options.backend || createSillyTavernQQV2Backend({
        getRequestHeaders: () => resolveHeaders(host),
        logger: options.logger,
        onPromptReady: observeFinalPromptForViewer,
    });
    const backend = createQQV2BackendRouter({
        primaryBackend,
        databaseBackend: createQQV2DatabaseCurrentApiBackend({ getDatabaseApi, onPromptReady: observeFinalPromptForViewer }),
    });
    const resolveApiPreset = (presetId) => (
        isQQV2DatabaseCurrentApiPresetId(presetId) ? createQQV2DatabaseCurrentApiPreset() : resources.getApiPresetForRequest(presetId)
    );
    const getImageGenerationConfig = typeof options.getImageGenerationConfig === 'function' ? options.getImageGenerationConfig : () => ({});
    const promptTranslationService = options.promptTranslationService || createImagePromptTranslationService({
        backend,
        apiPresetResolver: resolveApiPreset,
        now: options.now,
    });
    const getImageGenerationPreset = typeof resources.getImageGenerationPreset === 'function'
        ? resources.getImageGenerationPreset.bind(resources)
        : async () => null;
    const resolveImagePromptTranslation = async ({ prompt, apiPresetId, imageGenerationPresetId, timeoutMs, signal } = {}) => {
        const preset = await getImageGenerationPreset(asText(imageGenerationPresetId, 256));
        return promptTranslationService.translate({
            prompt: typeof prompt === 'string' ? prompt : '',
            apiPresetId: asText(apiPresetId, 256),
            messages: buildImagePromptTranslationMessages(preset?.entries),
            timeoutMs,
            signal,
        });
    };

    const worldbookGateway = options.worldbookGateway || createQQV2SillyTavernWorldbookGateway({
        mergeEntryChanges: true,
        getContext: () => host.readRawContext?.(),
        captureScopeSession,
    });
    const worldbookContextResolver = options.worldbookContextResolver || createWorldbookContextResolver({
        catalog: options.worldbookReadingCatalog || sillyTavernWorldbookReadingCatalog,
        templateRuntime: options.templateRuntime ?? sillyTavernWorldbookReadingRuntimes.templateRuntime,
        mvuRuntime: options.mvuRuntime ?? sillyTavernWorldbookReadingRuntimes.mvuRuntime,
        shujukuRuntime: options.shujukuRuntime ?? sillyTavernWorldbookReadingRuntimes.shujukuRuntime,
    });
    const resolveWorldbookContent = (request) => worldbookContextResolver.resolve(request);

    const resolveWorldbookSettings = async (scopeId, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const [local, shared] = await Promise.all([
            repository.getWorldbookSettings(scopeId),
            globalRuntimeSettings.get(scopeId, { scopeSession }),
        ]);
        assertOptionalCurrentScopeSession(scopeSession);
        return mergeWorldbookSettings(shared.worldbook, local);
    };
    const updateWorldbookSettings = async (scopeId, patch = {}, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const source = asObject(patch);
        const sharedPatch = pickOwnKeys(source, ['enabled', 'timeWindow', 'injectionCount', 'light', 'depth', 'keywords']);
        if (Object.keys(sharedPatch).length > 0) {
            await globalRuntimeSettings.update(scopeId, { worldbook: sharedPatch }, { scopeSession });
            assertOptionalCurrentScopeSession(scopeSession);
        }
        const localPatch = pickOwnKeys(source, ['bookName', 'channelName']);
        if (Object.keys(localPatch).length > 0) {
            await repository.updateWorldbookSettings(scopeId, localPatch, { scopeSession });
            assertOptionalCurrentScopeSession(scopeSession);
        }
        return resolveWorldbookSettings(scopeId, { scopeSession });
    };
    const projectionService = options.projectionService || createQQV2WorldbookProjectionService({
        repository,
        worldbookGateway,
        worldbookSettings: Object.freeze({ get: resolveWorldbookSettings, update: updateWorldbookSettings }),
    });
    const openedConversationByScope = new Map();
    const getOpenedConversationId = (scopeId) => {
        const opened = openedConversationByScope.get(scopeId);
        return opened && opened.isVisible?.() !== false ? opened.conversationId : '';
    };
    const clearOpenedConversation = (scopeId, conversationId) => {
        if (openedConversationByScope.get(scopeId)?.conversationId === conversationId) {
            openedConversationByScope.delete(scopeId);
        }
    };
    const actionService = options.actionService || createQQV2ActionService({ repository, getOpenedConversationId });
    const renderLeases = createQQV2RenderLeaseManager({ objectUrlApi: options.objectUrlApi, cryptoApi: options.cryptoApi, repository });
    const subscribers = new Set();
    const proactiveMessageSubscribers = new Set();
    const deletingConversationKeys = new Set();
    const inactiveProjectionScopeIds = new Set();
    let worldbookMutation = Promise.resolve();

    const addSubscriber = (set) => (listener) => {
        if (typeof listener !== 'function') return () => {};
        set.add(listener);
        return () => set.delete(listener);
    };

    const runWorldbookMutation = (operation) => {
        const task = worldbookMutation.then(operation, operation);
        worldbookMutation = task.catch(() => {});
        return task;
    };

    const removeInactiveScopeProjections = async (scopeId) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return { status: 'removed' };
        let result;
        try {
            result = await projectionService.removeScopeProjections({ scopeId: normalizedScopeId, allowInactiveScope: true });
        } catch {
            result = { status: 'pending' };
        }
        if (result?.status === 'removed') inactiveProjectionScopeIds.delete(normalizedScopeId);
        else inactiveProjectionScopeIds.add(normalizedScopeId);
        return result;
    };

    const clearInactiveScopeProjections = async () => {
        let allRemoved = true;
        const activeScopeId = currentScopeId();
        for (const scopeId of [...inactiveProjectionScopeIds]) {
            if (scopeId === activeScopeId) continue;
            if ((await removeInactiveScopeProjections(scopeId))?.status !== 'removed') allRemoved = false;
        }
        return allRemoved;
    };

    const trackAllNonCurrentScopeProjections = async (activeScopeId) => {
        const normalized = asText(activeScopeId, 512);
        for (const item of await repository.listHostMetadata()) {
            const scopeId = asText(item?.scopeId, 512);
            if (scopeId && scopeId !== normalized) inactiveProjectionScopeIds.add(scopeId);
        }
    };

    const runActiveWorldbookMutation = (scopeId, operation, {
        scopeSession = captureScopeSession(scopeId),
        allowTransition = false,
    } = {}) => runWorldbookMutation(async () => {
        const sessionCanMutate = () => scopeSessionIsCurrent(scopeSession) && (allowTransition || scopeSession?.isReady?.() === true);
        if (!sessionCanMutate()) throw scopeInactiveError();
        if (!await clearInactiveScopeProjections()) return { status: 'pending', reason: 'inactive-scope-cleanup' };
        if (!sessionCanMutate()) throw scopeInactiveError();
        let result;
        try {
            result = await operation(scopeSession);
        } catch (error) {
            if (error?.code === 'scope_inactive' || error?.code === 'worldbook_scope_inactive') throw scopeInactiveError();
            throw error;
        }
        if (!sessionCanMutate()) throw scopeInactiveError();
        return result;
    });

    const requireWorldbookMutationResult = (result) => {
        if (result?.reason === 'scope-inactive') throw scopeInactiveError();
        if (result?.status !== 'pending') return result;
        throw codedError(asText(result?.message, 1000) || 'QQ 世界书同步失败，请稍后重试', asText(result?.code, 128) || 'worldbook_sync_pending');
    };

    const runWorldbookProjection = (scopeId, scopeSession, method, payload, userName, storyTime) => (
        runActiveWorldbookMutation(scopeId, (activeSession) => projectionService[method]({
            scopeId,
            scopeSession: activeSession,
            ...payload,
            userName: asText(userName, 256),
            storyTime: asText(storyTime, 128),
        }), { scopeSession }).then(requireWorldbookMutationResult)
    );

    const reportWorldbookProjectionPending = (result, { scopeId, conversationId }) => {
        if (result?.status !== 'pending') return;
        try {
            options.logger?.warn?.({
                action: 'worldbook.projection.pending',
                message: asText(result?.message, 1000) || 'QQ 世界书同步失败，请稍后重试',
                errorCode: asText(result?.code, 128) || 'worldbook_sync_pending',
                context: { scopeId: asText(scopeId, 512), conversationId: asText(conversationId, 256), reason: asText(result?.reason, 128) },
            });
        } catch { /* Projection diagnostics cannot undo an already committed QQ mutation. */ }
    };

    const conversationKey = (scopeId, conversationId) => `${asText(scopeId, 512)}\u0000${asText(conversationId, 256)}`;
    const assertConversationWritable = (scopeId, conversationId) => {
        if (deletingConversationKeys.has(conversationKey(scopeId, conversationId))) throw conversationDeletingError();
    };

    const notifySubscribers = async (scopeId = currentScopeId(), details = {}) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return;
        const [reason, conversationId] = [asText(details.reason, 64), asText(details.conversationId, 256)];
        const event = Object.freeze({
            status: 'changed',
            scopeId: normalizedScopeId,
            ...(reason ? { reason } : {}),
            ...(conversationId ? { conversationId } : {}),
        });
        await Promise.all([...subscribers].map(async (subscriber) => {
            try { await subscriber(event); } catch { /* UI subscriber failures stay isolated. */ }
        }));
    };

    const getStoryTime = () => asText(safeRead(() => host.readStoryTime(), ''), 128);
    const getUserName = () => asText(safeRead(() => host.readUserIdentity()?.name, ''), 256);

    const {
        syncAuxiliaryWorldbookEntry, syncLiveStatusForScope, syncSocialFeedForScope,
    } = createAuxiliaryWorldbookSync({
        projectionService, repository, resolveWorldbookSettings, runActiveWorldbookMutation, getStoryTime,
    });

    const notifyProactiveMessageSubscribers = async (details = {}) => {
        const scopeId = asText(details.scopeId, 512);
        const conversationIds = uniqueIds(details.conversationIds);
        if (!scopeId || conversationIds.length === 0) return;
        const uxNow = getGlobalUxSettings();
        const trackActivity = uxNow.liveStatusWorldbookEnabled === true;
        const trackLiveChat = uxNow.pacingEnabled === true;
        const canChime = uxNow.notificationSoundEnabled === true && uxNow.dndMuted !== true;
        if (trackActivity || trackLiveChat || canChime) {
            const floorNow = trackActivity ? getCurrentStoryFloor() : 0;
            const storyTimeNow = trackActivity ? getStoryTime() : '';
            const openedCid = getOpenedConversationId(scopeId);
            let chimePlayed = false;
            for (const cid of conversationIds) {
                const isOpen = cid === openedCid;
                if (trackLiveChat) recordActiveOnlineTouch(scopeId, cid);
                if (trackActivity) {
                    recordIncomingReplyActivity(scopeId, cid, {
                        isOpen, floor: floorNow, storyTime: storyTimeNow,
                        extra: { lastOnlineReplyAt: Date.now(), lastOnlineReplyFloor: floorNow },
                    });
                }
                if (!isOpen && canChime && !chimePlayed) {
                    const conv = await repository.getConversation(scopeId, cid).catch(() => null);
                    if (tryPlayNotificationChime(scopeId, cid, conv)) chimePlayed = true;
                }
            }
        }
        const event = Object.freeze({
            scopeId,
            conversationIds: Object.freeze(conversationIds),
            messageIds: Object.freeze(uniqueIds(details.messageIds)),
        });
        await Promise.all([...proactiveMessageSubscribers].map(async (subscriber) => {
            try { await subscriber(event); } catch { /* Side-channel subscribers must not disrupt commits. */ }
        }));
    };

    const ensureScope = async (scopeId, hostMetadata = null, { scopeSession = null } = {}) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) throw new TypeError('QQ scopeId is required');
        await repository.ensureScope(normalizedScopeId, hostMetadata, { scopeSession, returnScope: false });
        await hydrateUxScope(normalizedScopeId).catch((error) => {
            options.logger?.warn?.('[QQ v2] hydrateUxScope failed', { scopeId: normalizedScopeId, error });
        });
        return normalizedScopeId;
    };

    const withReadyScope = async (scopeId, fn) => {
        const scopeSession = captureReadyScopeSession(scopeId);
        const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
        assertReadyScopeSession(scopeSession);
        return fn({ scopeId: normalizedScopeId, scopeSession });
    };

    const withWritableConversation = (scopeId, conversationId, fn, { privateOnly = false, load = true } = {}) => (
        withReadyScope(scopeId, async ({ scopeId: normalizedScopeId, scopeSession }) => {
            const normalizedConversationId = asText(conversationId, 256);
            assertConversationWritable(normalizedScopeId, normalizedConversationId);
            const conversation = load
                ? (privateOnly ? await getPrivateConversation(normalizedScopeId, normalizedConversationId) : await getConversation(normalizedScopeId, normalizedConversationId))
                : null;
            if (load) assertReadyScopeSession(scopeSession);
            return fn({ scopeId: normalizedScopeId, scopeSession, conversationId: normalizedConversationId, conversation });
        })
    );

    const finalizeAction = async (env, input, result, { revokeLeases = false, notify = true, reason = '' }) => {
        if (revokeLeases) await renderLeases.revokeMissingMediaLeases(env.scopeId);
        if (notify === true || (typeof notify === 'function' && notify(result))) {
            const details = typeof reason === 'function' ? reason(input, env, result) : (reason ? { reason } : {});
            await notifySubscribers(env.scopeId, details);
        }
        return result;
    };

    const scopedAction = (fn, opts = {}) => (input = {}) => (
        withReadyScope(input.scopeId, async (env) => finalizeAction(env, input, await fn(input, env), opts))
    );

    const convAction = (fn, { privateOnly = false, load = true, ...opts } = {}) => (input = {}) => (
        withWritableConversation(
            input.scopeId, input.conversationId,
            async (env) => finalizeAction(env, input, await fn(input, env), opts),
            { privateOnly, load },
        )
    );

    const findConversationMessage = async (scopeId, conversationId, messageId) => (
        typeof repository.findMessage === 'function'
            ? repository.findMessage(scopeId, conversationId, messageId)
            : (await repository.listMessages(scopeId, conversationId)).find((item) => item.messageId === messageId)
    );

    const findConversationMessages = async (scopeId, conversationId, ids) => {
        if (typeof repository.findMessages === 'function') return repository.findMessages(scopeId, conversationId, ids);
        const wanted = new Set(ids);
        return (await repository.listMessages(scopeId, conversationId)).filter((m) => wanted.has(m.messageId));
    };

    const initializeDefaultWorldbook = async (scopeFacts, scopeSession) => {
        if (!scopeSessionIsCurrent(scopeSession)) return;
        const scopeId = asText(scopeFacts?.scopeId, 512);
        const scope = await repository.getScope(scopeId, { settingsOnly: true });
        if (!scopeSessionIsCurrent(scopeSession) || !scope || scope.worldbookDefaultResolved) return;
        let bookName = asText(scope.settings?.worldbook?.bookName, 256);
        if (!bookName && scopeFacts?.hostType === 'character') {
            const binding = await worldbookGateway.getCurrentCharacterBookNames(scopeId, { scopeSession });
            if (!scopeSessionIsCurrent(scopeSession)) return;
            bookName = asText(binding?.primary, 256) || asArray(binding?.additional).map((n) => asText(n, 256)).find(Boolean) || '';
        }
        if (!scopeSessionIsCurrent(scopeSession)) return;
        await repository.initializeWorldbookDefault(scopeId, bookName, { scopeSession });
    };

    const queryExistingScope = async (scopeId, fallback, query) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return fallback;
        try {
            return await query(normalizedScopeId);
        } catch (error) {
            if (error?.code === 'scope_not_found') return fallback;
            throw error;
        }
    };

    const getConversation = (scopeId, conversationId) => repository.getConversation(scopeId, asText(conversationId, 256));
    const getConversations = async (scopeId, conversationIds) => {
        const ids = uniqueIds(conversationIds);
        if (typeof repository.getConversations === 'function') return repository.getConversations(scopeId, ids);
        return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await repository.getConversation(scopeId, id)])));
    };
    const getPrivateConversation = async (scopeId, conversationId) => {
        const conversation = await getConversation(scopeId, conversationId);
        if (conversation && conversation.kind !== 'private') throw privateOnlyError();
        return conversation;
    };

    const conversationForRead = (scopeId, summary) => {
        const conversation = summary?.conversation;
        if (!conversation) return null;
        return {
            ...conversation,
            person: summary.person,
            group: summary.group,
            lastMessage: summary.lastMessage,
            unreadCount: Number(conversation.unreadCount) || 0,
            request: requestService.getConversationState(scopeId, conversation.conversationId),
        };
    };

    const resolveRuntimeSettings = async (scopeId, scope = null, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const [saved, shared] = await Promise.all([
            scope || repository.getScope(asText(scopeId, 512), { settingsOnly: true }),
            globalRuntimeSettings.get(scopeId, { scopeSession }),
        ]);
        assertOptionalCurrentScopeSession(scopeSession);
        return {
            ...asObject(saved?.settings),
            ...shared,
            worldbook: mergeWorldbookSettings(shared.worldbook, saved?.settings?.worldbook),
            proactive: asObject(shared.proactive),
        };
    };

    const buildGlobalSettingsSnapshot = async (scopeId, scopeSession) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const [runtimeSettings, voiceApiKeySaved] = await Promise.all([
            resolveRuntimeSettings(scopeId, null, { scopeSession }),
            voiceRuntime.hasApiKey(),
        ]);
        return cloneGlobalSettings({
            ...runtimeSettings,
            voice: { ...(runtimeSettings?.voice || {}), apiKeySaved: voiceApiKeySaved },
        });
    };

    const updateSharedRuntimeSettings = async (scopeId, patch, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const result = await globalRuntimeSettings.update(scopeId, patch, { scopeSession });
        assertOptionalCurrentScopeSession(scopeSession);
        if (result.proactiveChanged) proactiveService?.cancelScope?.({ scopeId });
        assertOptionalCurrentScopeSession(scopeSession);
        return result.settings;
    };

    const clearDeletedPresetReferences = async (presetId, settingKeys) => {
        const id = asText(presetId, 256);
        if (!id) return 0;
        const globallyCleared = await globalRuntimeSettings.clearPresetReferences(currentScopeId(), id, settingKeys);
        const locallyCleared = await stateStore.transact((state) => {
            let cleared = 0;
            for (const scope of Object.values(asObject(state.scopes))) {
                if (!scope || typeof scope !== 'object' || Array.isArray(scope)) continue;
                if (!scope.settings || typeof scope.settings !== 'object' || Array.isArray(scope.settings)) scope.settings = defaultGlobalSettings();
                for (const key of settingKeys) {
                    if (scope.settings[key] !== id) continue;
                    scope.settings[key] = BUILT_IN_PROMPT_PRESET_BY_SETTING[key] || '';
                    cleared += 1;
                }
            }
            return cleared;
        });
        return globallyCleared + locallyCleared;
    };

    const failureLog = options.failureLog || qqFailureLog;
    const mediaPipeline = createRuntimeMediaPipeline({
        options, host, repository, resources, renderLeases, getVoiceRuntime: () => voiceRuntime, failureLog,
        getImageGenerationConfig, resolveImagePromptTranslation, getUserName,
        withWritableConversation, findConversationMessage, assertReadyScopeSession,
        notifySubscribers, queryExistingScope,
    });
    const { deleteStoredImage, deleteStoredImages, getPersonaName, runGeneratedImagePipeline } = mediaPipeline;

    const listStickers = () => resources.listStickers();
    const resolveMemoryPeople = (scope, seedPersonIds, messages) => {
        const personIds = new Set(uniqueIds(seedPersonIds));
        asArray(messages).forEach((message) => {
            const senderId = asText(message?.senderId, 256);
            const recipientId = asText(message?.transfer?.recipientId, 256);
            if (senderId && senderId !== SELF_ID) personIds.add(senderId);
            if (recipientId && recipientId !== SELF_ID) personIds.add(recipientId);
        });
        return Object.fromEntries([...personIds].map((id) => scope.people[id]).filter(Boolean).map((p) => [p.personId, p.formalName]));
    };

    const collectMemorySections = async ({ scopeId, scope, historyLimit, buildEntry }) => {
        const entries = [];
        for (const candidate of Object.values(scope.conversations).sort((a, b) => b.lastSequence - a.lastSequence)) {
            const spec = buildEntry(candidate);
            if (spec) entries.push({ ...spec, conversationId: candidate.conversationId });
        }
        const histories = await readConversationHistories(repository, scopeId, entries.map((item) => item.conversationId), { limit: historyLimit });
        return entries.map(({ fields, seedPersonIds, conversationId }) => ({
            ...fields, conversationId,
            peopleById: resolveMemoryPeople(scope, seedPersonIds, histories[conversationId]),
            messages: histories[conversationId],
        }));
    };

    const resolveGroupMemory = async ({ scopeId, scope, knownByPersonId, historyLimit }) => {
        const knownBy = knownByPersonId instanceof Map ? knownByPersonId : new Map();
        const sections = await collectMemorySections({
            scopeId, scope, historyLimit,
            buildEntry(candidate) {
                if (candidate.kind !== 'group') return null;
                const group = scope.groups[candidate.groupId];
                if (!group) return null;
                const labels = asArray(group.memberIds).filter((id) => knownBy.has(id)).map((id) => knownBy.get(id)).filter(Boolean);
                return labels.length ? { seedPersonIds: group.memberIds, fields: { name: group.name, knownBy: labels } } : null;
            },
        });
        return buildQQV2GroupMemorySections(sections);
    };

    const resolvePrivateMemory = async ({ scopeId, scope, personIds, historyLimit }) => {
        const included = personIds instanceof Set ? personIds : new Set(asArray(personIds));
        const sections = await collectMemorySections({
            scopeId, scope, historyLimit,
            buildEntry(candidate) {
                if (candidate.kind !== 'private' || !included.has(candidate.personId)) return null;
                const person = scope.people[candidate.personId];
                return person ? { seedPersonIds: [person.personId], fields: { personId: person.personId, personName: person.formalName } } : null;
            },
        });
        return buildQQV2PrivateMemorySections(sections);
    };

    const resolvePromptContext = async ({ scopeId, scopeSession, conversation, history, scope, runtimeSettings = null, stickers = null }) => {
        const settings = runtimeSettings || await resolveRuntimeSettings(scopeId, scope, { scopeSession });
        const facts = resolveConversationFacts(scope, conversation);
        const visibleHistory = truncateConversationHistory(history, settings.conversationHistoryLimit);
        const friends = conversation.kind === 'group'
            ? Object.values(scope.conversations).sort((a, b) => b.lastSequence - a.lastSequence)
                .filter((item) => item.kind === 'private' && !item.assistantCharacterId && ['active', 'contact'].includes(item.status))
                .map((item) => scope.people[item.personId]).filter(Boolean)
            : [];
        const referencedPeople = [...new Map([...facts.people, ...friends].map((p) => [p.personId, p])).values()];
        const { personReferences, referenceByPersonId } = createPersonReferences(referencedPeople);
        const { messageReferences, visibleMessageRefs } = createMessageReferences(visibleHistory);
        const historyLines = formatQQHistory(visibleHistory, {
            kind: conversation.kind,
            peopleById: facts.peopleById,
            referenceByPersonId,
            numbered: true,
            resolveCallSummary: (callId) => summarizeCallRecordById(scopeId, callId),
        });
        const storyMessages = safeRead(() => host.readStoryMessages(), []);
        const [worldbookContent, resolvedStickers, groupMemory, privateMemory] = await Promise.all([
            resolveWorldbookContent({
                scopeId, scopeSession, hostMessages: storyMessages,
                people: facts.people.map((p) => p.formalName),
                conversations: [{ messages: formatWorldbookHistory(history, facts.peopleById) }],
            }),
            Array.isArray(stickers) ? stickers : listStickers(),
            !conversation.assistantCharacterId && conversation.kind === 'private'
                ? resolveGroupMemory({
                    scopeId, scope, historyLimit: settings.conversationHistoryLimit,
                    knownByPersonId: new Map(facts.people.map((p) => [p.personId, p.formalName])),
                })
                : '无',
            conversation.kind === 'group'
                ? resolvePrivateMemory({ scopeId, scope, historyLimit: settings.conversationHistoryLimit, personIds: new Set(asArray(facts.group?.memberIds)) })
                : '无',
        ]);
        const stickerCatalog = buildQQV2StickerCatalog(resolvedStickers);
        const enabledPlatforms = normalizeEnabledPlatforms(settings?.proactive?.enabledPlatforms);
        const multiPlatform = normalizeMessagingPlatform(conversation.platform) !== QQ_PLATFORM_ID
            || enabledPlatforms.some((id) => id !== QQ_PLATFORM_ID);
        return {
            variables: {
                assistantPersona: conversation.assistantCharacterId ? `姓名：${facts.people[0]?.formalName || ''}\n${facts.people[0]?.persona || ''}` : '无',
                privatePerson: conversation.kind === 'private' ? buildPrivateIdentity(conversation, facts.people, referenceByPersonId) : '无',
                groupMembers: conversation.kind === 'group' ? buildGroupIdentity(conversation, facts.group, facts.peopleById, referenceByPersonId, friends) : '无',
                groupHistory: conversation.kind === 'group' ? historyLines.join('\n') || '无' : '无',
                groupMemory,
                privateMemory,
                storyContext: buildStoryContextForSettings(storyMessages, settings),
                worldbookContent,
                storyTime: getStoryTime(),
                availableStickers: stickerCatalog.text,
                platformName: multiPlatform ? resolveMessagingPlatformLabel(conversation.platform, settings.worldbook?.channelName || 'QQ') : 'QQ',
            },
            multiPlatform,
            personReferences,
            messageReferences,
            visibleMessageRefs,
            stickerReferences: stickerCatalog.references,
            stickerDescriptions: stickerCatalog.descriptions,
            protocolNames: {
                people: Object.fromEntries(referencedPeople.map((p) => [p.personId, p.formalName])),
                conversations: { [conversation.kind === 'group' ? 'G1' : 'P1']: facts.group?.name || facts.people[0]?.formalName || '' },
            },
            history: visibleHistory.map((message, index) => ({ ...message, content: historyLines[index] })),
        };
    };

    const syncConversations = async ({
        scopeId, scopeSession = captureScopeSession(scopeId), conversationIds, storyTime = getStoryTime(), userName = getUserName(),
    }) => {
        const ids = uniqueIds(conversationIds);
        return runActiveWorldbookMutation(scopeId, async (currentSession) => {
            const conversationsById = await getConversations(scopeId, ids);
            const results = [];
            for (const conversation of Object.values(conversationsById)) {
                if (conversation?.assistantCharacterId || !['private', 'group'].includes(conversation?.kind)) continue;
                const result = await projectionService.syncConversation({
                    scopeId, scopeSession: currentSession, conversationId: conversation.conversationId, storyTime, userName,
                });
                results.push(result);
                reportWorldbookProjectionPending(result, { scopeId, conversationId: conversation.conversationId });
            }
            return results;
        }, { scopeSession });
    };

    const markIncomingActionMessagesUnread = async ({ scopeId, scopeSession = null, conversationIds, actionResult }) => {
        // 内置动作与未读数已一起提交，旧动作适配器只返回消息 ID。
        if (actionResult?.unreadUpdates) return actionResult.unreadUpdates;
        const incomingMessageIds = new Set(asArray(actionResult?.applied)
            .filter((a) => a?.type === 'message')
            .map((a) => asText(a?.messageId, 256))
            .filter(Boolean));
        if (incomingMessageIds.size === 0) return [];
        const openedConversationId = getOpenedConversationId(scopeId);
        const ids = uniqueIds(conversationIds).filter((id) => id !== openedConversationId);
        if (!ids.length) return [];
        if (typeof repository.markIncomingMessagesUnread === 'function') {
            return repository.markIncomingMessagesUnread(scopeId, ids, [...incomingMessageIds], { scopeSession });
        }
        const increments = [];
        const conversationsById = await getConversations(scopeId, ids);
        for (const conversationId of ids) {
            const conversation = conversationsById[conversationId];
            if (!conversation) continue;
            if (conversation.kind === 'group' && (await repository.getGroup(scopeId, conversation.groupId))?.selfExited === true) continue;
            const messages = typeof repository.findMessageFacts === 'function'
                ? (await repository.findMessageFacts(scopeId, [...incomingMessageIds], conversationId)).filter((m) => m.conversationId === conversationId)
                : await repository.listMessages(scopeId, conversationId);
            const amount = messages.filter((m) => incomingMessageIds.has(m.messageId) && m.senderType === 'person').length;
            if (amount > 0) increments.push(repository.incrementConversationUnread(scopeId, conversationId, amount, { scopeSession }));
        }
        return Promise.all(increments);
    };

    const requestService = options.requestService || createQQV2RequestService({
        failureLog,
        repository,
        backend,
        captureScopeSession,
        onProactiveError(error, context) {
            options.logger?.warn?.({
                action: 'proactive.request.failed', message: 'QQ 主动回复请求执行失败',
                errorCode: asText(error?.code, 128) || 'request_failed', error, context,
            });
        },
        runtimeSettingsResolver: resolveRuntimeSettings,
        apiPresetResolver: resolveApiPreset,
        promptPresetResolver: (presetId) => resources.getPromptPreset(presetId),
        parseResponse: parseQQV2Response,
        validateActions: validateQQV2ActionBatch,
        listStickers,
        getStoryTime,
        async buildManualRequest(input) {
            const context = await resolvePromptContext(input);
            const messages = Array.from(buildManualQQV2Request({
                preset: input.preset, variables: context.variables, history: context.history,
                currentMessage: input.currentMessage, multiPlatform: context.multiPlatform === true,
            }));
            const uxNow = getGlobalUxSettings();
            if (uxNow.pacingEnabled === true && input.conversation?.kind === 'private' && !input.conversation?.assistantCharacterId) {
                insertSystemMessage(messages, buildRealisticPacingPromptRule(input.scopeId, input.conversation.conversationId));
            }
            const convPlatform = normalizeMessagingPlatform(input.conversation?.platform);
            if (uxNow.socialFeedEnabled === true && !input.conversation?.assistantCharacterId && SOCIAL_FEED_SUPPORTED_PLATFORMS.includes(convPlatform)) {
                const convFacts = input.scope ? resolveConversationFacts(input.scope, input.conversation) : null;
                const participantNames = convFacts?.people?.length
                    ? convFacts.people.map((p) => asText(p?.formalName, 120)).filter(Boolean)
                    : Object.values(asObject(context.protocolNames?.people)).filter(Boolean);
                insertSystemMessage(messages, buildChatPromptSocialFeedContext({ scopeId: input.scopeId, platform: convPlatform, participantNames }));
            }
            return {
                messages: Object.freeze(messages),
                references: { [input.conversation.kind === 'group' ? 'G1' : 'P1']: input.conversation.conversationId },
                personReferences: context.personReferences,
                messageReferences: context.messageReferences,
                visibleMessageRefs: context.visibleMessageRefs,
                stickerReferences: context.stickerReferences,
                stickerDescriptions: context.stickerDescriptions,
                protocolNames: context.protocolNames,
            };
        },
        commitManualActions: (input) => actionService.execute(input),
        async afterManualError(input) {
            if (input.scopeSession?.isReady?.()) await notifySubscribers(input.scopeId, { reason: 'request-failed', conversationId: input.conversationId });
        },
        async afterManualMutation(input) {
            const conversationIds = [input.conversationId, ...asArray(input.actionResult?.createdConversationIds)];
            const uxNow = getGlobalUxSettings();
            const pacingActive = uxNow.pacingEnabled === true;
            const liveStatusActive = uxNow.liveStatusWorldbookEnabled === true;
            const trackUserChat = liveStatusActive && uxNow.liveStatusUserChatEnabled === true;
            const canChime = uxNow.notificationSoundEnabled === true && uxNow.dndMuted !== true;
            let convObj = null;
            let convLoaded = false;
            const loadConversation = async () => {
                if (!convLoaded && input.conversationId) {
                    convLoaded = true;
                    convObj = await repository.getConversation(input.scopeId, input.conversationId).catch(() => null);
                }
                return convObj;
            };
            if (input.kind !== 'user-message' && input.actionResult && (pacingActive || liveStatusActive || canChime)) {
                const applied = asArray(input.actionResult.applied);
                const [unreadAct, readAct, paceAct] = ['unread', 'read', 'pace'].map((type) => applied.find((a) => a?.type === type));
                const newIds = new Set(applied.filter((a) => a?.type === 'message' && a.messageId).map((a) => a.messageId));
                const history = pacingActive ? await repository.listMessages(input.scopeId, input.conversationId).catch(() => []) : null;
                const latestSelfSeq = history?.reduce((seq, m) => (m.senderId === SELF_ID && m.sequence > seq ? m.sequence : seq), 0) || 0;
                const replyMessages = history
                    ? history.filter((m) => newIds.has(m.messageId))
                    : await findConversationMessages(input.scopeId, input.conversationId, [...newIds]).catch(() => []);
                const isOpen = getOpenedConversationId(input.scopeId) === input.conversationId;
                const needConv = Boolean(replyMessages.length && (pacingActive || (liveStatusActive && isOpen) || (!isOpen && canChime) || trackUserChat));
                if (needConv) await loadConversation();
                if (pacingActive) {
                    if (unreadAct) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'unread', statusText: unreadAct.statusText, deferTurns: unreadAct.deferTurns,
                            storyTime: input.storyTime, latestSelfSeq,
                        });
                    } else if (readAct) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, { outcome: 'read', storyTime: input.storyTime, latestSelfSeq });
                    } else if (replyMessages.length) {
                        const isQQNative = normalizeMessagingPlatform(convObj?.platform) === QQ_PLATFORM_ID;
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'reply', tier: paceAct?.tier || 'normal', statusText: paceAct?.statusText || '',
                            replyMessages: isQQNative ? [] : replyMessages, storyTime: input.storyTime, latestSelfSeq,
                        });
                    }
                }
                if (replyMessages.length && (liveStatusActive || canChime)) {
                    if (liveStatusActive) {
                        const floorNow = getCurrentStoryFloor();
                        const mentionedSelf = Boolean(isOpen && convObj?.kind === 'group' && replyMessages.some((m) => (
                            (Array.isArray(m?.mentionIds) && m.mentionIds.includes(SELF_ID)) || m?.mentionAll === true
                        )));
                        const userChatExtra = trackUserChat && convObj && !convObj.assistantCharacterId
                            ? buildUserChatActivityPatch(input.scopeId, input.conversationId, { floor: floorNow, replyCount: replyMessages.length })
                            : null;
                        recordIncomingReplyActivity(input.scopeId, input.conversationId, {
                            isOpen, floor: floorNow, storyTime: input.storyTime || getStoryTime(), mentionedSelf,
                            ...(userChatExtra ? { extra: userChatExtra } : {}),
                        });
                    }
                    if (!isOpen && canChime) tryPlayNotificationChime(input.scopeId, input.conversationId, convObj);
                }
            }
            await markIncomingActionMessagesUnread({ scopeId: input.scopeId, scopeSession: input.scopeSession, conversationIds, actionResult: input.actionResult });
            await syncConversations({ scopeId: input.scopeId, scopeSession: input.scopeSession, conversationIds, storyTime: input.storyTime });
            if (liveStatusActive) {
                if (input.kind === 'user-message' && input.conversationId) {
                    const isCallSummary = typeof input.message?.content === 'string'
                        && CALL_SUMMARY_MESSAGE_RE.test(input.message.content.trim());
                    const conversation = trackUserChat && !isCallSummary ? await loadConversation() : null;
                    const userChatPatch = conversation && !conversation.assistantCharacterId
                        ? buildUserChatActivityPatch(input.scopeId, input.conversationId, { floor: getCurrentStoryFloor(), message: input.message })
                        : null;
                    patchConversationActivity(input.scopeId, input.conversationId, { readUnrepliedFloor: null, ...userChatPatch });
                }
                await syncLiveStatusForScope(input.scopeId, { scopeSession: input.scopeSession, storyTime: input.storyTime });
            }
            if (input.scopeSession?.isReady?.()) {
                await notifySubscribers(input.scopeId, input.kind === 'user-message' ? { reason: 'manual-message-saved', conversationId: input.conversationId } : {});
            }
        },
    });

    const proactiveService = options.proactiveService || createQQV2ProactiveService({
        repository,
        requestService,
        captureScopeSession,
        runtimeSettingsResolver: resolveRuntimeSettings,
        privateOnly: false,
        backend,
        apiPresetResolver: resolveApiPreset,
        promptPresetResolver: (presetId) => resources.getPromptPreset(presetId),
        listStickers,
        getStoryTime,
        getUserName,
        actionService,
        isConversationMuted: (scopeId, conversationId) => getConvPrefs(scopeId, conversationId).muted === true,
        onMessagesCommitted: notifyProactiveMessageSubscribers,
        async getPromptContext({ scopeId, scopeSession, scope, kind, candidates, histories, runtimeSettings, storyTime }) {
            const people = [...new Set(candidates.flatMap((c) => [
                c.title, ...asArray(c.members).map((m) => String(m).replace(/^N\d+：/, '')),
            ]).filter(Boolean))];
            const worldbookConversations = candidates.map((c) => ({
                ...c,
                messages: formatWorldbookHistory(histories[c.conversationId], c.peopleById),
            }));
            const storyMessages = safeRead(() => host.readStoryMessages(), []);
            const [worldbookContent, proactiveGroupMemory, proactivePrivateMemory] = await Promise.all([
                resolveWorldbookContent({
                    scopeId, scopeSession, hostMessages: storyMessages, people, conversations: worldbookConversations,
                }),
                kind === 'private'
                    ? resolveGroupMemory({
                        scopeId, scope, historyLimit: runtimeSettings.conversationHistoryLimit,
                        knownByPersonId: new Map(candidates.map((c) => [c.personId, c.title])),
                    })
                    : '无',
                kind === 'group'
                    ? resolvePrivateMemory({
                        scopeId, scope, historyLimit: runtimeSettings.conversationHistoryLimit,
                        personIds: new Set(candidates.flatMap((c) => asArray(c.memberIds))),
                    })
                    : '无',
            ]);
            return {
                storyContext: buildStoryContextForSettings(storyMessages, runtimeSettings),
                worldbookContent,
                proactiveGroupMemory,
                proactivePrivateMemory,
                storyTime,
            };
        },
        async syncWorldbook({ scopeId, scopeSession, conversationIds, actionResult, storyTime, userName }) {
            await markIncomingActionMessagesUnread({ scopeId, scopeSession, conversationIds, actionResult });
            if (scopeSessionIsReady(scopeSession)) {
                void notifySubscribers(scopeId, { reason: 'proactive-actions-saved' });
            }
            const syncResult = await syncConversations({ scopeId, scopeSession, conversationIds, storyTime, userName });
            await syncLiveStatusForScope(scopeId, { scopeSession, storyTime });
            return syncResult;
        },
    });

    const proactiveScheduler = createProactiveStoryScheduler({
        repository, proactiveService, requestService, syncLiveStatusForScope,
        getStoryTime, captureScopeSession, scopeSessionIsReady,
        random: options.random, logger: options.logger,
    });
    const { runProactiveStoryTask, enqueuePersistedDueProactive, scheduleProactiveStoryReply } = proactiveScheduler;

    const callSocialService = createCallAndSocialService({
        host, repository, backend, failureLog, ensureScope, withReadyScope,
        captureReadyScopeSession, assertReadyScopeSession, scopeSessionIsCurrent, scopeInactiveError,
        resolveRuntimeSettings, resolveApiPreset, resolvePromptContext, resolveWorldbookContent,
        formatWorldbookHistory, getUserName, getStoryTime, getPersonaName,
        runGeneratedImagePipeline, deleteStoredImage,
        hasImageComposer: mediaPipeline.hasImageComposer,
        hasImageStore: mediaPipeline.hasImageStore,
    });

    const clearScopeRuntimeState = (scopeId) => {
        proactiveScheduler.clearScope(scopeId);
        openedConversationByScope.delete(scopeId);
        renderLeases.revokeMediaLeasesForScope(scopeId);
    };

    const cancelScopeWork = (scopeId, reason, { clearState = true } = {}) => {
        const id = asText(scopeId, 512);
        if (!id) return;
        requestService.cancelScope?.({ scopeId: id, reason });
        proactiveService.cancelScope?.({ scopeId: id });
        if (clearState) clearScopeRuntimeState(id);
    };

    const finalizeHostScopeDeletion = async (scopeId) => {
        const projection = await runWorldbookMutation(() => removeInactiveScopeProjections(scopeId));
        if (projection?.status !== 'removed') return { status: 'pending', scopeId };
        const socialImagePaths = listSocialPosts(scopeId).map((post) => asText(post?.generatedImagePath, 2048)).filter(Boolean);
        const deletion = await repository.deleteScope(scopeId);
        await deleteUxScopeState(scopeId).catch((error) => {
            options.logger?.warn?.('[QQ v2] deleteUxScopeState failed', { scopeId, error });
        });
        clearScopeRuntimeState(scopeId);
        await deleteStoredImages([...asArray(deletion?.releasedGeneratedImagePaths), ...socialImagePaths]);
        return { status: 'deleted', scopeId };
    };

    const retryPendingHostScopeDeletions = async () => {
        const pendingScopeIds = typeof repository.listPendingHostDeletionScopeIds === 'function'
            ? await repository.listPendingHostDeletionScopeIds()
            : [];
        const activeScopeId = currentScopeId();
        const results = [];
        for (const scopeId of pendingScopeIds) {
            if (scopeId !== activeScopeId) results.push(await finalizeHostScopeDeletion(scopeId));
        }
        return results;
    };

    lifecycle = createQQV2Runtime({
        host,
        async onScopeChanged(scope, _generation, scopeSession, previousScopeSession) {
            failureLog.setScope(scope.scopeId);
            const previousScopeId = asText(previousScopeSession?.scopeId, 512);
            if (previousScopeId && previousScopeId !== scope.scopeId) cancelScopeWork(previousScopeId, 'scope-changed');
            if (!scopeSessionIsCurrent(scopeSession)) return;
            await ensureScope(scope.scopeId, scope, { scopeSession });
            if (!scopeSessionIsCurrent(scopeSession)) return;
            await initializeDefaultWorldbook(scope, scopeSession).catch(() => {});
            if (!scopeSessionIsCurrent(scopeSession)) return;
            await trackAllNonCurrentScopeProjections(scope.scopeId);
            if (!scopeSessionIsCurrent(scopeSession)) return;
            const inactiveProjectionsRemoved = await runWorldbookMutation(() => clearInactiveScopeProjections());
            if (!scopeSessionIsCurrent(scopeSession)) return;
            await retryPendingHostScopeDeletions();
            if (!scopeSessionIsCurrent(scopeSession)) return;
            if (inactiveProjectionsRemoved && typeof projectionService.reconcileScope === 'function') {
                await runActiveWorldbookMutation(scope.scopeId, (currentSession) => projectionService.reconcileScope({
                    scopeId: scope.scopeId, scopeSession: currentSession, userName: getUserName(), storyTime: getStoryTime(),
                }), { scopeSession, allowTransition: true });
            }
            const uxOnScope = getGlobalUxSettings();
            if (uxOnScope.liveStatusWorldbookEnabled === true) await syncLiveStatusForScope(scope.scopeId, { scopeSession, forceCleanup: true });
            if (uxOnScope.socialFeedEnabled === true && uxOnScope.socialFeedSyncWorldbook === true) {
                await syncSocialFeedForScope(scope.scopeId, { scopeSession, allowTransition: true });
            }
        },
        async onScopeReady(scopeSession) {
            if (!scopeSession?.isReady?.()) return;
            await requestService.restoreInterrupted?.(scopeSession);
            if (!scopeSessionIsReady(scopeSession)) return;
            await notifySubscribers(scopeSession.scopeId);
            await runProactiveStoryTask(scopeSession.scopeId, () => enqueuePersistedDueProactive(scopeSession.scopeId, scopeSession));
        },
        onMessageReceived: (facts) => scheduleProactiveStoryReply(facts),
        onUnavailable({ previous } = {}) {
            failureLog.setScope('');
            cancelScopeWork(previous?.scopeId, 'host-unavailable');
        },
        onDestroy({ previous } = {}) {
            destroyed = true;
            failureLog.setScope('');
            cancelScopeWork(previous?.scopeId, 'destroyed', { clearState: false });
            proactiveScheduler.clearAll();
            openedConversationByScope.clear();
            proactiveMessageSubscribers.clear();
            inactiveProjectionScopeIds.clear();
            renderLeases.disposeAll();
            void stateStore.close?.();
        },
    });

    const resolveDeletedHostScope = async (fact, metadata) => {
        const resolution = resolveDeletedQQV2Scope(fact, metadata);
        if (resolution.status !== 'ambiguous') return resolution;
        if (fact.hostType !== 'character' || typeof host.listCharacterChatFiles !== 'function') {
            return { ...resolution, status: 'unresolved', reason: 'candidate-chat-list-unavailable' };
        }
        const hostIds = [...new Set(resolution.candidates.map((c) => c.hostId))];
        const lookups = await Promise.all(hostIds.map((id) => host.listCharacterChatFiles(id)));
        if (lookups.some((lookup) => lookup?.status !== 'resolved')) {
            return { ...resolution, status: 'unresolved', reason: 'candidate-chat-list-failed', lookups };
        }
        const remainingByHost = new Map(lookups.map((l) => [l.hostId, new Set(asArray(l.chatFiles).map((f) => asText(f, 512)))]));
        const missing = resolution.candidates.filter((c) => !remainingByHost.get(c.hostId)?.has(fact.deletedChatId));
        if (missing.length !== 1) {
            return {
                ...resolution,
                status: 'unresolved',
                reason: missing.length === 0 ? 'deleted-chat-still-present' : 'multiple-deleted-candidates',
                lookups,
                missingCandidateScopeIds: missing.map((c) => c.scopeId),
            };
        }
        return { ...resolution, status: 'matched', match: 'verified-missing-from-host', scope: missing[0], lookups };
    };

    const deleteHostScope = async (kind, deletion) => {
        const deletedChatId = deletion && typeof deletion === 'object' ? deletion.deletedChatId : deletion;
        const hostId = deletion && typeof deletion === 'object' ? deletion.hostId : '';
        const fact = createHostChatDeletedFact(kind, deletedChatId, { hostId });
        if (fact.hostType === 'group') return { status: 'skipped', reason: 'group-delete-not-confirmed' };
        const resolution = await resolveDeletedHostScope(fact, await repository.listHostMetadata());
        if (resolution.status !== 'matched') return resolution;
        const scopeId = resolution.scope.scopeId;
        await repository.markScopeHostDeletionPending?.(scopeId, true);
        const conversations = await repository.listConversations(scopeId);
        await Promise.all(conversations.map((c) => requestService.cancelConversation?.({ scopeId, conversationId: c.conversationId })));
        proactiveService.cancelScope?.({ scopeId });
        inactiveProjectionScopeIds.add(scopeId);
        return finalizeHostScopeDeletion(scopeId);
    };

    const readActiveScope = () => {
        const status = lifecycle.getStatus();
        return { status, scope: status.phase === 'destroyed' ? null : lifecycle.getActiveScope() };
    };
    const getReadContext = () => {
        const { status, scope } = readActiveScope();
        return { phase: status.phase, context: currentContext(host, scope) };
    };

    let snapshotReadPromise = null;
    const readSnapshot = async () => {
        const { status, scope } = readActiveScope();
        if (!scope?.scopeId) {
            return { phase: status.phase, context: currentContext(host, null), globalSettings: defaultGlobalSettings() };
        }
        return {
            phase: status.phase,
            context: currentContext(host, scope),
            globalSettings: await buildGlobalSettingsSnapshot(scope.scopeId, captureScopeSession(scope.scopeId)),
        };
    };
    const getSnapshot = () => {
        if (snapshotReadPromise) return snapshotReadPromise;
        const current = readSnapshot();
        snapshotReadPromise = current;
        queueMicrotask(() => {
            if (snapshotReadPromise === current) snapshotReadPromise = null;
        });
        return current;
    };

    const voiceRuntime = createVoiceRuntime({
        options, resources, stateStore, globalRuntimeSettings, repository, host,
        failureLog, renderLeases, currentScopeId, notifySubscribers, assertReadyScopeSession,
    });

    const deleteResourcePreset = (method, idKey, settingKeys) => async (input = {}) => {
        const id = asText(input[idKey], 256);
        if (!await resources[method](id)) return false;
        await clearDeletedPresetReferences(id, settingKeys);
        return true;
    };

    const updateProfileAction = (repoMethod, entityKey, reason, opts) => convAction(
        async ({ profile = {} }, { scopeId, scopeSession, conversationId }) => {
            const result = await repository[repoMethod](scopeId, conversationId, asObject(profile), { scopeSession });
            const conversation = await application.getConversation({ scopeId, conversationId: result.conversation.conversationId });
            return { [entityKey]: conversation?.[entityKey] || result[entityKey], conversation: conversation || result.conversation };
        },
        { ...opts, revokeLeases: true, reason: (_input, { conversationId }) => ({ reason, conversationId }) },
    );

    const setInjectionSelection = (projMethod, buildPayload, readResult) => convAction(
        async ({ selected, userName = getUserName(), storyTime = getStoryTime(), ...rest }, { scopeId: id, scopeSession, conversationId: cid }) => {
            const payload = buildPayload(rest);
            await runWorldbookProjection(id, scopeSession, projMethod, { conversationId: cid, ...payload, selected: selected === true }, userName, storyTime);
            const [conversation, extra] = await Promise.all([
                repository.getConversation(id, cid), readResult(id, cid, payload),
            ]);
            return { ...extra, injection: conversation?.injection || null };
        },
    );

    const mutateConversationMessages = (reason, mutate) => convAction(
        async (input, env) => {
            const { scopeId: id, scopeSession, conversationId } = env;
            await requestService.cancelConversation({ scopeId: id, conversationId });
            assertReadyScopeSession(scopeSession);
            const { result, afterReconcile } = await mutate(input, env);
            await requestService.reconcileConversation?.({ scopeId: id, conversationId });
            await syncConversations({
                scopeId: id, scopeSession, conversationIds: [conversationId],
                userName: asText(input.userName ?? getUserName(), 256),
                storyTime: asText(input.storyTime ?? getStoryTime(), 128),
            });
            if (afterReconcile) await afterReconcile();
            assertReadyScopeSession(scopeSession);
            return result;
        },
        { reason: (_input, { conversationId }) => ({ reason, conversationId }) },
    );

    const repoForward = (method, opts) => scopedAction(
        ({ scopeId: _, ...input }, { scopeId, scopeSession }) => repository[method](scopeId, input, { scopeSession }),
        opts,
    );

    const runManualProactive = async (scopeId, resolveKind) => {
        const scopeSession = captureReadyScopeSession(scopeId);
        const queue = requestService.getQueueState?.();
        if (queue?.active || queue?.queued?.length) return Object.freeze({ queued: false, skipped: 'request-pending' });
        const id = await ensureScope(scopeId, null, { scopeSession });
        const resolved = await resolveKind(id, scopeSession);
        if (resolved?.skipped) return resolved;
        return proactiveService.enqueueProactiveCycle({
            scopeId: id, scopeSession, ...(resolved?.kind ? { kind: resolved.kind } : {}), manual: true,
        });
    };

    const application = {
        async initialize() {
            if (isDestroyed()) return lifecycle.initialize();
            const refreshAfterInstall = async () => {
                try {
                    if (isDestroyed()) return;
                    const scopeSession = captureScopeSession();
                    if (!scopeSessionIsReady(scopeSession)) return;
                    await ensureScope(scopeSession.scopeId, null, { scopeSession });
                    if (isDestroyed() || !scopeSessionIsReady(scopeSession)) return;
                    await notifySubscribers(scopeSession.scopeId);
                } catch { /* Post-install appearance refresh is best-effort. */ }
            };
            let installPromise;
            try {
                installPromise = Promise.resolve(defaultImageLibrary.ensureInstalled());
            } catch (error) {
                installPromise = Promise.reject(error);
            }
            const scopePromise = lifecycle.initialize();
            void installPromise
                .then(async (result) => {
                    if (isDestroyed() || result?.installed !== true) return;
                    await scopePromise.catch(() => {});
                    if (isDestroyed()) return;
                    await refreshAfterInstall();
                })
                .catch((error) => {
                    if (isDestroyed()) return;
                    options.logger?.warn?.('[QQ v2] 默认图片资料初始化失败，将在下次启动重试', error);
                });
            return scopePromise;
        },
        handleChatChanged: (...args) => lifecycle.handleChatChanged(...args),
        handleChatDeleted: (chatFile) => runHostMutation(() => deleteHostScope('character', chatFile)),
        handleGroupChatDeleted: (chatId) => runHostMutation(() => deleteHostScope('group', chatId)),
        handleCharacterMessageRendered: (...args) => lifecycle.handleCharacterMessageRendered(...args),
        handleMessageReceived: (...args) => lifecycle.handleMessageReceived(...args),
        subscribe: addSubscriber(subscribers),
        subscribeProactiveMessages: addSubscriber(proactiveMessageSubscribers),
        subscribeProactiveActivity: (listener) => requestService.subscribeProactiveActivity?.(listener) || (() => {}),
        getStatus: () => lifecycle.getStatus(),
        getReadContext,
        getSnapshot,
        listStickers,
        async listSharedResources(input) {
            const include = input?.include;
            const requested = (key) => !Array.isArray(include) || include.includes(key);
            const includeApi = requested('apiPresets');
            const [storedApiPresets, promptPresets, imageGenerationPresets, stickers] = await Promise.all([
                includeApi ? resources.listApiPresets(input) : [],
                requested('promptPresets') ? resources.listPromptPresets(input) : [],
                requested('imageGenerationPresets') ? resources.listImageGenerationPresets?.() ?? [] : [],
                requested('stickers') ? resources.listStickers() : [],
            ]);
            const apiPresets = [...storedApiPresets];
            if (includeApi && typeof safeRead(getDatabaseApi, null)?.callAI === 'function') {
                apiPresets.push(createQQV2DatabaseCurrentApiPreset());
            }
            return { apiPresets, promptPresets, imageGenerationPresets, stickers };
        },
        async importBeautifyPreset({ preset }) {
            const result = await imageLibraryPacks.importBeautifyPreset(preset);
            const scopeId = currentScopeId();
            if (scopeId) await ensureScope(scopeId);
            await notifySubscribers();
            return result;
        },
        exportImageLibraryPack: () => imageLibraryPacks.exportPack(),
        async importImageLibraryPack({ source } = {}) {
            const result = await imageLibraryPacks.importPack(source);
            // Append-only imports leave existing assets and their mounted render leases valid.
            await notifySubscribers(currentScopeId(), { reason: 'image-library-pack-imported' });
            return result;
        },
        exportContactPack: ({ scopeId }) => withReadyScope(scopeId, ({ scopeId: id }) => contactPacks.exportPack({ scopeId: id })),
        previewContactPack: ({ source } = {}) => contactPacks.previewPack(source),
        importContactPack: scopedAction(({ source }, { scopeId, scopeSession }) => (
            contactPacks.importPack({ scopeId, source, operationOptions: { scopeSession } })
        )),
        async acquireStickerRender({ stickerId }) {
            const normalizedStickerId = asText(stickerId, 256);
            if (!normalizedStickerId) return null;
            renderLeases.assertStickerRenderAvailable();
            const blob = await resources.getStickerBlob(normalizedStickerId);
            return blob ? renderLeases.acquireStickerLease({ stickerId: normalizedStickerId, blob }) : null;
        },
        releaseStickerRender: async ({ leaseId }) => renderLeases.releaseStickerLease(leaseId),
        saveSticker: ({ sticker } = {}) => resources.saveSticker(asObject(sticker)),
        saveStickers: ({ stickers } = {}) => resources.saveStickers(asArray(stickers).map(asObject)),
        moveSticker: ({ stickerId, targetIndex } = {}) => resources.moveSticker(asText(stickerId, 256), Number(targetIndex)),
        deleteSticker: ({ stickerId } = {}) => resources.deleteSticker(asText(stickerId, 256)),
        deleteStickers: ({ stickerIds } = {}) => resources.deleteStickers(asArray(stickerIds).map((id) => asText(id, 256))),
        savePromptPreset: ({ preset } = {}) => resources.savePromptPreset(asObject(preset)),
        exportPromptPreset: ({ promptPresetId } = {}) => resources.exportPromptPreset(asText(promptPresetId, 256)),
        exportAllPromptPresets: () => resources.exportAllPromptPresets(),
        importPromptPresets: ({ source } = {}) => resources.importPromptPresets(source),
        importImageGenerationPresets: ({ source } = {}) => resources.importImageGenerationPresets(source),
        exportImageGenerationPreset: ({ imageGenerationPresetId } = {}) => resources.exportImageGenerationPreset(asText(imageGenerationPresetId, 256)),
        deleteImageGenerationPreset: ({ imageGenerationPresetId } = {}) => resources.deleteImageGenerationPreset(asText(imageGenerationPresetId, 256)),
        restoreBuiltInPromptPreset: ({ promptPresetId } = {}) => resources.restoreBuiltInPromptPreset(asText(promptPresetId, 256)),
        restoreAllBuiltInPromptPresets: () => resources.restoreAllBuiltInPromptPresets(),
        deletePromptPreset: deleteResourcePreset('deletePromptPreset', 'promptPresetId', Object.keys(BUILT_IN_PROMPT_PRESET_BY_SETTING)),
        saveApiPreset: ({ preset } = {}) => resources.saveApiPreset(asObject(preset)),
        deleteApiPreset: deleteResourcePreset('deleteApiPreset', 'apiPresetId', ['activeApiPresetId']),
        loadModels: ({ apiPresetId, draft } = {}) => {
            const id = asText(apiPresetId, 256);
            return requestService.loadModels({
                ...(id ? { apiPresetId: id } : {}),
                ...(draft !== undefined ? { draft: cloneModelLoadDraft(draft) } : {}),
            });
        },
        async deleteAssistantCharacter({ scopeId, characterId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const targets = await repository.listAssistantConversationTargets(characterId);
            for (const target of targets) await requestService.cancelConversation(target);
            const result = await repository.deleteAssistantCharacter(scopeId, characterId, { scopeSession });
            for (const target of targets) {
                requestService.handleConversationDeleted?.(target);
                clearOpenedConversation(target.scopeId, target.conversationId);
            }
            await renderLeases.revokeMissingMediaLeases(scopeId).catch(() => {});
            await deleteStoredImages(result.releasedGeneratedImagePaths);
            await notifySubscribers(scopeId);
            return result;
        },
        listAssistantCharacters: async () => repository.listAssistantCharacters(),
        saveAssistantCharacter: scopedAction(async ({ characterId, patch }, { scopeId, scopeSession }) => {
            for (const target of await repository.listAssistantConversationTargets(characterId)) {
                await requestService.cancelConversation(target);
            }
            return repository.saveAssistantCharacter(scopeId, characterId, patch, { scopeSession });
        }, { reason: 'assistant-character-changed' }),
        openAssistant: repoForward('openAssistant'),
        listConversations: ({ scopeId, ...filters }) => queryExistingScope(scopeId, [], async (id) => (
            (await repository.listConversationSummaries(id, filters)).map((summary) => conversationForRead(id, summary))
        )),
        getConversation: ({ scopeId, conversationId }) => queryExistingScope(scopeId, null, async (id) => (
            conversationForRead(id, await repository.getConversationSummary(id, conversationId))
        )),
        async getChatContext({ scopeId, conversationId }) {
            const scopeSession = captureScopeSession(scopeId);
            return queryExistingScope(scopeId, null, async (id) => {
                assertOptionalCurrentScopeSession(scopeSession);
                const [data, settings, library] = await Promise.all([
                    repository.getChatContextData(id, conversationId),
                    globalRuntimeSettings.get(id, { scopeSession }),
                    safeReadAsync(() => resources.listVoiceEntries(), null),
                ]);
                assertOptionalCurrentScopeSession(scopeSession);
                if (!data) return null;
                return {
                    conversation: conversationForRead(id, data.summary),
                    profile: data.selfProfile,
                    settings: { sendButtonEnabled: settings.sendButtonEnabled === true, worldbook: { enabled: settings.worldbook?.enabled === true } },
                    bindings: voiceBindingsForRead(data.selfProfile, data.people, library || [], getUserName()),
                };
            });
        },
        findMessagePage: ({ scopeId, conversationId, beforeSequence, fromSequence, limit = 50 }) => (
            queryExistingScope(scopeId, null, (id) => repository.findMessagePage(id, conversationId, { beforeSequence, fromSequence, limit }))
        ),
        listMessages: ({ scopeId, conversationId, beforeSequence, fromSequence, limit = 50 }) => (
            queryExistingScope(scopeId, { items: [], hasMore: false, nextBeforeSequence: null }, (id) => (
                repository.listMessagePage(id, conversationId, { beforeSequence, fromSequence, limit })
            ))
        ),
        getPerson: ({ scopeId, personId }) => queryExistingScope(scopeId, null, (id) => repository.getPerson(id, personId)),
        getCurrentProfile: ({ scopeId }) => queryExistingScope(scopeId, null, (id) => repository.getCurrentProfile(id)),
        listImageLibraryAssets: ({ scopeId, library }) => queryExistingScope(scopeId, [], (id) => repository.listImageLibraryAssets(id, library)),
        getMedia: ({ scopeId, assetId }) => queryExistingScope(scopeId, null, (id) => repository.getMediaAsset(id, assetId)),
        async acquireMediaRender({ scopeId, assetId }) {
            const normalizedScopeId = asText(scopeId, 512);
            if (!normalizedScopeId) return null;
            const asset = await queryExistingScope(normalizedScopeId, null, (id) => repository.getMediaAsset(id, asText(assetId, 256)));
            if (!asset?.blob) return null;
            const normalizedAssetId = asText(asset.assetId, 256);
            const { leaseId, url } = renderLeases.acquireMediaLease({ scopeId: normalizedScopeId, assetId: normalizedAssetId, blob: asset.blob });
            return {
                assetId: normalizedAssetId,
                conversationId: asText(asset.conversationId, 256),
                kind: asText(asset.kind, 32),
                mimeType: asText(asset.mimeType, 128),
                size: Math.max(0, Number(asset.blob.size) || 0),
                ...(asset.avatarFrameTransform ? { avatarFrameTransform: asset.avatarFrameTransform } : {}),
                ...(asset.bubble ? { bubble: asset.bubble } : {}),
                leaseId,
                url,
            };
        },
        releaseMediaRender: async ({ scopeId, leaseId }) => renderLeases.releaseMediaLease(leaseId, { scopeId }),
        async getRequestState({ scopeId, conversationId }) {
            const idle = { phase: 'idle', pendingUserMessageCount: 0, error: '' };
            return queryExistingScope(scopeId, idle, async (id) => (
                await repository.getConversation(id, conversationId) ? requestService.getConversationState(id, conversationId) : idle
            ));
        },
        async getUnreadState({ scopeId, includePlatforms }) {
            const rows = await queryExistingScope(scopeId, [], (id) => repository.listConversationUnread(id));
            const byConversationId = Object.fromEntries(rows.map((c) => [c.conversationId, c.unreadCount]));
            const result = { total: rows.reduce((sum, c) => sum + c.unreadCount, 0), byConversationId };
            if (includePlatforms) result.platformById = Object.fromEntries(rows.map((c) => [c.conversationId, c.platform]));
            return result;
        },
        openConversation: convAction(async ({ isVisible }, { scopeId: id, scopeSession, conversationId: cid }) => {
            const { readActivity, ...result } = await repository.openConversation(id, cid, {
                scopeSession, isVisible, includeReadActivity: getGlobalUxSettings().liveStatusWorldbookEnabled,
            });
            assertReadyScopeSession(scopeSession);
            if (result.skipped) return result;
            if (isVisible?.() !== false) openedConversationByScope.set(id, { conversationId: result.conversationId, isVisible });
            if (readActivity) {
                if (readActivity.fromNpc) {
                    patchConversationActivity(id, result.conversationId, {
                        readUnrepliedFloor: getCurrentStoryFloor(), readUnrepliedMentionedSelf: readActivity.mentionedSelf,
                    });
                }
                void syncConversations({ scopeId: id, scopeSession, conversationIds: [result.conversationId] }).catch(() => {});
                void syncLiveStatusForScope(id, { scopeSession });
            }
            return result;
        }, {
            load: false,
            notify: (result) => !result.skipped,
            reason: (_input, _env, result) => ({ reason: 'conversation-opened', conversationId: result.conversationId }),
        }),
        closeConversation: ({ scopeId, conversationId }) => withReadyScope(scopeId, ({ scopeId: id }) => {
            const cid = asText(conversationId, 256);
            const opened = openedConversationByScope.get(id)?.conversationId || '';
            const closed = !cid || opened === cid;
            if (closed) openedConversationByScope.delete(id);
            return { conversationId: cid || opened, closed };
        }),
        saveMedia: ({ scopeId, media = {} }) => withReadyScope(scopeId, ({ scopeId: id, scopeSession }) => {
            const source = asObject(media);
            if (asText(source.conversationId, 256)) assertConversationWritable(id, source.conversationId);
            return repository.saveScopeAsset(id, source, { scopeSession });
        }),
        updateCurrentProfile: scopedAction(({ profile = {} }, { scopeId, scopeSession }) => (
            repository.updateCurrentProfile(scopeId, asObject(profile), { scopeSession })
        ), { reason: 'current-profile-changed', revokeLeases: true }),
        saveImageLibraryAsset: scopedAction(({ library, blob, mimeType = '' }, { scopeId, scopeSession }) => (
            repository.saveImageLibraryAsset(scopeId, { library, blob, mimeType }, { scopeSession })
        ), { reason: 'image-library-asset-saved' }),
        saveImageLibraryAssets: scopedAction(({ assets = [] }, { scopeId, scopeSession }) => (
            repository.saveImageLibraryAssets(scopeId, asArray(assets).map(asObject), { scopeSession })
        )),
        updateAvatarFrameTransform: scopedAction(({ assetId, transform }, { scopeId, scopeSession }) => (
            repository.updateAvatarFrameTransform(scopeId, assetId, transform, { scopeSession })
        ), { reason: 'image-library-asset-saved' }),
        deleteImageLibraryAssets: scopedAction(({ assetIds }, { scopeId, scopeSession }) => (
            repository.deleteImageLibraryAssets(scopeId, assetIds, { scopeSession })
        ), { reason: 'image-library-assets-deleted', revokeLeases: true }),
        updatePrivateProfile: updateProfileAction('updatePrivateProfile', 'person', 'private-profile-changed', { privateOnly: true }),
        removePrivateFriend: convAction(
            async ({ userName = getUserName(), storyTime = getStoryTime() }, { scopeId: id, scopeSession, conversationId: cid }) => {
                const result = await repository.removePrivateFriend(id, cid, { userName: asText(userName, 120), storyTime: asText(storyTime, 128) }, { scopeSession });
                await requestService.cancelConversation?.({ scopeId: id, conversationId: cid });
                await syncLiveStatusForScope(id, { scopeSession });
                return result;
            },
            { privateOnly: true },
        ),
        handleIncomingTransfer: convAction(
            async ({ messageId, action, storyTime = getStoryTime() }, { scopeId: id, scopeSession, conversationId: cid }) => {
                const normalizedTime = asText(storyTime, 128);
                const result = await repository.handleIncomingTransfer(id, cid, asText(messageId, 256), asText(action, 32), normalizedTime, { scopeSession });
                await syncConversations({ scopeId: id, scopeSession, conversationIds: [cid], storyTime: normalizedTime }).catch(() => {});
                if (getGlobalUxSettings().liveStatusWorldbookEnabled === true) {
                    patchConversationActivity(id, cid, { readUnrepliedFloor: null });
                    await syncLiveStatusForScope(id, { scopeSession });
                }
                return result;
            },
            { reason: (_input, { conversationId }) => ({ reason: 'transfer-handled', conversationId }) },
        ),
        updateGroupProfile: updateProfileAction('updateGroupProfile', 'group', 'group-profile-changed', { load: false }),
        manageGroup: scopedAction(
            async ({ groupId, action, targetPersonId = '', duration = '', value = '', userName = getUserName(), storyTime = getStoryTime() }, { scopeId: id, scopeSession }) => {
                const group = await repository.manageGroup(id, {
                    groupId: asText(groupId, 256), action: asText(action, 64), targetPersonId: asText(targetPersonId, 256),
                    duration: asText(duration, 64), value: asText(value, 256), storyTime: asText(storyTime, 128),
                }, { scopeSession });
                if (group?.conversationId) {
                    await syncConversations({ scopeId: id, scopeSession, conversationIds: [group.conversationId], userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
                }
                return group;
            },
        ),
        async listWorldbooks({ scopeId }) {
            const scopeSession = captureScopeSession(scopeId);
            const normalizedScopeId = asText(scopeId, 512);
            if (!scopeSession?.isReady?.() || !normalizedScopeId) return [];
            const names = await worldbookGateway.listBookNames(normalizedScopeId, { scopeSession });
            if (!scopeSession?.isReady?.()) return [];
            return asArray(names).map((n) => asText(n, 256)).filter(Boolean).map((bookName) => ({ bookName, entryCount: 0 }));
        },
        getProactiveState: ({ scopeId }) => withReadyScope(scopeId, ({ scopeId: id, scopeSession }) => proactiveService.getState(id, { scopeSession })),
        configureProactive: scopedAction(async ({ settings = {} }, { scopeId: id, scopeSession }) => {
            await updateSharedRuntimeSettings(id, { proactive: pickProactivePatchFields(settings) }, { scopeSession });
            return proactiveService.getState(id, { scopeSession });
        }),
        triggerProactive: ({ scopeId, conversationId }) => runManualProactive(scopeId, async (id, scopeSession) => {
            const conversation = await repository.getConversation(id, conversationId);
            if (!scopeSessionIsCurrent(scopeSession)) return Object.freeze({ queued: false, skipped: 'scope-session-inactive' });
            if (!conversation) throw new Error(t('会话不存在'));
            if (conversation.assistantCharacterId) return Object.freeze({ queued: false, skipped: 'assistant-unsupported' });
            return { kind: conversation.kind };
        }),
        triggerProactiveCycle: ({ scopeId, kind = '' } = {}) => runManualProactive(scopeId, async (_id, scopeSession) => (
            !scopeSessionIsCurrent(scopeSession)
                ? Object.freeze({ queued: false, skipped: 'scope-session-inactive' })
                : { kind: kind === 'private' || kind === 'group' ? kind : '' }
        )),
        updateGlobalSettings: scopedAction(
            async ({ settings = {}, userName = getUserName(), storyTime = getStoryTime() }, { scopeId: id, scopeSession }) => {
                const source = asObject(settings);
                const sharedPatch = runtimeSettingsPatch(source);
                if (hasOwn(source, 'proactive')) sharedPatch.proactive = pickProactivePatchFields(source.proactive);
                if (hasOwn(source, 'worldbook')) {
                    const worldbookPatch = pickKnownWorldbookSettings(source.worldbook);
                    const previousBookName = asText((await repository.getWorldbookSettings(id).catch(() => null))?.bookName, 256);
                    await runWorldbookProjection(id, scopeSession, 'setGlobalSettings', { settings: worldbookPatch }, userName, storyTime);
                    const uxAfterWb = getGlobalUxSettings();
                    const syncLiveWb = uxAfterWb.liveStatusWorldbookEnabled === true;
                    const syncSocialWb = uxAfterWb.socialFeedEnabled === true && uxAfterWb.socialFeedSyncWorldbook === true;
                    if (syncLiveWb || syncSocialWb) {
                        const nextBookName = asText((await repository.getWorldbookSettings(id).catch(() => null))?.bookName, 256);
                        const bookChanged = Boolean(previousBookName && previousBookName !== nextBookName);
                        for (const [enabled, entryMethod, syncScope] of [
                            [syncLiveWb, 'syncLiveStatusEntry', syncLiveStatusForScope],
                            [syncSocialWb, 'syncSocialFeedEntry', syncSocialFeedForScope],
                        ]) {
                            if (!enabled) continue;
                            if (bookChanged) await syncAuxiliaryWorldbookEntry(entryMethod, id, { scopeSession, bookName: previousBookName, enabled: false, content: '' });
                            await syncScope(id, { scopeSession, forceCleanup: true });
                        }
                    }
                }
                if (Object.keys(sharedPatch).length > 0) await updateSharedRuntimeSettings(id, sharedPatch, { scopeSession });
                const settingsResult = await buildGlobalSettingsSnapshot(id, scopeSession);
                assertReadyScopeSession(scopeSession);
                return settingsResult;
            },
            { reason: ({ settings = {} }) => (hasOwn(settings, 'voice') ? { reason: 'voice-settings-changed' } : {}) },
        ),
        setConversationInjection: convAction(
            async ({ injection = {}, userName = getUserName(), storyTime = getStoryTime() }, { scopeId: id, scopeSession, conversationId: cid }) => {
                await runWorldbookProjection(id, scopeSession, 'setConversationInjection', { conversationId: cid, injection: asObject(injection) }, userName, storyTime);
                return (await repository.getConversation(id, cid))?.injection || null;
            },
        ),
        setMessageSelectedForInjection: setInjectionSelection(
            'setMessageSelected',
            ({ messageId }) => ({ messageId: asText(messageId, 256) }),
            async (id, cid, { messageId }) => ({ message: (await findConversationMessage(id, cid, messageId)) || null }),
        ),
        setMessagesSelectedForInjection: setInjectionSelection(
            'setMessagesSelected',
            ({ messageIds = [] }) => ({ messageIds: uniqueIds(messageIds) }),
            async (id, cid, { messageIds }) => ({ messages: await findConversationMessages(id, cid, messageIds) }),
        ),
        retryPendingWorldbook: scopedAction(
            async ({ userName = getUserName(), storyTime = getStoryTime() }, { scopeId: id, scopeSession }) => {
                const pendingIds = (await repository.listConversations(id))
                    .filter((c) => ['private', 'group'].includes(c.kind) && c.injection?.projection?.pending)
                    .map((c) => c.conversationId);
                await syncConversations({ scopeId: id, scopeSession, conversationIds: pendingIds, userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
                const after = pendingIds.length ? new Map((await repository.listConversations(id)).map((c) => [c.conversationId, c])) : null;
                return {
                    syncedConversationIds: pendingIds.filter((cid) => !after.get(cid)?.injection?.projection?.pending),
                    pendingConversationIds: pendingIds.filter((cid) => after.get(cid)?.injection?.projection?.pending),
                };
            },
        ),
        destroy: () => lifecycle.destroy(),
        addPrivateFriends: repoForward('addPrivateFriends', { notify: (added) => added.length > 0 }),
        createPrivateConversation: scopedAction(async ({ scopeId: _, ...input }, { scopeId: id, scopeSession }) => {
            const storyTime = asText(input.storyTime, 128) || getStoryTime();
            const userName = asText(input.userName, 120) || getUserName();
            const result = await repository.createPrivateConversation(id, { ...input, userName, storyTime }, { scopeSession });
            if (result?.restored === true && result?.conversation?.conversationId) {
                await syncConversations({
                    scopeId: id, scopeSession, conversationIds: [result.conversation.conversationId], storyTime,
                }).catch(() => {});
            }
            return result;
        }),
        updateConversationPlatform: scopedAction(
            async ({ conversationId, platform }, { scopeId: id, scopeSession }) => {
                const cid = asText(conversationId, 256);
                const result = await repository.updateConversationPlatform(id, cid, platform, { scopeSession });
                if (result?.changed) await syncConversations({ scopeId: id, scopeSession, conversationIds: [cid], storyTime: getStoryTime() });
                return result;
            },
            { reason: ({ conversationId }) => ({ reason: 'conversation-platform-changed', conversationId: asText(conversationId, 256) }) },
        ),
        activatePrivateContact: scopedAction(({ scopeId: _, conversationId, ...input }, { scopeId: id, scopeSession }) => (
            repository.activatePrivateContact(id, asText(conversationId, 256), input, { scopeSession })
        )),
        createGroupConversation: repoForward('createGroupConversation'),
        async sendManual({ scopeId, conversationId, message, silent = false }) {
            assertConversationWritable(scopeId, conversationId);
            const conversation = await getConversation(scopeId, conversationId);
            const messageWithStoryTime = { ...asObject(message), storyTime: asText(message?.storyTime, 128) || getStoryTime() };
            const normalizedMessage = messageWithStoryTime.type === 'transfer'
                ? {
                    ...messageWithStoryTime,
                    transfer: {
                        ...(messageWithStoryTime.transfer || {}),
                        recipientId: asText(message.transfer?.recipientId, 256)
                            || (conversation?.kind === 'private' ? conversation.personId : ''),
                    },
                }
                : messageWithStoryTime;
            const ux = getGlobalUxSettings();
            const isDeferredOffline = ux.pacingEnabled === true && conversation?.kind === 'private'
                && !conversation?.assistantCharacterId && Boolean(getConversationPresence(scopeId, conversationId)?.deferred);
            const result = await requestService.sendManual({
                scopeId, conversationId, message: normalizedMessage,
                silent: silent === true || isDeferredOffline,
                coalesceDelayMs: ux.pacingEnabled === true ? 2500 : undefined,
            });
            await notifySubscribers(scopeId, { reason: 'manual-send-accepted', conversationId });
            return result;
        },
        runCallTurn: callSocialService.runCallTurn,
        syncLiveStatusWorldbook: ({ scopeId, reconcileConversations = false } = {}) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            if (reconcileConversations) {
                await runActiveWorldbookMutation(id, (activeSession) => projectionService.reconcileScope({
                    scopeId: id, scopeSession: activeSession, userName: getUserName(), storyTime: getStoryTime(),
                }), { scopeSession }).catch(() => {});
            }
            return syncLiveStatusForScope(id, { scopeSession, forceCleanup: reconcileConversations === true });
        }),
        syncSocialFeedWorldbook: ({ scopeId, forceCleanup = false } = {}) => withReadyScope(scopeId, ({ scopeId: id, scopeSession }) => (
            syncSocialFeedForScope(id, { scopeSession, forceCleanup: forceCleanup === true })
        )),
        runSocialFeedPrompt: callSocialService.runSocialFeedPrompt,
        generateSocialPostImage: callSocialService.generateSocialPostImage,
        translateImagePrompt: (input = {}) => resolveImagePromptTranslation(input),
        generateMessageImage: mediaPipeline.generateMessageImage,
        synthesizeVoice: mediaPipeline.synthesizeVoice,
        acquireVoiceRender: mediaPipeline.acquireVoiceRender,
        releaseVoiceRender: mediaPipeline.releaseVoiceRender,
        ...voiceRuntime.commands,
        updatePersonVoice: scopedAction(({ personId, voiceId }, { scopeId: id, scopeSession }) => (
            repository.updatePersonVoice(id, personId, voiceId, { scopeSession })
        )),
        listVoiceBindings: mediaPipeline.listVoiceBindings,
        async retryManual({ scopeId, conversationId }) {
            assertConversationWritable(scopeId, conversationId);
            prepareOutgoingSend(scopeId, conversationId, { forceWake: true });
            const result = await requestService.retry({ scopeId, conversationId });
            await notifySubscribers(scopeId, { reason: 'manual-request-retried', conversationId });
            return result;
        },
        cancelManualRequest: convAction((_input, { scopeId: id, conversationId }) => (
            requestService.cancelManual({ scopeId: id, conversationId })
        )),
        editMessage: mutateConversationMessages('message-edited', async ({ messageId, content }, { scopeId: id, scopeSession, conversationId }) => ({
            result: await repository.editMessage(id, conversationId, messageId, content, { scopeSession }),
        })),
        deleteMessages: mutateConversationMessages('messages-deleted', async ({ messageIds, recallMessageId }, { scopeId: id, scopeSession, conversationId }) => {
            const result = await repository.deleteMessages(id, conversationId, messageIds, { scopeSession, recallMessageId });
            await renderLeases.revokeMissingMediaLeases(id);
            await deleteStoredImages(result.releasedGeneratedImagePaths);
            return { result, afterReconcile: () => syncLiveStatusForScope(id, { scopeSession }) };
        }),
        deleteConversation: ({ scopeId, conversationId, userName = getUserName(), storyTime = getStoryTime() }) => (
            withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
                const conversation = await getConversation(id, conversationId);
                assertReadyScopeSession(scopeSession);
                if (!conversation) return { deleted: false, mode: 'missing' };
                const key = conversationKey(id, conversationId);
                if (deletingConversationKeys.has(key)) return { deleted: false, mode: 'deleting' };
                deletingConversationKeys.add(key);
                try {
                    await requestService.cancelConversation?.({ scopeId: id, conversationId });
                    proactiveService.cancelScope?.({ scopeId: id });
                    assertReadyScopeSession(scopeSession);

                    const projection = conversation.assistantCharacterId
                        ? { status: 'removed' }
                        : await runWorldbookMutation(() => projectionService.removeConversationProjection({ scopeId: id, scopeSession, conversationId }));
                    assertReadyScopeSession(scopeSession);
                    if (projection?.status !== 'removed') return { deleted: false, mode: 'worldbook-pending' };

                    let deleted;
                    try {
                        deleted = await repository.deleteConversation(id, conversationId, { scopeSession });
                    } catch (error) {
                        if (error?.code === 'scope_inactive' || error?.code === 'worldbook_scope_inactive') throw scopeInactiveError();
                        let rollback = null;
                        try {
                            rollback = typeof projection.rollback === 'function'
                                ? await runWorldbookMutation(() => projection.rollback())
                                : await runWorldbookMutation(() => projectionService.syncConversation({
                                    scopeId: id, scopeSession, conversationId, userName: asText(userName, 256), storyTime: asText(storyTime, 128),
                                }));
                        } catch { /* Local transaction is still intact. */ }
                        return {
                            deleted: false,
                            mode: ['restored', 'synced', 'empty', 'removed'].includes(asText(rollback?.status, 32)) ? 'rolled-back' : 'rollback-pending',
                        };
                    }
                    assertReadyScopeSession(scopeSession);
                    await renderLeases.revokeMissingMediaLeases(id).catch(() => {});
                    await deleteStoredImages(deleted?.releasedGeneratedImagePaths);
                    assertReadyScopeSession(scopeSession);
                    try { requestService.handleConversationDeleted?.({ scopeId: id, conversationId }); } catch { /* Already cancelled. */ }
                    clearOpenedConversation(id, conversationId);
                    await syncLiveStatusForScope(id, { scopeSession });
                    await notifySubscribers(id);
                    return { deleted: true, mode: asText(deleted?.mode, 32) || 'deleted' };
                } finally {
                    deletingConversationKeys.delete(key);
                }
            })
        ),
    };

    const facade = createQQV2Facade({ runtime: application });
    return Object.freeze({ ...application, getFacade: () => facade });
}
