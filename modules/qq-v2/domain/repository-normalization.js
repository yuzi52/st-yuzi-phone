import { asText, isRecord as isObj } from '../../utils/value-coercion.js';
import { t } from '../../i18n/index.js';
import { createEmptyQQV2State } from '../storage/state-store.js';
import { QQ_V2_BUILT_IN_PROMPT_PRESET_IDS } from './prompt-preset-ids.js';
import { normalizeQQContactVoice } from '../voice/contact-voice.js';
import { tryParseMessagingPlatform } from '../platforms.js';
import { normalizeMessageTextColor } from './message-text-color.js';

const SELF_ID = '__self__';
const SCOPE_SETTINGS_VERSION = 1;
const MESSAGE_TYPES = new Set(['text', 'image', 'video', 'voice', 'transfer', 'sticker', 'system']);
const GROUP_ROLES = new Set(['owner', 'admin', 'member']);
const WORLDBOOK_LIGHTS = new Set(['blue', 'green']);
const WORLDBOOK_TIME_UNITS = new Set(['hour', 'day', 'month', 'year']);
const DEFAULT_WORLDBOOK_INJECTION_COUNT = 30;
const SHARED_WORLDBOOK_ENABLED_KEY = 'worldbookInjectionEnabled';
const SHARED_IMAGE_LIBRARY_KEY = 'imageLibraryAssets';
const PERSON_ASSET_FIELDS = ['avatarAssetId', 'profileBackgroundAssetId', 'avatarFrameAssetId', 'bubbleAssetId'];
const IMAGE_LIBRARY_KINDS = Object.freeze({
    avatar: 'avatar',
    'avatar-frame': 'avatar-frame',
    bubble: 'bubble',
    'chat-background': 'background',
    'profile-background': 'profile-background',
});
const MUTE_DURATIONS = Object.freeze({
    '10 分钟': 10,
    '1 小时': 60,
    '1 天': 24 * 60,
    '7 天': 7 * 24 * 60,
    永久: null,
});

export class QQV2DomainError extends Error {
    constructor(message, code = 'domain_error') {
        super(message);
        this.name = 'QQV2DomainError';
        this.code = code;
    }
}

const nonNegIntOr = (v, fallback) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
const posTrunc = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.trunc(Number(v)) : 0);
const uniqueIds = (v, max = 256) => [...new Set((Array.isArray(v) ? v : []).map((id) => asText(id, max)).filter(Boolean))];

function requireText(value, label, maxLength = 0) {
    const text = asText(value, maxLength);
    if (!text) throw new QQV2DomainError(t`${label}不能为空`);
    return text;
}

function copy(value) {
    if (value === null || typeof value !== 'object') return value;
    if (typeof globalThis.structuredClone === 'function') return globalThis.structuredClone(value);
    if (Array.isArray(value)) return value.map(copy);
    if (typeof Blob !== 'undefined' && value instanceof Blob) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
}

function createId(prefix) {
    const value = typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `${prefix}-${value}`;
}

function exactContactFormalName(value) {
    const name = String(value ?? '').slice(0, 120);
    if (!name.trim()) throw new QQV2DomainError(t('人物名字不能为空'));
    return name;
}

function normalizePlatformAssetMap(value) {
    if (!isObj(value)) return null;
    const entries = {};
    for (const [rawPlatform, rawAssetId] of Object.entries(value)) {
        const platform = tryParseMessagingPlatform(rawPlatform);
        const assetId = asText(rawAssetId, 256);
        if (platform && assetId) entries[platform] = assetId;
    }
    return Object.keys(entries).length > 0 ? entries : null;
}

function collectProfileAssetIds(profile) {
    if (!profile || typeof profile !== 'object') return [];
    const ids = PERSON_ASSET_FIELDS.map((field) => profile[field]);
    for (const key of ['platformAvatars', 'platformProfileBackgrounds']) {
        if (profile[key] && typeof profile[key] === 'object') ids.push(...Object.values(profile[key]));
    }
    return ids.filter(Boolean);
}

function profileVoice(person) {
    const voice = normalizeQQContactVoice(person?.voice);
    return voice ? { voiceId: '', voice } : { voiceId: asText(person?.voiceId, 256) };
}

