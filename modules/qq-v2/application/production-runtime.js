import { t } from '../../i18n/index.js';
import { createQQV2Facade } from './facade.js';
import {
    MESSAGING_PLATFORMS,
    normalizeMessagingPlatform,
    QQ_PLATFORM_ID,
    resolveMessagingPlatformLabel,
    tryParseMessagingPlatform,
} from '../platforms.js';
import {
    attachUxStateStore,
    deleteUxScopeState,
    getConvPrefs,
    getConversationPresence,
    getCurrentStoryFloor,
    getGlobalUxSettings,
    getSocialPost,
    hydrateUxScope,
    listCallRecords,
    listConversationActivities,
    listDeferredConversations,
    listSocialPosts,
    patchConversationActivity,
    patchConversationPresence,
    summarizeCallRecordById,
    updateSocialPostImage,
} from '../storage/ux-state-store.js';
import {
    applyReplyPacingResult,
    buildRealisticPacingPromptRule,
    recordActiveOnlineTouch,
} from '../ui/pacing-engine.js';
import { playPlatformNotificationChime } from '../ui/sound-effects.js';
import { buildLiveStatusWorldbookContent } from '../worldbook/live-status-worldbook.js';
import {
    buildCallRingMessages,
    buildCallTurnMessages,
    parseCallRingResponse,
    parseCallTurnResponse,
} from '../prompt/call-prompt.js';
import {
    SOCIAL_FEED_SUPPORTED_PLATFORMS,
    buildChatPromptSocialFeedContext,
    buildSocialFeedWorldbookProjection,
} from '../prompt/social-feed-prompt.js';
import { getDB } from '../../phone-core/db-bridge.js';
import {
    createQQV2DatabaseCurrentApiPreset,
    isQQV2DatabaseCurrentApiPresetId,
} from '../database-current-api.js';
import {
    createQQV2GlobalRuntimeSettings,
    pickProactivePatchFields,
    resolveProactiveTurnsFields,
} from './global-runtime-settings.js';
import { createQQV2VoicePresetTransaction } from './voice-preset-transaction.js';
import { createQQV2Repository } from '../domain/repository.js';
import { QQ_V2_BUILT_IN_PROMPT_PRESET_IDS } from '../domain/prompt-preset-ids.js';
import { normalizeQQV2TagName, normalizeQQV2TagNames } from '../domain/story-context-tags.js';
import { createQQV2ActionService } from '../protocol/action-service.js';
import { parseQQV2Response, validateQQV2ActionBatch } from '../protocol/xml.js';
import { createQQV2ProactiveService } from '../proactive/service.js';
import {
    buildManualQQV2Request,
    buildQQV2GroupMemorySections,
    buildQQV2PrivateMemorySections,
    buildQQV2StoryContext,
} from '../prompt/materializer.js';
import { buildQQV2StickerCatalog } from '../prompt/sticker-catalog.js';
import { createQQMessageReferences, formatQQHistory } from '../prompt/history.js';
import { createQQV2RequestService } from '../request/service.js';
import { createSillyTavernQQV2Backend } from '../request/backend-proxy.js';
import {
    createQQV2BackendRouter,
    createQQV2DatabaseCurrentApiBackend,
} from '../request/database-current-api-backend.js';
import { createQQContactPackService } from '../resources/contact-pack.js';
import { createQQImageLibraryPackService } from '../resources/image-library-pack.js';
import { createQQDefaultImageLibraryInstaller } from '../resources/default-image-library.js';
import { createQQV2ResourceService } from '../resources/service.js';
import {
    createIndexedDbQQV2StateStore,
    createQQV2SharedResourceStorage,
} from '../storage/state-store.js';
import { qqFailureLog } from '../request/failure-log.js';
import { createQQV2Runtime } from '../runtime/runtime.js';
import { createQQV2SillyTavernWorldbookGateway } from '../worldbook/st-gateway.js';
import { createQQV2WorldbookProjectionService } from '../worldbook/projection-service.js';
import { formatQQV2MessageSemantic } from '../domain/message-semantics.js';
import { createHostChatDeletedFact, resolveDeletedQQV2Scope } from '../host/lifecycle.js';
import { observeFinalPromptForViewer } from '../../integration/final-prompt-viewer-bridge.js';
import { createWorldbookContextResolver } from '../../worldbook-reading/context-resolver.js';
import { normalizeImageGenerationSettings } from '../../settings/schema.js';
import { createImageGenerationOrchestrator } from '../../image-generation/orchestration.js';
import {
    buildImagePromptTranslationMessages,
    createImagePromptTranslationService,
} from '../../image-generation/prompt-translation-service.js';
import { sillyTavernWorldbookReadingCatalog } from '../../worldbook-reading/st-catalog-adapter.js';
import { sillyTavernWorldbookReadingRuntimes } from '../../worldbook-reading/st-runtime-adapter.js';
import { synthesizeQQVoice } from '../voice/fish-client.js';
import { loadQQVoiceModels } from '../voice/models.js';
import { resolveQQProfileVoice } from '../voice/contact-voice.js';
import {
    QQ_VOICE_SETTINGS_DEFAULTS,
    normalizeQQVoiceSettings,
} from '../voice/settings.js';
import {
    measureQQVoiceDurationMs,
    prepareQQVoiceText,
} from '../voice/service.js';
import {
    normalizeQQVoiceLibrary,
    parseQQVoiceImportSource,
} from '../voice/library.js';

const SELF_ID = '__self__';
const DEFAULT_WORLDBOOK_INJECTION_COUNT = 30;
const BUILT_IN_PROMPT_PRESET_BY_SETTING = Object.freeze({
    assistantReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.assistantReply,
    privateReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply,
    privateProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive,
    groupReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupReply,
    groupProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupProactive,
});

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

function cloneModelLoadDraft(draft) {
    const source = asObject(draft);
    return Object.freeze({
        endpoint: asText(source.endpoint, 2048),
        apiKey: asText(source.apiKey, 8192),
        model: asText(source.model, 240),
        temperature: source.temperature,
        maxOutput: source.maxOutput,
    });
}

function hasOwn(value, key) {
    return Object.prototype.hasOwnProperty.call(asObject(value), key);
}

function nonNegativeInteger(value, label) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0) {
        throw new TypeError(`${label} must be a non-negative integer`);
    }
    return number;
}

function safeRead(callback, fallback) {
    try {
        const value = callback();
        return value === undefined || value === null ? fallback : value;
    } catch {
        return fallback;
    }
}

async function safeReadAsync(callback, fallback) {
    try {
        const value = await callback();
        return value === undefined || value === null ? fallback : value;
    } catch {
        return fallback;
    }
}

function resolveObjectUrlApi(value) {
    const api = value ?? globalThis.URL;
    return api
        && typeof api.createObjectURL === 'function'
        && typeof api.revokeObjectURL === 'function'
        ? api
        : null;
}

function privateOnlyError() {
    const error = new Error('QQ currently supports private conversations only');
    error.code = 'private_only';
    return error;
}

function conversationDeletingError() {
    const error = new Error('QQ conversation is being deleted');
    error.code = 'conversation_deleting';
    return error;
}

function imageGenerationError(message, code = 'image_generation_failed') {
    const error = new Error(message);
    error.code = code;
    return error;
}

function voiceSynthesisError(message, code = 'voice_synthesis_failed') {
    const error = new Error(message);
    error.code = code;
    return error;
}

function normalizeEnabledPlatforms(value) {
    if (!Array.isArray(value)) return [QQ_PLATFORM_ID];
    const picked = new Set();
    for (const item of value) {
        const parsed = tryParseMessagingPlatform(item);
        if (parsed) picked.add(parsed);
    }
    return MESSAGING_PLATFORMS.map((p) => p.id).filter((id) => picked.has(id));
}

const WORLDBOOK_SETTING_KEYS = Object.freeze([
    'enabled',
    'bookName',
    'channelName',
    'timeWindow',
    'injectionCount',
    'light',
    'depth',
    'keywords',
]);

function pickKnownWorldbookSettings(value) {
    const source = asObject(value);
    const result = {};
    for (const key of WORLDBOOK_SETTING_KEYS) {
        if (Object.hasOwn(source, key)) result[key] = source[key];
    }
    return result;
}

function defaultGlobalSettings() {
    return {
        sendButtonEnabled: false,
        activeApiPresetId: '',
        assistantReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.assistantReply,
        privateReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply,
        privateProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive,
        groupReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupReply,
        groupProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupProactive,
        hostContextTurns: 3,
        conversationHistoryLimit: 100,
        hostContextExtractTag: 'content',
        hostContextExcludeTags: [],
        worldbook: {
            enabled: false,
            bookName: '',
            channelName: 'QQ',
            timeWindow: { mode: 'relative', value: 1, unit: 'month' },
            injectionCount: DEFAULT_WORLDBOOK_INJECTION_COUNT,
            light: 'blue',
            depth: 999,
            keywords: [],
        },
        proactive: { enabled: false, everyTurns: 5, privateWeight: 50 },
        voice: { ...QQ_VOICE_SETTINGS_DEFAULTS },
    };
}

function cloneGlobalSettings(settings) {
    const source = settings && typeof settings === 'object' ? settings : {};
    const defaults = defaultGlobalSettings();
    const sourceWorldbook = pickKnownWorldbookSettings(source.worldbook);
    return {
        ...defaults,
        sendButtonEnabled: source.sendButtonEnabled === true,
        activeApiPresetId: asText(source.activeApiPresetId, 256),
        assistantReplyPresetId: asText(source.assistantReplyPresetId, 256) || QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.assistantReply,
        privateReplyPresetId: asText(source.privateReplyPresetId, 256)
            || QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply,
        privateProactivePresetId: asText(source.privateProactivePresetId, 256)
            || QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive,
        groupReplyPresetId: asText(source.groupReplyPresetId, 256)
            || QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupReply,
        groupProactivePresetId: asText(source.groupProactivePresetId, 256)
            || QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupProactive,
        hostContextTurns: Number.isInteger(Number(source.hostContextTurns))
            ? Number(source.hostContextTurns)
            : defaults.hostContextTurns,
        conversationHistoryLimit: Number.isInteger(Number(source.conversationHistoryLimit))
            ? Number(source.conversationHistoryLimit)
            : defaults.conversationHistoryLimit,
        hostContextExtractTag: Object.hasOwn(source, 'hostContextExtractTag')
            ? (asText(source.hostContextExtractTag)
                ? normalizeQQV2TagName(source.hostContextExtractTag) || defaults.hostContextExtractTag
                : '')
            : defaults.hostContextExtractTag,
        hostContextExcludeTags: normalizeQQV2TagNames(source.hostContextExcludeTags),
        worldbook: {
            ...defaults.worldbook,
            ...sourceWorldbook,
            injectionCount: Number.isInteger(Number(sourceWorldbook.injectionCount))
                && Number(sourceWorldbook.injectionCount) >= 0
                ? Number(sourceWorldbook.injectionCount)
                : DEFAULT_WORLDBOOK_INJECTION_COUNT,
        },
        proactive: (() => {
            const explicitPlatforms = Array.isArray(source.proactive?.enabledPlatforms)
                ? normalizeEnabledPlatforms(source.proactive.enabledPlatforms)
                : null;
            const includePlatforms = explicitPlatforms !== null
                && !(explicitPlatforms.length === 1 && explicitPlatforms[0] === QQ_PLATFORM_ID);
            return {
                enabled: source.proactive?.enabled === true,
                ...resolveProactiveTurnsFields(source.proactive, defaults.proactive.everyTurns),
                privateWeight: Number.isInteger(Number(source.proactive?.privateWeight))
                    && Number(source.proactive.privateWeight) >= 0
                    && Number(source.proactive.privateWeight) <= 100
                    ? Number(source.proactive.privateWeight)
                    : defaults.proactive.privateWeight,
                ...(includePlatforms ? { enabledPlatforms: explicitPlatforms } : {}),
            };
        })(),
        voice: normalizeQQVoiceSettings({
            ...defaults.voice,
            ...(source.voice && typeof source.voice === 'object' ? source.voice : {}),
        }),
    };
}

function runtimeSettingsPatch(settings) {
    const source = asObject(settings);
    const patch = {};
    if (hasOwn(source, 'sendButtonEnabled')) patch.sendButtonEnabled = source.sendButtonEnabled === true;
    if (hasOwn(source, 'activeApiPresetId')) patch.activeApiPresetId = asText(source.activeApiPresetId, 256);
    for (const [key, defaultPresetId] of Object.entries(BUILT_IN_PROMPT_PRESET_BY_SETTING)) {
        if (hasOwn(source, key)) patch[key] = asText(source[key], 256) || defaultPresetId;
    }
    if (hasOwn(source, 'hostContextTurns')) {
        patch.hostContextTurns = nonNegativeInteger(source.hostContextTurns, 'hostContextTurns');
    }
    if (hasOwn(source, 'conversationHistoryLimit')) {
        patch.conversationHistoryLimit = nonNegativeInteger(source.conversationHistoryLimit, 'conversationHistoryLimit');
    }
    if (hasOwn(source, 'hostContextExtractTag')) {
        patch.hostContextExtractTag = asText(source.hostContextExtractTag, 128);
    }
    if (hasOwn(source, 'hostContextExcludeTags')) {
        patch.hostContextExcludeTags = source.hostContextExcludeTags;
    }
    if (hasOwn(source, 'voice')) patch.voice = asObject(source.voice);
    return patch;
}

function formatWorldbookHistory(messages, peopleById) {
    const resolvePersonName = (personId) => {
        const person = peopleById instanceof Map
            ? peopleById.get(personId)
            : asObject(peopleById)[personId];
        return typeof person === 'string' ? person : person?.formalName;
    };
    return asArray(messages).map((message) => ({
        ...message,
        content: formatQQV2MessageSemantic(message, { resolvePersonName }),
    }));
}

function truncateConversationHistory(messages, limit) {
    const normalizedLimit = Number(limit);
    if (!Number.isInteger(normalizedLimit) || normalizedLimit <= 0) return [...messages];
    return messages.slice(-normalizedLimit);
}

function currentContext(host, scope) {
    const identity = safeRead(() => host.readUserIdentity(), {});
    return {
        scopeId: asText(scope?.scopeId, 512),
        user: {
            name: asText(identity?.name, 256),
            avatar: asText(identity?.avatar, 1024),
        },
        storyTime: asText(safeRead(() => host.readStoryTime(), ''), 128),
    };
}

function voiceBindingsForRead(selfProfile, people, library, selfName) {
    const describe = (personId, name, profile, extra = {}) => {
        const voice = resolveQQProfileVoice(profile, library);
        return {
            personId: asText(personId, 256),
            name: asText(name, 120),
            voiceId: voice?.voiceId || asText(profile?.voiceId, 256),
            effectiveVoiceId: voice?.voiceId || '',
            ...extra,
        };
    };
    return [
        describe(SELF_ID, selfName, selfProfile, { isSelf: true }),
        ...people.map((person) => describe(
            person?.personId,
            person?.formalName,
            person,
            { isAssistant: Boolean(person?.assistantCharacterId) },
        )),
    ].filter((binding) => binding.name);
}

function resolveHeaders(host) {
    const context = safeRead(() => host.readRawContext?.(), null);
    if (!context || typeof context.getRequestHeaders !== 'function') return {};
    return context.getRequestHeaders();
}

function createMessageReferences(history) {
    const messageReferences = createQQMessageReferences(history);
    return { messageReferences, visibleMessageRefs: new Set(Object.keys(messageReferences)) };
}

function isEligibleStoryReply(message) {
    return message?.role === 'assistant'
        && message?.isSystem !== true
        && message?.is_system !== true
        && message?.isHidden !== true
        && message?.is_hidden !== true
        && message?.isSuccessful !== false
        && message?.is_successful !== false;
}

function countEligibleStoryAiFloors(messages) {
    return asArray(messages).filter(isEligibleStoryReply).length;
}

function resolveConversationFacts(scope, conversation) {
    const group = conversation?.kind === 'group'
        ? scope.groups[conversation.groupId] || null
        : null;
    const personIds = conversation?.kind === 'private'
        ? [conversation.personId]
        : asArray(group?.memberIds);
    const people = personIds.map((personId) => scope.people[personId]);
    return {
        group,
        people: people.filter(Boolean),
        peopleById: new Map(people.filter(Boolean).map((person) => [person.personId, person])),
    };
}

function createPersonReferences(people) {
    const personReferences = {};
    const referenceByPersonId = new Map();
    people.forEach((person, index) => {
        const reference = `N${index + 1}`;
        referenceByPersonId.set(person.personId, reference);
        personReferences[reference] = person.personId;
    });
    return { personReferences, referenceByPersonId };
}

function buildPrivateIdentity(conversation, people, referenceByPersonId) {
    const person = people[0];
    if (!person) return '无';
    const reference = referenceByPersonId.get(person.personId) || 'N1';
    return `P1：${person.formalName}（人物引用 ${reference}）`;
}

function buildGroupIdentity(conversation, group, peopleById, referenceByPersonId, friends = []) {
    if (!group) return '无';
    const label = (personId) => {
        if (personId === SELF_ID) return '用户';
        const person = peopleById.get(personId);
        const reference = referenceByPersonId.get(personId);
        return person ? `${person.formalName}${reference ? `（${reference}）` : ''}` : '未知成员';
    };
    const members = asArray(group.memberIds).map(label).join('、') || '无';
    const admins = asArray(group.adminIds).map(label).join('、') || '无';
    return [
        `G1：${group.name || conversation?.conversationId || '未命名群聊'}`,
        `成员：${members}`,
        `群主：${label(group.ownerId)}`,
        `管理员：${admins}`,
        `用户：${group.selfExited ? '已退出' : '在群内'}`,
        `禁言：${Object.entries(group.mutes || {}).map(([id, until]) => `${label(id)}（${until}）`).join('、') || '无'}`,
        `可加入群聊的已有好友：${friends.map(person => `${person.formalName}（${referenceByPersonId.get(person.personId)}）`).join('、') || '无'}`,
    ].join('\n');
}

/**
 * The production composition root. It is the only place where QQ v2 joins
 * the host, persistence, request pipeline, worldbook services and the UI
 * facade. Domain modules remain independently testable through their seams.
 */
