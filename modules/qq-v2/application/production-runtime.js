import { t } from '../../i18n/index.js';
import { createQQV2Facade } from './facade.js';
import { normalizeMessagingPlatform, QQ_PLATFORM_ID, resolveMessagingPlatformLabel } from '../platforms.js';
import {
    attachUxStateStore, deleteUxScopeState, getConvPrefs, getConversationPresence, getCurrentStoryFloor,
    getGlobalUxSettings, getSocialPost, hydrateUxScope, listCallRecords, listConversationActivities,
    listDeferredConversations, listSocialPosts, patchConversationActivity, patchConversationPresence,
    summarizeCallRecordById, updateSocialPostImage,
} from '../storage/ux-state-store.js';
import { applyReplyPacingResult, buildRealisticPacingPromptRule, recordActiveOnlineTouch } from '../ui/pacing-engine.js';
import { playPlatformNotificationChime } from '../ui/sound-effects.js';
import { buildLiveStatusWorldbookContent } from '../worldbook/live-status-worldbook.js';
import { buildCallRingMessages, buildCallTurnMessages, parseCallRingResponse, parseCallTurnResponse } from '../prompt/call-prompt.js';
import { SOCIAL_FEED_SUPPORTED_PLATFORMS, buildChatPromptSocialFeedContext, buildSocialFeedWorldbookProjection } from '../prompt/social-feed-prompt.js';
import { getDB } from '../../phone-core/db-bridge.js';
import { createQQV2DatabaseCurrentApiPreset, isQQV2DatabaseCurrentApiPresetId } from '../database-current-api.js';
import { createQQV2GlobalRuntimeSettings, pickProactivePatchFields, resolveProactiveTurnsFields } from './global-runtime-settings.js';
import { createVoiceRuntime } from './voice-runtime.js';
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
import { formatQQV2MessageSemantic, isEligibleStoryReply } from '../domain/message-semantics.js';
import { createHostChatDeletedFact, resolveDeletedQQV2Scope } from '../host/lifecycle.js';
import { observeFinalPromptForViewer } from '../../integration/final-prompt-viewer-bridge.js';
import { createWorldbookContextResolver } from '../../worldbook-reading/context-resolver.js';
import { normalizeImageGenerationSettings } from '../../settings/schema.js';
import { createImageGenerationOrchestrator } from '../../image-generation/orchestration.js';
import { buildImagePromptTranslationMessages, createImagePromptTranslationService } from '../../image-generation/prompt-translation-service.js';
import { sillyTavernWorldbookReadingCatalog } from '../../worldbook-reading/st-catalog-adapter.js';
import { sillyTavernWorldbookReadingRuntimes } from '../../worldbook-reading/st-runtime-adapter.js';
import { createQQV2RenderLeaseManager } from './render-leases.js';
import {
    BUILT_IN_PROMPT_PRESET_BY_SETTING, SELF_ID, asArray, asObject, asText, buildGroupIdentity,
    buildPrivateIdentity, cloneGlobalSettings, cloneModelLoadDraft, codedError,
    conversationDeletingError, createMessageReferences,
    createPersonReferences, currentContext, defaultGlobalSettings, hasOwn, imageGenerationError,
    normalizeEnabledPlatforms, pickKnownWorldbookSettings, privateOnlyError,
    readConversationHistories, resolveConversationFacts, resolveHeaders, runtimeSettingsPatch, safeRead, safeReadAsync,
    truncateConversationHistory, voiceBindingsForRead, voiceSynthesisError,
} from './runtime-helpers.js';

function formatWorldbookHistory(messages, peopleById) {
    const resolvePersonName = (personId) => {
        const person = peopleById instanceof Map ? peopleById.get(personId) : asObject(peopleById)[personId];
        return typeof person === 'string' ? person : person?.formalName;
    };
    return asArray(messages).map((message) => ({
        ...message,
        content: formatQQV2MessageSemantic(message, { resolvePersonName }),
    }));
}

function insertSystemMessage(messages, content) {
    if (!content) return;
    messages.splice(Math.max(0, messages.length - 1), 0, Object.freeze({ role: 'system', content }));
}