function normalizeQQProfile(value, defaultMessageTextColor = 'black') {
    const p = value && typeof value === 'object' ? value : {};
    const platformAvatars = normalizePlatformAssetMap(p.platformAvatars);
    const platformProfileBackgrounds = normalizePlatformAssetMap(p.platformProfileBackgrounds);
    return {
        avatarAssetId: asText(p.avatarAssetId, 256),
        ...(p.avatarFrameAssetId ? { avatarFrameAssetId: asText(p.avatarFrameAssetId, 256) } : {}),
        ...(p.bubbleAssetId ? { bubbleAssetId: asText(p.bubbleAssetId, 256) } : {}),
        messageTextColor: normalizeMessageTextColor(p.messageTextColor, defaultMessageTextColor),
        signature: asText(p.signature, 1000),
        gender: asText(p.gender, 120),
        birthday: asText(p.birthday, 120),
        profileBackgroundAssetId: asText(p.profileBackgroundAssetId, 256),
        ...(platformAvatars ? { platformAvatars } : {}),
        ...(platformProfileBackgrounds ? { platformProfileBackgrounds } : {}),
        ...profileVoice(p),
    };
}

function voiceProfiles(scope) {
    return {
        selfProfile: normalizeQQProfile(scope.selfProfile, 'white'),
        people: Object.values(scope.people || {}).map(person => ({
            personId: person.personId, formalName: person.formalName,
            ...profileVoice(person), assistantCharacterId: person.assistantCharacterId,
        })),
    };
}

function normalizeMessageVoice(value) {
    if (!isObj(value)) return null;
    const assetId = asText(value.assetId, 256);
    if (!assetId) return null;
    return {
        assetId,
        mimeType: asText(value.mimeType, 64),
        size: posTrunc(value.size),
        durationMs: posTrunc(value.durationMs),
        voiceId: asText(value.voiceId, 256),
        generatedAt: posTrunc(value.generatedAt),
    };
}

function normalizeVoiceAsset(value, scopeId = '') {
    if (!isObj(value)) return null;
    const assetId = asText(value.assetId, 256);
    if (!assetId) return null;
    return {
        assetId,
        scopeId: asText(value.scopeId, 512) || scopeId,
        conversationId: asText(value.conversationId, 256),
        messageId: asText(value.messageId, 256),
        kind: 'voice',
        mimeType: asText(value.mimeType, 64),
        size: Math.max(0, Math.trunc(Number(value.size) || 0)),
        durationMs: Math.max(0, Math.trunc(Number(value.durationMs) || 0)),
        voiceId: asText(value.voiceId, 256),
        model: asText(value.model, 120),
        createdAt: Math.max(0, Math.trunc(Number(value.createdAt) || 0)),
        mediaKey: asText(value.mediaKey, 256),
        ...(value.blob instanceof Blob ? { blob: value.blob } : {}),
    };
}

function normalizeVoiceAssetTable(value, scopeId = '') {
    const result = {};
    if (!isObj(value)) return result;
    for (const [assetId, record] of Object.entries(value)) {
        const asset = normalizeVoiceAsset({ ...(isObj(record) ? record : {}), assetId: asText(record?.assetId, 256) || assetId }, scopeId);
        if (asset) result[asset.assetId] = asset;
    }
    return result;
}

function normalizeHostMetadata(value, scopeId = '') {
    const s = value && typeof value === 'object' ? value : {};
    const out = {
        scopeId: asText(s.scopeId || scopeId, 512),
        hostType: asText(s.hostType, 32),
        hostId: asText(s.hostId, 512),
        chatId: asText(s.chatId, 512),
        chatFile: asText(s.chatFile, 512),
    };
    return Object.values(out).every(Boolean) ? out : null;
}

const isWorldbookEnabled = (state) => state.sharedResources?.[SHARED_WORLDBOOK_ENABLED_KEY] === true;
const getEffectiveWorldbookSettings = (state, scope) => ({ ...scope.settings.worldbook, enabled: isWorldbookEnabled(state) });

function copyScope(state, scope) {
    const result = copy(scope);
    result.settings.worldbook = copy(getEffectiveWorldbookSettings(state, scope));
    return result;
}

function ensurePersonProfile(person) {
    const profile = normalizeQQProfile(person, 'black');
    Object.assign(person, profile);
    if (!profile.voice) delete person.voice;
}