export function createQQV2ProductionRuntime(options = {}) {
    const host = options.host;
    if (!host || typeof host.readScope !== 'function') {
        throw new TypeError(t("QQ v2 production runtime 需要有效的 host adapter"));
    }

    let lifecycle = null;
    const captureScopeSession = (expectedScopeId) => lifecycle?.captureScopeSession?.(expectedScopeId) || null;
    const runHostMutation = (operation) => lifecycle.runHostMutation(operation);
    const currentScopeId = () => asText(captureScopeSession()?.scopeId, 512);
    const scopeSessionIsCurrent = (scopeSession) => {
        try {
            return scopeSession?.isCurrent?.() === true && scopeSession.signal?.aborted !== true;
        } catch {
            return false;
        }
    };
    const scopeInactiveError = () => {
        const error = new Error(t("QQ 作用域已切换，当前操作已取消"));
        error.code = 'scope_inactive';
        return error;
    };
    const assertReadyScopeSession = (scopeSession) => {
        if (scopeSessionIsCurrent(scopeSession) && scopeSession?.isReady?.() === true) return scopeSession;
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
    const getDatabaseApi = typeof options.getDatabaseApi === 'function'
        ? options.getDatabaseApi
        : () => safeRead(getDB, null);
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
    const databaseBackend = createQQV2DatabaseCurrentApiBackend({
        getDatabaseApi,
        onPromptReady: observeFinalPromptForViewer,
    });
    const backend = createQQV2BackendRouter({
        primaryBackend,
        databaseBackend,
    });
    const resolveApiPreset = (presetId) => (
        isQQV2DatabaseCurrentApiPresetId(presetId)
            ? createQQV2DatabaseCurrentApiPreset()
            : resources.getApiPresetForRequest(presetId)
    );
    const getImageGenerationConfig = typeof options.getImageGenerationConfig === 'function'
        ? options.getImageGenerationConfig
        : () => ({});
    const getVoiceConfig = typeof options.getVoiceConfig === 'function'
        ? options.getVoiceConfig
        : null;
    const synthesizeVoiceAudio = typeof options.synthesizeVoiceAudio === 'function'
        ? options.synthesizeVoiceAudio
        : synthesizeQQVoice;
    const measureVoiceDuration = typeof options.measureVoiceDuration === 'function'
        ? options.measureVoiceDuration
        : measureQQVoiceDurationMs;
    const readVoiceApiKey = typeof resources.getVoiceApiKey === 'function'
        ? () => resources.getVoiceApiKey()
        : async () => '';
    const writeVoiceApiKey = typeof resources.setVoiceApiKey === 'function'
        ? (apiKey) => resources.setVoiceApiKey(apiKey)
        : async () => false;
    let voicePresetsInitialization = null;
    const initializeVoicePresets = () => {
        if (typeof resources.initializeVoicePresets !== 'function') return Promise.resolve();
        if (!voicePresetsInitialization) {
            voicePresetsInitialization = (async () => {
                const settings = await globalRuntimeSettings.get();
                await resources.initializeVoicePresets(
                    getVoiceConfig ? safeRead(getVoiceConfig, {}) : settings.voice,
                );
            })().catch(error => {
                voicePresetsInitialization = null;
                throw error;
            });
        }
        return voicePresetsInitialization;
    };
    const readVoiceConnection = async () => {
        await initializeVoicePresets();
        const connection = await resources.getVoiceConnection?.();
        if (connection) return connection;
        const settings = await globalRuntimeSettings.get();
        return {
            settings: normalizeQQVoiceSettings(getVoiceConfig ? safeRead(getVoiceConfig, {}) : settings.voice),
            apiKey: asText(await safeReadAsync(readVoiceApiKey, ''), 8192),
        };
    };
    // Injected resource/settings adapters retain ownership of their own storage.
    const transactVoicePresets = options.resources || options.sharedStorage || options.globalRuntimeSettings
        ? null
        : createQQV2VoicePresetTransaction({ stateStore, cryptoApi: options.cryptoApi });
    const mutateVoicePresets = async operation => {
        await initializeVoicePresets();
        let snapshot;
        if (transactVoicePresets) {
            snapshot = await transactVoicePresets(operation);
        } else {
            await operation(resources);
            const connection = await readVoiceConnection();
            await globalRuntimeSettings.update('', { voice: connection.settings });
            snapshot = await resources.listVoicePresets();
        }
        await notifySubscribers(currentScopeId(), { reason: 'voice-settings-changed' });
        return snapshot;
    };
    const promptTranslationService = options.promptTranslationService
        || createImagePromptTranslationService({
            backend,
            apiPresetResolver: resolveApiPreset,
            now: options.now,
        });
    const getImageGenerationPreset = typeof resources.getImageGenerationPreset === 'function'
        ? resources.getImageGenerationPreset.bind(resources)
        : async () => null;
    const resolveImagePromptTranslation = async ({
        prompt,
        apiPresetId,
        imageGenerationPresetId,
        timeoutMs,
        signal,
    } = {}) => {
        const preset = await getImageGenerationPreset(asText(imageGenerationPresetId, 256));
        const messages = buildImagePromptTranslationMessages(preset?.entries);
        return promptTranslationService.translate({
            prompt: typeof prompt === 'string' ? prompt : '',
            apiPresetId: asText(apiPresetId, 256),
            messages,
            timeoutMs,
            signal,
        });
    };
    const worldbookGateway = options.worldbookGateway || createQQV2SillyTavernWorldbookGateway({
        mergeEntryChanges: true,
        getContext: () => host.readRawContext?.(),
        captureScopeSession,
    });
    const worldbookContextResolver = options.worldbookContextResolver
        || createWorldbookContextResolver({
            catalog: options.worldbookReadingCatalog || sillyTavernWorldbookReadingCatalog,
            templateRuntime: options.templateRuntime
                ?? sillyTavernWorldbookReadingRuntimes.templateRuntime,
            mvuRuntime: options.mvuRuntime
                ?? sillyTavernWorldbookReadingRuntimes.mvuRuntime,
            shujukuRuntime: options.shujukuRuntime
                ?? sillyTavernWorldbookReadingRuntimes.shujukuRuntime,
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
        const sharedPatch = {};
        for (const key of ['enabled', 'timeWindow', 'injectionCount', 'light', 'depth', 'keywords']) {
            if (hasOwn(source, key)) sharedPatch[key] = source[key];
        }
        if (Object.keys(sharedPatch).length > 0) {
            await globalRuntimeSettings.update(scopeId, { worldbook: sharedPatch }, { scopeSession });
            assertOptionalCurrentScopeSession(scopeSession);
        }
        const localPatch = {};
        for (const key of ['bookName', 'channelName']) {
            if (hasOwn(source, key)) localPatch[key] = source[key];
        }
        if (Object.keys(localPatch).length > 0) {
            await repository.updateWorldbookSettings(
                scopeId,
                localPatch,
                { scopeSession },
            );
            assertOptionalCurrentScopeSession(scopeSession);
        }
        return resolveWorldbookSettings(scopeId, { scopeSession });
    };
    const worldbookSettings = Object.freeze({
        get: resolveWorldbookSettings,
        update: updateWorldbookSettings,
    });
    const projectionService = options.projectionService || createQQV2WorldbookProjectionService({
        repository,
        worldbookGateway,
        worldbookSettings,
    });
    const actionService = options.actionService || createQQV2ActionService({ repository });
    const proactiveStoryTasks = new Map();
    const proactiveRetryTasks = new Map();
    const objectUrlApi = resolveObjectUrlApi(options.objectUrlApi);
    const mediaRenderLeases = new Map();
    const stickerRenderLeases = new Map();
    let mediaRenderLeaseCount = 0;
    let stickerRenderLeaseCount = 0;
    let voiceRenderLeaseCount = 0;
    let voicePreviewLeaseCount = 0;
    const previewRenderLeases = new Map();
    // This is deliberately runtime-only. A conversation is "open" only while
    // its QQ page is visible in the current browser session, never a persisted
    // property of the conversation itself.
    const openedConversationByScope = new Map();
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
            result = await projectionService.removeScopeProjections({
                scopeId: normalizedScopeId,
                allowInactiveScope: true,
            });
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
            const result = await removeInactiveScopeProjections(scopeId);
            if (result?.status !== 'removed') allRemoved = false;
        }
        return allRemoved;
    };

    const trackAllNonCurrentScopeProjections = async (currentScopeId) => {
        const normalizedCurrentScopeId = asText(currentScopeId, 512);
        const metadata = await repository.listHostMetadata();
        for (const item of metadata) {
            const scopeId = asText(item?.scopeId, 512);
            if (scopeId && scopeId !== normalizedCurrentScopeId) inactiveProjectionScopeIds.add(scopeId);
        }
    };

    const runActiveWorldbookMutation = (scopeId, operation, {
        scopeSession = captureScopeSession(scopeId),
        allowTransition = false,
    } = {}) => runWorldbookMutation(async () => {
        const sessionCanMutate = () => scopeSessionIsCurrent(scopeSession)
            && (allowTransition || scopeSession?.isReady?.() === true);
        if (!sessionCanMutate()) {
            throw scopeInactiveError();
        }
        if (!await clearInactiveScopeProjections()) {
            return { status: 'pending', reason: 'inactive-scope-cleanup' };
        }
        if (!sessionCanMutate()) {
            throw scopeInactiveError();
        }
        let result;
        try {
            result = await operation(scopeSession);
        } catch (error) {
            if (error?.code === 'scope_inactive' || error?.code === 'worldbook_scope_inactive') {
                throw scopeInactiveError();
            }
            throw error;
        }
        if (!sessionCanMutate()) {
            throw scopeInactiveError();
        }
        return result;
    });

    const requireWorldbookMutationResult = (result) => {
        if (result?.reason === 'scope-inactive') throw scopeInactiveError();
        if (result?.status !== 'pending') return result;
        const error = new Error(asText(result?.message, 1000) || 'QQ 世界书同步失败，请稍后重试');
        error.code = asText(result?.code, 128) || 'worldbook_sync_pending';
        throw error;
    };

    const reportWorldbookProjectionPending = (result, { scopeId, conversationId }) => {
        if (result?.status !== 'pending') return;
        try {
            options.logger?.warn?.({
                action: 'worldbook.projection.pending',
                message: asText(result?.message, 1000) || 'QQ 世界书同步失败，请稍后重试',
                errorCode: asText(result?.code, 128) || 'worldbook_sync_pending',
                context: {
                    scopeId: asText(scopeId, 512),
                    conversationId: asText(conversationId, 256),
                    reason: asText(result?.reason, 128),
                },
            });
        } catch {
            // Projection diagnostics cannot undo an already committed QQ mutation.
        }
    };

    const conversationKey = (scopeId, conversationId) => `${asText(scopeId, 512)}\u0000${asText(conversationId, 256)}`;

    const assertConversationWritable = (scopeId, conversationId) => {
        if (deletingConversationKeys.has(conversationKey(scopeId, conversationId))) {
            throw conversationDeletingError();
        }
    };

    const notifySubscribers = async (scopeId = currentScopeId(), details = {}) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return;
        const reason = asText(details.reason, 64);
        const conversationId = asText(details.conversationId, 256);
        const event = Object.freeze({
            status: 'changed',
            scopeId: normalizedScopeId,
            ...(reason ? { reason } : {}),
            ...(conversationId ? { conversationId } : {}),
        });
        await Promise.all([...subscribers].map(async (subscriber) => {
            try {
                await subscriber(event);
            } catch {
                // A UI subscriber must not interrupt QQ runtime state changes.
            }
        }));
    };

    const syncLiveStatusForScope = async (scopeId, {
        scopeSession = null,
        currentFloor = getCurrentStoryFloor(),
        storyTime = '',
        forceCleanup = false,
        bookName = '',
    } = {}) => {
        if (typeof projectionService.syncLiveStatusEntry !== 'function') return { status: 'skipped' };
        const uxNow = getGlobalUxSettings();
        if (!uxNow.liveStatusWorldbookEnabled && !forceCleanup) {
            return { status: 'skipped' };
        }
        const wbSettings = await resolveWorldbookSettings(scopeId, { scopeSession }).catch(() => null);
        const anySyncActive = wbSettings?.enabled === true;
        if (!uxNow.liveStatusWorldbookEnabled || !anySyncActive) {
            return runActiveWorldbookMutation(scopeId, (activeSession) => projectionService.syncLiveStatusEntry({
                scopeId,
                scopeSession: activeSession,
                bookName,
                enabled: false,
                content: '',
            }), { scopeSession }).catch(() => ({ status: 'skipped' }));
        }
        const conversations = await repository.listConversations(scopeId).catch(() => []);
        const enriched = await Promise.all(conversations.map(async (conv) => {
            let title = '';
            if (conv.kind === 'group') {
                const group = await repository.getGroup(scopeId, conv.groupId).catch(() => null);
                title = asText(group?.name, 120);
            } else {
                const person = await repository.getPerson(scopeId, conv.personId).catch(() => null);
                title = asText(person?.formalName, 120);
            }
            return { ...conv, title };
        }));
        const presenceByConv = {};
        const convPrefsByConv = {};
        for (const c of enriched) {
            if (uxNow.pacingEnabled === true) {
                presenceByConv[c.conversationId] = getConversationPresence(scopeId, c.conversationId);
            }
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
        return runActiveWorldbookMutation(scopeId, (activeSession) => projectionService.syncLiveStatusEntry({
            scopeId,
            scopeSession: activeSession,
            bookName,
            enabled: true,
            content,
        }), { scopeSession }).catch(() => ({ status: 'skipped' }));
    };

    const syncSocialFeedForScope = async (scopeId, {
        scopeSession = null,
        forceCleanup = false,
        bookName = '',
        allowTransition = false,
    } = {}) => {
        if (typeof projectionService.syncSocialFeedEntry !== 'function') return { status: 'skipped' };
        const uxNow = getGlobalUxSettings();
        const syncActive = uxNow.socialFeedEnabled === true && uxNow.socialFeedSyncWorldbook === true;
        if (!syncActive && !forceCleanup) {
            return { status: 'skipped' };
        }
        const wbSettings = await resolveWorldbookSettings(scopeId, { scopeSession }).catch(() => null);
        if (!syncActive || wbSettings?.enabled !== true) {
            return runActiveWorldbookMutation(scopeId, (activeSession) => projectionService.syncSocialFeedEntry({
                scopeId,
                scopeSession: activeSession,
                bookName,
                enabled: false,
                content: '',
            }), { scopeSession, allowTransition }).catch(() => ({ status: 'skipped' }));
        }
        const projection = buildSocialFeedWorldbookProjection(scopeId);
        return runActiveWorldbookMutation(scopeId, (activeSession) => projectionService.syncSocialFeedEntry({
            scopeId,
            scopeSession: activeSession,
            bookName,
            enabled: projection.enabled === true && Boolean(projection.content),
            content: projection.content,
        }), { scopeSession, allowTransition }).catch(() => ({ status: 'skipped' }));
    };

    const notifyProactiveMessageSubscribers = async (details = {}) => {
        const scopeId = asText(details.scopeId, 512);
        const conversationIds = [...new Set(asArray(details.conversationIds)
            .map((conversationId) => asText(conversationId, 256))
            .filter(Boolean))];
        if (!scopeId || conversationIds.length === 0) return;
        const uxNow = getGlobalUxSettings();
        const trackActivity = uxNow.liveStatusWorldbookEnabled === true;
        const trackLiveChat = uxNow.pacingEnabled === true;
        const canChime = uxNow.notificationSoundEnabled === true && uxNow.dndMuted !== true;
        if (trackActivity || trackLiveChat || canChime) {
            const floorNow = trackActivity ? getCurrentStoryFloor() : 0;
            const storyTimeNow = trackActivity ? getStoryTime() : '';
            const openedCid = openedConversationByScope.get(scopeId) || '';
            let chimePlayed = false;
            for (const cid of conversationIds) {
                const isCurrentlyOpen = cid === openedCid;
                if (trackLiveChat) {
                    recordActiveOnlineTouch(scopeId, cid);
                }
                if (isCurrentlyOpen) {
                    if (trackActivity) {
                        patchConversationActivity(scopeId, cid, {
                            readUnrepliedFloor: floorNow,
                            readUnrepliedMentionedSelf: false,
                            deferredFloor: null,
                            lastOnlineReplyAt: Date.now(),
                            lastOnlineReplyFloor: floorNow,
                        });
                    }
                } else {
                    if (trackActivity) {
                        patchConversationActivity(scopeId, cid, {
                            arrivedFloor: floorNow,
                            arrivedStoryTime: storyTimeNow,
                            readUnrepliedFloor: null,
                            deferredFloor: null,
                            lastOnlineReplyAt: Date.now(),
                            lastOnlineReplyFloor: floorNow,
                        });
                    }
                    if (canChime && !chimePlayed) {
                        const conv = await repository.getConversation(scopeId, cid).catch(() => null);
                        const isMuted = getConvPrefs(scopeId, cid).muted === true;
                        if (conv && playPlatformNotificationChime(conv.platform, { conversationMuted: isMuted })) {
                            chimePlayed = true;
                        }
                    }
                }
            }
        }
        const event = Object.freeze({
            scopeId,
            conversationIds: Object.freeze(conversationIds),
            messageIds: Object.freeze([...new Set(asArray(details.messageIds)
                .map((messageId) => asText(messageId, 256))
                .filter(Boolean))]),
        });
        await Promise.all([...proactiveMessageSubscribers].map(async (subscriber) => {
            try {
                await subscriber(event);
            } catch {
                // 浮层等旁路订阅者不得影响 QQ 主动消息提交。
            }
        }));
    };

    const ensureScope = async (scopeId, hostMetadata = null, { scopeSession = null } = {}) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) throw new TypeError('QQ scopeId is required');
        await repository.ensureScope(normalizedScopeId, hostMetadata, { scopeSession });
        await hydrateUxScope(normalizedScopeId).catch((error) => {
            options.logger?.warn?.('[QQ v2] hydrateUxScope failed', { scopeId: normalizedScopeId, error });
        });
        return normalizedScopeId;
    };

    const initializeDefaultWorldbook = async (scopeFacts, scopeSession) => {
        if (!scopeSessionIsCurrent(scopeSession)) return;
        const scopeId = asText(scopeFacts?.scopeId, 512);
        const scope = await repository.getScope(scopeId);
        if (!scopeSessionIsCurrent(scopeSession)) return;
        if (!scope || scope.worldbookDefaultResolved) return;
        let bookName = asText(scope.settings?.worldbook?.bookName, 256);
        if (!bookName && scopeFacts?.hostType === 'character') {
            const binding = await worldbookGateway.getCurrentCharacterBookNames(scopeId, { scopeSession });
            if (!scopeSessionIsCurrent(scopeSession)) return;
            bookName = asText(binding?.primary, 256)
                || asArray(binding?.additional).map((name) => asText(name, 256)).find(Boolean)
                || '';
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

    const getConversation = (scopeId, conversationId) => (
        repository.getConversation(scopeId, asText(conversationId, 256))
    );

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

    const getPrivateConversation = async (scopeId, conversationId) => {
        const conversation = await getConversation(scopeId, conversationId);
        if (conversation && conversation.kind !== 'private') throw privateOnlyError();
        return conversation;
    };

    const nextMediaRenderLeaseId = () => {
        const generated = asText(safeRead(() => options.cryptoApi?.randomUUID?.(), ''), 128);
        if (generated) return `media-render-${generated}`;
        mediaRenderLeaseCount += 1;
        return `media-render-${mediaRenderLeaseCount}`;
    };

    const nextVoiceRenderLeaseId = () => {
        const generated = asText(safeRead(() => options.cryptoApi?.randomUUID?.(), ''), 128);
        if (generated) return `voice-render-${generated}`;
        voiceRenderLeaseCount += 1;
        return `voice-render-${voiceRenderLeaseCount}`;
    };

    const nextVoicePreviewLeaseId = () => {
        const generated = asText(safeRead(() => options.cryptoApi?.randomUUID?.(), ''), 128);
        if (generated) return `voice-preview-${generated}`;
        voicePreviewLeaseCount += 1;
        return `voice-preview-${voicePreviewLeaseCount}`;
    };

    const revokeAllPreviewRenderLeases = () => {
        let revoked = 0;
        for (const [leaseId, lease] of previewRenderLeases) {
            previewRenderLeases.delete(leaseId);
            try {
                objectUrlApi?.revokeObjectURL(lease.url);
                revoked += 1;
            } catch {
                // 释放失败不影响统计。
            }
        }
        return revoked;
    };

    const revokeMediaRenderLease = (leaseId) => {
        const lease = mediaRenderLeases.get(leaseId);
        if (!lease) return false;
        mediaRenderLeases.delete(leaseId);
        try {
            objectUrlApi?.revokeObjectURL(lease.url);
        } catch {
            // Revocation is best effort: the lease must never survive a failed host call.
        }
        return true;
    };

    const revokeMediaRenderLeases = (predicate) => {
        let revoked = 0;
        for (const [leaseId, lease] of mediaRenderLeases) {
            if (predicate(lease) && revokeMediaRenderLease(leaseId)) revoked += 1;
        }
        return revoked;
    };

    const revokeMediaRenderLeasesForScope = (scopeId) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return 0;
        return revokeMediaRenderLeases((lease) => lease.scopeId === normalizedScopeId);
    };

    const revokeAllMediaRenderLeases = () => revokeMediaRenderLeases(() => true);

    const nextStickerRenderLeaseId = () => {
        const generated = asText(safeRead(() => options.cryptoApi?.randomUUID?.(), ''), 128);
        if (generated) return `sticker-render-${generated}`;
        stickerRenderLeaseCount += 1;
        return `sticker-render-${stickerRenderLeaseCount}`;
    };

    const revokeStickerRenderLease = (leaseId) => {
        const lease = stickerRenderLeases.get(leaseId);
        if (!lease) return false;
        stickerRenderLeases.delete(leaseId);
        try {
            objectUrlApi?.revokeObjectURL(lease.url);
        } catch {
            // Revocation is best effort: the lease must never survive a failed host call.
        }
        return true;
    };

    const revokeAllStickerRenderLeases = () => {
        let revoked = 0;
        for (const leaseId of stickerRenderLeases.keys()) {
            if (revokeStickerRenderLease(leaseId)) revoked += 1;
        }
        return revoked;
    };

    const revokeMissingMediaRenderLeases = async (scopeId) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return 0;
        const scopeLeases = [...mediaRenderLeases.values()].filter((lease) => lease.scopeId === normalizedScopeId);
        if (scopeLeases.length === 0) return 0;
        const references = scopeLeases.map((lease) => ({
            kind: lease.kind === 'voice' ? 'voice' : 'media',
            assetId: lease.assetId,
        }));
        const existingAssets = typeof repository.listExistingMediaAssets === 'function'
            ? await repository.listExistingMediaAssets(normalizedScopeId, references)
            : (await Promise.all(references.map(async (reference) => {
                const asset = reference.kind === 'voice'
                    ? await repository.getVoiceAsset(normalizedScopeId, reference.assetId)
                    : await repository.getMediaAsset(normalizedScopeId, reference.assetId);
                return asset ? reference : null;
            }))).filter(Boolean);
        const assetKey = (asset) => `${asset.kind === 'voice' ? 'voice' : 'media'}:${asset.assetId}`;
        const existingAssetKeys = new Set(existingAssets.map(assetKey));
        return revokeMediaRenderLeases((lease) => (
            lease.scopeId === normalizedScopeId && !existingAssetKeys.has(assetKey(lease))
        ));
    };

    const updateRuntimeSettings = async (scopeId, patch, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
        const normalizedPatch = runtimeSettingsPatch(patch);
        if (Object.keys(normalizedPatch).length === 0) {
            const settings = cloneGlobalSettings((await repository.getScope(normalizedScopeId))?.settings);
            assertOptionalCurrentScopeSession(scopeSession);
            return settings;
        }
        await stateStore.transact((state) => {
            assertOptionalCurrentScopeSession(scopeSession);
            const scope = state.scopes?.[normalizedScopeId];
            if (!scope) throw new Error('QQ scope disappeared while saving settings');
            scope.settings = { ...defaultGlobalSettings(), ...asObject(scope.settings) };
            // 语音设置只保存在共享设置里；这里顺手清掉旧版本写进来的快照。
            delete scope.settings.voice;
            Object.assign(scope.settings, normalizedPatch);
        });
        const settings = cloneGlobalSettings((await repository.getScope(normalizedScopeId))?.settings);
        assertOptionalCurrentScopeSession(scopeSession);
        return settings;
    };

    const resolveRuntimeSettings = async (scopeId, scope = null, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const saved = scope || await repository.getScope(asText(scopeId, 512));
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

    /** 全局导入连接与仓库；旧 FISH 人物映射只转换为仓库条目，不绑定人物。 */
    const performVoicePackImport = async (payload = {}) => {
        const source = payload.source ?? payload.pack?.source ?? payload.pack ?? payload;
        const parsed = parseQQVoiceImportSource(source);
        if (!parsed.format) throw voiceSynthesisError(t("无法识别音色配置文件"), 'voice_pack_invalid');
        const applySettings = payload.applySettings !== false;
        const applyLibrary = payload.applyLibrary !== false;
        const result = {
            format: parsed.format,
            library: null,
            roles: null,
            settings: null,
            bindings: { applied: 0, skipped: [] },
            apiKeyImported: false,
        };

        const importedEntries = normalizeQQVoiceLibrary([
            ...parsed.entries,
            ...parsed.bindings.map(binding => ({ name: binding.name, voiceId: binding.voiceId })),
        ]).entries;
        if (applyLibrary && importedEntries.length > 0) {
            result.library = await resources.mergeVoiceEntries(importedEntries);
        }
        if (applySettings && Object.keys(parsed.settings).length > 0) {
            await initializeVoicePresets();
            await resources.updateVoicePresetSettings?.(parsed.settings);
            result.settings = (await globalRuntimeSettings.update('', { voice: parsed.settings })).settings;
        }
        const apiKey = asText(payload.apiKey || payload.pack?.apiKey, 8192);
        if (applySettings && apiKey) {
            await writeVoiceApiKey(apiKey);
            result.apiKeyImported = true;
        }
        await notifySubscribers(currentScopeId(), {
            reason: result.settings || result.apiKeyImported ? 'voice-settings-changed' : 'voice-library-changed',
        });
        return result;
    };

    const updateSharedRuntimeSettings = async (scopeId, patch, { scopeSession = null } = {}) => {
        assertOptionalCurrentScopeSession(scopeSession);
        const result = await globalRuntimeSettings.update(scopeId, patch, { scopeSession });
        assertOptionalCurrentScopeSession(scopeSession);
        if (result.proactiveChanged) {
            proactiveService?.cancelScope?.({ scopeId });
        }
        assertOptionalCurrentScopeSession(scopeSession);
        return result.settings;
    };

    const clearDeletedPresetReferences = async (presetId, settingKeys) => {
        const normalizedPresetId = asText(presetId, 256);
        if (!normalizedPresetId) return 0;
        const globallyCleared = await globalRuntimeSettings.clearPresetReferences(
            currentScopeId(),
            normalizedPresetId,
            settingKeys,
        );
        const locallyCleared = await stateStore.transact((state) => {
            let cleared = 0;
            for (const scope of Object.values(asObject(state.scopes))) {
                if (!scope || typeof scope !== 'object' || Array.isArray(scope)) continue;
                if (!scope.settings || typeof scope.settings !== 'object' || Array.isArray(scope.settings)) {
                    scope.settings = defaultGlobalSettings();
                }
                for (const settingKey of settingKeys) {
                    if (scope.settings[settingKey] !== normalizedPresetId) continue;
                    scope.settings[settingKey] = BUILT_IN_PROMPT_PRESET_BY_SETTING[settingKey] || '';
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
    const imageGenerationOrchestrator = (
        options.imageGenerationOrchestrator
        && typeof options.imageGenerationOrchestrator.generate === 'function'
    )
        ? options.imageGenerationOrchestrator
        : createImageGenerationOrchestrator({
            translateImagePrompt: resolveImagePromptTranslation,
            generateAndStore: typeof imageGenerationService?.generateAndStore === 'function'
                ? imageGenerationService.generateAndStore.bind(imageGenerationService)
                : null,
            now,
        });
    const getPersonaName = async (input) => {
        if (typeof options.getPersonaName !== 'function') return getUserName();
        return asText(await options.getPersonaName(input), 256) || getUserName();
    };
    const deleteStoredImage = async (path) => {
        const normalizedPath = asText(path, 2048);
        if (!normalizedPath || typeof imageGenerationService?.deleteStoredImage !== 'function') return;
        try {
            await imageGenerationService.deleteStoredImage({ path: normalizedPath });
        } catch (error) {
            options.logger?.warn?.('[QQ v2] 清理生成图片失败', {
                path: normalizedPath,
                error,
            });
        }
    };
    const deleteStoredImages = async (paths) => {
        for (const path of [...new Set(asArray(paths).map((item) => asText(item, 2048)).filter(Boolean))]) {
            await deleteStoredImage(path);
        }
    };
    const listStickers = () => resources.listStickers();
    const resolveMemoryPeople = (scope, seedPersonIds, messages) => {
        const personIds = new Set(asArray(seedPersonIds).map((personId) => asText(personId, 256)).filter(Boolean));
        asArray(messages).forEach((message) => {
            const senderId = asText(message?.senderId, 256);
            const recipientId = asText(message?.transfer?.recipientId, 256);
            if (senderId && senderId !== SELF_ID) personIds.add(senderId);
            if (recipientId && recipientId !== SELF_ID) personIds.add(recipientId);
        });
        const people = [...personIds].map((personId) => scope.people[personId]);
        return Object.fromEntries(people.filter(Boolean).map((person) => [person.personId, person.formalName]));
    };
    const resolveGroupMemory = async ({ scopeId, scope, knownByPersonId, historyLimit }) => {
        const knownBy = knownByPersonId instanceof Map ? knownByPersonId : new Map();
        const conversations = Object.values(scope.conversations).sort((left, right) => right.lastSequence - left.lastSequence);
        const sections = [];
        for (const candidate of conversations) {
            if (candidate.kind !== 'group') continue;
            const group = scope.groups[candidate.groupId];
            if (!group) continue;
            const labels = asArray(group.memberIds)
                .filter((personId) => knownBy.has(personId))
                .map((personId) => knownBy.get(personId))
                .filter(Boolean);
            if (labels.length === 0) continue;
            const messages = truncateConversationHistory(
                await repository.listMessages(scopeId, candidate.conversationId, { limit: historyLimit }),
                historyLimit,
            );
            sections.push({
                conversationId: candidate.conversationId,
                name: group.name,
                knownBy: labels,
                peopleById: resolveMemoryPeople(scope, group.memberIds, messages),
                messages,
            });
        }
        return buildQQV2GroupMemorySections(sections);
    };
    const resolvePrivateMemory = async ({ scopeId, scope, personIds, historyLimit }) => {
        const includedPersonIds = personIds instanceof Set ? personIds : new Set(asArray(personIds));
        const conversations = Object.values(scope.conversations).sort((left, right) => right.lastSequence - left.lastSequence);
        const sections = [];
        for (const candidate of conversations) {
            if (candidate.kind !== 'private' || !includedPersonIds.has(candidate.personId)) continue;
            const person = scope.people[candidate.personId];
            if (!person) continue;
            const messages = truncateConversationHistory(
                await repository.listMessages(scopeId, candidate.conversationId, { limit: historyLimit }),
                historyLimit,
            );
            sections.push({
                conversationId: candidate.conversationId,
                personId: person.personId,
                personName: person.formalName,
                peopleById: resolveMemoryPeople(scope, [person.personId], messages),
                messages,
            });
        }
        return buildQQV2PrivateMemorySections(sections);
    };

    const resolvePromptContext = async ({ scopeId, scopeSession, conversation, history, scope, runtimeSettings = null, stickers = null }) => {
        const settings = runtimeSettings || await resolveRuntimeSettings(scopeId, scope, { scopeSession });
        const facts = resolveConversationFacts(scope, conversation);
        const visibleHistory = truncateConversationHistory(history, settings.conversationHistoryLimit);
        const friends = conversation.kind === 'group'
            ? Object.values(scope.conversations).sort((left, right) => right.lastSequence - left.lastSequence)
                .filter(item => item.kind === 'private' && !item.assistantCharacterId && ['active', 'contact'].includes(item.status))
                .map(item => scope.people[item.personId]).filter(Boolean)
            : [];
        const referencedPeople = [...new Map([...facts.people, ...friends].map(person => [person.personId, person])).values()];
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
        const people = facts.people.map((person) => person.formalName);
        const worldbookContent = await resolveWorldbookContent({
            scopeId,
            scopeSession,
            hostMessages: storyMessages,
            people,
            conversations: [{
                messages: formatWorldbookHistory(history, facts.peopleById),
            }],
        });
        const stickerCatalog = buildQQV2StickerCatalog(Array.isArray(stickers) ? stickers : await listStickers());
        const groupMemory = !conversation.assistantCharacterId && conversation.kind === 'private'
            ? await resolveGroupMemory({
                scopeId,
                scope,
                historyLimit: settings.conversationHistoryLimit,
                knownByPersonId: new Map(facts.people.map((person) => [person.personId, person.formalName])),
            })
            : '无';
        const privateMemory = conversation.kind === 'group'
            ? await resolvePrivateMemory({
                scopeId,
                scope,
                historyLimit: settings.conversationHistoryLimit,
                personIds: new Set(asArray(facts.group?.memberIds)),
            })
            : '无';
        const enabledPlatforms = normalizeEnabledPlatforms(settings?.proactive?.enabledPlatforms);
        const multiPlatform = normalizeMessagingPlatform(conversation.platform) !== QQ_PLATFORM_ID
            || enabledPlatforms.some((id) => id !== QQ_PLATFORM_ID);
        const variables = {
            assistantPersona: conversation.assistantCharacterId
                ? `姓名：${facts.people[0]?.formalName || ''}\n${facts.people[0]?.persona || ''}` : '无',
            privatePerson: conversation.kind === 'private'
                ? buildPrivateIdentity(conversation, facts.people, referenceByPersonId)
                : '无',
            groupMembers: conversation.kind === 'group'
                ? buildGroupIdentity(conversation, facts.group, facts.peopleById, referenceByPersonId, friends)
                : '无',
            groupHistory: conversation.kind === 'group'
                ? historyLines.join('\n') || '无'
                : '无',
            groupMemory,
            privateMemory,
            storyContext: buildQQV2StoryContext(storyMessages, settings.hostContextTurns, {
                extractTag: settings.hostContextExtractTag,
                excludeTags: settings.hostContextExcludeTags,
            }),
            worldbookContent,
            storyTime: getStoryTime(),
            availableStickers: stickerCatalog.text,
            platformName: multiPlatform
                ? resolveMessagingPlatformLabel(conversation.platform, settings.worldbook?.channelName || 'QQ')
                : 'QQ',
        };
        return {
            variables,
            multiPlatform,
            personReferences,
            messageReferences,
            visibleMessageRefs,
            stickerReferences: stickerCatalog.references,
            stickerDescriptions: stickerCatalog.descriptions,
            protocolNames: {
                people: Object.fromEntries(referencedPeople.map(person => [person.personId, person.formalName])),
                conversations: { [conversation.kind === 'group' ? 'G1' : 'P1']: facts.group?.name || facts.people[0]?.formalName || '' },
            },
            history: visibleHistory.map((message, index) => ({
                ...message,
                content: historyLines[index],
            })),
        };
    };

    const syncConversations = async ({
        scopeId,
        scopeSession = captureScopeSession(scopeId),
        conversationIds,
        storyTime = getStoryTime(),
        userName = getUserName(),
    }) => {
        const uniqueIds = [...new Set(asArray(conversationIds).map((id) => asText(id, 256)).filter(Boolean))];
        return runActiveWorldbookMutation(scopeId, async (currentSession) => {
            const conversations = await Promise.all(uniqueIds.map((conversationId) => repository.getConversation(scopeId, conversationId)));
            const results = [];
            for (const conversation of conversations) {
                if (conversation?.assistantCharacterId || !['private', 'group'].includes(conversation?.kind)) continue;
                const result = await projectionService.syncConversation({
                    scopeId,
                    scopeSession: currentSession,
                    conversationId: conversation.conversationId,
                    storyTime,
                    userName,
                });
                results.push(result);
                reportWorldbookProjectionPending(result, {
                    scopeId,
                    conversationId: conversation.conversationId,
                });
            }
            return results;
        }, { scopeSession });
    };

    const retryPendingConversations = async ({
        scopeId,
        scopeSession,
        storyTime = getStoryTime(),
        userName = getUserName(),
    }) => {
        const conversations = await repository.listConversations(scopeId);
        const conversationIds = conversations
            .filter((conversation) => (
                ['private', 'group'].includes(conversation.kind)
                && conversation.injection?.projection?.pending
            ))
            .map((conversation) => conversation.conversationId);
        await syncConversations({ scopeId, scopeSession, conversationIds, storyTime, userName });
        return conversationIds;
    };

    const markIncomingActionMessagesUnread = async ({ scopeId, scopeSession = null, conversationIds, actionResult }) => {
        const incomingMessageIds = new Set(asArray(actionResult?.applied)
            .filter((action) => action?.type === 'message')
            .map((action) => asText(action?.messageId, 256))
            .filter(Boolean));
        if (incomingMessageIds.size === 0) return [];

        const openedConversationId = openedConversationByScope.get(scopeId) || '';
        const uniqueConversationIds = [...new Set(asArray(conversationIds)
            .map((conversationId) => asText(conversationId, 256))
            .filter(Boolean))];
        const increments = [];
        for (const conversationId of uniqueConversationIds) {
            if (conversationId === openedConversationId) continue;
            const conversation = await repository.getConversation(scopeId, conversationId);
            if (!conversation) continue;
            if (conversation.kind === 'group') {
                const group = await repository.getGroup(scopeId, conversation.groupId);
                if (group?.selfExited === true) continue;
            }
            const messages = typeof repository.findMessageFacts === 'function'
                ? (await repository.findMessageFacts(scopeId, [...incomingMessageIds], conversationId))
                    .filter((message) => message.conversationId === conversationId)
                : await repository.listMessages(scopeId, conversationId);
            const amount = messages.filter((message) => (
                incomingMessageIds.has(message.messageId) && message.senderType === 'person'
            )).length;
            if (amount > 0) {
                increments.push(repository.incrementConversationUnread(scopeId, conversationId, amount, { scopeSession }));
            }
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
                action: 'proactive.request.failed',
                message: 'QQ 主动回复请求执行失败',
                errorCode: asText(error?.code, 128) || 'request_failed',
                error,
                context,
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
                preset: input.preset,
                variables: context.variables,
                history: context.history,
                currentMessage: input.currentMessage,
                multiPlatform: context.multiPlatform === true,
            }));
            const uxNow = getGlobalUxSettings();
            if (uxNow.pacingEnabled === true && input.conversation?.kind === 'private' && !input.conversation?.assistantCharacterId) {
                const pacingRule = buildRealisticPacingPromptRule(input.scopeId, input.conversation.conversationId);
                if (pacingRule) {
                    // Append right before the final user message so identity/rules stay first and pacing cleanly extends <qq> protocol.
                    const insertIndex = Math.max(0, messages.length - 1);
                    messages.splice(insertIndex, 0, Object.freeze({
                        role: 'system',
                        content: pacingRule,
                    }));
                }
            }
            const convPlatform = normalizeMessagingPlatform(input.conversation?.platform);
            if (
                uxNow.socialFeedEnabled === true
                && !input.conversation?.assistantCharacterId
                && SOCIAL_FEED_SUPPORTED_PLATFORMS.includes(convPlatform)
            ) {
                const convFacts = input.scope ? resolveConversationFacts(input.scope, input.conversation) : null;
                const participantNames = convFacts && convFacts.people.length > 0
                    ? convFacts.people.map((person) => asText(person?.formalName, 120)).filter(Boolean)
                    : Object.values(asObject(context.protocolNames?.people)).filter(Boolean);
                const socialContext = buildChatPromptSocialFeedContext({
                    scopeId: input.scopeId,
                    platform: convPlatform,
                    participantNames,
                });
                if (socialContext) {
                    const insertIndex = Math.max(0, messages.length - 1);
                    messages.splice(insertIndex, 0, Object.freeze({
                        role: 'system',
                        content: socialContext,
                    }));
                }
            }
            return {
                messages: Object.freeze(messages),
                references: {
                    [input.conversation.kind === 'group' ? 'G1' : 'P1']: input.conversation.conversationId,
                },
                personReferences: context.personReferences,
                messageReferences: context.messageReferences,
                visibleMessageRefs: context.visibleMessageRefs,
                stickerReferences: context.stickerReferences,
                stickerDescriptions: context.stickerDescriptions,
                protocolNames: context.protocolNames,
            };
        },
        commitManualActions(input) {
            return actionService.execute(input);
        },
        async afterManualError(input) {
            if (!input.scopeSession?.isReady?.()) return;
            await notifySubscribers(input.scopeId, {
                reason: 'request-failed',
                conversationId: input.conversationId,
            });
        },
        async afterManualMutation(input) {
            const conversationIds = [input.conversationId, ...asArray(input.actionResult?.createdConversationIds)];
            const uxNow = getGlobalUxSettings();
            const pacingActive = uxNow.pacingEnabled === true;
            const liveStatusActive = uxNow.liveStatusWorldbookEnabled === true;
            const canChime = uxNow.notificationSoundEnabled === true && uxNow.dndMuted !== true;
            if (input.kind !== 'user-message' && input.actionResult && (pacingActive || liveStatusActive || canChime)) {
                const applied = asArray(input.actionResult.applied);
                const unreadAct = applied.find((a) => a?.type === 'unread');
                const readAct = applied.find((a) => a?.type === 'read');
                const paceAct = applied.find((a) => a?.type === 'pace');
                const msgList = await repository.listMessages(input.scopeId, input.conversationId).catch(() => []);
                const latestSelf = pacingActive
                    ? msgList.filter((m) => m.senderId === SELF_ID).sort((a, b) => b.sequence - a.sequence)[0]
                    : null;
                const newIds = new Set(applied.filter((a) => a?.type === 'message' && a.messageId).map((a) => a.messageId));
                const replyMessages = msgList.filter((m) => newIds.has(m.messageId));
                if (pacingActive) {
                    if (unreadAct) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'unread',
                            statusText: unreadAct.statusText,
                            deferTurns: unreadAct.deferTurns,
                            storyTime: input.storyTime,
                            latestSelfSeq: latestSelf?.sequence || 0,
                        });
                    } else if (readAct) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'read',
                            storyTime: input.storyTime,
                            latestSelfSeq: latestSelf?.sequence || 0,
                        });
                    } else if (replyMessages.length) {
                        applyReplyPacingResult(input.scopeId, input.conversationId, {
                            outcome: 'reply',
                            tier: paceAct?.tier || 'normal',
                            statusText: paceAct?.statusText || '',
                            replyMessages,
                            storyTime: input.storyTime,
                            latestSelfSeq: latestSelf?.sequence || 0,
                        });
                    }
                }
                if (replyMessages.length && (liveStatusActive || canChime)) {
                    const isCurrentlyOpen = openedConversationByScope.get(input.scopeId) === input.conversationId;
                    const convObj = await repository.getConversation(input.scopeId, input.conversationId).catch(() => null);
                    if (liveStatusActive) {
                        const floorNow = getCurrentStoryFloor();
                        if (isCurrentlyOpen) {
                            const mentionedSelf = Boolean(
                                convObj?.kind === 'group'
                                && replyMessages.some((m) => (
                                    (Array.isArray(m?.mentionIds) && m.mentionIds.includes(SELF_ID))
                                    || m?.mentionAll === true
                                )),
                            );
                            patchConversationActivity(input.scopeId, input.conversationId, {
                                readUnrepliedFloor: floorNow,
                                readUnrepliedMentionedSelf: mentionedSelf,
                                deferredFloor: null,
                            });
                        } else {
                            patchConversationActivity(input.scopeId, input.conversationId, {
                                arrivedFloor: floorNow,
                                arrivedStoryTime: input.storyTime || getStoryTime(),
                                readUnrepliedFloor: null,
                                deferredFloor: null,
                            });
                        }
                    }
                    if (!isCurrentlyOpen && canChime && convObj) {
                        playPlatformNotificationChime(convObj.platform, {
                            conversationMuted: getConvPrefs(input.scopeId, input.conversationId).muted === true,
                        });
                    }
                }
            }
            await markIncomingActionMessagesUnread({
                scopeId: input.scopeId,
                scopeSession: input.scopeSession,
                conversationIds,
                actionResult: input.actionResult,
            });
            await syncConversations({
                scopeId: input.scopeId,
                scopeSession: input.scopeSession,
                conversationIds,
                storyTime: input.storyTime,
            });
            if (liveStatusActive && input.kind === 'user-message' && input.conversationId) {
                patchConversationActivity(input.scopeId, input.conversationId, { readUnrepliedFloor: null });
            }
            if (liveStatusActive) {
                await syncLiveStatusForScope(input.scopeId, {
                    scopeSession: input.scopeSession,
                    storyTime: input.storyTime,
                });
            }
            if (input.scopeSession?.isReady?.()) await notifySubscribers(input.scopeId,
                input.kind === 'user-message'
                    ? { reason: 'manual-message-saved', conversationId: input.conversationId }
                    : {});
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
        async getPromptContext({ scopeId, scopeSession, scope, kind, candidates, runtimeSettings, storyTime }) {
            const people = [...new Set(candidates.flatMap((candidate) => [
                candidate.title,
                ...asArray(candidate.members).map((member) => String(member).replace(/^N\d+：/, '')),
            ]).filter(Boolean))];
            const worldbookConversations = await Promise.all(candidates.map(async (candidate) => {
                const messages = await repository.listMessages(scopeId, candidate.conversationId);
                return {
                    ...candidate,
                    messages: formatWorldbookHistory(messages, candidate.peopleById),
                };
            }));
            const storyMessages = safeRead(() => host.readStoryMessages(), []);
            const worldbookContent = await resolveWorldbookContent({
                scopeId,
                scopeSession,
                hostMessages: storyMessages,
                people,
                conversations: worldbookConversations,
            });
            const proactiveGroupMemory = kind === 'private'
                ? await resolveGroupMemory({
                    scopeId,
                    scope,
                    historyLimit: runtimeSettings.conversationHistoryLimit,
                    knownByPersonId: new Map(candidates.map((candidate) => [
                        candidate.personId,
                        candidate.title,
                    ])),
                })
                : '无';
            const proactivePrivateMemory = kind === 'group'
                ? await resolvePrivateMemory({
                    scopeId,
                    scope,
                    historyLimit: runtimeSettings.conversationHistoryLimit,
                    personIds: new Set(candidates.flatMap((candidate) => asArray(candidate.memberIds))),
                })
                : '无';
            return {
                storyContext: buildQQV2StoryContext(
                    storyMessages,
                    runtimeSettings.hostContextTurns,
                    {
                        extractTag: runtimeSettings.hostContextExtractTag,
                        excludeTags: runtimeSettings.hostContextExcludeTags,
                    },
                ),
                worldbookContent,
                proactiveGroupMemory,
                proactivePrivateMemory,
                storyTime,
            };
        },
        async syncWorldbook({ scopeId, scopeSession, conversationIds, actionResult, storyTime, userName }) {
            await markIncomingActionMessagesUnread({ scopeId, scopeSession, conversationIds, actionResult });
            const syncResult = await syncConversations({ scopeId, scopeSession, conversationIds, storyTime, userName });
            await syncLiveStatusForScope(scopeId, { scopeSession, storyTime });
            return syncResult;
        },
    });


    const runProactiveStoryTask = (scopeId, operation) => {
        const previousTask = proactiveStoryTasks.get(scopeId) || Promise.resolve();
        const task = previousTask.catch(() => {}).then(operation);
        proactiveStoryTasks.set(scopeId, task);
        const clearTask = () => {
            if (proactiveStoryTasks.get(scopeId) === task) proactiveStoryTasks.delete(scopeId);
        };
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
            if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
            await runProactiveStoryTask(scopeId, () => enqueuePersistedDueProactive(
                scopeId,
                scopeSession,
                { retryWhenBusy: false },
            ));
        }).catch((error) => {
            if (proactiveRetryTasks.get(scopeId)?.token === retryToken) {
                proactiveRetryTasks.delete(scopeId);
            }
            options.logger?.warn?.({
                action: 'proactive.retry.failed',
                message: 'QQ 主动回复等待请求队列空闲后补跑失败',
                error,
                context: { scopeId },
            });
        });
        proactiveRetryTasks.set(scopeId, { token: retryToken, task: retryTask });
    };

    const proactiveRandom = typeof options.random === 'function' ? options.random : Math.random;

    const pickProactiveTargetTurns = (minTurns, maxTurns) => {
        if (minTurns >= maxTurns) return minTurns;
        const roll = Math.min(0.999999, Math.max(0, Number(proactiveRandom()) || 0));
        return minTurns + Math.floor(roll * (maxTurns - minTurns + 1));
    };

    const resolveActiveProactiveTarget = (settings, progress) => {
        const turns = resolveProactiveTurnsFields(settings);
        const minTurns = turns.minTurns ?? turns.everyTurns;
        const maxTurns = turns.maxTurns ?? turns.everyTurns;
        if (minTurns >= maxTurns) {
            return { minTurns, maxTurns, activeTarget: minTurns, hasRange: false };
        }
        const savedTarget = Number(progress?.targetTurns);
        const activeTarget = Number.isInteger(savedTarget) && savedTarget >= minTurns && savedTarget <= maxTurns
            ? savedTarget
            : pickProactiveTargetTurns(minTurns, maxTurns);
        return { minTurns, maxTurns, activeTarget, hasRange: true };
    };

    async function enqueuePersistedDueProactive(scopeId, scopeSession, { retryWhenBusy = true } = {}) {
        if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
        const [progress, settings] = await Promise.all([
            repository.getProactiveProgress(scopeId),
            proactiveService.getState(scopeId, { scopeSession }),
        ]);
        if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
        const { minTurns, maxTurns, activeTarget, hasRange } = resolveActiveProactiveTarget(settings, progress);
        const counter = Number.isInteger(Number(progress?.counter))
            ? Math.max(0, Number(progress.counter))
            : 0;
        if (settings?.enabled !== true || !Number.isInteger(activeTarget) || activeTarget <= 0 || counter < activeTarget) {
            return;
        }

        const enqueueResult = await proactiveService.enqueueProactiveCycle({ scopeId, scopeSession });
        if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
        options.logger?.debug?.({
            action: 'proactive.enqueue.result',
            message: enqueueResult?.queued === true ? 'QQ 主动回复已进入请求队列' : 'QQ 主动回复暂未进入请求队列',
            context: {
                scopeId,
                counter,
                everyTurns: activeTarget,
                minTurns,
                maxTurns,
                queued: enqueueResult?.queued === true,
                skipped: asText(enqueueResult?.skipped, 80),
            },
        });
        if (enqueueResult?.queued !== true) {
            if (retryWhenBusy
                && ['manual-pending', 'proactive-pending'].includes(asText(enqueueResult?.skipped, 80))) {
                schedulePendingProactiveRetry(scopeId);
            }
            return;
        }

        const remainingCounter = Math.max(0, counter - activeTarget);
        const nextTarget = hasRange ? pickProactiveTargetTurns(minTurns, maxTurns) : null;
        await repository.updateProactiveProgress(scopeId, {
            counter: remainingCounter,
            targetTurns: nextTarget,
        }, { scopeSession });
        if (remainingCounter >= (nextTarget || minTurns)) {
            schedulePendingProactiveRetry(scopeId);
        }
    }

    const scheduleProactiveStoryReply = (facts) => {
        const scopeId = asText(facts?.scope?.scopeId, 512);
        const scopeSession = facts?.scopeSession;
        if (!scopeId || scopeSession?.isReady?.() !== true) return Promise.resolve();
        const storyMessages = asArray(facts?.storyMessages);
        const messageId = asText(facts?.messageId, 180);
        const receivedMessage = storyMessages.find((message) => (
            asText(message?.messageId, 180) === messageId
        ));
        if (!isEligibleStoryReply(receivedMessage)) return Promise.resolve();
        const storyMessageKey = [
            messageId,
            storyMessages.length,
            countEligibleStoryAiFloors(storyMessages),
        ].join(':');
        return runProactiveStoryTask(scopeId, async () => {
            if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
            const progress = await repository.getProactiveProgress(scopeId);
            if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
            if (asText(progress?.lastStoryMessageKey, 512) === storyMessageKey) return;
            const uxNow = getGlobalUxSettings();
            const needsStoryFloor = uxNow.pacingEnabled === true
                || uxNow.liveStatusWorldbookEnabled === true;
            const storyFloorNow = needsStoryFloor
                ? (getCurrentStoryFloor() || countEligibleStoryAiFloors(storyMessages))
                : 0;
            if (uxNow.pacingEnabled === true) {
                const deferredDue = listDeferredConversations(scopeId)
                    .filter((item) => storyFloorNow >= Number(item.presence?.deferred?.unlockAtFloor || 0));
                for (const item of deferredDue) {
                    patchConversationPresence(scopeId, item.conversationId, {
                        status: 'online',
                        statusText: '刚刚上线',
                        deferred: null,
                    });
                    if (uxNow.liveStatusWorldbookEnabled === true) {
                        patchConversationActivity(scopeId, item.conversationId, { deferredFloor: null });
                    }
                    try {
                        await requestService.retry({ scopeId, conversationId: item.conversationId });
                    } catch { /* ignore if nothing pending */ }
                }
            }
            if (uxNow.liveStatusWorldbookEnabled === true) {
                await syncLiveStatusForScope(scopeId, {
                    scopeSession,
                    currentFloor: storyFloorNow,
                    storyTime: getStoryTime(),
                });
            }
            if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
            const settings = await proactiveService.getState(scopeId, { scopeSession });
            if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
            if (settings?.enabled !== true) {
                await repository.updateProactiveProgress(scopeId, {
                    lastStoryMessageKey: storyMessageKey,
                }, { scopeSession });
                return;
            }
            const { minTurns, maxTurns, activeTarget, hasRange } = resolveActiveProactiveTarget(settings, progress);
            if (!Number.isInteger(activeTarget) || activeTarget <= 0) return;
            const currentCounter = Number.isInteger(Number(progress?.counter))
                ? Math.max(0, Number(progress.counter))
                : 0;
            const nextCounter = currentCounter + 1;
            await repository.updateProactiveProgress(scopeId, {
                counter: nextCounter,
                lastStoryMessageKey: storyMessageKey,
                targetTurns: hasRange ? activeTarget : null,
            }, { scopeSession });
            options.logger?.debug?.({
                action: 'proactive.counter.advanced',
                message: 'QQ 主动回复轮次已推进',
                context: {
                    scopeId,
                    messageId,
                    counter: nextCounter,
                    everyTurns: activeTarget,
                    minTurns,
                    maxTurns,
                    due: nextCounter >= activeTarget,
                },
            });
            if (!scopeSessionIsCurrent(scopeSession) || scopeSession?.isReady?.() !== true) return;
            if (nextCounter >= activeTarget) {
                await enqueuePersistedDueProactive(scopeId, scopeSession);
            }
        });
    };
    const clearScopeRuntimeState = (scopeId) => {
        proactiveStoryTasks.delete(scopeId);
        proactiveRetryTasks.delete(scopeId);
        openedConversationByScope.delete(scopeId);
        revokeMediaRenderLeasesForScope(scopeId);
    };

    const finalizeHostScopeDeletion = async (scopeId) => {
        const projection = await runWorldbookMutation(() => removeInactiveScopeProjections(scopeId));
        if (projection?.status !== 'removed') return { status: 'pending', scopeId };
        const socialImagePaths = listSocialPosts(scopeId)
            .map((post) => asText(post?.generatedImagePath, 2048))
            .filter(Boolean);
        const deletion = await repository.deleteScope(scopeId);
        await deleteUxScopeState(scopeId).catch((error) => {
            options.logger?.warn?.('[QQ v2] deleteUxScopeState failed', { scopeId, error });
        });
        clearScopeRuntimeState(scopeId);
        await deleteStoredImages([
            ...asArray(deletion?.releasedGeneratedImagePaths),
            ...socialImagePaths,
        ]);
        return { status: 'deleted', scopeId };
    };

    const retryPendingHostScopeDeletions = async () => {
        const pendingScopeIds = typeof repository.listPendingHostDeletionScopeIds === 'function'
            ? await repository.listPendingHostDeletionScopeIds()
            : [];
        const results = [];
        const activeScopeId = currentScopeId();
        for (const scopeId of pendingScopeIds) {
            if (scopeId === activeScopeId) continue;
            results.push(await finalizeHostScopeDeletion(scopeId));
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
                    scopeId: scope.scopeId,
                    scopeSession: currentSession,
                    userName: getUserName(),
                    storyTime: getStoryTime(),
                }), { scopeSession, allowTransition: true });
            }
            const uxOnScope = getGlobalUxSettings();
            if (uxOnScope.liveStatusWorldbookEnabled === true) {
                await syncLiveStatusForScope(scope.scopeId, {
                    scopeSession,
                    forceCleanup: true,
                });
            }
            if (uxOnScope.socialFeedEnabled === true && uxOnScope.socialFeedSyncWorldbook === true) {
                await syncSocialFeedForScope(scope.scopeId, {
                    scopeSession,
                    allowTransition: true,
                });
            }
        },
        async onScopeReady(scopeSession) {
            if (!scopeSession?.isReady?.()) return;
            await notifySubscribers(scopeSession.scopeId);
            await runProactiveStoryTask(scopeSession.scopeId, () => enqueuePersistedDueProactive(
                scopeSession.scopeId,
                scopeSession,
            ));
        },
        async onMessageReceived(facts) {
            await scheduleProactiveStoryReply(facts);
        },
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
            revokeAllMediaRenderLeases();
            revokeAllStickerRenderLeases();
            revokeAllPreviewRenderLeases();
            void stateStore.close?.();
        },
    });

    const resolveDeletedHostScope = async (fact, metadata) => {
        const resolution = resolveDeletedQQV2Scope(fact, metadata);
        if (resolution.status !== 'ambiguous') return resolution;
        if (fact.hostType !== 'character' || typeof host.listCharacterChatFiles !== 'function') {
            return { ...resolution, status: 'unresolved', reason: 'candidate-chat-list-unavailable' };
        }

        const hostIds = [...new Set(resolution.candidates.map((candidate) => candidate.hostId))];
        const lookups = await Promise.all(hostIds.map((candidateHostId) => (
            host.listCharacterChatFiles(candidateHostId)
        )));
        if (lookups.some((lookup) => lookup?.status !== 'resolved')) {
            return { ...resolution, status: 'unresolved', reason: 'candidate-chat-list-failed', lookups };
        }

        const remainingFilesByHost = new Map(lookups.map((lookup) => [
            lookup.hostId,
            new Set(asArray(lookup.chatFiles).map((chatFile) => asText(chatFile, 512))),
        ]));
        const missingCandidates = resolution.candidates.filter((candidate) => (
            !remainingFilesByHost.get(candidate.hostId)?.has(fact.deletedChatId)
        ));
        if (missingCandidates.length !== 1) {
            return {
                ...resolution,
                status: 'unresolved',
                reason: missingCandidates.length === 0
                    ? 'deleted-chat-still-present'
                    : 'multiple-deleted-candidates',
                lookups,
                missingCandidateScopeIds: missingCandidates.map((candidate) => candidate.scopeId),
            };
        }
        return {
            ...resolution,
            status: 'matched',
            match: 'verified-missing-from-host',
            scope: missingCandidates[0],
            lookups,
        };
    };

    const deleteHostScope = async (kind, deletion) => {
        const deletedChatId = deletion && typeof deletion === 'object'
            ? deletion.deletedChatId
            : deletion;
        const hostId = deletion && typeof deletion === 'object' ? deletion.hostId : '';
        const metadata = await repository.listHostMetadata();
        const fact = createHostChatDeletedFact(kind, deletedChatId, { hostId });
        if (fact.hostType === 'group') {
            return { status: 'skipped', reason: 'group-delete-not-confirmed' };
        }
        const resolution = await resolveDeletedHostScope(fact, metadata);
        if (resolution.status !== 'matched') return resolution;

        const scopeId = resolution.scope.scopeId;
        await repository.markScopeHostDeletionPending?.(scopeId, true);
        const conversations = await repository.listConversations(scopeId);
        await Promise.all(conversations.map((conversation) => requestService.cancelConversation?.({
            scopeId,
            conversationId: conversation.conversationId,
        })));
        proactiveService.cancelScope?.({ scopeId });
        inactiveProjectionScopeIds.add(scopeId);
        return finalizeHostScopeDeletion(scopeId);
    };

    const getReadContext = () => {
        const status = lifecycle.getStatus();
        return {
            phase: status.phase,
            context: currentContext(host, status.phase === 'destroyed' ? null : lifecycle.getActiveScope()),
        };
    };

    let snapshotReadPromise = null;
    const readSnapshot = async () => {
        const status = lifecycle.getStatus();
        if (status.phase === 'destroyed') {
            return { phase: 'destroyed', context: currentContext(host, null), globalSettings: defaultGlobalSettings() };
        }
        const scope = lifecycle.getActiveScope();
        if (!scope?.scopeId) {
            return { phase: status.phase, context: currentContext(host, null), globalSettings: defaultGlobalSettings() };
        }
        const scopeSession = captureScopeSession(scope.scopeId);
        const saved = await repository.getScope(scope.scopeId);
        const runtimeSettings = await resolveRuntimeSettings(scope.scopeId, saved, { scopeSession });
        // Whether a voice key exists is storage state, never a stored setting.
        const voiceApiKeySaved = Boolean(asText(await safeReadAsync(readVoiceApiKey, '')));
        return {
            phase: status.phase,
            context: currentContext(host, scope),
            globalSettings: cloneGlobalSettings({
                ...saved?.settings,
                ...runtimeSettings,
                voice: { ...(runtimeSettings?.voice || {}), apiKeySaved: voiceApiKeySaved },
            }),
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

    const application = {
        async initialize() {
            try {
                await defaultImageLibrary.ensureInstalled();
            } catch (error) {
                options.logger?.warn?.('[QQ v2] 默认图片资料初始化失败，将在下次启动重试', error);
            }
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
        subscribeProactiveActivity(listener) {
            return requestService.subscribeProactiveActivity?.(listener) || (() => {});
        },
        getStatus: () => lifecycle.getStatus(),
        getReadContext,
        getSnapshot,
        listStickers,
        async listSharedResources() {
            const listImageGenerationPresets = typeof resources.listImageGenerationPresets === 'function'
                ? resources.listImageGenerationPresets.bind(resources)
                : async () => [];
            const [storedApiPresets, promptPresets, imageGenerationPresets, stickers] = await Promise.all([
                resources.listApiPresets(),
                resources.listPromptPresets(),
                listImageGenerationPresets(),
                resources.listStickers(),
            ]);
            const apiPresets = [...storedApiPresets];
            const databaseApi = safeRead(getDatabaseApi, null);
            if (typeof databaseApi?.callAI === 'function') {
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
        async exportContactPack({ scopeId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            return contactPacks.exportPack({ scopeId: normalizedScopeId });
        },
        previewContactPack: ({ source } = {}) => contactPacks.previewPack(source),
        async importContactPack({ scopeId, source } = {}) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await contactPacks.importPack({
                scopeId: normalizedScopeId,
                source,
                operationOptions: { scopeSession },
            });
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async acquireStickerRender({ stickerId }) {
            const normalizedStickerId = asText(stickerId, 256);
            if (!normalizedStickerId) return null;
            if (!objectUrlApi) {
                const error = new Error('QQ sticker render URL is unavailable in the current runtime');
                error.code = 'sticker_render_unavailable';
                throw error;
            }
            const blob = await resources.getStickerBlob(normalizedStickerId);
            if (!blob) return null;
            const url = objectUrlApi.createObjectURL(blob);
            const leaseId = nextStickerRenderLeaseId();
            stickerRenderLeases.set(leaseId, { stickerId: normalizedStickerId, url });
            return { stickerId: normalizedStickerId, leaseId, url };
        },
        async releaseStickerRender({ leaseId }) {
            return revokeStickerRenderLease(asText(leaseId, 256));
        },
        saveSticker: ({ sticker } = {}) => resources.saveSticker(asObject(sticker)),
        saveStickers: ({ stickers } = {}) => resources.saveStickers(asArray(stickers).map(asObject)),
        moveSticker: ({ stickerId, targetIndex } = {}) => resources.moveSticker(
            asText(stickerId, 256),
            Number(targetIndex),
        ),
        deleteSticker: ({ stickerId } = {}) => resources.deleteSticker(asText(stickerId, 256)),
        deleteStickers: ({ stickerIds } = {}) => resources.deleteStickers(
            asArray(stickerIds).map((stickerId) => asText(stickerId, 256)),
        ),
        savePromptPreset: ({ preset } = {}) => resources.savePromptPreset(asObject(preset)),
        exportPromptPreset: ({ promptPresetId } = {}) => resources.exportPromptPreset(asText(promptPresetId, 256)),
        exportAllPromptPresets: () => resources.exportAllPromptPresets(),
        importPromptPresets: ({ source } = {}) => resources.importPromptPresets(source),
        importImageGenerationPresets: ({ source } = {}) => resources.importImageGenerationPresets(source),
        exportImageGenerationPreset: ({ imageGenerationPresetId } = {}) => resources.exportImageGenerationPreset(
            asText(imageGenerationPresetId, 256),
        ),
        deleteImageGenerationPreset: ({ imageGenerationPresetId } = {}) => resources.deleteImageGenerationPreset(
            asText(imageGenerationPresetId, 256),
        ),
        restoreBuiltInPromptPreset: ({ promptPresetId } = {}) => resources.restoreBuiltInPromptPreset(
            asText(promptPresetId, 256),
        ),
        restoreAllBuiltInPromptPresets: () => resources.restoreAllBuiltInPromptPresets(),
        async deletePromptPreset({ promptPresetId } = {}) {
            const id = asText(promptPresetId, 256);
            const deleted = await resources.deletePromptPreset(id);
            if (!deleted) return false;
            await clearDeletedPresetReferences(id, [
                'assistantReplyPresetId',
                'privateReplyPresetId',
                'privateProactivePresetId',
                'groupReplyPresetId',
                'groupProactivePresetId',
                'groupReplyPresetId',
                'groupProactivePresetId',
            ]);
            return true;
        },
        saveApiPreset: ({ preset } = {}) => resources.saveApiPreset(asObject(preset)),
        async deleteApiPreset({ apiPresetId } = {}) {
            const id = asText(apiPresetId, 256);
            const deleted = await resources.deleteApiPreset(id);
            if (!deleted) return false;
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
                if (openedConversationByScope.get(target.scopeId) === target.conversationId) openedConversationByScope.delete(target.scopeId);
            }
            await revokeMissingMediaRenderLeases(scopeId).catch(() => {});
            await deleteStoredImages(result.releasedGeneratedImagePaths);
            await notifySubscribers(scopeId);
            return result;
        },
        async listAssistantCharacters() { return repository.listAssistantCharacters(); },
        async saveAssistantCharacter({ scopeId, characterId, patch }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const id = await ensureScope(scopeId, null, { scopeSession });
            const targets = await repository.listAssistantConversationTargets(characterId);
            for (const target of targets) await requestService.cancelConversation(target);
            const result = await repository.saveAssistantCharacter(id, characterId, patch, { scopeSession });
            await notifySubscribers(id, { reason: 'assistant-character-changed' });
            return result;
        },
        async openAssistant({ scopeId, ...input }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const id = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.openAssistant(id, input, { scopeSession });
            await notifySubscribers(id);
            return result;
        },
        async listConversations({ scopeId }) {
            return queryExistingScope(scopeId, [], async (normalizedScopeId) => {
                const summaries = await repository.listConversationSummaries(normalizedScopeId);
                return summaries.map((summary) => conversationForRead(normalizedScopeId, summary));
            });
        },
        async getConversation({ scopeId, conversationId }) {
            return queryExistingScope(scopeId, null, async (normalizedScopeId) => {
                const summary = await repository.getConversationSummary(normalizedScopeId, conversationId);
                return conversationForRead(normalizedScopeId, summary);
            });
        },
        async getChatContext({ scopeId, conversationId }) {
            const scopeSession = captureScopeSession(scopeId);
            return queryExistingScope(scopeId, null, async (normalizedScopeId) => {
                assertOptionalCurrentScopeSession(scopeSession);
                const [data, settings, library] = await Promise.all([
                    repository.getChatContextData(normalizedScopeId, conversationId),
                    globalRuntimeSettings.get(normalizedScopeId, { scopeSession }),
                    safeReadAsync(() => resources.listVoiceEntries(), null),
                ]);
                assertOptionalCurrentScopeSession(scopeSession);
                if (!data) return null;
                return {
                    conversation: conversationForRead(normalizedScopeId, data.summary),
                    profile: data.selfProfile,
                    settings: {
                        sendButtonEnabled: settings.sendButtonEnabled === true,
                        worldbook: { enabled: settings.worldbook?.enabled === true },
                    },
                    bindings: voiceBindingsForRead(data.selfProfile, data.people, library || [],
                        currentContext(host, null).user.name),
                };
            });
        },
        async findMessagePage({ scopeId, conversationId, beforeSequence, fromSequence, limit = 50 }) {
            return queryExistingScope(scopeId, null, (normalizedScopeId) => (
                repository.findMessagePage(normalizedScopeId, conversationId, { beforeSequence, fromSequence, limit })
            ));
        },
        async listMessages({ scopeId, conversationId, beforeSequence, fromSequence, limit = 50 }) {
            const empty = { items: [], hasMore: false, nextBeforeSequence: null };
            return queryExistingScope(scopeId, empty, async (normalizedScopeId) => {
                return repository.listMessagePage(normalizedScopeId, conversationId, { beforeSequence, fromSequence, limit });
            });
        },
        async getPerson({ scopeId, personId }) {
            return queryExistingScope(scopeId, null, (normalizedScopeId) => (
                repository.getPerson(normalizedScopeId, personId)
            ));
        },
        async getCurrentProfile({ scopeId }) {
            return queryExistingScope(scopeId, null, (normalizedScopeId) => (
                repository.getCurrentProfile(normalizedScopeId)
            ));
        },
        async listImageLibraryAssets({ scopeId, library }) {
            return queryExistingScope(scopeId, [], (normalizedScopeId) => (
                repository.listImageLibraryAssets(normalizedScopeId, library)
            ));
        },
        async getMedia({ scopeId, assetId }) {
            return queryExistingScope(scopeId, null, (normalizedScopeId) => (
                repository.getMediaAsset(normalizedScopeId, assetId)
            ));
        },
        async acquireMediaRender({ scopeId, assetId }) {
            const normalizedScopeId = asText(scopeId, 512);
            if (!normalizedScopeId) return null;
            const asset = await queryExistingScope(normalizedScopeId, null, (currentScopeId) => (
                repository.getMediaAsset(currentScopeId, asText(assetId, 256))
            ));
            if (!asset?.blob) return null;
            if (!objectUrlApi) {
                const error = new Error(t("QQ 媒体渲染地址在当前运行环境不可用"));
                error.code = 'media_render_unavailable';
                throw error;
            }

            let url;
            try {
                url = objectUrlApi.createObjectURL(asset.blob);
            } catch (cause) {
                const error = new Error(t("QQ 媒体渲染地址创建失败"));
                error.code = 'media_render_unavailable';
                error.cause = cause;
                throw error;
            }
            const leaseId = nextMediaRenderLeaseId();
            mediaRenderLeases.set(leaseId, {
                scopeId: normalizedScopeId,
                assetId: asText(asset.assetId, 256),
                url,
            });
            return {
                assetId: asText(asset.assetId, 256),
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
            const normalizedScopeId = asText(scopeId, 512);
            const normalizedLeaseId = asText(leaseId, 256);
            const lease = mediaRenderLeases.get(normalizedLeaseId);
            if (!lease || lease.scopeId !== normalizedScopeId) return false;
            return revokeMediaRenderLease(normalizedLeaseId);
        },
        async getRequestState({ scopeId, conversationId }) {
            const idle = { phase: 'idle', pendingUserMessageCount: 0, error: '' };
            return queryExistingScope(scopeId, idle, async (normalizedScopeId) => {
                const conversation = await repository.getConversation(normalizedScopeId, conversationId);
                if (!conversation) return idle;
                return requestService.getConversationState(normalizedScopeId, conversationId);
            });
        },
        async getUnreadState({ scopeId }) {
            const empty = { total: 0, byConversationId: {} };
            return queryExistingScope(scopeId, empty, async (normalizedScopeId) => {
                const conversations = await repository.listConversations(normalizedScopeId);
                const byConversationId = Object.fromEntries(conversations
                    .map((conversation) => [
                        conversation.conversationId,
                        Number(conversation.unreadCount) || 0,
                    ]));
                return {
                    total: Object.values(byConversationId).reduce((sum, count) => sum + count, 0),
                    byConversationId,
                };
            });
        },
        async openConversation({ scopeId, conversationId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            const beforeConv = await repository.getConversation(normalizedScopeId, asText(conversationId, 256));
            assertReadyScopeSession(scopeSession);
            const result = await repository.openConversation(
                normalizedScopeId,
                asText(conversationId, 256),
                { scopeSession },
            );
            assertReadyScopeSession(scopeSession);
            openedConversationByScope.set(normalizedScopeId, result.conversationId);
            assertReadyScopeSession(scopeSession);
            if (getGlobalUxSettings().liveStatusWorldbookEnabled) {
                const messages = await repository.listMessages(normalizedScopeId, result.conversationId).catch(() => []);
                const lastNonSystem = [...messages].reverse().find(
                    (m) => m && m.senderType !== 'system' && m.senderId !== '__system__',
                );
                const lastIsNpc = Boolean(lastNonSystem && lastNonSystem.senderType !== 'self' && lastNonSystem.senderId !== SELF_ID);
                if (lastIsNpc && Number(beforeConv?.unreadCount || 0) > 0) {
                    const mentionedSelf = Boolean(
                        beforeConv?.kind === 'group'
                        && ((Array.isArray(lastNonSystem.mentionIds) && lastNonSystem.mentionIds.includes(SELF_ID))
                            || lastNonSystem.mentionAll === true),
                    );
                    patchConversationActivity(normalizedScopeId, result.conversationId, {
                        readUnrepliedFloor: getCurrentStoryFloor(),
                        readUnrepliedMentionedSelf: mentionedSelf,
                    });
                }
                if (Number(beforeConv?.unreadCount || 0) > 0) {
                    void syncConversations({
                        scopeId: normalizedScopeId,
                        scopeSession,
                        conversationIds: [result.conversationId],
                    }).catch(() => {});
                    void syncLiveStatusForScope(normalizedScopeId, { scopeSession });
                }
            }
            await notifySubscribers(normalizedScopeId, {
                reason: 'conversation-opened',
                conversationId: result.conversationId,
            });
            return result;
        },
        async closeConversation({ scopeId, conversationId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertReadyScopeSession(scopeSession);
            const normalizedConversationId = asText(conversationId, 256);
            const openedConversationId = openedConversationByScope.get(normalizedScopeId) || '';
            if (!normalizedConversationId || openedConversationId === normalizedConversationId) {
                openedConversationByScope.delete(normalizedScopeId);
            }
            return {
                conversationId: normalizedConversationId || openedConversationId,
                closed: !normalizedConversationId || openedConversationId === normalizedConversationId,
            };
        },
        async saveMedia({ scopeId, media = {} }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const source = asObject(media);
            if (asText(source.conversationId, 256)) {
                assertConversationWritable(normalizedScopeId, source.conversationId);
            }
            assertReadyScopeSession(scopeSession);
            return repository.saveScopeAsset(normalizedScopeId, source, { scopeSession });
        },
        async updateCurrentProfile({ scopeId, profile = {} }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.updateCurrentProfile(normalizedScopeId, asObject(profile), { scopeSession });
            await revokeMissingMediaRenderLeases(normalizedScopeId);
            await notifySubscribers(normalizedScopeId, { reason: 'current-profile-changed' });
            return result;
        },
        async saveImageLibraryAsset({ scopeId, library, blob, mimeType = '' }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const asset = await repository.saveImageLibraryAsset(
                normalizedScopeId,
                { library, blob, mimeType },
                { scopeSession },
            );
            await notifySubscribers(normalizedScopeId, { reason: 'image-library-asset-saved' });
            return asset;
        },
        async saveImageLibraryAssets({ scopeId, assets = [] }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const saved = await repository.saveImageLibraryAssets(
                normalizedScopeId,
                asArray(assets).map(asObject),
                { scopeSession },
            );
            await notifySubscribers(normalizedScopeId);
            return saved;
        },
        async deleteImageLibraryAssets({ scopeId, assetIds }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.deleteImageLibraryAssets(normalizedScopeId, assetIds, { scopeSession });
            await revokeMissingMediaRenderLeases(normalizedScopeId);
            await notifySubscribers(normalizedScopeId, { reason: 'image-library-assets-deleted' });
            return result;
        },
        async updatePrivateProfile({ scopeId, conversationId, profile = {} }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getPrivateConversation(normalizedScopeId, conversationId);
            const result = await repository.updatePrivateProfile(
                normalizedScopeId,
                asText(conversationId, 256),
                asObject(profile),
                { scopeSession },
            );
            const conversation = await application.getConversation({
                scopeId: normalizedScopeId,
                conversationId: result.conversation.conversationId,
            });
            await revokeMissingMediaRenderLeases(normalizedScopeId);
            await notifySubscribers(normalizedScopeId, { reason: 'private-profile-changed', conversationId });
            return { person: conversation?.person || result.person, conversation: conversation || result.conversation };
        },
        async removePrivateFriend({ scopeId, conversationId, userName = getUserName(), storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getPrivateConversation(normalizedScopeId, conversationId);
            const result = await repository.removePrivateFriend(normalizedScopeId, asText(conversationId, 256), {
                userName: asText(userName, 120),
                storyTime: asText(storyTime, 128),
            }, { scopeSession });
            await requestService.cancelConversation?.({ scopeId: normalizedScopeId, conversationId });
            await syncLiveStatusForScope(normalizedScopeId, { scopeSession });
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async handleIncomingTransfer({ scopeId, conversationId, messageId, action, storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            const result = await repository.handleIncomingTransfer(
                normalizedScopeId,
                asText(conversationId, 256),
                asText(messageId, 256),
                asText(action, 32),
                asText(storyTime, 128),
                { scopeSession },
            );
            await syncConversations({
                scopeId: normalizedScopeId,
                scopeSession,
                conversationIds: [asText(conversationId, 256)],
                storyTime: asText(storyTime, 128),
            }).catch(() => {});
            if (getGlobalUxSettings().liveStatusWorldbookEnabled === true) {
                patchConversationActivity(normalizedScopeId, asText(conversationId, 256), { readUnrepliedFloor: null });
                await syncLiveStatusForScope(normalizedScopeId, { scopeSession });
            }
            await notifySubscribers(normalizedScopeId, { reason: 'transfer-handled', conversationId });
            return result;
        },
        async updateGroupProfile({ scopeId, conversationId, profile = {} }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            const result = await repository.updateGroupProfile(
                normalizedScopeId,
                asText(conversationId, 256),
                asObject(profile),
                { scopeSession },
            );
            const conversation = await application.getConversation({
                scopeId: normalizedScopeId,
                conversationId: result.conversation.conversationId,
            });
            await revokeMissingMediaRenderLeases(normalizedScopeId);
            await notifySubscribers(normalizedScopeId, { reason: 'group-profile-changed', conversationId });
            return {
                group: conversation?.group || result.group,
                conversation: conversation || result.conversation,
            };
        },
        async manageGroup({
            scopeId,
            groupId,
            action,
            targetPersonId = '',
            duration = '',
            value = '',
            userName = getUserName(),
            storyTime = getStoryTime(),
        }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const group = await repository.manageGroup(normalizedScopeId, {
                groupId: asText(groupId, 256),
                action: asText(action, 64),
                targetPersonId: asText(targetPersonId, 256),
                duration: asText(duration, 64),
                value: asText(value, 256),
                storyTime: asText(storyTime, 128),
            }, { scopeSession });
            if (group?.conversationId) {
                await syncConversations({
                    scopeId: normalizedScopeId,
                    scopeSession,
                    conversationIds: [group.conversationId],
                    userName: asText(userName, 256),
                    storyTime: asText(storyTime, 128),
                });
            }
            await notifySubscribers(normalizedScopeId);
            return group;
        },
        async listWorldbooks({ scopeId }) {
            const scopeSession = captureScopeSession(scopeId);
            if (!scopeSession?.isReady?.()) return [];
            const normalizedScopeId = asText(scopeId, 512);
            if (!normalizedScopeId) return [];
            const names = await worldbookGateway.listBookNames(normalizedScopeId, { scopeSession });
            if (!scopeSession?.isReady?.()) return [];
            return asArray(names).map((bookName) => asText(bookName, 256)).filter(Boolean).map((bookName) => ({
                bookName,
                entryCount: 0,
            }));
        },
        async getProactiveState({ scopeId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            return proactiveService.getState(normalizedScopeId, { scopeSession });
        },
        async configureProactive({ scopeId, settings = {} }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const cleanProactive = pickProactivePatchFields(settings);
            await updateSharedRuntimeSettings(normalizedScopeId, { proactive: cleanProactive }, { scopeSession });
            const result = await proactiveService.getState(normalizedScopeId, { scopeSession });
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async triggerProactive({ scopeId, conversationId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const queue = requestService.getQueueState?.();
            if (queue?.active || queue?.queued?.length) {
                return Object.freeze({ queued: false, skipped: 'request-pending' });
            }
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const conversation = await repository.getConversation(normalizedScopeId, conversationId);
            if (!scopeSessionIsCurrent(scopeSession)) {
                return Object.freeze({ queued: false, skipped: 'scope-session-inactive' });
            }
            if (!conversation) throw new Error(t("会话不存在"));
            if (conversation.assistantCharacterId) {
                return Object.freeze({ queued: false, skipped: 'assistant-unsupported' });
            }
            return proactiveService.enqueueProactiveCycle({
                scopeId: normalizedScopeId,
                scopeSession,
                kind: conversation.kind,
                manual: true,
            });
        },
        async triggerProactiveCycle({ scopeId, kind = '' } = {}) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const queue = requestService.getQueueState?.();
            if (queue?.active || queue?.queued?.length) {
                return Object.freeze({ queued: false, skipped: 'request-pending' });
            }
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            if (!scopeSessionIsCurrent(scopeSession)) {
                return Object.freeze({ queued: false, skipped: 'scope-session-inactive' });
            }
            return proactiveService.enqueueProactiveCycle({
                scopeId: normalizedScopeId,
                scopeSession,
                ...(kind === 'private' || kind === 'group' ? { kind } : {}),
                manual: true,
            });
        },
        async updateGlobalSettings({ scopeId, settings = {}, userName = getUserName(), storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const source = asObject(settings);
            const scalarPatch = runtimeSettingsPatch(source);
            const sharedPatch = {};
            for (const key of [
                'sendButtonEnabled',
                'activeApiPresetId',
                'assistantReplyPresetId',
                'privateReplyPresetId',
                'privateProactivePresetId',
                'groupReplyPresetId',
                'groupProactivePresetId',
                'hostContextTurns',
                'conversationHistoryLimit',
                'hostContextExtractTag',
                'hostContextExcludeTags',
            ]) {
                if (!hasOwn(source, key)) continue;
                sharedPatch[key] = scalarPatch[key];
                delete scalarPatch[key];
            }
            if (hasOwn(source, 'proactive')) {
                sharedPatch.proactive = pickProactivePatchFields(source.proactive);
            }
            // 语音设置跨聊天共享，必须和 proactive 一样走共享设置；写进
            // scope.settings 会被共享默认值盖掉，表现为开关和地址改不动。
            if (hasOwn(source, 'voice')) {
                sharedPatch.voice = asObject(source.voice);
                // 已经进共享补丁，不能再落进按作用域的标量补丁。
                delete scalarPatch.voice;
            }
            if (hasOwn(source, 'worldbook')) {
                const worldbookPatch = pickKnownWorldbookSettings(source.worldbook);
                const previousBookName = asText(
                    (await repository.getWorldbookSettings(normalizedScopeId).catch(() => null))?.bookName,
                    256,
                );
                requireWorldbookMutationResult(await runActiveWorldbookMutation(normalizedScopeId, (scopeSession) => projectionService.setGlobalSettings({
                    scopeId: normalizedScopeId,
                    scopeSession,
                    settings: worldbookPatch,
                    userName: asText(userName, 256),
                    storyTime: asText(storyTime, 128),
                }), { scopeSession }));
                const uxAfterWb = getGlobalUxSettings();
                const syncLiveWb = uxAfterWb.liveStatusWorldbookEnabled === true;
                const syncSocialWb = uxAfterWb.socialFeedEnabled === true && uxAfterWb.socialFeedSyncWorldbook === true;
                if (syncLiveWb || syncSocialWb) {
                    const nextBookName = asText(
                        (await repository.getWorldbookSettings(normalizedScopeId).catch(() => null))?.bookName,
                        256,
                    );
                    if (syncLiveWb) {
                        if (previousBookName && previousBookName !== nextBookName) {
                            await runActiveWorldbookMutation(normalizedScopeId, (activeSession) => projectionService.syncLiveStatusEntry({
                                scopeId: normalizedScopeId,
                                scopeSession: activeSession,
                                bookName: previousBookName,
                                enabled: false,
                                content: '',
                            }), { scopeSession }).catch(() => {});
                        }
                        await syncLiveStatusForScope(normalizedScopeId, { scopeSession, forceCleanup: true });
                    }
                    if (syncSocialWb) {
                        if (previousBookName && previousBookName !== nextBookName) {
                            await runActiveWorldbookMutation(normalizedScopeId, (activeSession) => projectionService.syncSocialFeedEntry({
                                scopeId: normalizedScopeId,
                                scopeSession: activeSession,
                                bookName: previousBookName,
                                enabled: false,
                                content: '',
                            }), { scopeSession }).catch(() => {});
                        }
                        await syncSocialFeedForScope(normalizedScopeId, { scopeSession, forceCleanup: true });
                    }
                }
            }
            if (Object.keys(sharedPatch).length > 0) {
                await updateSharedRuntimeSettings(normalizedScopeId, sharedPatch, { scopeSession });
            }
            if (Object.keys(scalarPatch).length > 0) {
                await updateRuntimeSettings(normalizedScopeId, scalarPatch, { scopeSession });
            }
            const saved = await repository.getScope(normalizedScopeId);
            const runtimeSettings = await resolveRuntimeSettings(normalizedScopeId, saved, { scopeSession });
            assertReadyScopeSession(scopeSession);
            const voiceApiKeySaved = Boolean(asText(await safeReadAsync(readVoiceApiKey, '')));
            const settingsResult = cloneGlobalSettings({
                ...saved?.settings,
                ...runtimeSettings,
                voice: { ...(runtimeSettings?.voice || {}), apiKeySaved: voiceApiKeySaved },
            });
            await notifySubscribers(normalizedScopeId, hasOwn(source, 'voice') ? { reason: 'voice-settings-changed' } : {});
            return settingsResult;
        },
        async setConversationInjection({ scopeId, conversationId, injection = {}, userName = getUserName(), storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            requireWorldbookMutationResult(await runActiveWorldbookMutation(normalizedScopeId, (scopeSession) => projectionService.setConversationInjection({
                scopeId: normalizedScopeId,
                scopeSession,
                conversationId: asText(conversationId, 256),
                injection: asObject(injection),
                userName: asText(userName, 256),
                storyTime: asText(storyTime, 128),
            }), { scopeSession }));
            const injectionResult = (await repository.getConversation(normalizedScopeId, conversationId))?.injection || null;
            await notifySubscribers(normalizedScopeId);
            return injectionResult;
        },
        async setMessageSelectedForInjection({
            scopeId,
            conversationId,
            messageId,
            selected,
            userName = getUserName(),
            storyTime = getStoryTime(),
        }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            requireWorldbookMutationResult(await runActiveWorldbookMutation(normalizedScopeId, (scopeSession) => projectionService.setMessageSelected({
                scopeId: normalizedScopeId,
                scopeSession,
                conversationId: asText(conversationId, 256),
                messageId: asText(messageId, 256),
                selected: selected === true,
                userName: asText(userName, 256),
                storyTime: asText(storyTime, 128),
            }), { scopeSession }));
            const [conversation, messages] = await Promise.all([
                repository.getConversation(normalizedScopeId, conversationId),
                repository.listMessages(normalizedScopeId, conversationId),
            ]);
            const result = {
                message: messages.find((message) => message.messageId === asText(messageId, 256)) || null,
                injection: conversation?.injection || null,
            };
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async setMessagesSelectedForInjection({
            scopeId,
            conversationId,
            messageIds = [],
            selected,
            userName = getUserName(),
            storyTime = getStoryTime(),
        }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            const ids = [...new Set(asArray(messageIds).map((id) => asText(id, 256)).filter(Boolean))];
            requireWorldbookMutationResult(await runActiveWorldbookMutation(normalizedScopeId, (scopeSession) => projectionService.setMessagesSelected({
                scopeId: normalizedScopeId,
                scopeSession,
                conversationId: asText(conversationId, 256),
                messageIds: ids,
                selected: selected === true,
                userName: asText(userName, 256),
                storyTime: asText(storyTime, 128),
            }), { scopeSession }));
            const [conversation, messages] = await Promise.all([
                repository.getConversation(normalizedScopeId, conversationId),
                repository.listMessages(normalizedScopeId, conversationId),
            ]);
            const selectedIds = new Set(ids);
            const result = {
                messages: messages.filter((message) => selectedIds.has(message.messageId)),
                injection: conversation?.injection || null,
            };
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async retryPendingWorldbook({ scopeId, userName = getUserName(), storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const before = await repository.listConversations(normalizedScopeId);
            const pendingIds = before
                .filter((conversation) => (
                    ['private', 'group'].includes(conversation.kind)
                    && conversation.injection?.projection?.pending
                ))
                .map((conversation) => conversation.conversationId);
            await retryPendingConversations({
                scopeId: normalizedScopeId,
                scopeSession,
                userName: asText(userName, 256),
                storyTime: asText(storyTime, 128),
            });
            const after = new Map((await repository.listConversations(normalizedScopeId))
                .map((conversation) => [conversation.conversationId, conversation]));
            const result = {
                syncedConversationIds: pendingIds.filter((conversationId) => !after.get(conversationId)?.injection?.projection?.pending),
                pendingConversationIds: pendingIds.filter((conversationId) => after.get(conversationId)?.injection?.projection?.pending),
            };
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        destroy: () => lifecycle.destroy(),
        // These command methods are intentionally flat application seams for the future Figma UI.
        async createPrivateConversation({ scopeId, ...input }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.createPrivateConversation(normalizedScopeId, input, { scopeSession });
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async updateConversationPlatform({ scopeId, conversationId, platform }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const normalizedConversationId = asText(conversationId, 256);
            const result = await repository.updateConversationPlatform(
                normalizedScopeId,
                normalizedConversationId,
                platform,
                { scopeSession },
            );
            if (result?.changed) {
                await syncConversations({
                    scopeId: normalizedScopeId,
                    scopeSession,
                    conversationIds: [normalizedConversationId],
                    storyTime: getStoryTime(),
                });
            }
            await notifySubscribers(normalizedScopeId, {
                reason: 'conversation-platform-changed',
                conversationId: normalizedConversationId,
            });
            return result;
        },
        async activatePrivateContact({ scopeId, conversationId, ...input }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.activatePrivateContact(
                normalizedScopeId,
                asText(conversationId, 256),
                input,
                { scopeSession },
            );
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async createGroupConversation({ scopeId, ...input }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.createGroupConversation(normalizedScopeId, input, { scopeSession });
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async sendManual({ scopeId, conversationId, message, silent = false }) {
            assertConversationWritable(scopeId, conversationId);
            const conversation = await getConversation(scopeId, conversationId);
            const messageWithStoryTime = {
                ...asObject(message),
                storyTime: asText(message?.storyTime, 128) || getStoryTime(),
            };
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
            const isDeferredOffline = ux.pacingEnabled === true
                && conversation?.kind === 'private'
                && !conversation?.assistantCharacterId
                && Boolean(getConversationPresence(scopeId, conversationId)?.deferred);
            const coalesceDelayMs = ux.pacingEnabled === true ? 2500 : undefined;
            const result = await requestService.sendManual({
                scopeId,
                conversationId,
                message: normalizedMessage,
                silent: silent === true || isDeferredOffline,
                coalesceDelayMs,
            });
            await notifySubscribers(scopeId, { reason: 'manual-send-accepted', conversationId });
            return result;
        },
        async runCallTurn({
            scopeId,
            conversationId = '',
            mode = 'voice',
            phase = 'ring',
            statusHint = '',
            transcript = [],
            userLine = '',
            cameraOn = true,
        } = {}) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const scope = await repository.getScope(normalizedScopeId);
            const conversation = await repository.getConversation(normalizedScopeId, asText(conversationId, 256));
            if (!conversation || conversation.kind !== 'private' || conversation.assistantCharacterId) {
                throw new Error(t("当前会话不支持发起通话"));
            }
            const settings = await resolveRuntimeSettings(normalizedScopeId, scope, { scopeSession });
            const apiPreset = await resolveApiPreset(settings.activeApiPresetId);
            if (!apiPreset) throw new Error(t("请先在设置中配置聊天 API"));
            const history = await repository.listMessages(normalizedScopeId, conversation.conversationId);
            const promptContext = await resolvePromptContext({
                scopeId: normalizedScopeId,
                scopeSession,
                scope,
                conversation,
                history,
                runtimeSettings: settings,
            });
            assertReadyScopeSession(scopeSession);
            const person = await repository.getPerson(normalizedScopeId, conversation.personId);
            const contactName = asText(person?.formalName || conversation.title, 120) || '联系人';
            const recentChatHistory = (Array.isArray(promptContext.history) ? promptContext.history : [])
                .slice(-16)
                .map((item) => (typeof item === 'string' ? item : item?.content || ''))
                .filter(Boolean)
                .join('\n');
            const commonInput = {
                contactName,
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
            const response = await backend.generate({
                preset: apiPreset,
                messages,
                signal: scopeSession.signal,
            });
            assertReadyScopeSession(scopeSession);
            const rawText = asText(response?.content ?? response, 4000);
            if (phase === 'turn') {
                const parsed = parseCallTurnResponse(rawText);
                if (!parsed) throw new Error(t("对方通话响应为空，请重试"));
                return { ok: true, ...parsed };
            }
            const verdict = parseCallRingResponse(rawText);
            if (!verdict) throw new Error(t("通话接听响应为空，请重试"));
            return { ok: true, ...verdict };
        },
        async syncLiveStatusWorldbook({ scopeId, reconcileConversations = false } = {}) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            if (reconcileConversations) {
                await runActiveWorldbookMutation(normalizedScopeId, (activeSession) => projectionService.reconcileScope({
                    scopeId: normalizedScopeId,
                    scopeSession: activeSession,
                    userName: getUserName(),
                    storyTime: getStoryTime(),
                }), { scopeSession }).catch(() => {});
            }
            return syncLiveStatusForScope(normalizedScopeId, {
                scopeSession,
                forceCleanup: reconcileConversations === true,
            });
        },
        async syncSocialFeedWorldbook({ scopeId, forceCleanup = false } = {}) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            return syncSocialFeedForScope(normalizedScopeId, {
                scopeSession,
                forceCleanup: forceCleanup === true,
            });
        },
        async runSocialFeedPrompt({
            scopeId,
            platform = 'wechat',
            candidateConversationIds = [],
            userPrompt = '',
            purpose = 'social-feed',
        } = {}) {
            if (getGlobalUxSettings().socialFeedEnabled !== true) {
                throw new Error('请先开启社交动态功能');
            }
            const normalizedPlatform = normalizeMessagingPlatform(platform);
            const platformLabel = resolveMessagingPlatformLabel(normalizedPlatform);
            const attempt = failureLog.begin({
                scopeId: asText(scopeId, 512),
                source: `${platformLabel} · 社交动态(${asText(purpose, 32) || 'social-feed'})`,
                kind: 'qq',
            });
            try {
                const promptText = asText(userPrompt, 12000);
                if (!promptText) {
                    const err = new Error('社交动态提示词不能为空');
                    err.code = 'messages_missing';
                    throw err;
                }
                const scopeSession = captureReadyScopeSession(scopeId);
                const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
                attempt.scopeId = normalizedScopeId;
                const scope = await repository.getScope(normalizedScopeId);
                assertReadyScopeSession(scopeSession);

                const settings = await resolveRuntimeSettings(normalizedScopeId, scope, { scopeSession });
                assertReadyScopeSession(scopeSession);
                const activeApiPresetId = asText(settings.activeApiPresetId, 256);
                const apiPreset = activeApiPresetId ? await resolveApiPreset(activeApiPresetId) : null;
                if (!apiPreset) {
                    const err = new Error('请先在「QQ、微信设置」中选择 AI API 预设');
                    err.code = 'preset_missing';
                    throw err;
                }
                attempt.model = asText(apiPreset.model, 240);
                attempt.apiKey = asText(apiPreset.apiKey, 8192);

                const requestedIds = new Set(
                    asArray(candidateConversationIds).map((id) => asText(id, 256)).filter(Boolean),
                );
                const platformPrivateConvs = Object.values(asObject(scope?.conversations))
                    .filter((conv) => (
                        conv
                        && conv.kind === 'private'
                        && !conv.assistantCharacterId
                        && conv.status === 'active'
                        && normalizeMessagingPlatform(conv.platform) === normalizedPlatform
                    ))
                    .sort((left, right) => (Number(right.lastSequence) || 0) - (Number(left.lastSequence) || 0));

                const selectedConvs = (requestedIds.size > 0
                    ? platformPrivateConvs.filter((conv) => requestedIds.has(conv.conversationId))
                    : platformPrivateConvs
                ).slice(0, 6);

                const userName = getUserName() || '用户';
                const resolvePersonName = (pid) => asText(scope?.people?.[pid]?.formalName, 120);
                const candidateContexts = [];
                for (const conv of selectedConvs) {
                    const person = scope?.people?.[conv.personId] || null;
                    const formalName = asText(person?.formalName, 120);
                    if (!person || !formalName) continue;
                    const rawMessages = await repository.listMessages(normalizedScopeId, conv.conversationId, { limit: 12 })
                        .catch(() => []);
                    const visibleMessages = asArray(rawMessages)
                        .filter((msg) => (
                            msg
                            && ['text', 'voice', 'image'].includes(msg.type)
                            && msg.senderType !== 'system'
                            && msg.senderId !== '__system__'
                            && msg.isTimeSeparator !== true
                        ))
                        .slice(-3);
                    const summaries = visibleMessages
                        .map((msg) => {
                            const who = (msg.senderId === SELF_ID || msg.senderType === 'self')
                                ? userName
                                : formalName;
                            const body = formatQQV2MessageSemantic(msg, {
                                selfName: userName,
                                resolvePersonName,
                                resolveCallSummary: (callId) => summarizeCallRecordById(normalizedScopeId, callId),
                            });
                            const compact = String(body ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
                            return compact ? `${who}：${compact}` : '';
                        })
                        .filter(Boolean);
                    candidateContexts.push({
                        person,
                        formalName,
                        recentMessages: visibleMessages,
                        summaries,
                    });
                }
                assertReadyScopeSession(scopeSession);

                const storyMessages = safeRead(() => host.readStoryMessages(), []);
                const candidateNames = candidateContexts.map((item) => item.formalName);
                const worldbookConversations = candidateContexts.map((item) => ({
                    messages: formatWorldbookHistory(
                        item.recentMessages,
                        new Map([[item.person.personId, item.person]]),
                    ),
                }));
                const worldbookContent = await resolveWorldbookContent({
                    scopeId: normalizedScopeId,
                    scopeSession,
                    hostMessages: storyMessages,
                    people: candidateNames,
                    conversations: worldbookConversations,
                });
                assertReadyScopeSession(scopeSession);

                const storyContext = buildQQV2StoryContext(storyMessages, settings.hostContextTurns, {
                    extractTag: settings.hostContextExtractTag,
                    excludeTags: settings.hostContextExcludeTags,
                });
                const storyTime = getStoryTime();

                const candidateSection = candidateContexts.length > 0
                    ? candidateContexts.map((item) => {
                        const sig = asText(item.person.signature, 80);
                        const header = sig ? `- ${item.formalName}（签名：${sig}）` : `- ${item.formalName}`;
                        return item.summaries.length > 0
                            ? `${header}｜近期私聊：${item.summaries.join(' / ')}`
                            : header;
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
                if (!scopeSessionIsCurrent(scopeSession)) {
                    throw scopeInactiveError();
                }

                const rawText = asText(response?.content ?? response, 8000);
                attempt.response = rawText;
                attempt.finishReason = asText(response?.finishReason, 128);
                if (!rawText) {
                    const emptyError = new Error('AI 未返回社交动态内容');
                    emptyError.code = 'empty_response';
                    emptyError.failureKind = 'empty';
                    throw emptyError;
                }
                attempt.stage = 'completed';
                return {
                    ok: true,
                    text: rawText,
                    content: rawText,
                    platform: normalizedPlatform,
                    storyTime,
                };
            } catch (error) {
                failureLog.record(attempt, error);
                throw error;
            }
        },
        async generateSocialPostImage({
            scopeId,
            postId,
            authorName = '',
            isSelf = false,
            description = '',
        } = {}) {
            if (!composeCharacterImagePrompt) {
                throw imageGenerationError('QQ 人物提示词服务不可用', 'image_prompt_composer_unavailable');
            }
            if (typeof imageGenerationService?.generateAndStore !== 'function') {
                throw imageGenerationError('生图服务不可用', 'image_generation_unavailable');
            }
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const normalizedPostId = asText(postId, 128);
            const desc = asText(description, 1000);
            if (!normalizedPostId) throw imageGenerationError('动态 ID 不能为空', 'social_post_required');
            if (!desc) throw imageGenerationError('配图描述不能为空', 'image_description_empty');

            const resolvedAuthorName = isSelf === true
                ? (await getPersonaName({ scopeId: normalizedScopeId, postId: normalizedPostId })) || asText(authorName, 120)
                : asText(authorName, 120);
            assertReadyScopeSession(scopeSession);

            const promptResult = await composeCharacterImagePrompt({
                explicitNames: resolvedAuthorName ? [resolvedAuthorName] : [],
                description: desc,
                scanDescription: true,
            });
            const naturalPrompt = asText(
                typeof promptResult === 'string' ? promptResult : promptResult?.prompt,
            );
            if (!naturalPrompt) throw imageGenerationError('最终生图提示词为空', 'image_prompt_empty');
            assertReadyScopeSession(scopeSession);

            const imageGenerationConfig = normalizeImageGenerationSettings(
                safeRead(getImageGenerationConfig, {}),
            );
            let generatedPath = '';
            let committed = false;
            try {
                const generated = asObject(await imageGenerationOrchestrator.generate({
                    naturalPrompt,
                    timeoutMs: imageGenerationConfig.timeoutMs,
                    ...(imageGenerationConfig.promptTranslationEnabled
                        ? {
                            translation: {
                                apiPresetId: imageGenerationConfig.promptTranslationApiPresetId,
                                imageGenerationPresetId: imageGenerationConfig.promptTranslationPresetId,
                            },
                        }
                        : {}),
                    filterSettings: imageGenerationConfig,
                    width: null,
                    height: null,
                    folder: 'yuzi-phone-generated',
                    filename: `social-${normalizedPostId}-${Math.trunc(Number(now()) || Date.now())}`,
                    signal: scopeSession.signal,
                }));
                generatedPath = asText(generated.path, 2048);
                if (generated.ok === false || !generatedPath) {
                    throw imageGenerationError(
                        asText(generated.error?.message || generated.message, 1000) || '图片生成失败',
                        asText(generated.error?.code || generated.status, 128) || 'image_generation_failed',
                    );
                }
                if (!scopeSessionIsCurrent(scopeSession)) {
                    throw scopeInactiveError();
                }
                const existingPost = getSocialPost(normalizedScopeId, normalizedPostId);
                const previousImagePath = asText(existingPost?.generatedImagePath, 2048);
                const updatedPost = existingPost
                    ? updateSocialPostImage(normalizedScopeId, normalizedPostId, generatedPath)
                    : null;
                committed = true;
                if (previousImagePath && previousImagePath !== generatedPath) {
                    await deleteStoredImage(previousImagePath);
                }
                return {
                    postId: normalizedPostId,
                    path: generatedPath,
                    generatedImagePath: generatedPath,
                    previousImagePath,
                    post: updatedPost,
                };
            } catch (error) {
                if (generatedPath && !committed) await deleteStoredImage(generatedPath);
                throw error;
            }
        },
        async translateImagePrompt(input = {}) {
            return resolveImagePromptTranslation(input);
        },
        async generateMessageImage({ scopeId, conversationId, messageId }) {
            if (!composeCharacterImagePrompt) {
                throw imageGenerationError('QQ 人物提示词服务不可用', 'image_prompt_composer_unavailable');
            }
            if (typeof imageGenerationService?.generateAndStore !== 'function') {
                throw imageGenerationError('生图服务不可用', 'image_generation_unavailable');
            }
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const normalizedConversationId = asText(conversationId, 256);
            const normalizedMessageId = asText(messageId, 256);
            assertConversationWritable(normalizedScopeId, normalizedConversationId);
            const conversation = await getConversation(normalizedScopeId, normalizedConversationId);
            if (!conversation) throw imageGenerationError('QQ 会话不存在', 'conversation_not_found');
            const message = typeof repository.findMessage === 'function'
                ? await repository.findMessage(normalizedScopeId, normalizedConversationId, normalizedMessageId)
                : (await repository.listMessages(normalizedScopeId, normalizedConversationId))
                    .find((item) => item.messageId === normalizedMessageId);
            if (!message) throw imageGenerationError('QQ 消息不存在', 'message_not_found');
            if (message.type !== 'image') {
                throw imageGenerationError('只有图片消息可以生成图片', 'message_type_invalid');
            }
            const senderName = message.senderId === SELF_ID
                ? await getPersonaName({
                    scopeId: normalizedScopeId,
                    conversationId: normalizedConversationId,
                    messageId: normalizedMessageId,
                })
                : asText((await repository.getPerson(normalizedScopeId, message.senderId))?.formalName, 256);
            if (!senderName) throw imageGenerationError('无法确定图片消息发送者', 'image_sender_not_found');
            assertReadyScopeSession(scopeSession);
            const promptResult = await composeCharacterImagePrompt({
                explicitNames: [senderName],
                description: String(message.content ?? ''),
                scanDescription: true,
            });
            const naturalPrompt = asText(
                typeof promptResult === 'string' ? promptResult : promptResult?.prompt,
            );
            if (!naturalPrompt) throw imageGenerationError('最终生图提示词为空', 'image_prompt_empty');
            assertReadyScopeSession(scopeSession);

            const imageGenerationConfig = normalizeImageGenerationSettings(
                safeRead(getImageGenerationConfig, {}),
            );
            let generatedPath = '';
            let committed = false;
            try {
                const generated = asObject(await imageGenerationOrchestrator.generate({
                    naturalPrompt,
                    timeoutMs: imageGenerationConfig.timeoutMs,
                    ...(imageGenerationConfig.promptTranslationEnabled
                        ? {
                            translation: {
                                apiPresetId: imageGenerationConfig.promptTranslationApiPresetId,
                                imageGenerationPresetId: imageGenerationConfig.promptTranslationPresetId,
                            },
                        }
                        : {}),
                    filterSettings: imageGenerationConfig,
                    width: null,
                    height: null,
                    folder: 'yuzi-phone-generated',
                    filename: `qq-${normalizedMessageId}-${Math.trunc(Number(now()) || Date.now())}`,
                    signal: scopeSession.signal,
                }));
                generatedPath = asText(generated.path, 2048);
                if (generated.ok === false || !generatedPath) {
                    throw imageGenerationError(
                        asText(generated.error?.message || generated.message, 1000) || '图片生成失败',
                        asText(generated.error?.code || generated.status, 128) || 'image_generation_failed',
                    );
                }
                assertReadyScopeSession(scopeSession);
                const generatedAtValue = Number(generated.generatedAt);
                const result = await repository.replaceGeneratedMessageImage(
                    normalizedScopeId,
                    normalizedConversationId,
                    normalizedMessageId,
                    {
                        path: generatedPath,
                        generatedAt: Number.isFinite(generatedAtValue) && generatedAtValue > 0
                            ? Math.trunc(generatedAtValue)
                            : Math.trunc(Number(now()) || Date.now()),
                    },
                    { scopeSession },
                );
                committed = true;
                await notifySubscribers(normalizedScopeId, {
                    reason: 'message-image-generated',
                    conversationId: normalizedConversationId,
                });
                await deleteStoredImages(result.releasedGeneratedImagePaths);
                return result;
            } catch (error) {
                if (generatedPath && !committed) await deleteStoredImage(generatedPath);
                throw error;
            }
        },
        /**
         * Turn one voice message into playable audio. Nothing is generated until
         * the user asks for it, and the blob only becomes part of the scope once
         * synthesis and duration probing both succeed.
         */
        async synthesizeVoice({ scopeId, conversationId, messageId }) {
            const attempt = failureLog.begin({ scopeId, source: t("TTS · 语音消息"), kind: 'tts' });
            try {
                const scopeSession = captureReadyScopeSession(scopeId);
                const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
                const normalizedConversationId = asText(conversationId, 256);
                const normalizedMessageId = asText(messageId, 256);
                assertConversationWritable(normalizedScopeId, normalizedConversationId);
                const conversation = await getConversation(normalizedScopeId, normalizedConversationId);
                if (!conversation) throw voiceSynthesisError('QQ 会话不存在', 'conversation_not_found');
                const message = typeof repository.findMessage === 'function'
                    ? await repository.findMessage(normalizedScopeId, normalizedConversationId, normalizedMessageId)
                    : (await repository.listMessages(normalizedScopeId, normalizedConversationId))
                        .find((item) => item.messageId === normalizedMessageId);
                if (!message) throw voiceSynthesisError('QQ 消息不存在', 'message_not_found');
                if (message.type !== 'voice') {
                    throw voiceSynthesisError('只有语音消息可以生成语音', 'message_type_invalid');
                }

                const savedScope = await repository.getScope(normalizedScopeId);
                const connection = await readVoiceConnection();
                const settings = normalizeQQVoiceSettings(connection.settings);
                attempt.model = settings.model;
                if (message.voice?.assetId) {
                    return { message, durationMs: message.voice.durationMs, voiceId: message.voice.voiceId };
                }
                const isSelf = message.senderId === SELF_ID;
                const scope = savedScope;
                const person = isSelf ? null : await repository.getPerson(normalizedScopeId, message.senderId);
                const profile = isSelf ? scope?.selfProfile : person;
                const voice = resolveQQProfileVoice(profile, await resources.listVoiceEntries());
                const voiceId = voice?.voiceId;
                if (!voiceId) {
                    throw voiceSynthesisError(
                        isSelf
                            ? t("当前用户资料里还没有绑定音色 ID")
                            : t("该联系人尚未配置角色音色"),
                        'voice_id_missing',
                    );
                }
                const prepared = prepareQQVoiceText(message.content);
                assertReadyScopeSession(scopeSession);

                const apiKey = asText(connection.apiKey, 8192);
                attempt.apiKey = apiKey;
                if (!apiKey) throw voiceSynthesisError(t("尚未保存语音 API Key"), 'voice_api_key_missing');

                attempt.stage = 'request';
                const synthesized = await synthesizeVoiceAudio({
                    text: prepared.text,
                    voiceId,
                    volume: voice.volume,
                    apiKey,
                    baseUrl: settings.baseUrl,
                    model: settings.model,
                    directFetch: settings.directFetch,
                    timeoutMs: settings.timeoutMs,
                    signal: scopeSession.signal,
                });
                assertReadyScopeSession(scopeSession);
                const durationMs = await measureVoiceDuration(synthesized.blob).catch(() => 0);
                assertReadyScopeSession(scopeSession);
                attempt.stage = 'save';
                const result = await repository.saveMessageVoice(
                    normalizedScopeId,
                    normalizedConversationId,
                    normalizedMessageId,
                    {
                        blob: synthesized.blob,
                        mimeType: synthesized.mimeType,
                        size: synthesized.byteLength,
                        durationMs,
                        voiceId,
                        model: settings.model,
                        generatedAt: Math.trunc(Number(now()) || Date.now()),
                    },
                    { scopeSession },
                );
                await notifySubscribers(normalizedScopeId, {
                    reason: 'message-voice-synthesized',
                    conversationId: normalizedConversationId,
                });
                attempt.stage = 'completed';
                return { ...result, durationMs, voiceId, tags: prepared.tags };
            } catch (error) {
                failureLog.record(attempt, error);
                throw error;
            }
        },
        async acquireVoiceRender({ scopeId, assetId }) {
            const normalizedScopeId = asText(scopeId, 512);
            const normalizedAssetId = asText(assetId, 256);
            if (!normalizedScopeId || !normalizedAssetId) return null;
            const record = await queryExistingScope(normalizedScopeId, null, (currentScopeId) => (
                repository.getVoiceAsset(currentScopeId, normalizedAssetId)
            ));
            if (!record?.blob) return null;
            if (!objectUrlApi) {
                const error = new Error(t("QQ 语音渲染地址在当前运行环境不可用"));
                error.code = 'voice_render_unavailable';
                throw error;
            }
            let url;
            try {
                url = objectUrlApi.createObjectURL(record.blob);
            } catch (cause) {
                const error = new Error(t("QQ 语音渲染地址创建失败"));
                error.code = 'voice_render_unavailable';
                error.cause = cause;
                throw error;
            }
            const leaseId = nextVoiceRenderLeaseId();
            mediaRenderLeases.set(leaseId, {
                scopeId: normalizedScopeId,
                assetId: normalizedAssetId,
                kind: 'voice',
                url,
            });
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
        async releaseVoiceRender({ scopeId, leaseId }) {
            const normalizedScopeId = asText(scopeId, 512);
            const normalizedLeaseId = asText(leaseId, 256);
            const lease = mediaRenderLeases.get(normalizedLeaseId);
            if (!lease || lease.scopeId !== normalizedScopeId || lease.kind !== 'voice') return false;
            return revokeMediaRenderLease(normalizedLeaseId);
        },
        async getVoiceSettings() {
            const connection = await readVoiceConnection();
            return {
                ...normalizeQQVoiceSettings(connection.settings),
                apiKeySaved: Boolean(asText(connection.apiKey)),
            };
        },
        async updateVoiceSettings({ settings } = {}) {
            await initializeVoicePresets();
            await resources.updateVoicePresetSettings?.(asObject(settings));
            const saved = await globalRuntimeSettings.update('', { voice: asObject(settings) });
            await notifySubscribers(currentScopeId(), { reason: 'voice-settings-changed' });
            return {
                ...normalizeQQVoiceSettings(saved.settings.voice),
                apiKeySaved: Boolean(asText(await safeReadAsync(readVoiceApiKey, ''))),
            };
        },
        async setVoiceApiKey({ apiKey } = {}) {
            const value = asText(apiKey, 8192);
            await writeVoiceApiKey(value);
            await notifySubscribers(currentScopeId(), { reason: 'voice-settings-changed' });
            return { hasApiKey: Boolean(asText(await safeReadAsync(readVoiceApiKey, ''))) };
        },
        async getVoicePresets() {
            await initializeVoicePresets();
            return resources.listVoicePresets();
        },
        async saveVoicePreset({ preset } = {}) {
            return mutateVoicePresets(store => store.saveVoicePreset(asObject(preset)));
        },
        async selectVoicePreset({ presetId } = {}) {
            return mutateVoicePresets(store => store.selectVoicePreset(asText(presetId, 256)));
        },
        async deleteVoicePreset({ presetId } = {}) {
            return mutateVoicePresets(store => store.deleteVoicePreset(asText(presetId, 256)));
        },
        async loadVoiceModels({ draft, signal } = {}) {
            await initializeVoicePresets();
            const input = asObject(draft);
            const connection = await resources.getVoiceConnection?.(asText(input.presetId, 256));
            return loadQQVoiceModels({
                baseUrl: input.baseUrl,
                directFetch: input.directFetch === true,
                apiKey: asText(input.apiKey, 8192) || connection?.apiKey || '',
                fetchImpl: options.fetchImpl,
                signal,
            });
        },
        /** 设置页试听：只合成并返回一次性播放地址，不写进任何聊天数据。 */
        async previewVoice({ text, voiceId } = {}) {
            const attempt = failureLog.begin({ scopeId: currentScopeId(), source: t("TTS · 试听"), kind: 'tts' });
            try {
                const connection = await readVoiceConnection();
                const settings = normalizeQQVoiceSettings(connection.settings);
                attempt.model = settings.model;
                const apiKey = asText(connection.apiKey, 8192);
                attempt.apiKey = apiKey;
                if (!apiKey) throw voiceSynthesisError(t("尚未保存语音 API Key"), 'voice_api_key_missing');
                const resolvedVoiceId = asText(voiceId, 256);
                if (!resolvedVoiceId) throw voiceSynthesisError(t("请先填写音色 ID"), 'voice_id_missing');
                const voice = resolveQQProfileVoice({ voice: { voiceId: resolvedVoiceId } }, await resources.listVoiceEntries());
                if (!objectUrlApi) {
                    const error = new Error(t("QQ 语音渲染地址在当前运行环境不可用"));
                    error.code = 'voice_render_unavailable';
                    throw error;
                }
                const prepared = prepareQQVoiceText(text);
                attempt.stage = 'request';
                const synthesized = await synthesizeVoiceAudio({
                    text: prepared.text,
                    voiceId: resolvedVoiceId,
                    volume: voice.volume,
                    apiKey,
                    baseUrl: settings.baseUrl,
                    model: settings.model,
                    directFetch: settings.directFetch,
                    timeoutMs: settings.timeoutMs,
                });
                const durationMs = await measureVoiceDuration(synthesized.blob).catch(() => 0);
                const leaseId = nextVoicePreviewLeaseId();
                previewRenderLeases.set(leaseId, { url: '' });
                try {
                    const url = objectUrlApi.createObjectURL(synthesized.blob);
                    previewRenderLeases.set(leaseId, { url });
                    attempt.stage = 'completed';
                    return {
                        leaseId,
                        url,
                        durationMs,
                        mimeType: synthesized.mimeType,
                        byteLength: synthesized.byteLength,
                    };
                } catch (cause) {
                    previewRenderLeases.delete(leaseId);
                    const error = new Error(t("QQ 语音渲染地址创建失败"));
                    error.code = 'voice_render_unavailable';
                    error.cause = cause;
                    throw error;
                }
            } catch (error) {
                failureLog.record(attempt, error);
                throw error;
            }
        },
        async releaseVoicePreview({ leaseId } = {}) {
            const normalizedLeaseId = asText(leaseId, 256);
            const lease = previewRenderLeases.get(normalizedLeaseId);
            if (!lease) return false;
            previewRenderLeases.delete(normalizedLeaseId);
            try {
                objectUrlApi?.revokeObjectURL(lease.url);
            } catch {
                // 释放失败不影响调用方。
            }
            return true;
        },
        async updatePersonVoice({ scopeId, personId, voiceId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const result = await repository.updatePersonVoice(
                normalizedScopeId,
                personId,
                voiceId,
                { scopeSession },
            );
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        listVoiceLibrary: () => resources.listVoiceEntries(),
        /** 当前聊天使用联系人自带音色，或仍有效的仓库选择。 */
        async listVoiceBindings({ scopeId } = {}) {
            const scope = await repository.getScope(asText(scopeId, 512));
            const library = await safeReadAsync(() => resources.listVoiceEntries(), []);
            return {
                bindings: voiceBindingsForRead(scope?.selfProfile, Object.values(asObject(scope?.people)),
                    library, currentContext(host, null).user.name),
            };
        },
        async saveVoiceEntry({ entry } = {}) {
            const previous = (await resources.listVoiceEntries()).find(item => item.entryId === entry?.entryId);
            const saved = await resources.saveVoiceEntry(asObject(entry));
            try {
                if (previous) await repository.replaceVoiceBindings(previous.voiceId, saved.voiceId);
            } catch (error) {
                await resources.saveVoiceEntry(previous);
                throw error;
            }
            await notifySubscribers(currentScopeId(), { reason: 'voice-library-changed' });
            return saved;
        },
        async deleteVoiceEntry({ entryId } = {}) {
            const previous = (await resources.listVoiceEntries()).find(item => item.entryId === entryId);
            if (!previous) return false;
            const deleted = await resources.deleteVoiceEntry(entryId);
            try {
                if (deleted) await repository.replaceVoiceBindings(previous.voiceId);
            } catch (error) {
                await resources.mergeVoiceEntries([previous]);
                throw error;
            }
            await notifySubscribers(currentScopeId(), { reason: 'voice-library-changed' });
            return deleted;
        },
        /** 只读预览 FISH 侧能导入什么，绝不把 API Key 交给 UI。 */
        async readFishVoicePack() {
            const context = safeRead(() => host.readRawContext?.(), null);
            const fish = asObject(context?.extensionSettings?.fish_dialogue_v1);
            const pack = parseQQVoiceImportSource(fish);
            const available = Boolean(fish && Object.keys(fish).length > 0);
            return {
                available,
                format: pack.format,
                libraryCount: pack.entries.length,
                bindingCount: pack.bindings.length,
                settings: pack.settings,
                hasApiKey: Boolean(asText(fish.savedApiKey, 8192)),
            };
        },
        /** 只导入连接与仓库，不自动配置人物声音。 */
        importVoicePack: (payload = {}) => performVoicePackImport(payload),
        /** 直接读取本机 FISH 扩展设置完成导入；API Key 由运行时自己取，不过 facade。 */
        async importFishVoiceSettings({ applySettings = true, applyLibrary = true, includeApiKey = false } = {}) {
            const context = safeRead(() => host.readRawContext?.(), null);
            const fish = asObject(context?.extensionSettings?.fish_dialogue_v1);
            if (!fish || Object.keys(fish).length === 0) {
                throw voiceSynthesisError(t("没有找到 FISH 对话音声的设置"), 'voice_pack_unavailable');
            }
            return performVoicePackImport({
                source: fish,
                apiKey: includeApiKey ? asText(fish.savedApiKey, 8192) : '',
                applySettings,
                applyLibrary,
            });
        },
        async retryManual({ scopeId, conversationId }) {
            assertConversationWritable(scopeId, conversationId);
            const result = await requestService.retry({ scopeId, conversationId });
            await notifySubscribers(scopeId, { reason: 'manual-request-retried', conversationId });
            return result;
        },
        async cancelManualRequest({ scopeId, conversationId }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            assertReadyScopeSession(scopeSession);
            const result = await requestService.cancelManual({
                scopeId: normalizedScopeId,
                conversationId,
            });
            await notifySubscribers(normalizedScopeId);
            return result;
        },
        async editMessage({ scopeId, conversationId, messageId, content, userName = getUserName(), storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertReadyScopeSession(scopeSession);
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            assertReadyScopeSession(scopeSession);
            await requestService.cancelConversation({ scopeId: normalizedScopeId, conversationId });
            assertReadyScopeSession(scopeSession);
            const result = await repository.editMessage(normalizedScopeId, conversationId, messageId, content, { scopeSession });
            await requestService.reconcileConversation?.({ scopeId: normalizedScopeId, conversationId });
            await syncConversations({ scopeId: normalizedScopeId, scopeSession, conversationIds: [conversationId], userName: asText(userName, 256), storyTime: asText(storyTime, 128) });
            assertReadyScopeSession(scopeSession);
            await notifySubscribers(normalizedScopeId, { reason: 'message-edited', conversationId });
            return result;
        },
        async deleteMessages({
            scopeId,
            conversationId,
            messageIds,
            recallMessageId,
            userName = getUserName(),
            storyTime = getStoryTime(),
        }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            assertReadyScopeSession(scopeSession);
            assertConversationWritable(normalizedScopeId, conversationId);
            await getConversation(normalizedScopeId, conversationId);
            assertReadyScopeSession(scopeSession);
            await requestService.cancelConversation({ scopeId: normalizedScopeId, conversationId });
            assertReadyScopeSession(scopeSession);
            const result = await repository.deleteMessages(
                normalizedScopeId,
                conversationId,
                messageIds,
                { scopeSession, recallMessageId },
            );
            await revokeMissingMediaRenderLeases(normalizedScopeId);
            await deleteStoredImages(result.releasedGeneratedImagePaths);
            await requestService.reconcileConversation?.({ scopeId: normalizedScopeId, conversationId });
            await syncConversations({
                scopeId: normalizedScopeId,
                scopeSession,
                conversationIds: [conversationId],
                userName: asText(userName, 256),
                storyTime: asText(storyTime, 128),
            });
            await syncLiveStatusForScope(normalizedScopeId, { scopeSession });
            assertReadyScopeSession(scopeSession);
            await notifySubscribers(normalizedScopeId, { reason: 'messages-deleted', conversationId });
            return result;
        },
        async deleteConversation({ scopeId, conversationId, userName = getUserName(), storyTime = getStoryTime() }) {
            const scopeSession = captureReadyScopeSession(scopeId);
            const normalizedScopeId = await ensureScope(scopeId, null, { scopeSession });
            const conversation = await getConversation(normalizedScopeId, conversationId);
            assertReadyScopeSession(scopeSession);
            if (!conversation) return { deleted: false, mode: 'missing' };
            const key = conversationKey(normalizedScopeId, conversationId);
            if (deletingConversationKeys.has(key)) return { deleted: false, mode: 'deleting' };
            deletingConversationKeys.add(key);

            try {
                await requestService.cancelConversation?.({ scopeId: normalizedScopeId, conversationId });
                proactiveService.cancelScope?.({ scopeId: normalizedScopeId });
                assertReadyScopeSession(scopeSession);

                // The real worldbook entry must be removed while the QQ facts still exist.
                const projection = conversation.assistantCharacterId ? { status: 'removed' } : await runWorldbookMutation(() => projectionService.removeConversationProjection({
                    scopeId: normalizedScopeId,
                    scopeSession,
                    conversationId,
                }));
                assertReadyScopeSession(scopeSession);
                if (projection?.status !== 'removed') {
                    return { deleted: false, mode: 'worldbook-pending' };
                }

                let deleted;
                try {
                    deleted = await repository.deleteConversation(normalizedScopeId, conversationId, { scopeSession });
                } catch (error) {
                    if (error?.code === 'scope_inactive' || error?.code === 'worldbook_scope_inactive') {
                        throw scopeInactiveError();
                    }
                    let rollback = null;
                    try {
                        rollback = typeof projection.rollback === 'function'
                            ? await runWorldbookMutation(() => projection.rollback())
                            : await runWorldbookMutation(() => projectionService.syncConversation({
                                scopeId: normalizedScopeId,
                                scopeSession,
                                conversationId,
                                userName: asText(userName, 256),
                                storyTime: asText(storyTime, 128),
                            }));
                    } catch {
                        // The local transaction is still intact; a later retry may finish projection cleanup.
                    }
                    return {
                        deleted: false,
                        mode: ['restored', 'synced', 'empty', 'removed'].includes(asText(rollback?.status, 32))
                            ? 'rolled-back'
                            : 'rollback-pending',
                    };
                }
                assertReadyScopeSession(scopeSession);
                await revokeMissingMediaRenderLeases(normalizedScopeId).catch(() => {});
                await deleteStoredImages(deleted?.releasedGeneratedImagePaths);
                assertReadyScopeSession(scopeSession);
                try {
                    requestService.handleConversationDeleted?.({ scopeId: normalizedScopeId, conversationId });
                } catch {
                    // The request was already cancelled before the irreversible repository commit.
                }
                if (openedConversationByScope.get(normalizedScopeId) === conversationId) {
                    openedConversationByScope.delete(normalizedScopeId);
                }
                await syncLiveStatusForScope(normalizedScopeId, { scopeSession });
                await notifySubscribers(normalizedScopeId);
                return { deleted: true, mode: asText(deleted?.mode, 32) || 'deleted' };
            } finally {
                deletingConversationKeys.delete(key);
            }
        },
    };

    const facade = createQQV2Facade({ runtime: application });

    return Object.freeze({
        ...application,
        getFacade: () => facade,
    });
}