function pickOwnKeys(source, keys) {
    const out = {};
    for (const key of keys) {
        if (hasOwn(source, key)) out[key] = source[key];
    }
    return out;
}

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
        return {
            ...asObject(shared.worldbook),
            bookName: asText(local?.bookName, 256),
            channelName: asText(local?.channelName, 64) || 'QQ',
        };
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
    const actionService = options.actionService || createQQV2ActionService({
        repository, getOpenedConversationId,
    });
    const proactiveStoryTasks = new Map();
    const proactiveRetryTasks = new Map();
    const renderLeases = createQQV2RenderLeaseManager({ objectUrlApi: options.objectUrlApi, cryptoApi: options.cryptoApi, repository });
    const subscribers = new Set();
    const proactiveMessageSubscribers = new Set();
    const deletingConversationKeys = new Set();
    const inactiveProjectionScopeIds = new Set();
    let worldbookMutation = Promise.resolve();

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

    const syncAuxiliaryWorldbookEntry = async (methodName, scopeId, {
        scopeSession = null, bookName = '', allowTransition = false, enabled, content,
    }) => runActiveWorldbookMutation(scopeId, (activeSession) => projectionService[methodName]({
        scopeId, scopeSession: activeSession, bookName, enabled, content,
    }), { scopeSession, allowTransition }).catch(() => ({ status: 'skipped' }));

    const syncLiveStatusForScope = async (scopeId, {
        scopeSession = null, currentFloor = getCurrentStoryFloor(), storyTime = '', forceCleanup = false, bookName = '',
    } = {}) => {
        if (typeof projectionService.syncLiveStatusEntry !== 'function') return { status: 'skipped' };
        const uxNow = getGlobalUxSettings();
        if (!uxNow.liveStatusWorldbookEnabled && !forceCleanup) return { status: 'skipped' };
        const wbSettings = await resolveWorldbookSettings(scopeId, { scopeSession }).catch(() => null);
        if (!uxNow.liveStatusWorldbookEnabled || wbSettings?.enabled !== true) {
            return syncAuxiliaryWorldbookEntry('syncLiveStatusEntry', scopeId, { scopeSession, bookName, enabled: false, content: '' });
        }
        const conversations = await repository.listConversations(scopeId, { includeTitles: true }).catch(() => []);
        // 旧仓储不返回标题时，仍按人物真名或群名补齐。
        const enriched = conversations.every((conv) => typeof conv.title === 'string') ? conversations
            : await Promise.all(conversations.map(async (conv) => {
                const name = conv.kind === 'group'
                    ? (await repository.getGroup(scopeId, conv.groupId).catch(() => null))?.name
                    : (await repository.getPerson(scopeId, conv.personId).catch(() => null))?.formalName;
                return { ...conv, title: asText(name, 120) };
            }));
        const presenceByConv = {};
        const convPrefsByConv = {};
        for (const c of enriched) {
            if (uxNow.pacingEnabled === true) presenceByConv[c.conversationId] = getConversationPresence(scopeId, c.conversationId);
            convPrefsByConv[c.conversationId] = getConvPrefs(scopeId, c.conversationId);
        }
        const content = buildLiveStatusWorldbookContent({
            conversations: enriched,
            presenceByConv,
            activityByConv: listConversationActivities(scopeId),
            convPrefsByConv,
            callRecords: listCallRecords(scopeId),
            currentFloor,
            currentStoryTime: storyTime || getStoryTime(),
            quietTurns: uxNow.liveStatusQuietTurns,
            dndMuted: uxNow.dndMuted,
            pacingEnabled: uxNow.pacingEnabled === true,
            fallbackChannelName: wbSettings?.channelName || 'QQ',
        });
        return syncAuxiliaryWorldbookEntry('syncLiveStatusEntry', scopeId, { scopeSession, bookName, enabled: true, content });
    };

    const syncSocialFeedForScope = async (scopeId, {
        scopeSession = null, forceCleanup = false, bookName = '', allowTransition = false,
    } = {}) => {
        if (typeof projectionService.syncSocialFeedEntry !== 'function') return { status: 'skipped' };
        const uxNow = getGlobalUxSettings();
        const syncActive = uxNow.socialFeedEnabled === true && uxNow.socialFeedSyncWorldbook === true;
        if (!syncActive && !forceCleanup) return { status: 'skipped' };
        const wbSettings = await resolveWorldbookSettings(scopeId, { scopeSession }).catch(() => null);
        if (!syncActive || wbSettings?.enabled !== true) {
            return syncAuxiliaryWorldbookEntry('syncSocialFeedEntry', scopeId, { scopeSession, bookName, allowTransition, enabled: false, content: '' });
        }
        const projection = buildSocialFeedWorldbookProjection(scopeId);
        return syncAuxiliaryWorldbookEntry('syncSocialFeedEntry', scopeId, {
            scopeSession, bookName, allowTransition, enabled: projection.enabled === true && Boolean(projection.content), content: projection.content,
        });
    };

    const notifyProactiveMessageSubscribers = async (details = {}) => {
        const scopeId = asText(details.scopeId, 512);
        const conversationIds = [...new Set(asArray(details.conversationIds).map((id) => asText(id, 256)).filter(Boolean))];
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
                const isCurrentlyOpen = cid === openedCid;
                if (trackLiveChat) recordActiveOnlineTouch(scopeId, cid);
                if (trackActivity) {
                    patchConversationActivity(scopeId, cid, isCurrentlyOpen
                        ? { readUnrepliedFloor: floorNow, readUnrepliedMentionedSelf: false, deferredFloor: null, lastOnlineReplyAt: Date.now(), lastOnlineReplyFloor: floorNow }
                        : { arrivedFloor: floorNow, arrivedStoryTime: storyTimeNow, readUnrepliedFloor: null, deferredFloor: null, lastOnlineReplyAt: Date.now(), lastOnlineReplyFloor: floorNow });
                }
                if (!isCurrentlyOpen && canChime && !chimePlayed) {
                    const conv = await repository.getConversation(scopeId, cid).catch(() => null);
                    if (conv && playPlatformNotificationChime(conv.platform, { conversationMuted: getConvPrefs(scopeId, cid).muted === true })) {
                        chimePlayed = true;
                    }
                }
            }
        }
        const event = Object.freeze({
            scopeId,
            conversationIds: Object.freeze(conversationIds),
            messageIds: Object.freeze([...new Set(asArray(details.messageIds).map((id) => asText(id, 256)).filter(Boolean))]),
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
            return fn({ scopeId: normalizedScopeId, scopeSession, conversationId: normalizedConversationId, conversation });
        })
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
        const ids = [...new Set(asArray(conversationIds).map((id) => asText(id, 256)).filter(Boolean))];
        if (typeof repository.getConversations === 'function') return repository.getConversations(scopeId, ids);
        const entries = await Promise.all(ids.map(async (id) => [id, await repository.getConversation(scopeId, id)]));
        return Object.fromEntries(entries);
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
        const saved = scope || await repository.getScope(asText(scopeId, 512), { settingsOnly: true });
        const shared = await globalRuntimeSettings.get(scopeId, { scopeSession });
        assertOptionalCurrentScopeSession(scopeSession);
        return {
            ...asObject(saved?.settings),
            ...shared,
            worldbook: {
                ...asObject(shared.worldbook),
                bookName: asText(saved?.settings?.worldbook?.bookName, 256),
                channelName: asText(saved?.settings?.worldbook?.channelName, 64) || 'QQ',
            },
            proactive: asObject(shared.proactive),
        };
    };

    const buildGlobalSettingsSnapshot = async (scopeId, scopeSession) => {
        const runtimeSettings = await resolveRuntimeSettings(scopeId, null, { scopeSession });
        const voiceApiKeySaved = await voiceRuntime.hasApiKey();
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

    const getStoryTime = () => asText(safeRead(() => host.readStoryTime(), ''), 128);
    const getUserName = () => asText(safeRead(() => host.readUserIdentity()?.name, ''), 256);
    const composeCharacterImagePrompt = typeof options.composeCharacterImagePrompt === 'function'
        ? options.composeCharacterImagePrompt
        : typeof options.promptComposer?.composeCharacterImagePrompt === 'function'
            ? options.promptComposer.composeCharacterImagePrompt.bind(options.promptComposer)
            : null;
    const imageGenerationService = options.imageGenerationService;
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const imageGenerationOrchestrator = typeof options.imageGenerationOrchestrator?.generate === 'function'
        ? options.imageGenerationOrchestrator
        : createImageGenerationOrchestrator({
            translateImagePrompt: resolveImagePromptTranslation,
            generateAndStore: typeof imageGenerationService?.generateAndStore === 'function'
                ? imageGenerationService.generateAndStore.bind(imageGenerationService)
                : null,
            now,
        });
    const getPersonaName = async (input) => (
        typeof options.getPersonaName === 'function'
            ? asText(await options.getPersonaName(input), 256) || getUserName()
            : getUserName()
    );
    const deleteStoredImage = async (path) => {
        const normalizedPath = asText(path, 2048);
        if (!normalizedPath || typeof imageGenerationService?.deleteStoredImage !== 'function') return;
        try {
            await imageGenerationService.deleteStoredImage({ path: normalizedPath });
        } catch (error) {
            options.logger?.warn?.('[QQ v2] 清理生成图片失败', { path: normalizedPath, error });
        }
    };
    const deleteStoredImages = async (paths) => {
        for (const path of [...new Set(asArray(paths).map((item) => asText(item, 2048)).filter(Boolean))]) {
            await deleteStoredImage(path);
        }
    };

    const runGeneratedImagePipeline = async ({ scopeSession, explicitNames, description, filenamePrefix, commit }) => {
        const promptResult = await composeCharacterImagePrompt({ explicitNames, description, scanDescription: true });
        const naturalPrompt = asText(typeof promptResult === 'string' ? promptResult : promptResult?.prompt);
        if (!naturalPrompt) throw imageGenerationError('最终生图提示词为空', 'image_prompt_empty');
        assertReadyScopeSession(scopeSession);

        const cfg = normalizeImageGenerationSettings(safeRead(getImageGenerationConfig, {}));
        let generatedPath = '';
        let committed = false;
        try {
            const generated = asObject(await imageGenerationOrchestrator.generate({
                naturalPrompt,
                timeoutMs: cfg.timeoutMs,
                ...(cfg.promptTranslationEnabled ? {
                    translation: { apiPresetId: cfg.promptTranslationApiPresetId, imageGenerationPresetId: cfg.promptTranslationPresetId },
                } : {}),
                filterSettings: cfg,
                width: null,
                height: null,
                folder: 'yuzi-phone-generated',
                filename: `${filenamePrefix}-${Math.trunc(Number(now()) || Date.now())}`,
                signal: scopeSession.signal,
            }));
            generatedPath = asText(generated.path, 2048);
            if (generated.ok === false || !generatedPath) {
                throw imageGenerationError(
                    asText(generated.error?.message || generated.message, 1000) || '图片生成失败',
                    asText(generated.error?.code || generated.status, 128) || 'image_generation_failed',
                );
            }
            const out = await commit(generated, generatedPath);
            committed = true;
            return out;
        } catch (error) {
            if (generatedPath && !committed) await deleteStoredImage(generatedPath);
            throw error;
        }
    };

    const listStickers = () => resources.listStickers();
    const resolveMemoryPeople = (scope, seedPersonIds, messages) => {
        const personIds = new Set(asArray(seedPersonIds).map((id) => asText(id, 256)).filter(Boolean));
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
        const histories = await readConversationHistories(repository, scopeId, entries.map(item => item.conversationId), { limit: historyLimit });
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
        const worldbookContent = await resolveWorldbookContent({
            scopeId, scopeSession, hostMessages: storyMessages,
            people: facts.people.map((p) => p.formalName),
            conversations: [{ messages: formatWorldbookHistory(history, facts.peopleById) }],
        });
        const stickerCatalog = buildQQV2StickerCatalog(Array.isArray(stickers) ? stickers : await listStickers());
        const groupMemory = !conversation.assistantCharacterId && conversation.kind === 'private'
            ? await resolveGroupMemory({
                scopeId, scope, historyLimit: settings.conversationHistoryLimit,
                knownByPersonId: new Map(facts.people.map((p) => [p.personId, p.formalName])),
            })
            : '无';
        const privateMemory = conversation.kind === 'group'
            ? await resolvePrivateMemory({ scopeId, scope, historyLimit: settings.conversationHistoryLimit, personIds: new Set(asArray(facts.group?.memberIds)) })
            : '无';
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
                storyContext: buildQQV2StoryContext(storyMessages, settings.hostContextTurns, {
                    extractTag: settings.hostContextExtractTag, excludeTags: settings.hostContextExcludeTags,
                }),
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
        const uniqueIds = [...new Set(asArray(conversationIds).map((id) => asText(id, 256)).filter(Boolean))];
        return runActiveWorldbookMutation(scopeId, async (currentSession) => {
            const conversationsById = await getConversations(scopeId, uniqueIds);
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

    const retryPendingConversations = async ({ scopeId, scopeSession, storyTime = getStoryTime(), userName = getUserName() }) => {
        const conversationIds = (await repository.listConversations(scopeId))
            .filter((c) => ['private', 'group'].includes(c.kind) && c.injection?.projection?.pending)
            .map((c) => c.conversationId);
        await syncConversations({ scopeId, scopeSession, conversationIds, storyTime, userName });
        return conversationIds;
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
        const uniqueIds = [...new Set(asArray(conversationIds)
            .map((id) => asText(id, 256)).filter((id) => id && id !== openedConversationId))];
        if (!uniqueIds.length) return [];
        if (typeof repository.markIncomingMessagesUnread === 'function') {
            return repository.markIncomingMessagesUnread(scopeId, uniqueIds, [...incomingMessageIds], { scopeSession });
        }
        const increments = [];
        const conversationsById = await getConversations(scopeId, uniqueIds);
        for (const conversationId of uniqueIds) {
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

    const failureLog = options.failureLog || qqFailureLog;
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
            const canChime = uxNow.notificationSoundEnabled === true && uxNow.dndMuted !== true;
            if (input.kind !== 'user-message' && input.actionResult && (pacingActive || liveStatusActive || canChime)) {
                const applied = asArray(input.actionResult.applied);
                const [unreadAct, readAct, paceAct] = ['unread', 'read', 'pace'].map((type) => applied.find((a) => a?.type === type));
                const newIds = new Set(applied.filter((a) => a?.type === 'message' && a.messageId).map((a) => a.messageId));
                const history = pacingActive ? await repository.listMessages(input.scopeId, input.conversationId).catch(() => []) : null;
                const latestSelfSeq = history?.reduce((seq, m) => m.senderId === SELF_ID && m.sequence > seq ? m.sequence : seq, 0) || 0;
                const replyMessages = history
                    ? history.filter((m) => newIds.has(m.messageId))
                    : await findConversationMessages(input.scopeId, input.conversationId, [...newIds]).catch(() => []);
                if (pacingActive) {
                    if (unreadAct) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'unread', statusText: unreadAct.statusText, deferTurns: unreadAct.deferTurns,
                            storyTime: input.storyTime, latestSelfSeq,
                        });
                    } else if (readAct) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, { outcome: 'read', storyTime: input.storyTime, latestSelfSeq });
                    } else if (replyMessages.length) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'reply', tier: paceAct?.tier || 'normal', statusText: paceAct?.statusText || '',
                            replyMessages, storyTime: input.storyTime, latestSelfSeq,
                        });
                    }
                }
                if (replyMessages.length && (liveStatusActive || canChime)) {
                    const isCurrentlyOpen = getOpenedConversationId(input.scopeId) === input.conversationId;
                    const convObj = await repository.getConversation(input.scopeId, input.conversationId).catch(() => null);
                    if (liveStatusActive) {
                        const floorNow = getCurrentStoryFloor();
                        if (isCurrentlyOpen) {
                            const mentionedSelf = Boolean(convObj?.kind === 'group' && replyMessages.some((m) => (
                                (Array.isArray(m?.mentionIds) && m.mentionIds.includes(SELF_ID)) || m?.mentionAll === true
                            )));
                            patchConversationActivity(input.scopeId, input.conversationId, {
                                readUnrepliedFloor: floorNow, readUnrepliedMentionedSelf: mentionedSelf, deferredFloor: null,
                            });
                        } else {
                            patchConversationActivity(input.scopeId, input.conversationId, {
                                arrivedFloor: floorNow, arrivedStoryTime: input.storyTime || getStoryTime(), readUnrepliedFloor: null, deferredFloor: null,
                            });
                        }
                    }
                    if (!isCurrentlyOpen && canChime && convObj) {
                        playPlatformNotificationChime(convObj.platform, { conversationMuted: getConvPrefs(input.scopeId, input.conversationId).muted === true });
                    }
                }
            }
            await markIncomingActionMessagesUnread({ scopeId: input.scopeId, scopeSession: input.scopeSession, conversationIds, actionResult: input.actionResult });
            await syncConversations({ scopeId: input.scopeId, scopeSession: input.scopeSession, conversationIds, storyTime: input.storyTime });
            if (liveStatusActive) {
                if (input.kind === 'user-message' && input.conversationId) {
                    patchConversationActivity(input.scopeId, input.conversationId, { readUnrepliedFloor: null });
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
            const worldbookConversations = candidates.map(c => ({
                ...c,
                messages: formatWorldbookHistory(histories[c.conversationId], c.peopleById),
            }));
            const storyMessages = safeRead(() => host.readStoryMessages(), []);
            const worldbookContent = await resolveWorldbookContent({
                scopeId, scopeSession, hostMessages: storyMessages, people, conversations: worldbookConversations,
            });
            const proactiveGroupMemory = kind === 'private'
                ? await resolveGroupMemory({
                    scopeId, scope, historyLimit: runtimeSettings.conversationHistoryLimit,
                    knownByPersonId: new Map(candidates.map((c) => [c.personId, c.title])),
                })
                : '无';
            const proactivePrivateMemory = kind === 'group'
                ? await resolvePrivateMemory({
                    scopeId, scope, historyLimit: runtimeSettings.conversationHistoryLimit,
                    personIds: new Set(candidates.flatMap((c) => asArray(c.memberIds))),
                })
                : '无';
            return {
                storyContext: buildQQV2StoryContext(storyMessages, runtimeSettings.hostContextTurns, {
                    extractTag: runtimeSettings.hostContextExtractTag, excludeTags: runtimeSettings.hostContextExcludeTags,
                }),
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

    const runProactiveStoryTask = (scopeId, operation) => {
        const task = (proactiveStoryTasks.get(scopeId) || Promise.resolve()).catch(() => {}).then(operation);
        proactiveStoryTasks.set(scopeId, task);
        const clearTask = () => { if (proactiveStoryTasks.get(scopeId) === task) proactiveStoryTasks.delete(scopeId); };
        task.then(clearTask, clearTask);
        return task;
    };

    const schedulePendingProactiveRetry = (scopeId) => {
        if (proactiveRetryTasks.has(scopeId) || typeof requestService.waitForIdle !== 'function') return;
        const retryToken = {};
        const retryTask = Promise.resolve().then(async () => {
            await requestService.waitForIdle();
            if (proactiveRetryTasks.get(scopeId)?.token !== retryToken) return;
            proactiveRetryTasks.delete(scopeId);
            const scopeSession = captureScopeSession(scopeId);
            if (!scopeSessionIsReady(scopeSession)) return;
            await runProactiveStoryTask(scopeId, () => enqueuePersistedDueProactive(scopeId, scopeSession, { retryWhenBusy: false }));
        }).catch((error) => {
            if (proactiveRetryTasks.get(scopeId)?.token === retryToken) proactiveRetryTasks.delete(scopeId);
            options.logger?.warn?.({ action: 'proactive.retry.failed', message: 'QQ 主动回复等待请求队列空闲后补跑失败', error, context: { scopeId } });
        });
        proactiveRetryTasks.set(scopeId, { token: retryToken, task: retryTask });
    };

    const proactiveRandom = typeof options.random === 'function' ? options.random : Math.random;
    const pickProactiveTargetTurns = (minTurns, maxTurns) => (
        minTurns >= maxTurns ? minTurns : minTurns + Math.floor(Math.min(0.999999, Math.max(0, Number(proactiveRandom()) || 0)) * (maxTurns - minTurns + 1))
    );
    const resolveActiveProactiveTarget = (settings, progress) => {
        const turns = resolveProactiveTurnsFields(settings);
        const minTurns = turns.minTurns ?? turns.everyTurns;
        const maxTurns = turns.maxTurns ?? turns.everyTurns;
        if (minTurns >= maxTurns) return { minTurns, maxTurns, activeTarget: minTurns, hasRange: false };
        const savedTarget = Number(progress?.targetTurns);
        const activeTarget = Number.isInteger(savedTarget) && savedTarget >= minTurns && savedTarget <= maxTurns
            ? savedTarget
            : pickProactiveTargetTurns(minTurns, maxTurns);
        return { minTurns, maxTurns, activeTarget, hasRange: true };
    };

    async function enqueuePersistedDueProactive(scopeId, scopeSession, { retryWhenBusy = true } = {}) {
        if (!scopeSessionIsReady(scopeSession)) return;
        const [progress, settings] = await Promise.all([
            repository.getProactiveProgress(scopeId),
            proactiveService.getState(scopeId, { scopeSession }),
        ]);
        if (!scopeSessionIsReady(scopeSession)) return;
        const { minTurns, maxTurns, activeTarget, hasRange } = resolveActiveProactiveTarget(settings, progress);
        const counter = Number.isInteger(Number(progress?.counter)) ? Math.max(0, Number(progress.counter)) : 0;
        if (settings?.enabled !== true || !Number.isInteger(activeTarget) || activeTarget <= 0 || counter < activeTarget) return;

        const enqueueResult = await proactiveService.enqueueProactiveCycle({ scopeId, scopeSession });
        if (!scopeSessionIsReady(scopeSession)) return;
        options.logger?.debug?.({
            action: 'proactive.enqueue.result',
            message: enqueueResult?.queued === true ? 'QQ 主动回复已进入请求队列' : 'QQ 主动回复暂未进入请求队列',
            context: { scopeId, counter, everyTurns: activeTarget, minTurns, maxTurns, queued: enqueueResult?.queued === true, skipped: asText(enqueueResult?.skipped, 80) },
        });
        if (enqueueResult?.queued !== true) {
            if (retryWhenBusy && ['manual-pending', 'proactive-pending'].includes(asText(enqueueResult?.skipped, 80))) {
                schedulePendingProactiveRetry(scopeId);
            }
            return;
        }
        const remainingCounter = Math.max(0, counter - activeTarget);
        const nextTarget = hasRange ? pickProactiveTargetTurns(minTurns, maxTurns) : null;
        await repository.updateProactiveProgress(scopeId, { counter: remainingCounter, targetTurns: nextTarget }, { scopeSession });
        if (remainingCounter >= (nextTarget || minTurns)) schedulePendingProactiveRetry(scopeId);
    }

    const scheduleProactiveStoryReply = (facts) => {
        const scopeId = asText(facts?.scope?.scopeId, 512);
        const scopeSession = facts?.scopeSession;
        if (!scopeId || scopeSession?.isReady?.() !== true) return Promise.resolve();
        const storyMessages = asArray(facts?.storyMessages);
        const messageId = asText(facts?.messageId, 180);
        if (!isEligibleStoryReply(storyMessages.find((m) => asText(m?.messageId, 180) === messageId))) return Promise.resolve();
        const eligibleFloors = storyMessages.reduce((count, message) => count + Number(isEligibleStoryReply(message)), 0);
        const storyMessageKey = [messageId, storyMessages.length, eligibleFloors].join(':');
        return runProactiveStoryTask(scopeId, async () => {
            if (!scopeSessionIsReady(scopeSession)) return;
            const progress = await repository.getProactiveProgress(scopeId);
            if (!scopeSessionIsReady(scopeSession) || asText(progress?.lastStoryMessageKey, 512) === storyMessageKey) return;
            const uxNow = getGlobalUxSettings();
            const storyFloorNow = (uxNow.pacingEnabled === true || uxNow.liveStatusWorldbookEnabled === true)
                ? (getCurrentStoryFloor() || eligibleFloors)
                : 0;
            if (uxNow.pacingEnabled === true) {
                for (const item of listDeferredConversations(scopeId).filter((i) => storyFloorNow >= Number(i.presence?.deferred?.unlockAtFloor || 0))) {
                    patchConversationPresence(scopeId, item.conversationId, { status: 'online', statusText: '刚刚上线', deferred: null });
                    if (uxNow.liveStatusWorldbookEnabled === true) patchConversationActivity(scopeId, item.conversationId, { deferredFloor: null });
                    try { await requestService.retry({ scopeId, conversationId: item.conversationId }); } catch { /* ignore if nothing pending */ }
                }
            }
            if (uxNow.liveStatusWorldbookEnabled === true) {
                await syncLiveStatusForScope(scopeId, { scopeSession, currentFloor: storyFloorNow, storyTime: getStoryTime() });
            }
            if (!scopeSessionIsReady(scopeSession)) return;
            const settings = await proactiveService.getState(scopeId, { scopeSession });
            if (!scopeSessionIsReady(scopeSession)) return;
            if (settings?.enabled !== true) {
                await repository.updateProactiveProgress(scopeId, { lastStoryMessageKey: storyMessageKey }, { scopeSession });
                return;
            }
            const { minTurns, maxTurns, activeTarget, hasRange } = resolveActiveProactiveTarget(settings, progress);
            if (!Number.isInteger(activeTarget) || activeTarget <= 0) return;
            const nextCounter = (Number.isInteger(Number(progress?.counter)) ? Math.max(0, Number(progress.counter)) : 0) + 1;
            await repository.updateProactiveProgress(scopeId, {
                counter: nextCounter, lastStoryMessageKey: storyMessageKey, targetTurns: hasRange ? activeTarget : null,
            }, { scopeSession });
            options.logger?.debug?.({
                action: 'proactive.counter.advanced', message: 'QQ 主动回复轮次已推进',
                context: { scopeId, messageId, counter: nextCounter, everyTurns: activeTarget, minTurns, maxTurns, due: nextCounter >= activeTarget },
            });
            if (scopeSessionIsReady(scopeSession) && nextCounter >= activeTarget) await enqueuePersistedDueProactive(scopeId, scopeSession);
        });
    };

    const clearScopeRuntimeState = (scopeId) => {
        proactiveStoryTasks.delete(scopeId);
        proactiveRetryTasks.delete(scopeId);
        openedConversationByScope.delete(scopeId);
        renderLeases.revokeMediaLeasesForScope(scopeId);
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
            if (previousScopeId && previousScopeId !== scope.scopeId) {
                requestService.cancelScope?.({ scopeId: previousScopeId, reason: 'scope-changed' });
                proactiveService.cancelScope?.({ scopeId: previousScopeId });
                clearScopeRuntimeState(previousScopeId);
            }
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
            const scopeId = asText(previous?.scopeId, 512);
            if (scopeId) {
                requestService.cancelScope?.({ scopeId, reason: 'host-unavailable' });
                proactiveService.cancelScope?.({ scopeId });
                clearScopeRuntimeState(scopeId);
            }
        },
        onDestroy({ previous } = {}) {
            failureLog.setScope('');
            const scopeId = asText(previous?.scopeId, 512);
            if (scopeId) {
                requestService.cancelScope?.({ scopeId, reason: 'destroyed' });
                proactiveService.cancelScope?.({ scopeId });
            }
            proactiveStoryTasks.clear();
            proactiveRetryTasks.clear();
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

    const getReadContext = () => {
        const status = lifecycle.getStatus();
        return { phase: status.phase, context: currentContext(host, status.phase === 'destroyed' ? null : lifecycle.getActiveScope()) };
    };

    let snapshotReadPromise = null;
    const readSnapshot = async () => {
        const status = lifecycle.getStatus();
        const scope = status.phase === 'destroyed' ? null : lifecycle.getActiveScope();
        if (!scope?.scopeId) {
            return { phase: status.phase, context: currentContext(host, null), globalSettings: defaultGlobalSettings() };
        }
        const scopeSession = captureScopeSession(scope.scopeId);
        return {
            phase: status.phase,
            context: currentContext(host, scope),
            globalSettings: await buildGlobalSettingsSnapshot(scope.scopeId, scopeSession),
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

    const application = {
        async initialize() {
            try { await defaultImageLibrary.ensureInstalled(); }
            catch (error) { options.logger?.warn?.('[QQ v2] 默认图片资料初始化失败，将在下次启动重试', error); }
            return lifecycle.initialize();
        },
        handleChatChanged: (...args) => lifecycle.handleChatChanged(...args),
        handleChatDeleted: (chatFile) => runHostMutation(() => deleteHostScope('character', chatFile)),
        handleGroupChatDeleted: (chatId) => runHostMutation(() => deleteHostScope('group', chatId)),
        handleCharacterMessageRendered: (...args) => lifecycle.handleCharacterMessageRendered(...args),
        handleMessageReceived: (...args) => lifecycle.handleMessageReceived(...args),
        subscribe(listener) {
            if (typeof listener !== 'function') return () => {};
            subscribers.add(listener);
            return () => subscribers.delete(listener);
        },
        subscribeProactiveMessages(listener) {
            if (typeof listener !== 'function') return () => {};
            proactiveMessageSubscribers.add(listener);
            return () => proactiveMessageSubscribers.delete(listener);
        },
        subscribeProactiveActivity: (listener) => requestService.subscribeProactiveActivity?.(listener) || (() => {}),
        getStatus: () => lifecycle.getStatus(),
        getReadContext,
        getSnapshot,
        listStickers,
        async listSharedResources(input) {
            const include = input?.include;
            const requested = key => !Array.isArray(include) || include.includes(key);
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
        importContactPack: ({ scopeId, source } = {}) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await contactPacks.importPack({ scopeId: id, source, operationOptions: { scopeSession } });
            await notifySubscribers(id);
            return result;
        }),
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
        async deletePromptPreset({ promptPresetId } = {}) {
            const id = asText(promptPresetId, 256);
            if (!await resources.deletePromptPreset(id)) return false;
            await clearDeletedPresetReferences(id, Object.keys(BUILT_IN_PROMPT_PRESET_BY_SETTING));
            return true;
        },
        saveApiPreset: ({ preset } = {}) => resources.saveApiPreset(asObject(preset)),
        async deleteApiPreset({ apiPresetId } = {}) {
            const id = asText(apiPresetId, 256);
            if (!await resources.deleteApiPreset(id)) return false;
            await clearDeletedPresetReferences(id, ['activeApiPresetId']);
            return true;
        },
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
                if (openedConversationByScope.get(target.scopeId)?.conversationId === target.conversationId) openedConversationByScope.delete(target.scopeId);
            }
            await renderLeases.revokeMissingMediaLeases(scopeId).catch(() => {});
            await deleteStoredImages(result.releasedGeneratedImagePaths);
            await notifySubscribers(scopeId);
            return result;
        },
        listAssistantCharacters: async () => repository.listAssistantCharacters(),
        saveAssistantCharacter: ({ scopeId, characterId, patch }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            for (const target of await repository.listAssistantConversationTargets(characterId)) {
                await requestService.cancelConversation(target);
            }
            const result = await repository.saveAssistantCharacter(id, characterId, patch, { scopeSession });
            await notifySubscribers(id, { reason: 'assistant-character-changed' });
            return result;
        }),
        openAssistant: ({ scopeId, ...input }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.openAssistant(id, input, { scopeSession });
            await notifySubscribers(id);
            return result;
        }),
        async listConversations({ scopeId, ...filters }) {
            return queryExistingScope(scopeId, [], async (id) => (
                (await repository.listConversationSummaries(id, filters)).map((summary) => conversationForRead(id, summary))
            ));
        },
        async getConversation({ scopeId, conversationId }) {
            return queryExistingScope(scopeId, null, async (id) => conversationForRead(id, await repository.getConversationSummary(id, conversationId)));
        },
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
                    bindings: voiceBindingsForRead(data.selfProfile, data.people, library || [], currentContext(host, null).user.name),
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
        async releaseMediaRender({ scopeId, leaseId }) {
            return renderLeases.releaseMediaLease(leaseId, { scopeId });
        },
        async getRequestState({ scopeId, conversationId }) {
            const idle = { phase: 'idle', pendingUserMessageCount: 0, error: '' };
            return queryExistingScope(scopeId, idle, async (id) => (
                await repository.getConversation(id, conversationId) ? requestService.getConversationState(id, conversationId) : idle
            ));
        },
        async getUnreadState({ scopeId, includePlatforms }) {
            const rows = await queryExistingScope(scopeId, [], id => repository.listConversationUnread(id));
            const byConversationId = Object.fromEntries(rows.map(c => [c.conversationId, c.unreadCount]));
            const result = { total: rows.reduce((sum, c) => sum + c.unreadCount, 0), byConversationId };
            if (includePlatforms) result.platformById = Object.fromEntries(rows.map(c => [c.conversationId, c.platform]));
            return result;
        },
        openConversation: ({ scopeId, conversationId, isVisible }) => withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
            assertReadyScopeSession(scopeSession);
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
            await notifySubscribers(id, { reason: 'conversation-opened', conversationId: result.conversationId });
            return result;
        }, { load: false }),
        closeConversation: ({ scopeId, conversationId }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            assertReadyScopeSession(scopeSession);
            const cid = asText(conversationId, 256);
            const opened = openedConversationByScope.get(id)?.conversationId || '';
            const closed = !cid || opened === cid;
            if (closed) openedConversationByScope.delete(id);
            return { conversationId: cid || opened, closed };
        }),
        saveMedia: ({ scopeId, media = {} }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const source = asObject(media);
            if (asText(source.conversationId, 256)) assertConversationWritable(id, source.conversationId);
            assertReadyScopeSession(scopeSession);
            return repository.saveScopeAsset(id, source, { scopeSession });
        }),
        updateCurrentProfile: ({ scopeId, profile = {} }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.updateCurrentProfile(id, asObject(profile), { scopeSession });
            await renderLeases.revokeMissingMediaLeases(id);
            await notifySubscribers(id, { reason: 'current-profile-changed' });
            return result;
        }),
        saveImageLibraryAsset: ({ scopeId, library, blob, mimeType = '' }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const asset = await repository.saveImageLibraryAsset(id, { library, blob, mimeType }, { scopeSession });
            await notifySubscribers(id, { reason: 'image-library-asset-saved' });
            return asset;
        }),
        saveImageLibraryAssets: ({ scopeId, assets = [] }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const saved = await repository.saveImageLibraryAssets(id, asArray(assets).map(asObject), { scopeSession });
            await notifySubscribers(id);
            return saved;
        }),
        updateAvatarFrameTransform: ({ scopeId, assetId, transform }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const asset = await repository.updateAvatarFrameTransform(id, assetId, transform, { scopeSession });
            await notifySubscribers(id, { reason: 'image-library-asset-saved' });
            return asset;
        }),
        deleteImageLibraryAssets: ({ scopeId, assetIds }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.deleteImageLibraryAssets(id, assetIds, { scopeSession });
            await renderLeases.revokeMissingMediaLeases(id);
            await notifySubscribers(id, { reason: 'image-library-assets-deleted' });
            return result;
        }),
        updatePrivateProfile: ({ scopeId, conversationId, profile = {} }) => withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
            const result = await repository.updatePrivateProfile(id, cid, asObject(profile), { scopeSession });
            const conversation = await application.getConversation({ scopeId: id, conversationId: result.conversation.conversationId });
            await renderLeases.revokeMissingMediaLeases(id);
            await notifySubscribers(id, { reason: 'private-profile-changed', conversationId });
            return { person: conversation?.person || result.person, conversation: conversation || result.conversation };
        }, { privateOnly: true }),
        removePrivateFriend: ({ scopeId, conversationId, userName = getUserName(), storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
                const result = await repository.removePrivateFriend(id, cid, { userName: asText(userName, 120), storyTime: asText(storyTime, 128) }, { scopeSession });
                await requestService.cancelConversation?.({ scopeId: id, conversationId });
                await syncLiveStatusForScope(id, { scopeSession });
                await notifySubscribers(id);
                return result;
            }, { privateOnly: true })
        ),
        handleIncomingTransfer: ({ scopeId, conversationId, messageId, action, storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
                const normalizedTime = asText(storyTime, 128);
                const result = await repository.handleIncomingTransfer(id, cid, asText(messageId, 256), asText(action, 32), normalizedTime, { scopeSession });
                await syncConversations({ scopeId: id, scopeSession, conversationIds: [cid], storyTime: normalizedTime }).catch(() => {});
                if (getGlobalUxSettings().liveStatusWorldbookEnabled === true) {
                    patchConversationActivity(id, cid, { readUnrepliedFloor: null });
                    await syncLiveStatusForScope(id, { scopeSession });
                }
                await notifySubscribers(id, { reason: 'transfer-handled', conversationId });
                return result;
            })
        ),
        updateGroupProfile: ({ scopeId, conversationId, profile = {} }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
                const result = await repository.updateGroupProfile(id, cid, asObject(profile), { scopeSession });
                const conversation = await application.getConversation({ scopeId: id, conversationId: result.conversation.conversationId });
                await renderLeases.revokeMissingMediaLeases(id);
                await notifySubscribers(id, { reason: 'group-profile-changed', conversationId });
                return { group: conversation?.group || result.group, conversation: conversation || result.conversation };
            }, { load: false })
        ),
        manageGroup: ({ scopeId, groupId, action, targetPersonId = '', duration = '', value = '', userName = getUserName(), storyTime = getStoryTime() }) => (
            withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
                const group = await repository.manageGroup(id, {
                    groupId: asText(groupId, 256), action: asText(action, 64), targetPersonId: asText(targetPersonId, 256),
                    duration: asText(duration, 64), value: asText(value, 256), storyTime: asText(storyTime, 128),
                }, { scopeSession });
                if (group?.conversationId) {
                    await syncConversations({ scopeId: id, scopeSession, conversationIds: [group.conversationId], userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
                }
                await notifySubscribers(id);
                return group;
            })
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
        configureProactive: ({ scopeId, settings = {} }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            await updateSharedRuntimeSettings(id, { proactive: pickProactivePatchFields(settings) }, { scopeSession });
            const result = await proactiveService.getState(id, { scopeSession });
            await notifySubscribers(id);
            return result;
        }),
        async triggerProactive({ scopeId, conversationId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const queue = requestService.getQueueState?.();
            if (queue?.active || queue?.queued?.length) return Object.freeze({ queued: false, skipped: 'request-pending' });
            const id = await ensureScope(scopeId, null, { scopeSession });
            const conversation = await repository.getConversation(id, conversationId);
            if (!scopeSessionIsCurrent(scopeSession)) return Object.freeze({ queued: false, skipped: 'scope-session-inactive' });
            if (!conversation) throw new Error(t('会话不存在'));
            if (conversation.assistantCharacterId) return Object.freeze({ queued: false, skipped: 'assistant-unsupported' });
            return proactiveService.enqueueProactiveCycle({ scopeId: id, scopeSession, kind: conversation.kind, manual: true });
        },
        async triggerProactiveCycle({ scopeId, kind = '' } = {}) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const queue = requestService.getQueueState?.();
            if (queue?.active || queue?.queued?.length) return Object.freeze({ queued: false, skipped: 'request-pending' });
            const id = await ensureScope(scopeId, null, { scopeSession });
            if (!scopeSessionIsCurrent(scopeSession)) return Object.freeze({ queued: false, skipped: 'scope-session-inactive' });
            return proactiveService.enqueueProactiveCycle({
                scopeId: id, scopeSession, ...(kind === 'private' || kind === 'group' ? { kind } : {}), manual: true,
            });
        },
        updateGlobalSettings: ({ scopeId, settings = {}, userName = getUserName(), storyTime = getStoryTime() }) => (
            withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
                const source = asObject(settings);
                const sharedPatch = runtimeSettingsPatch(source);
                if (hasOwn(source, 'proactive')) sharedPatch.proactive = pickProactivePatchFields(source.proactive);
                if (hasOwn(source, 'worldbook')) {
                    const worldbookPatch = pickKnownWorldbookSettings(source.worldbook);
                    const previousBookName = asText((await repository.getWorldbookSettings(id).catch(() => null))?.bookName, 256);
                    requireWorldbookMutationResult(await runActiveWorldbookMutation(id, (activeSession) => projectionService.setGlobalSettings({
                        scopeId: id, scopeSession: activeSession, settings: worldbookPatch,
                        userName: asText(userName, 256), storyTime: asText(storyTime, 128),
                    }), { scopeSession }));
                    const uxAfterWb = getGlobalUxSettings();
                    const syncLiveWb = uxAfterWb.liveStatusWorldbookEnabled === true;
                    const syncSocialWb = uxAfterWb.socialFeedEnabled === true && uxAfterWb.socialFeedSyncWorldbook === true;
                    if (syncLiveWb || syncSocialWb) {
                        const nextBookName = asText((await repository.getWorldbookSettings(id).catch(() => null))?.bookName, 256);
                        const bookChanged = Boolean(previousBookName && previousBookName !== nextBookName);
                        if (syncLiveWb) {
                            if (bookChanged) await syncAuxiliaryWorldbookEntry('syncLiveStatusEntry', id, { scopeSession, bookName: previousBookName, enabled: false, content: '' });
                            await syncLiveStatusForScope(id, { scopeSession, forceCleanup: true });
                        }
                        if (syncSocialWb) {
                            if (bookChanged) await syncAuxiliaryWorldbookEntry('syncSocialFeedEntry', id, { scopeSession, bookName: previousBookName, enabled: false, content: '' });
                            await syncSocialFeedForScope(id, { scopeSession, forceCleanup: true });
                        }
                    }
                }
                if (Object.keys(sharedPatch).length > 0) await updateSharedRuntimeSettings(id, sharedPatch, { scopeSession });
                const settingsResult = await buildGlobalSettingsSnapshot(id, scopeSession);
                assertReadyScopeSession(scopeSession);
                await notifySubscribers(id, hasOwn(source, 'voice') ? { reason: 'voice-settings-changed' } : {});
                return settingsResult;
            })
        ),
        setConversationInjection: ({ scopeId, conversationId, injection = {}, userName = getUserName(), storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
                requireWorldbookMutationResult(await runActiveWorldbookMutation(id, (activeSession) => projectionService.setConversationInjection({
                    scopeId: id, scopeSession: activeSession, conversationId: cid, injection: asObject(injection),
                    userName: asText(userName, 256), storyTime: asText(storyTime, 128),
                }), { scopeSession }));
                const injectionResult = (await repository.getConversation(id, conversationId))?.injection || null;
                await notifySubscribers(id);
                return injectionResult;
            })
        ),
        setMessageSelectedForInjection: ({ scopeId, conversationId, messageId, selected, userName = getUserName(), storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
                const mid = asText(messageId, 256);
                requireWorldbookMutationResult(await runActiveWorldbookMutation(id, (activeSession) => projectionService.setMessageSelected({
                    scopeId: id, scopeSession: activeSession, conversationId: cid, messageId: mid, selected: selected === true,
                    userName: asText(userName, 256), storyTime: asText(storyTime, 128),
                }), { scopeSession }));
                const [conversation, message] = await Promise.all([
                    repository.getConversation(id, conversationId), findConversationMessage(id, conversationId, mid),
                ]);
                await notifySubscribers(id);
                return { message: message || null, injection: conversation?.injection || null };
            })
        ),
        setMessagesSelectedForInjection: ({ scopeId, conversationId, messageIds = [], selected, userName = getUserName(), storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid }) => {
                const ids = [...new Set(asArray(messageIds).map((item) => asText(item, 256)).filter(Boolean))];
                requireWorldbookMutationResult(await runActiveWorldbookMutation(id, (activeSession) => projectionService.setMessagesSelected({
                    scopeId: id, scopeSession: activeSession, conversationId: cid, messageIds: ids, selected: selected === true,
                    userName: asText(userName, 256), storyTime: asText(storyTime, 128),
                }), { scopeSession }));
                const [conversation, messages] = await Promise.all([
                    repository.getConversation(id, conversationId), findConversationMessages(id, conversationId, ids),
                ]);
                await notifySubscribers(id);
                return { messages, injection: conversation?.injection || null };
            })
        ),
        retryPendingWorldbook: ({ scopeId, userName = getUserName(), storyTime = getStoryTime() }) => (
            withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
                const pendingIds = (await repository.listConversations(id))
                    .filter((c) => ['private', 'group'].includes(c.kind) && c.injection?.projection?.pending)
                    .map((c) => c.conversationId);
                await retryPendingConversations({ scopeId: id, scopeSession, userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
                const after = new Map((await repository.listConversations(id)).map((c) => [c.conversationId, c]));
                await notifySubscribers(id);
                return {
                    syncedConversationIds: pendingIds.filter((cid) => !after.get(cid)?.injection?.projection?.pending),
                    pendingConversationIds: pendingIds.filter((cid) => after.get(cid)?.injection?.projection?.pending),
                };
            })
        ),
        destroy: () => lifecycle.destroy(),
        createPrivateConversation: ({ scopeId, ...input }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.createPrivateConversation(id, input, { scopeSession });
            await notifySubscribers(id);
            return result;
        }),
        updateConversationPlatform: ({ scopeId, conversationId, platform }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const cid = asText(conversationId, 256);
            const result = await repository.updateConversationPlatform(id, cid, platform, { scopeSession });
            if (result?.changed) await syncConversations({ scopeId: id, scopeSession, conversationIds: [cid], storyTime: getStoryTime() });
            await notifySubscribers(id, { reason: 'conversation-platform-changed', conversationId: cid });
            return result;
        }),
        activatePrivateContact: ({ scopeId, conversationId, ...input }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.activatePrivateContact(id, asText(conversationId, 256), input, { scopeSession });
            await notifySubscribers(id);
            return result;
        }),
        createGroupConversation: ({ scopeId, ...input }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.createGroupConversation(id, input, { scopeSession });
            await notifySubscribers(id);
            return result;
        }),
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
        runCallTurn: ({ scopeId, conversationId = '', mode = 'voice', phase = 'ring', statusHint = '', transcript = [], userLine = '', cameraOn = true } = {}) => (
            withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
                const scope = await repository.getScope(id, { contextOnly: true });
                const conversation = await repository.getConversation(id, asText(conversationId, 256));
                if (!conversation || conversation.kind !== 'private' || conversation.assistantCharacterId) {
                    throw new Error(t('当前会话不支持发起通话'));
                }
                const settings = await resolveRuntimeSettings(id, scope, { scopeSession });
                const apiPreset = await resolveApiPreset(settings.activeApiPresetId);
                if (!apiPreset) throw new Error(t('请先在设置中配置聊天 API'));
                const history = await repository.listMessages(id, conversation.conversationId);
                const promptContext = await resolvePromptContext({ scopeId: id, scopeSession, scope, conversation, history, runtimeSettings: settings });
                assertReadyScopeSession(scopeSession);
                const person = await repository.getPerson(id, conversation.personId);
                const recentChatHistory = asArray(promptContext.history).slice(-16)
                    .map((item) => (typeof item === 'string' ? item : item?.content || '')).filter(Boolean).join('\n');
                const commonInput = {
                    contactName: asText(person?.formalName || conversation.title, 120) || '联系人',
                    userName: getUserName() || '用户',
                    platformName: promptContext.variables?.platformName || 'QQ',
                    mode: mode === 'video' ? 'video' : 'voice',
                    storyTime: promptContext.variables?.storyTime || getStoryTime(),
                    worldbookContent: promptContext.variables?.worldbookContent || '',
                    storyContext: promptContext.variables?.storyContext || '',
                    groupMemory: promptContext.variables?.groupMemory || '',
                    recentChatHistory,
                };
                const messages = phase === 'turn'
                    ? buildCallTurnMessages({ ...commonInput, transcript, userLine, cameraOn })
                    : buildCallRingMessages({ ...commonInput, statusHint });
                const response = await backend.generate({ preset: apiPreset, messages, signal: scopeSession.signal });
                assertReadyScopeSession(scopeSession);
                const rawText = asText(response?.content ?? response, 4000);
                const parsed = phase === 'turn' ? parseCallTurnResponse(rawText) : parseCallRingResponse(rawText);
                if (!parsed) throw new Error(phase === 'turn' ? t('对方通话响应为空，请重试') : t('通话接听响应为空，请重试'));
                return { ok: true, ...parsed };
            })
        ),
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
        async runSocialFeedPrompt({ scopeId, platform = 'wechat', candidateConversationIds = [], userPrompt = '', purpose = 'social-feed' } = {}) {
            if (getGlobalUxSettings().socialFeedEnabled !== true) throw new Error('请先开启社交动态功能');
            const normalizedPlatform = normalizeMessagingPlatform(platform);
            const platformLabel = resolveMessagingPlatformLabel(normalizedPlatform);
            const attempt = failureLog.begin({
                scopeId: asText(scopeId, 512),
                source: `${platformLabel} · 社交动态(${asText(purpose, 32) || 'social-feed'})`,
                kind: 'qq',
            });
            try {
                const promptText = asText(userPrompt, 12000);
                if (!promptText) throw codedError('社交动态提示词不能为空', 'messages_missing');
                const scopeSession = captureReadyScopeSession(scopeId);
                const id = await ensureScope(scopeId, null, { scopeSession });
                attempt.scopeId = id;
                const scope = await repository.getScope(id, { contextOnly: true });
                assertReadyScopeSession(scopeSession);
                const settings = await resolveRuntimeSettings(id, scope, { scopeSession });
                assertReadyScopeSession(scopeSession);
                const activeApiPresetId = asText(settings.activeApiPresetId, 256);
                const apiPreset = activeApiPresetId ? await resolveApiPreset(activeApiPresetId) : null;
                if (!apiPreset) throw codedError('请先在「QQ、微信设置」中选择 AI API 预设', 'preset_missing');
                attempt.model = asText(apiPreset.model, 240);
                attempt.apiKey = asText(apiPreset.apiKey, 8192);

                const requestedIds = new Set(asArray(candidateConversationIds).map((cid) => asText(cid, 256)).filter(Boolean));
                const platformPrivateConvs = Object.values(asObject(scope?.conversations))
                    .filter((c) => c && c.kind === 'private' && !c.assistantCharacterId && c.status === 'active'
                        && normalizeMessagingPlatform(c.platform) === normalizedPlatform)
                    .sort((a, b) => (Number(b.lastSequence) || 0) - (Number(a.lastSequence) || 0));
                const selectedConvs = (requestedIds.size > 0 ? platformPrivateConvs.filter((c) => requestedIds.has(c.conversationId)) : platformPrivateConvs).slice(0, 6);

                const userName = getUserName() || '用户';
                const resolvePersonName = (pid) => asText(scope?.people?.[pid]?.formalName, 120);
                const candidateContexts = [];
                const histories = await readConversationHistories(repository, id, selectedConvs.map(c => c.conversationId), {
                    limit: 12, optional: true,
                });
                for (const conv of selectedConvs) {
                    const person = scope?.people?.[conv.personId] || null;
                    const formalName = asText(person?.formalName, 120);
                    if (!person || !formalName) continue;
                    const visibleMessages = asArray(histories[conv.conversationId])
                        .filter((m) => m && ['text', 'voice', 'image'].includes(m.type) && m.senderType !== 'system' && m.senderId !== '__system__' && m.isTimeSeparator !== true)
                        .slice(-3);
                    const summaries = visibleMessages.map((msg) => {
                        const who = (msg.senderId === SELF_ID || msg.senderType === 'self') ? userName : formalName;
                        const body = formatQQV2MessageSemantic(msg, {
                            selfName: userName, resolvePersonName, resolveCallSummary: (callId) => summarizeCallRecordById(id, callId),
                        });
                        const compact = String(body ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
                        return compact ? `${who}：${compact}` : '';
                    }).filter(Boolean);
                    candidateContexts.push({ person, formalName, recentMessages: visibleMessages, summaries });
                }
                assertReadyScopeSession(scopeSession);

                const storyMessages = safeRead(() => host.readStoryMessages(), []);
                const worldbookContent = await resolveWorldbookContent({
                    scopeId: id, scopeSession, hostMessages: storyMessages,
                    people: candidateContexts.map((item) => item.formalName),
                    conversations: candidateContexts.map((item) => ({
                        messages: formatWorldbookHistory(item.recentMessages, new Map([[item.person.personId, item.person]])),
                    })),
                });
                assertReadyScopeSession(scopeSession);

                const storyContext = buildQQV2StoryContext(storyMessages, settings.hostContextTurns, {
                    extractTag: settings.hostContextExtractTag, excludeTags: settings.hostContextExcludeTags,
                });
                const storyTime = getStoryTime();
                const candidateSection = candidateContexts.length > 0
                    ? candidateContexts.map((item) => {
                        const sig = asText(item.person.signature, 80);
                        const header = sig ? `- ${item.formalName}（签名：${sig}）` : `- ${item.formalName}`;
                        return item.summaries.length > 0 ? `${header}｜近期私聊：${item.summaries.join(' / ')}` : header;
                    }).join('\n')
                    : '无';

                const systemParts = [
                    `你是手机「${platformLabel}」的社交动态引擎。严格遵守当前故事的世界观设定、角色人设、关系状态与平台信息隔离；仅限从提供的本软件候选好友中取材，严禁编造名单外角色。`,
                    `【当前主角】${userName}`,
                    storyTime ? `【当前故事时间】${storyTime}` : '',
                    `【本软件（${platformLabel}）候选好友与近期私聊摘要】\n${candidateSection}`,
                    worldbookContent && worldbookContent !== '无' ? `【世界书与人物设定】\n${worldbookContent}` : '',
                    storyContext && storyContext !== '无' ? `【近期正文上下文】\n${storyContext}` : '',
                ].filter(Boolean);

                attempt.stage = 'request';
                const response = await backend.generate({
                    preset: apiPreset,
                    messages: Object.freeze([
                        Object.freeze({ role: 'system', content: systemParts.join('\n\n') }),
                        Object.freeze({ role: 'user', content: promptText }),
                    ]),
                    signal: scopeSession.signal,
                });
                if (!scopeSessionIsCurrent(scopeSession)) throw scopeInactiveError();

                const rawText = asText(response?.content ?? response, 8000);
                attempt.response = rawText;
                attempt.finishReason = asText(response?.finishReason, 128);
                if (!rawText) {
                    const emptyError = codedError('AI 未返回社交动态内容', 'empty_response');
                    emptyError.failureKind = 'empty';
                    throw emptyError;
                }
                attempt.stage = 'completed';
                return { ok: true, text: rawText, content: rawText, platform: normalizedPlatform, storyTime };
            } catch (error) {
                failureLog.record(attempt, error);
                throw error;
            }
        },
        async generateSocialPostImage({ scopeId, postId, authorName = '', isSelf = false, description = '' } = {}) {
            if (!composeCharacterImagePrompt) throw imageGenerationError('QQ 人物提示词服务不可用', 'image_prompt_composer_unavailable');
            if (typeof imageGenerationService?.generateAndStore !== 'function') throw imageGenerationError('生图服务不可用', 'image_generation_unavailable');
            return withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
                const pid = asText(postId, 128);
                const desc = asText(description, 1000);
                if (!pid) throw imageGenerationError('动态 ID 不能为空', 'social_post_required');
                if (!desc) throw imageGenerationError('配图描述不能为空', 'image_description_empty');
                const resolvedAuthor = isSelf === true
                    ? (await getPersonaName({ scopeId: id, postId: pid })) || asText(authorName, 120)
                    : asText(authorName, 120);
                assertReadyScopeSession(scopeSession);
                return runGeneratedImagePipeline({
                    scopeSession, explicitNames: resolvedAuthor ? [resolvedAuthor] : [], description: desc, filenamePrefix: `social-${pid}`,
                    async commit(_generated, generatedPath) {
                        if (!scopeSessionIsCurrent(scopeSession)) throw scopeInactiveError();
                        const existingPost = getSocialPost(id, pid);
                        const previousImagePath = asText(existingPost?.generatedImagePath, 2048);
                        const updatedPost = existingPost ? updateSocialPostImage(id, pid, generatedPath) : null;
                        if (previousImagePath && previousImagePath !== generatedPath) await deleteStoredImage(previousImagePath);
                        return { postId: pid, path: generatedPath, generatedImagePath: generatedPath, previousImagePath, post: updatedPost };
                    },
                });
            });
        },
        translateImagePrompt: (input = {}) => resolveImagePromptTranslation(input),
        async generateMessageImage({ scopeId, conversationId, messageId }) {
            if (!composeCharacterImagePrompt) throw imageGenerationError('QQ 人物提示词服务不可用', 'image_prompt_composer_unavailable');
            if (typeof imageGenerationService?.generateAndStore !== 'function') throw imageGenerationError('生图服务不可用', 'image_generation_unavailable');
            return withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid, conversation }) => {
                const mid = asText(messageId, 256);
                if (!conversation) throw imageGenerationError('QQ 会话不存在', 'conversation_not_found');
                const message = await findConversationMessage(id, cid, mid);
                if (!message) throw imageGenerationError('QQ 消息不存在', 'message_not_found');
                if (message.type !== 'image') throw imageGenerationError('只有图片消息可以生成图片', 'message_type_invalid');
                const senderName = message.senderId === SELF_ID
                    ? await getPersonaName({ scopeId: id, conversationId: cid, messageId: mid })
                    : asText((await repository.getPerson(id, message.senderId))?.formalName, 256);
                if (!senderName) throw imageGenerationError('无法确定图片消息发送者', 'image_sender_not_found');
                assertReadyScopeSession(scopeSession);
                return runGeneratedImagePipeline({
                    scopeSession, explicitNames: [senderName], description: String(message.content ?? ''), filenamePrefix: `qq-${mid}`,
                    async commit(generated, generatedPath) {
                        assertReadyScopeSession(scopeSession);
                        const generatedAtValue = Number(generated.generatedAt);
                        const result = await repository.replaceGeneratedMessageImage(id, cid, mid, {
                            path: generatedPath,
                            generatedAt: Number.isFinite(generatedAtValue) && generatedAtValue > 0 ? Math.trunc(generatedAtValue) : Math.trunc(Number(now()) || Date.now()),
                        }, { scopeSession });
                        await notifySubscribers(id, { reason: 'message-image-generated', conversationId: cid });
                        await deleteStoredImages(result.releasedGeneratedImagePaths);
                        return result;
                    },
                });
            });
        },
        async synthesizeVoice({ scopeId, conversationId, messageId }) {
            const attempt = failureLog.begin({ scopeId, source: t('TTS · 语音消息'), kind: 'tts' });
            try {
                return await withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid, conversation }) => {
                    const mid = asText(messageId, 256);
                    if (!conversation) throw voiceSynthesisError('QQ 会话不存在', 'conversation_not_found');
                    const message = await findConversationMessage(id, cid, mid);
                    if (!message) throw voiceSynthesisError('QQ 消息不存在', 'message_not_found');
                    if (message.type !== 'voice') throw voiceSynthesisError('只有语音消息可以生成语音', 'message_type_invalid');
                    if (message.voice?.assetId) return { message, durationMs: message.voice.durationMs, voiceId: message.voice.voiceId };
                    const profile = message.senderId !== SELF_ID
                        ? await repository.getPerson(id, message.senderId)
                        : typeof repository.getCurrentProfile === 'function'
                            ? await repository.getCurrentProfile(id)
                            : (await repository.getScope(id))?.selfProfile;
                    const { synthesized, durationMs, voiceId, model, tags } = await voiceRuntime.synthesizeMessage({
                        message, profile, scopeSession, attempt,
                    });
                    assertReadyScopeSession(scopeSession);
                    attempt.stage = 'save';
                    const result = await repository.saveMessageVoice(id, cid, mid, {
                        blob: synthesized.blob, mimeType: synthesized.mimeType, size: synthesized.byteLength,
                        durationMs, voiceId, model, generatedAt: Math.trunc(Number(now()) || Date.now()),
                    }, { scopeSession });
                    await notifySubscribers(id, { reason: 'message-voice-synthesized', conversationId: cid });
                    attempt.stage = 'completed';
                    return { ...result, durationMs, voiceId, tags };
                });
            } catch (error) {
                failureLog.record(attempt, error);
                throw error;
            }
        },
        async acquireVoiceRender({ scopeId, assetId }) {
            const normalizedScopeId = asText(scopeId, 512);
            const normalizedAssetId = asText(assetId, 256);
            if (!normalizedScopeId || !normalizedAssetId) return null;
            const record = await queryExistingScope(normalizedScopeId, null, (id) => repository.getVoiceAsset(id, normalizedAssetId));
            if (!record?.blob) return null;
            const { leaseId, url } = renderLeases.acquireVoiceLease({ scopeId: normalizedScopeId, assetId: normalizedAssetId, blob: record.blob });
            return {
                assetId: normalizedAssetId,
                conversationId: asText(record.asset?.conversationId, 256),
                kind: 'voice',
                mimeType: asText(record.asset?.mimeType, 64),
                size: Math.max(0, Number(record.asset?.size) || 0),
                durationMs: Math.max(0, Number(record.asset?.durationMs) || 0),
                leaseId,
                url,
            };
        },
        releaseVoiceRender: async ({ scopeId, leaseId }) => renderLeases.releaseMediaLease(leaseId, { scopeId, kind: 'voice' }),
        ...voiceRuntime.commands,
        updatePersonVoice: ({ scopeId, personId, voiceId }) => withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const result = await repository.updatePersonVoice(id, personId, voiceId, { scopeSession });
            await notifySubscribers(id);
            return result;
        }),
        async listVoiceBindings({ scopeId } = {}) {
            const data = await queryExistingScope(scopeId, null, id => repository.getVoiceProfiles(id));
            const library = await safeReadAsync(() => resources.listVoiceEntries(), []);
            return {
                bindings: voiceBindingsForRead(data?.selfProfile, data?.people || [], library, currentContext(host, null).user.name),
            };
        },
        async retryManual({ scopeId, conversationId }) {
            assertConversationWritable(scopeId, conversationId);
            const result = await requestService.retry({ scopeId, conversationId });
            await notifySubscribers(scopeId, { reason: 'manual-request-retried', conversationId });
            return result;
        },
        cancelManualRequest: ({ scopeId, conversationId }) => withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession }) => {
            assertReadyScopeSession(scopeSession);
            const result = await requestService.cancelManual({ scopeId: id, conversationId });
            await notifySubscribers(id);
            return result;
        }),
        editMessage: ({ scopeId, conversationId, messageId, content, userName = getUserName(), storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession }) => {
                assertReadyScopeSession(scopeSession);
                await requestService.cancelConversation({ scopeId: id, conversationId });
                assertReadyScopeSession(scopeSession);
                const result = await repository.editMessage(id, conversationId, messageId, content, { scopeSession });
                await requestService.reconcileConversation?.({ scopeId: id, conversationId });
                await syncConversations({ scopeId: id, scopeSession, conversationIds: [conversationId], userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
                assertReadyScopeSession(scopeSession);
                await notifySubscribers(id, { reason: 'message-edited', conversationId });
                return result;
            })
        ),
        deleteMessages: ({ scopeId, conversationId, messageIds, recallMessageId, userName = getUserName(), storyTime = getStoryTime() }) => (
            withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession }) => {
                assertReadyScopeSession(scopeSession);
                await requestService.cancelConversation({ scopeId: id, conversationId });
                assertReadyScopeSession(scopeSession);
                const result = await repository.deleteMessages(id, conversationId, messageIds, { scopeSession, recallMessageId });
                await renderLeases.revokeMissingMediaLeases(id);
                await deleteStoredImages(result.releasedGeneratedImagePaths);
                await requestService.reconcileConversation?.({ scopeId: id, conversationId });
                await syncConversations({ scopeId: id, scopeSession, conversationIds: [conversationId], userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
                await syncLiveStatusForScope(id, { scopeSession });
                assertReadyScopeSession(scopeSession);
                await notifySubscribers(id, { reason: 'messages-deleted', conversationId });
                return result;
            })
        ),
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
                    if (openedConversationByScope.get(id) === conversationId) openedConversationByScope.delete(id);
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