const createDefaultWorldbookSettings = () => ({
    bookName: '',
    channelName: 'QQ',
    timeWindow: { mode: 'relative', value: 1, unit: 'month' },
    injectionCount: DEFAULT_WORLDBOOK_INJECTION_COUNT,
    light: 'blue',
    depth: 999,
    keywords: [],
});

const createDefaultInjection = () => ({
    enabled: true,
    followGlobal: true,
    useConversationLight: false,
    useConversationDepth: false,
    light: 'blue',
    depth: 999,
    keywords: [],
    selectedMessageIds: [],
    projection: { bookName: '', entryUid: null, managedBookNames: [], pending: false },
});

function emptyScope(scopeId) {
    return {
        scopeId,
        hostMetadata: null,
        pendingHostDeletion: false,
        settingsVersion: SCOPE_SETTINGS_VERSION,
        worldbookDefaultResolved: false,
        selfProfile: normalizeQQProfile({}, 'white'),
        people: {},
        conversations: {},
        groups: {},
        messages: {},
        assets: {},
        voiceAssets: {},
        proactiveProgress: { counter: 0, lastStoryMessageKey: '' },
        settings: {
            activeApiPresetId: '',
            assistantReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.assistantReply,
            privateReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply,
            privateProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive,
            groupReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupReply,
            groupProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupProactive,
            hostContextTurns: 3,
            conversationHistoryLimit: 100,
            worldbook: createDefaultWorldbookSettings(),
        },
    };
}

function normalizeKeywords(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : []).map((item) => asText(item, 160)).filter((item) => {
        const key = item.toLocaleLowerCase('zh-CN');
        if (!item || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function normalizeTimeWindow(value, fallback = createDefaultWorldbookSettings().timeWindow) {
    if (value?.mode === 'all') return { mode: 'all' };
    const n = Number(value?.value);
    return {
        mode: 'relative',
        value: Number.isInteger(n) && n > 0 ? n : (Number(fallback?.value) || 1),
        unit: WORLDBOOK_TIME_UNITS.has(value?.unit) ? value.unit : fallback.unit,
    };
}

function normalizeWorldbookSettings(value) {
    const d = createDefaultWorldbookSettings();
    const cur = value && typeof value === 'object' ? value : {};
    return {
        bookName: asText(cur.bookName, 256),
        channelName: asText(cur.channelName, 64) || 'QQ',
        timeWindow: normalizeTimeWindow(cur.timeWindow, d.timeWindow),
        injectionCount: nonNegIntOr(cur.injectionCount, d.injectionCount),
        light: WORLDBOOK_LIGHTS.has(cur.light) ? cur.light : d.light,
        depth: nonNegIntOr(cur.depth, d.depth),
        keywords: normalizeKeywords(cur.keywords),
    };
}

function normalizeProactiveProgress(value) {
    const p = value && typeof value === 'object' ? value : {};
    const target = Number(p.targetTurns);
    return {
        counter: nonNegIntOr(p.counter, 0),
        lastStoryMessageKey: asText(p.lastStoryMessageKey, 512),
        ...(Number.isInteger(target) && target > 0 ? { targetTurns: target } : {}),
    };
}

function normalizeConversationInjection(value, forceEnabled = false) {
    const d = createDefaultInjection();
    const cur = value && typeof value === 'object' ? value : {};
    const proj = cur.projection && typeof cur.projection === 'object' ? cur.projection : {};
    const hasExplicit = Object.hasOwn(cur, 'useConversationLight') || Object.hasOwn(cur, 'useConversationDepth');
    const useConversationLight = cur.useConversationLight === true || (!hasExplicit && cur.followGlobal === false);
    const useConversationDepth = cur.useConversationDepth === true || (!hasExplicit && cur.followGlobal === false);
    return {
        enabled: forceEnabled || cur.enabled === true,
        followGlobal: !(useConversationLight || useConversationDepth),
        useConversationLight,
        useConversationDepth,
        light: WORLDBOOK_LIGHTS.has(cur.light) ? cur.light : d.light,
        depth: nonNegIntOr(cur.depth, d.depth),
        keywords: normalizeKeywords(cur.keywords),
        selectedMessageIds: uniqueIds(cur.selectedMessageIds),
        projection: {
            bookName: asText(proj.bookName, 256),
            entryUid: proj.entryUid ?? null,
            managedBookNames: uniqueIds(proj.managedBookNames),
            pending: proj.pending === true,
        },
    };
}

const normalizeConversationForRead = (scope, conversation) => ({
    ...conversation,
    injection: normalizeConversationInjection(conversation.injection, scope.settingsVersion !== SCOPE_SETTINGS_VERSION),
});

function normalizePersonForRead(person) {
    if (!person) return null;
    const profile = normalizeQQProfile(person, 'black');
    const normalized = { ...person, ...profile };
    if (!profile.voice) delete normalized.voice;
    return normalized;
}

function normalizeMessageForRead(message) {
    const voice = normalizeMessageVoice(message.voice);
    const normalized = { ...message, generatedImagePath: asText(message.generatedImagePath, 2048), generatedAt: posTrunc(message.generatedAt) };
    if (voice) normalized.voice = voice;
    else delete normalized.voice;
    return normalized;
}

function pruneVoiceAssets(scope, referenced) {
    const table = normalizeVoiceAssetTable(scope.voiceAssets, scope.scopeId);
    return Object.fromEntries(Object.entries(table).filter(([assetId]) => referenced.has(assetId)));
}

// 在 readSlice 复制前选取字段。设置不需要会话，请求上下文另取消息历史。
function scopeView(scope, { settingsOnly, contextOnly }) {
    if (!settingsOnly && !contextOnly) return scope;
    const { scopeId, settingsVersion, settings, worldbookDefaultResolved } = scope;
    const local = { scopeId, settingsVersion, settings, worldbookDefaultResolved };
    if (settingsOnly) return local;
    return {
        ...local,
        hostMetadata: scope.hostMetadata, pendingHostDeletion: scope.pendingHostDeletion,
        people: scope.people, selfProfile: scope.selfProfile, groups: scope.groups,
        conversations: scope.conversations, proactiveProgress: scope.proactiveProgress,
    };
}

function normalizeScopeContext(scope, settingsOnly = false) {
    const needsMigration = scope.settingsVersion !== SCOPE_SETTINGS_VERSION;
    scope.worldbookDefaultResolved = scope.worldbookDefaultResolved === true;
    if (!scope.settings || typeof scope.settings !== 'object') scope.settings = {};
    scope.settings.worldbook = normalizeWorldbookSettings(scope.settings.worldbook);

    const legacyZeros = needsMigration && Number(scope.settings.hostContextTurns) === 0 && Number(scope.settings.conversationHistoryLimit) === 0;
    if (!asText(scope.settings.privateReplyPresetId, 256)) scope.settings.privateReplyPresetId = QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply;
    if (!asText(scope.settings.privateProactivePresetId, 256)) scope.settings.privateProactivePresetId = QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive;
    if (legacyZeros || nonNegIntOr(scope.settings.hostContextTurns, -1) < 0) scope.settings.hostContextTurns = 3;
    if (legacyZeros || nonNegIntOr(scope.settings.conversationHistoryLimit, -1) < 0) scope.settings.conversationHistoryLimit = 100;

    scope.settingsVersion = SCOPE_SETTINGS_VERSION;
    if (settingsOnly) return;
    scope.pendingHostDeletion = scope.pendingHostDeletion === true;
    scope.proactiveProgress = normalizeProactiveProgress(scope.proactiveProgress);
    scope.selfProfile = normalizeQQProfile(scope.selfProfile, 'white');
    if (!scope.people || typeof scope.people !== 'object') scope.people = {};
    Object.values(scope.people).forEach(ensurePersonProfile);
    Object.values(scope.conversations || {}).forEach((conv) => {
        conv.injection = normalizeConversationInjection(conv.injection, needsMigration);
    });
}

function ensureScopeQQV2State(scope) {
    normalizeScopeContext(scope);
    if (!scope.messages || typeof scope.messages !== 'object') scope.messages = {};
    const referencedVoiceAssets = new Set();
    // 旧存档的消息键按写入顺序保存。借已有遍历补齐顺序，不用现实时间参与剧情。
    let order = nonNegIntOr(scope.lastMessageOrder, 0);
    Object.values(scope.messages).forEach((msg) => {
        if (!msg.arrivalOrder) msg.arrivalOrder = ++order;
        else if (msg.arrivalOrder > order) order = msg.arrivalOrder;
        msg.generatedImagePath = asText(msg.generatedImagePath, 2048);
        msg.generatedAt = posTrunc(msg.generatedAt);
        const voice = normalizeMessageVoice(msg.voice);
        if (voice) {
            msg.voice = voice;
            referencedVoiceAssets.add(voice.assetId);
        } else {
            delete msg.voice;
        }
    });
    scope.lastMessageOrder = order;
    scope.voiceAssets = pruneVoiceAssets(scope, referencedVoiceAssets);
}

function readRawScope(state, scopeId) {
    const id = requireText(scopeId, 'QQ 作用域 ID', 512);
    const scope = state?.scopes?.[id];
    if (!scope) throw new QQV2DomainError(t('QQ 作用域不存在'), 'scope_not_found');
    return scope;
}

function getScope(state, scopeId, create = false) {
    const id = requireText(scopeId, 'QQ 作用域 ID', 512);
    if (!state.scopes || typeof state.scopes !== 'object') state.scopes = createEmptyQQV2State().scopes;
    if (!state.scopes[id] && create) state.scopes[id] = emptyScope(id);
    if (!state.scopes[id]) throw new QQV2DomainError(t('QQ 作用域不存在'), 'scope_not_found');
    ensureScopeQQV2State(state.scopes[id]);
    return state.scopes[id];
}

function getPerson(scope, personId) {
    const person = scope.people[asText(personId, 256)];
    if (!person) throw new QQV2DomainError(t('QQ 人物不存在'), 'person_not_found');
    return person;
}

const groupMemberDisplayName = (scope, personId) => {
    const id = asText(personId, 256);
    return id === SELF_ID ? t('用户') : (asText(scope.people?.[id]?.formalName, 120) || t('群成员'));
};

function getConversation(scope, conversationId) {
    const conv = scope.conversations?.[asText(conversationId, 256)];
    if (!conv) throw new QQV2DomainError(t('QQ 会话不存在'), 'conversation_not_found');
    return conv;
}

function getConversationMessage(scope, conversation, messageId, notFoundMsg = t('QQ 消息不存在'), notFoundCode = 'message_not_found') {
    const msg = scope.messages[asText(messageId, 256)];
    if (!msg || msg.conversationId !== conversation.conversationId) throw new QQV2DomainError(notFoundMsg, notFoundCode);
    return msg;
}

function getGroup(scope, groupId) {
    const group = scope.groups?.[asText(groupId, 256)];
    if (!group) throw new QQV2DomainError(t('QQ群不存在'), 'group_not_found');
    return group;
}

export {
    SELF_ID, SCOPE_SETTINGS_VERSION, MESSAGE_TYPES, GROUP_ROLES, WORLDBOOK_LIGHTS,
    WORLDBOOK_TIME_UNITS, DEFAULT_WORLDBOOK_INJECTION_COUNT, SHARED_WORLDBOOK_ENABLED_KEY,
    SHARED_IMAGE_LIBRARY_KEY, PERSON_ASSET_FIELDS, IMAGE_LIBRARY_KINDS, MUTE_DURATIONS,
    nonNegIntOr, posTrunc, uniqueIds, requireText, copy, createId, exactContactFormalName,
    normalizePlatformAssetMap, collectProfileAssetIds, profileVoice, normalizeQQProfile,
    voiceProfiles, normalizeMessageVoice, normalizeVoiceAsset, normalizeVoiceAssetTable,
    normalizeHostMetadata, isWorldbookEnabled, getEffectiveWorldbookSettings, copyScope,
    ensurePersonProfile, createDefaultWorldbookSettings, createDefaultInjection, emptyScope,
    normalizeKeywords, normalizeTimeWindow, normalizeWorldbookSettings,
    normalizeProactiveProgress, normalizeConversationInjection, normalizeConversationForRead,
    normalizePersonForRead, normalizeMessageForRead, pruneVoiceAssets, scopeView,
    normalizeScopeContext, ensureScopeQQV2State, readRawScope, getScope, getPerson,
    groupMemberDisplayName, getConversation, getConversationMessage, getGroup,
};
