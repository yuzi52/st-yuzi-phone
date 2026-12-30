import { asText, isRecord as isObj } from '../../utils/value-coercion.js';
import { assignPersonAppearance, fillScopeAppearance, needsScopeAppearance, outfitChatBackground } from './appearance.js';
import { t } from '../../i18n/index.js';
import { assistantCharacterLibrary, assistantCharacterView } from './assistant-characters.js';
import { createEmptyQQV2State } from '../storage/state-store.js';
import { QQ_V2_BUILT_IN_PROMPT_PRESET_IDS } from './prompt-preset-ids.js';
import { normalizeAvatarFrameTransform } from '../resources/avatar-frame-transform.js';
import { normalizeBubbleStyle } from '../resources/appearance-contract.js';
import { normalizeQQContactVoice } from '../voice/contact-voice.js';
import {
    normalizeMessagingPlatform, QQ_PLATFORM_ID, resolveMessagingPlatformLabel, tryParseMessagingPlatform,
} from '../platforms.js';
import { normalizeMessageTextColor } from './message-text-color.js';
import { isPendingUserMessage } from './message-semantics.js';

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

function messageQuoteView(scope, message) {
    if (!message.quoteMessageId) return null;
    const q = scope.messages?.[message.quoteMessageId];
    return q
        ? {
            status: 'available',
            messageId: message.quoteMessageId,
            content: q.content,
            senderName: asText(q.senderName, 120) || groupMemberDisplayName(scope, q.senderId),
            storyTime: q.storyTime,
        }
        : { status: 'deleted', messageId: message.quoteMessageId, content: '' };
}

const messageWithQuote = (scope, message) => (message ? { ...copy(message), quote: messageQuoteView(scope, message) } : null);
const messageWithQuoteForRead = (scope, message) => (message ? { ...normalizeMessageForRead(message), quote: messageQuoteView(scope, message) } : null);

function messagesById(scope, conversationId, messageIds) {
    if (conversationId !== undefined) getConversation(scope, conversationId);
    return uniqueIds(messageIds)
        .map((id) => scope.messages?.[id])
        .filter((m) => m && (conversationId === undefined || m.conversationId === conversationId))
        .sort((a, b) => a.sequence - b.sequence);
}

function conversationHistories(scope, conversationIds, limit) {
    if (!conversationIds.length) return {};
    const groups = new Map();
    for (const id of conversationIds) {
        getConversation(scope, id);
        groups.set(id, []);
    }
    for (const message of Object.values(scope.messages || {})) {
        groups.get(message.conversationId)?.push(message);
    }
    const size = Number(limit);
    for (const [id, messages] of groups) {
        messages.sort((a, b) => a.sequence - b.sequence);
        const selected = Number.isInteger(size) && size > 0 ? messages.slice(-size) : messages;
        groups.set(id, selected.map(message => messageWithQuoteForRead(scope, message)));
    }
    return Object.fromEntries(groups);
}

function latestConversationMessage(scope, conversation, accept = () => true) {
    const matches = (m) => m.conversationId === conversation.conversationId && accept(m);
    const last = scope.messages[conversation.lastMessageId];
    if (last && matches(last)) return last;
    let latest = null;
    for (const message of Object.values(scope.messages)) {
        if (matches(message) && (!latest || Number(message.sequence) >= Number(latest.sequence))) latest = message;
    }
    return latest;
}

function orderedConversations(scope, filters) {
    const { platform, assistant, conversationIds, kind, formalName } = filters || {};
    const table = scope.conversations || {};
    const candidates = Array.isArray(conversationIds)
        ? uniqueIds(conversationIds).filter(id => Object.hasOwn(table, id)).map(id => table[id])
        : Object.values(table);
    const selected = filters ? candidates.filter(c => (
        (assistant === undefined || Boolean(c.assistantCharacterId) === assistant)
        && (!kind || c.kind === kind)
        && (!platform || normalizeMessagingPlatform(c.platform) === platform)
        && (!formalName || asText(c.formalName || scope.people?.[c.personId]?.formalName, 256) === formalName)
    )) : candidates;
    const arrival = (c) => scope.messages?.[c.lastMessageId]?.arrivalOrder || 0;
    return selected.sort((a, b) => arrival(b) - arrival(a));
}

function conversationSummary(scope, conversation) {
    const group = conversation.kind === 'group' ? scope.groups?.[conversation.groupId] || null : null;
    const person = conversation.kind === 'private' ? scope.people?.[conversation.personId] || null : null;
    return {
        conversation: normalizeConversationForRead(scope, conversation),
        person: normalizePersonForRead(person),
        group: group ? {
            ...group,
            members: (Array.isArray(group.memberIds) ? group.memberIds : []).map((id) => normalizePersonForRead(scope.people?.[id] || null)),
        } : null,
        lastMessage: messageWithQuoteForRead(scope, scope.messages?.[conversation.lastMessageId]),
    };
}

function findImageLibraryAsset(state, assetId) {
    const id = asText(assetId, 256);
    return id ? state.sharedResources?.[SHARED_IMAGE_LIBRARY_KEY]?.[id] || null : null;
}

function imageLibraryKind(library) {
    const name = asText(library, 64);
    const kind = IMAGE_LIBRARY_KINDS[name];
    if (!kind) throw new QQV2DomainError(t('图片资料库类型无效'), 'image_library_invalid');
    return { library: name, kind };
}

const imageLibraryAssets = (state, library) => {
    const { library: name } = imageLibraryKind(library);
    return Object.values(state.sharedResources?.[SHARED_IMAGE_LIBRARY_KEY] || {}).filter((a) => a.library === name);
};

function chooseImageLibraryAssetId(state, library, random) {
    const assets = imageLibraryAssets(state, library);
    if (assets.length === 0) return '';
    const v = Number(random());
    return assets[Math.max(0, Math.min(assets.length - 1, Math.floor(Number.isFinite(v) ? v * assets.length : 0)))].assetId;
}

function requireProfileAsset(state, scope, assetId, expectedKind, conversationId = '') {
    const id = asText(assetId, 256);
    if (!id) return '';
    const asset = scope.assets[id] || findImageLibraryAsset(state, id);
    if (!asset) throw new QQV2DomainError(t('QQ 媒体资源不存在或不属于当前作用域'), 'asset_not_found');
    if (asset.kind !== expectedKind) throw new QQV2DomainError(t('QQ 媒体资源类型不匹配'), 'asset_kind_mismatch');
    const targetConvId = asText(conversationId, 256);
    if (targetConvId && asset.conversationId && asset.conversationId !== targetConvId) {
        throw new QQV2DomainError(t('QQ 媒体资源不属于当前会话'), 'asset_conversation_mismatch');
    }
    return asset.assetId;
}

function requireMessageTextColor(value) {
    if (value !== 'white' && value !== 'black') throw new QQV2DomainError(t('消息字色只能选择白色或黑色'), 'message_text_color_invalid');
    return value;
}

function applyPlatformAssetPatch(state, scope, target, mapKey, patch, expectedKind) {
    if (!patch || typeof patch !== 'object') return;
    const pf = tryParseMessagingPlatform(patch.platform);
    if (!pf) return;
    const validated = requireProfileAsset(state, scope, patch.assetId, expectedKind);
    const nextMap = { ...(target[mapKey] || {}) };
    if (validated) nextMap[pf] = validated;
    else delete nextMap[pf];
    if (Object.keys(nextMap).length) target[mapKey] = nextMap;
    else delete target[mapKey];
}

function applyProfilePatch(state, scope, target, profile) {
    const assetFields = [
        ['avatarAssetId', 'avatar'],
        ['avatarFrameAssetId', 'avatar-frame'],
        ['bubbleAssetId', 'bubble'],
        ['profileBackgroundAssetId', 'profile-background'],
    ];
    for (const [field, kind] of assetFields) {
        if (Object.hasOwn(profile, field)) target[field] = requireProfileAsset(state, scope, profile[field], kind);
    }
    if (Object.hasOwn(profile, 'signature')) target.signature = asText(profile.signature, 1000);
    if (Object.hasOwn(profile, 'gender')) target.gender = asText(profile.gender, 120);
    if (Object.hasOwn(profile, 'birthday')) target.birthday = asText(profile.birthday, 120);
    if (Object.hasOwn(profile, 'messageTextColor')) target.messageTextColor = requireMessageTextColor(profile.messageTextColor);
    applyPlatformAssetPatch(state, scope, target, 'platformAvatars', profile.platformAvatarPatch, 'avatar');
    applyPlatformAssetPatch(state, scope, target, 'platformProfileBackgrounds', profile.platformProfileBackgroundPatch, 'profile-background');
    if (Object.hasOwn(profile, 'voiceId')) {
        target.voiceId = asText(profile.voiceId, 256);
        delete target.voice;
    }
}

function createPrivatePerson(state, scope, formalName, random) {
    const person = {
        personId: createId('person'),
        scopeId: scope.scopeId,
        formalName,
        normalizedName: formalName,
        avatarAssetId: chooseImageLibraryAssetId(state, 'avatar', random),
        messageTextColor: 'black',
        signature: '',
        gender: '',
        birthday: '',
        profileBackgroundAssetId: '',
    };
    assignPersonAppearance(state, person, random);
    person.profileBackgroundAssetId ||= chooseImageLibraryAssetId(state, 'profile-background', random);
    return person;
}

function findOrCreatePrivatePerson(state, scope, formalName, random) {
    let person = Object.values(scope.people).find((c) => !c.assistantCharacterId && c.formalName === formalName) || null;
    if (!person) {
        person = createPrivatePerson(state, scope, formalName, random);
        scope.people[person.personId] = person;
    }
    return person;
}

function createPrivateConversation(state, scope, person, random, platform = QQ_PLATFORM_ID) {
    return {
        conversationId: createId('private'),
        scopeId: scope.scopeId,
        kind: 'private',
        platform: normalizeMessagingPlatform(platform),
        personId: person.personId,
        groupId: '',
        status: 'active',
        remark: '',
        backgroundAssetId: outfitChatBackground(state, person) || chooseImageLibraryAssetId(state, 'chat-background', random),
        unreadCount: 0,
        nextSequence: 1,
        lastSequence: 0,
        lastMessageId: '',
        injection: createDefaultInjection(),
    };
}

function findOrCreatePrivateConversation(state, scope, input, random) {
    const person = findOrCreatePrivatePerson(state, scope, exactContactFormalName(input.name), random);
    const existing = Object.values(scope.conversations).find((c) => c.kind === 'private' && c.personId === person.personId);
    if (existing) return { person, conversation: existing, created: false };
    const conversation = createPrivateConversation(state, scope, person, random, input.platform);
    scope.conversations[conversation.conversationId] = conversation;
    return { person, conversation, created: true };
}

function buildGroupAndConversation(state, scope, { name, ownerId, memberIds, selfRole, platform }, random) {
    const groupId = createId('group');
    const conversationId = createId('group-conversation');
    const group = {
        groupId, scopeId: scope.scopeId, conversationId, name, ownerId,
        adminIds: [], memberIds, selfRole, selfExited: false, status: 'active', mutes: {},
    };
    const conversation = {
        conversationId, scopeId: scope.scopeId, kind: 'group', platform, personId: '', groupId,
        status: 'active', backgroundAssetId: chooseImageLibraryAssetId(state, 'chat-background', random),
        unreadCount: 0, nextSequence: 1, lastSequence: 0, lastMessageId: '', injection: createDefaultInjection(),
    };
    scope.groups[groupId] = group;
    scope.conversations[conversationId] = conversation;
    return { group, conversation };
}

function normalizeImportedContactAsset(value, expectedKind, label) {
    if (value === null || value === undefined) return null;
    if (!isObj(value) || !(value.blob instanceof Blob)) throw new QQV2DomainError(t`${label}图片无效`, 'contact_import_asset_invalid');
    const mimeType = asText(value.mimeType || value.blob.type, 128).toLowerCase();
    if (!/^image\/[a-z0-9.+-]+$/u.test(mimeType)) throw new QQV2DomainError(t`${label}图片类型无效`, 'contact_import_asset_invalid');
    return {
        kind: expectedKind,
        blob: value.blob,
        mimeType,
        ...(expectedKind === 'avatar-frame' && value.avatarFrameTransform ? { avatarFrameTransform: normalizeAvatarFrameTransform(value.avatarFrameTransform) } : {}),
        ...(expectedKind === 'bubble' && value.bubble !== undefined ? { bubble: normalizeBubbleStyle(value.bubble) } : {}),
    };
}

function normalizeImportedPrivateContact(input, index) {
    if (!isObj(input)) throw new QQV2DomainError(t`导入联系人 ${index + 1} 无效`, 'contact_import_invalid');
    const voice = normalizeQQContactVoice(input.voice);
    return {
        formalName: exactContactFormalName(input.formalName),
        signature: asText(input.signature, 1000),
        gender: asText(input.gender, 120),
        birthday: asText(input.birthday, 120),
        voiceId: voice ? '' : asText(input.voiceId, 256),
        ...(voice ? { voice } : {}),
        messageTextColor: requireMessageTextColor(input.messageTextColor ?? 'black'),
        avatar: normalizeImportedContactAsset(input.avatar, 'avatar', '头像'),
        profileBackground: normalizeImportedContactAsset(input.profileBackground, 'profile-background', '资料背景'),
        chatBackground: normalizeImportedContactAsset(input.chatBackground, 'background', '聊天背景'),
        ...(Object.hasOwn(input, 'avatarFrame') ? { avatarFrame: normalizeImportedContactAsset(input.avatarFrame, 'avatar-frame', '头像框') } : {}),
        ...(Object.hasOwn(input, 'bubble') ? { bubble: normalizeImportedContactAsset(input.bubble, 'bubble', '气泡') } : {}),
    };
}

function activatePrivateContact(scope, conversation, person, input = {}) {
    const activated = conversation.status !== 'active';
    const restoredFriendship = conversation.status === 'readonly';
    conversation.status = 'active';
    if (restoredFriendship) {
        appendSystemMessage(scope, conversation, t`${asText(input.userName, 120) || t('用户')}和${person.formalName}成为好友`, asText(input.storyTime, 128));
    }
    return activated;
}

function deleteUnactivatedPrivateContact(scope, conversation, person) {
    const conversationId = conversation.conversationId;
    const releasable = new Set([conversation.backgroundAssetId, ...PERSON_ASSET_FIELDS.map((f) => person[f])]);
    const messages = Object.values(scope.messages).filter((m) => m.conversationId === conversationId);
    const refs = collectRemovedMessageRefs(messages);
    for (const msg of messages) delete scope.messages[msg.messageId];
    for (const id of refs.assetIds) releasable.add(id);
    removeVoiceAssetsIfUnreferenced(scope, refs.voiceAssetIds);
    for (const asset of Object.values(scope.assets)) {
        if (asset.conversationId === conversationId) releasable.add(asset.assetId);
    }
    delete scope.conversations[conversationId];
    if (!personStillReferenced(scope, person.personId)) delete scope.people[person.personId];
    removeUnreferencedAssets(scope, releasable);
    return { removed: true, conversation: copy(conversation), person: copy(person) };
}

function syncSenderAvatar(scope, senderId, assetId) {
    Object.values(scope.messages).forEach((m) => { if (m.senderId === senderId) m.senderAvatarAssetId = assetId; });
}

const groupParticipantIds = (group) => [...(group.selfExited ? [] : [SELF_ID]), ...group.memberIds];

function participantRole(group, personId) {
    const id = asText(personId, 256);
    if (!groupParticipantIds(group).includes(id)) return '';
    if (group.ownerId === id) return 'owner';
    return group.adminIds.includes(id) ? 'admin' : 'member';
}

function canManageTarget(group, actorId, targetId) {
    const [actorRole, targetRole] = [participantRole(group, actorId), participantRole(group, targetId)];
    if (!actorRole || !targetRole || actorId === targetId) return false;
    return actorRole === 'owner' || (actorRole === 'admin' && targetRole === 'member');
}

function requireOwner(group, actorId) {
    if (participantRole(group, actorId) !== 'owner') throw new QQV2DomainError(t('只有群主可以执行此操作'), 'permission_denied');
}

function requireGroupManager(group, actorId, targetId = '') {
    if (targetId && !canManageTarget(group, actorId, targetId)) {
        throw new QQV2DomainError(t('当前群身份没有管理该成员的权限'), 'permission_denied');
    }
    const role = participantRole(group, actorId);
    if (role !== 'owner' && role !== 'admin') throw new QQV2DomainError(t('只有群主或管理员可以执行此操作'), 'permission_denied');
}

function parseStoryTime(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(asText(value, 128));
    if (!m) return null;
    const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0)];
    const time = Date.UTC(y, mo - 1, d, h, mi);
    const dt = new Date(time);
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? time : null;
}

function formatStoryTime(time) {
    const d = new Date(time);
    const two = (v) => String(v).padStart(2, '0');
    return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

function normalizeMuteUntil(duration, storyTime) {
    if (!Object.hasOwn(MUTE_DURATIONS, duration)) throw new QQV2DomainError(t('禁言时长必须是已支持的五档之一'), 'invalid_mute_duration');
    if (duration === '永久') return 'permanent';
    const origin = parseStoryTime(storyTime);
    if (origin === null) throw new QQV2DomainError(t('禁言需要有效的故事时间'), 'story_time_required');
    return formatStoryTime(origin + MUTE_DURATIONS[duration] * 60_000);
}

function isMuted(group, personId, storyTime) {
    const until = group.mutes[personId];
    if (!until) return false;
    if (until === 'permanent') return true;
    const [now, expiry] = [parseStoryTime(storyTime), parseStoryTime(until)];
    if (now !== null && expiry !== null && now >= expiry) {
        delete group.mutes[personId];
        return false;
    }
    return true;
}

const appendSystemMessage = (scope, conversation, content, storyTime) => appendOneMessage(
    scope, conversation, { senderId: '__system__', senderType: 'system', type: 'system', content, storyTime }, { skipSenderValidation: true },
);

function messageSenderSnapshot(scope, input, senderId, senderType) {
    if (senderType === 'system' || senderId === '__system__') return { senderName: t('系统'), senderAvatarAssetId: '' };
    if (senderId === SELF_ID) {
        return { senderName: asText(input?.senderName, 120), senderAvatarAssetId: asText(scope.selfProfile?.avatarAssetId || input?.senderAvatarAssetId, 256) };
    }
    const person = scope.people[senderId];
    return {
        senderName: asText(person?.formalName || input?.senderName, 120),
        senderAvatarAssetId: asText(person?.avatarAssetId || input?.senderAvatarAssetId, 256),
    };
}

function appendOneMessage(scope, conversation, input, options = {}) {
    const type = asText(input?.type, 32);
    if (!MESSAGE_TYPES.has(type)) throw new QQV2DomainError(t('不支持的 QQ 消息类型'), 'invalid_message_type');
    const senderId = requireText(input?.senderId, '消息发送者', 256);
    const senderType = requireText(input?.senderType, '消息发送者类型', 32);
    const storyTime = asText(input?.storyTime, 128);
    const content = String(input?.content ?? '');
    const sender = messageSenderSnapshot(scope, input, senderId, senderType);

    if (!options.skipSenderValidation && conversation.kind === 'group') {
        const group = getGroup(scope, conversation.groupId);
        if (group.status !== 'active') throw new QQV2DomainError(t('已解散群聊不能发送消息'), 'group_read_only');
        if (senderId === SELF_ID && (group.selfExited || conversation.status !== 'active')) {
            throw new QQV2DomainError(t('已退出群聊不能发送消息'), 'group_read_only');
        }
        if (!groupParticipantIds(group).includes(senderId)) throw new QQV2DomainError(t('发送者不在当前群聊中'), 'group_member_not_found');
        if (isMuted(group, senderId, storyTime)) throw new QQV2DomainError(t('该成员当前处于禁言状态'), 'group_member_muted');
    }
    if (!options.skipSenderValidation && conversation.kind === 'private' && senderId !== SELF_ID && senderId !== conversation.personId) {
        throw new QQV2DomainError(t('私聊发送者与会话人物不一致'), 'private_sender_invalid');
    }
    let transfer = input?.transfer ? copy(input.transfer) : null;
    if (type === 'transfer') {
        if (!transfer) throw new QQV2DomainError(t('转账内容不能为空'), 'transfer_invalid');
        const recipientId = asText(transfer.recipientId, 256)
            || (conversation.kind === 'private' ? (senderId === SELF_ID ? conversation.personId : SELF_ID) : '');
        if (!recipientId) throw new QQV2DomainError(t('群转账必须指定收款人'), 'transfer_recipient_required');
        if (recipientId === senderId) throw new QQV2DomainError(t('不能给自己转账'), 'transfer_recipient_invalid');
        const participants = conversation.kind === 'group' ? groupParticipantIds(getGroup(scope, conversation.groupId)) : [SELF_ID, conversation.personId];
        if (!participants.includes(recipientId)) throw new QQV2DomainError(t('转账收款人不在当前会话中'), 'transfer_recipient_invalid');
        transfer = { ...transfer, recipientId, status: asText(transfer.status, 32) || 'pending' };
    }

    const quoteMessageId = asText(input?.quoteMessageId, 256);
    const quoteMessage = quoteMessageId ? scope.messages[quoteMessageId] : null;
    if (quoteMessageId && !quoteMessage) throw new QQV2DomainError(t('被引用消息不存在'), 'quote_not_found');
    if (quoteMessage && quoteMessage.conversationId !== conversation.conversationId) {
        throw new QQV2DomainError(t('被引用消息不属于当前会话'), 'quote_conversation_mismatch');
    }
    const mentionIds = uniqueIds(input?.mentionIds);
    if (conversation.kind === 'group') {
        const group = getGroup(scope, conversation.groupId);
        if (mentionIds.some((id) => !groupParticipantIds(group).includes(id))) {
            throw new QQV2DomainError(t('结构化提及目标不在当前群聊中'), 'mention_not_found');
        }
        if (input?.mentionAll === true && !['owner', 'admin'].includes(participantRole(group, senderId))) {
            throw new QQV2DomainError(t('只有群主或管理员可以提及全体成员'), 'permission_denied');
        }
    }

    const sequence = Number(conversation.nextSequence || 1);
    const message = {
        messageId: createId('message'),
        arrivalOrder: ++scope.lastMessageOrder,
        scopeId: scope.scopeId,
        conversationId: conversation.conversationId,
        sequence,
        senderId,
        senderType,
        senderName: sender.senderName,
        senderAvatarAssetId: sender.senderAvatarAssetId,
        type,
        content,
        storyTime,
        quoteMessageId,
        mentionIds,
        mentionAll: input?.mentionAll === true,
        transfer,
        stickerId: asText(input?.stickerId, 256),
        assetId: asText(input?.assetId, 256),
        generatedImagePath: asText(input?.generatedImagePath, 2048),
        generatedAt: posTrunc(input?.generatedAt),
        selectedForInjection: input?.selectedForInjection === true,
    };
    scope.messages[message.messageId] = message;
    conversation.hiddenFromMessages = false;
    conversation.nextSequence = sequence + 1;
    conversation.lastSequence = sequence;
    conversation.lastMessageId = message.messageId;
    return copy(message);
}

function updateConversationAfterMessageRemoval(scope, conversation) {
    const last = latestConversationMessage(scope, conversation);
    conversation.lastMessageId = last?.messageId || '';
    conversation.lastSequence = last?.sequence || 0;
}

const isPrivateFriend = (scope, personId) => Object.values(scope.conversations).some((c) => (
    c.kind === 'private' && !c.assistantCharacterId && c.personId === personId && (c.status === 'active' || c.status === 'contact')
));

const personStillReferenced = (scope, personId) => (
    Object.values(scope.conversations).some((c) => c.personId === personId)
    || Object.values(scope.groups).some((g) => g.memberIds.includes(personId) || g.ownerId === personId)
);

// 只核对本次释放的图片，排除图库资源和仍被任意人物、会话或消息使用的引用。
function removeUnreferencedAssets(scope, assetIds) {
    const unused = new Set();
    for (const raw of assetIds) {
        const id = asText(raw, 256);
        if (id && scope.assets[id] && !scope.assets[id].library) unused.add(id);
    }
    if (!unused.size) return;
    for (const profile of [scope.selfProfile, ...Object.values(scope.people)]) {
        for (const id of collectProfileAssetIds(profile)) unused.delete(id);
        if (!unused.size) return;
    }
    for (const conv of Object.values(scope.conversations)) unused.delete(conv.backgroundAssetId);
    if (!unused.size) return;
    for (const message of Object.values(scope.messages)) {
        unused.delete(message.assetId);
        unused.delete(message.senderAvatarAssetId);
        if (!unused.size) return;
    }
    for (const id of unused) delete scope.assets[id];
}

function unreferencedGeneratedImagePaths(state, paths) {
    if (paths.length === 0) return [];
    const unreferenced = new Set(paths);
    for (const scope of Object.values(state.scopes || {})) {
        for (const msg of Object.values(scope?.messages || {})) {
            unreferenced.delete(asText(msg.generatedImagePath, 2048));
            if (unreferenced.size === 0) return [];
        }
    }
    return paths.filter((p) => unreferenced.has(p));
}

const voiceAssetStillReferenced = (scope, assetId) => {
    const id = asText(assetId, 256);
    return Boolean(id) && Object.values(scope.messages || {}).some((m) => asText(m.voice?.assetId, 256) === id);
};

function removeVoiceAssetIfUnreferenced(scope, assetId) {
    const id = asText(assetId, 256);
    if (id && scope.voiceAssets[id] && !voiceAssetStillReferenced(scope, id)) delete scope.voiceAssets[id];
}

function removeVoiceAssetsIfUnreferenced(scope, assetIds) {
    if (assetIds.length === 0) return;
    if (assetIds.length === 1) return removeVoiceAssetIfUnreferenced(scope, assetIds[0]);
    const referenced = new Set(Object.values(scope.messages || {}).map((m) => asText(m.voice?.assetId, 256)).filter(Boolean));
    assetIds.forEach((id) => { if (!referenced.has(id)) delete scope.voiceAssets[id]; });
}

function collectRemovedMessageRefs(messages) {
    return {
        assetIds: messages.flatMap((m) => [m.assetId, m.senderAvatarAssetId]),
        generatedImagePaths: uniqueIds(messages.map((m) => m.generatedImagePath), 2048),
        voiceAssetIds: uniqueIds(messages.map((m) => m.voice?.assetId)),
    };
}

function returnPendingGroupTransfers(scope, conversationId, recipientIds, storyTime) {
    const recipients = recipientIds ? new Set(recipientIds) : null;
    Object.values(scope.messages).forEach((m) => {
        if (m.conversationId !== conversationId || m.type !== 'transfer' || m.transfer?.status !== 'pending'
            || (recipients && !recipients.has(m.transfer.recipientId))) return;
        m.transfer.status = 'returned';
        m.transfer.handledStoryTime = storyTime;
    });
}

function applyGroupManagement(scope, input = {}) {
    const group = getGroup(scope, input.groupId);
    const conversation = getConversation(scope, group.conversationId);
    const action = asText(input.action, 64);
    const actorId = asText(input.actorId, 256) || SELF_ID;
    const targetId = asText(input.targetPersonId, 256);
    const storyTime = asText(input.storyTime, 128);
    const actorName = groupMemberDisplayName(scope, actorId);
    const targetName = groupMemberDisplayName(scope, targetId);

    if (group.status === 'dissolved' || conversation.status === 'dissolved') {
        throw new QQV2DomainError(t('已解散群聊不能再管理'), 'group_dissolved');
    }

    switch (action) {
    case 'rename':
        requireGroupManager(group, actorId);
        group.name = requireText(input.value, '群名称', 120);
        appendSystemMessage(scope, conversation, t`${actorName}修改了群名称`, storyTime);
        break;
    case 'add':
        requireGroupManager(group, actorId);
        if (targetId === SELF_ID) throw new QQV2DomainError(t('当前用户已经在群聊中'), 'group_member_invalid');
        getPerson(scope, targetId);
        if ((!input.allowNonFriend && !isPrivateFriend(scope, targetId)) || group.memberIds.includes(targetId)) {
            throw new QQV2DomainError(t('不能添加该群成员'), 'group_member_invalid');
        }
        group.memberIds.push(targetId);
        appendSystemMessage(scope, conversation, t`${targetName}加入了群聊`, storyTime);
        break;
    case 'remove':
    case 'kick':
        requireGroupManager(group, actorId, targetId);
        returnPendingGroupTransfers(scope, conversation.conversationId, [targetId], storyTime);
        if (targetId === SELF_ID) {
            group.selfExited = true;
            group.selfRole = 'member';
            conversation.status = 'exited';
        } else {
            group.memberIds = group.memberIds.filter((id) => id !== targetId);
            group.adminIds = group.adminIds.filter((id) => id !== targetId);
            delete group.mutes[targetId];
        }
        appendSystemMessage(scope, conversation, t`${targetName}已被移出群聊`, storyTime);
        break;
    case 'appoint-admin':
        requireOwner(group, actorId);
        if (participantRole(group, targetId) !== 'member') throw new QQV2DomainError(t('只能任命普通成员为管理员'), 'group_role_invalid');
        group.adminIds.push(targetId);
        if (targetId === SELF_ID) group.selfRole = 'admin';
        appendSystemMessage(scope, conversation, t`${targetName}已被设为管理员`, storyTime);
        break;
    case 'revoke-admin':
        requireOwner(group, actorId);
        if (participantRole(group, targetId) !== 'admin') throw new QQV2DomainError(t('目标不是管理员'), 'group_role_invalid');
        group.adminIds = group.adminIds.filter((id) => id !== targetId);
        if (targetId === SELF_ID) group.selfRole = 'member';
        appendSystemMessage(scope, conversation, t`${targetName}不再是管理员`, storyTime);
        break;
    case 'mute': {
        requireGroupManager(group, actorId, targetId);
        const duration = asText(input.duration, 64);
        group.mutes[targetId] = normalizeMuteUntil(duration, storyTime);
        appendSystemMessage(scope, conversation, t`${targetName}已被禁言${t(duration)}`, storyTime);
        break;
    }
    case 'unmute':
        requireGroupManager(group, actorId, targetId);
        delete group.mutes[targetId];
        appendSystemMessage(scope, conversation, t`${targetName}已解除禁言`, storyTime);
        break;
    case 'leave': {
        const role = participantRole(group, actorId);
        if (!role) throw new QQV2DomainError(t('退群人物不在当前群聊中'), 'group_member_not_found');
        if (role === 'owner') throw new QQV2DomainError(t('群主必须先转让群主或解散群聊'), 'group_owner_must_transfer');
        returnPendingGroupTransfers(scope, conversation.conversationId, [actorId], storyTime);
        group.adminIds = group.adminIds.filter((id) => id !== actorId);
        delete group.mutes[actorId];
        if (actorId === SELF_ID) {
            group.selfExited = true;
            group.selfRole = 'member';
            conversation.status = 'exited';
        } else {
            group.memberIds = group.memberIds.filter((id) => id !== actorId);
        }
        appendSystemMessage(scope, conversation, t`${actorName}退出了群聊`, storyTime);
        break;
    }
    case 'reinvite':
        requireGroupManager(group, actorId);
        if (targetId !== SELF_ID || !group.selfExited) throw new QQV2DomainError(t('当前不能重新邀请该成员'), 'group_reinvite_invalid');
        group.selfExited = false;
        group.selfRole = 'member';
        conversation.status = 'active';
        appendSystemMessage(scope, conversation, t`${actorName}邀请你重新加入群聊`, storyTime);
        conversation.unreadCount = 0;
        conversation.lastJoinedSequence = conversation.lastSequence;
        break;
    case 'transfer-owner':
        requireOwner(group, actorId);
        if (targetId === actorId || !groupParticipantIds(group).includes(targetId)) {
            throw new QQV2DomainError(t('新群主必须是当前其他成员'), 'group_owner_invalid');
        }
        group.ownerId = targetId;
        group.adminIds = group.adminIds.filter((id) => id !== actorId && id !== targetId);
        if (targetId === SELF_ID) group.selfRole = 'owner';
        else if (actorId === SELF_ID) group.selfRole = 'member';
        appendSystemMessage(scope, conversation, t`${targetName}已成为群主`, storyTime);
        break;
    case 'dissolve':
        requireOwner(group, actorId);
        returnPendingGroupTransfers(scope, conversation.conversationId, null, storyTime);
        group.status = 'dissolved';
        conversation.status = 'dissolved';
        appendSystemMessage(scope, conversation, t`${actorName}解散了群聊`, storyTime);
        break;
    default:
        throw new QQV2DomainError(t('不支持的群管理动作'), 'group_action_invalid');
    }
    return group;
}

function deleteConversationState(state, scopeId, conversationId) {
    const scope = getScope(state, scopeId, false);
    const conversation = getConversation(scope, conversationId);
    const group = conversation.kind === 'group' ? getGroup(scope, conversation.groupId) : null;
    const retainPrivateContact = conversation.kind === 'private' && !conversation.assistantCharacterId && isPrivateFriend(scope, conversation.personId);
    const retainActiveGroup = conversation.kind === 'group' && conversation.status === 'active' && group.status === 'active' && group.selfExited !== true;
    const mode = conversation.kind === 'private'
        ? 'private'
        : (retainActiveGroup ? 'group-history' : (group.ownerId === SELF_ID ? 'dissolved' : 'exited'));
    const affectedPersonIds = conversation.kind === 'private' ? [conversation.personId] : [...new Set([...group.memberIds, group.ownerId])];
    const deletedMessages = Object.values(scope.messages).filter((m) => m.conversationId === conversationId);
    const refs = collectRemovedMessageRefs(deletedMessages);
    const releasedAssetIds = new Set([conversation.backgroundAssetId, ...refs.assetIds]);
    deletedMessages.forEach((m) => delete scope.messages[m.messageId]);
    Object.values(scope.assets).filter((a) => a.conversationId === conversationId).forEach((a) => releasedAssetIds.add(a.assetId));

    if (retainPrivateContact || retainActiveGroup) {
        conversation.status = retainActiveGroup ? 'active' : 'contact';
        if (retainActiveGroup) {
            conversation.hiddenFromMessages = true;
            delete conversation.lastJoinedSequence;
        }
        Object.assign(conversation, {
            backgroundAssetId: '', unreadCount: 0, nextSequence: 1, lastSequence: 0, lastMessageId: '', injection: createDefaultInjection(),
        });
    } else {
        delete scope.conversations[conversationId];
    }
    if (conversation.kind === 'group' && !retainActiveGroup) delete scope.groups[conversation.groupId];
    if (!retainPrivateContact && !retainActiveGroup) {
        affectedPersonIds.forEach((personId) => {
            if (personStillReferenced(scope, personId) || !scope.people[personId]) return;
            PERSON_ASSET_FIELDS.forEach((f) => releasedAssetIds.add(scope.people[personId][f]));
            delete scope.people[personId];
        });
    }
    removeUnreferencedAssets(scope, releasedAssetIds);
    removeVoiceAssetsIfUnreferenced(scope, refs.voiceAssetIds);
    return {
        deletedConversationId: conversationId,
        mode,
        releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, refs.generatedImagePaths),
    };
}

function incrementUnread(conversation, amount) {
    conversation.unreadCount = nonNegIntOr(conversation.unreadCount, 0) + amount;
    return { conversationId: conversation.conversationId, unreadCount: conversation.unreadCount };
}

function updateIncomingUnread(scope, messageIds, includeConversation) {
    const counts = new Map();
    for (const id of messageIds) {
        const message = scope.messages[id];
        if (message?.senderType !== 'person' || !includeConversation(message.conversationId)) continue;
        const conversation = scope.conversations[message.conversationId];
        if (!conversation || message.sequence <= (conversation.lastJoinedSequence || 0)) continue;
        if (conversation.kind === 'group' && scope.groups?.[conversation.groupId]?.selfExited === true) continue;
        counts.set(conversation, (counts.get(conversation) || 0) + 1);
    }
    return Array.from(counts, ([conversation, amount]) => incrementUnread(conversation, amount));
}

function applyHandledUserSequences(scope, sequences, unreadConversationIds) {
    if (!sequences) return;
    // 通常只需校验一个会话。只记本批次要找的序号，找到后即可结束。
    const invalidBoundary = () => new QQV2DomainError(t('未回复批次边界必须指向当前会话的用户消息'), 'handled_boundary_invalid');
    const remaining = new Map();
    for (const [id, sequence] of Object.entries(sequences)) {
        if (unreadConversationIds.has(id)) continue;
        const { conversationId } = getConversation(scope, id);
        const boundary = Number(sequence);
        if (!Number.isInteger(boundary) || boundary < 1) throw invalidBoundary();
        if (!remaining.has(conversationId)) remaining.set(conversationId, new Set());
        remaining.get(conversationId).add(String(boundary));
    }
    if (!remaining.size) return;
    for (const message of Object.values(scope.messages)) {
        if (message.senderId !== SELF_ID) continue;
        const { conversationId, sequence } = message;
        const boundaries = remaining.get(conversationId);
        if (!boundaries?.delete(String(sequence))) continue;
        const conversation = scope.conversations[conversationId];
        conversation.lastHandledUserSequence = Math.max(Number(conversation.lastHandledUserSequence || 0), Number(sequence));
        if (!boundaries.size) remaining.delete(conversationId);
        if (!remaining.size) return;
    }
    throw invalidBoundary();
}

// 整批共享同一份事务草稿。后续动作可引用前面创建的人物、会话和消息。
function applyActionBatch(state, scopeId, actions, opts, random) {
    if (typeof opts.isCurrent === 'function' && !opts.isCurrent()) throw new QQV2DomainError(t('AI 动作批次已被新的请求取代'), 'request_cancelled');
    const scope = getScope(state, scopeId, false);
    if (!Array.isArray(actions)) throw new QQV2DomainError(t('AI 动作批次必须是数组'), 'action_batch_invalid');
    const storyTime = asText(opts.storyTime, 128);
    const convRefs = new Map(Object.entries(opts.references || {}));
    const personRefs = new Map();
    const createdConversationIds = [];
    const createdWithoutMessage = new Set();
    const unreadConversationIds = new Set();
    const enabledPlatformSet = opts.enabledPlatforms instanceof Set || Array.isArray(opts.enabledPlatforms)
        ? new Set([...opts.enabledPlatforms].map((id) => normalizeMessagingPlatform(id)))
        : null;
    const applied = [];
    const resolveConv = (ref) => getConversation(scope, convRefs.get(ref) || ref);
    const resolvePerson = (ref) => personRefs.get(ref) || ref;

    const createPrivate = (action) => {
        if (convRefs.has(action.id)) throw new QQV2DomainError(t('新私聊引用重复'), 'action_reference_duplicate');
        const targetPlatform = normalizeMessagingPlatform(action.platform);
        if (enabledPlatformSet && !enabledPlatformSet.has(targetPlatform)) {
            throw new QQV2DomainError(t`聊天软件「${resolveMessagingPlatformLabel(targetPlatform)}」未启用，禁止新建私聊`, 'platform_disabled');
        }
        const { person, conversation: conv } = findOrCreatePrivateConversation(state, scope, action, random);
        convRefs.set(action.id, conv.conversationId);
        personRefs.set(action.id, person.personId);
        createdConversationIds.push(conv.conversationId);
        createdWithoutMessage.add(conv.conversationId);
    };

    const createGroup = (action) => {
        if (convRefs.has(action.id)) throw new QQV2DomainError(t('新群聊引用重复'), 'action_reference_duplicate');
        const memberIds = [...new Set((action.members || []).map(resolvePerson))];
        if (memberIds.length < 2) throw new QQV2DomainError(t('新群聊至少需要两名成员'), 'group_member_count');
        memberIds.forEach((pid) => {
            getPerson(scope, pid);
            if (!isPrivateFriend(scope, pid)) throw new QQV2DomainError(t('新群成员必须是已有私聊好友'), 'group_member_not_friend');
        });
        const ownerId = resolvePerson(action.owner);
        if (!memberIds.includes(ownerId)) throw new QQV2DomainError(t('NPC 群主必须是当前群成员'), 'group_owner_invalid');
        const ownerConv = Object.values(scope.conversations).find((c) => c.kind === 'private' && !c.assistantCharacterId && c.personId === ownerId);
        const groupPlatform = action.platform ? normalizeMessagingPlatform(action.platform) : normalizeMessagingPlatform(ownerConv?.platform);
        if (enabledPlatformSet && !enabledPlatformSet.has(groupPlatform)) {
            throw new QQV2DomainError(t`聊天软件「${resolveMessagingPlatformLabel(groupPlatform)}」未启用，禁止新建群聊`, 'platform_disabled');
        }
        const privateConvs = Object.values(scope.conversations).filter((c) => c.kind === 'private' && !c.assistantCharacterId && ['active', 'contact'].includes(c.status));
        for (const memberId of memberIds) {
            const memberPlatforms = privateConvs.filter((c) => c.personId === memberId).map((c) => normalizeMessagingPlatform(c.platform));
            if (memberPlatforms.length > 0 && !memberPlatforms.includes(groupPlatform)) {
                throw new QQV2DomainError(t('新群成员必须都在同一聊天软件中，不能跨软件硬拉好友建群'), 'group_member_platform_mismatch');
            }
        }
        const { conversation } = buildGroupAndConversation(state, scope, {
            name: requireText(action.name, '群名称', 120), ownerId, memberIds, selfRole: 'member', platform: groupPlatform,
        }, random);
        convRefs.set(action.id, conversation.conversationId);
        createdConversationIds.push(conversation.conversationId);
        createdWithoutMessage.add(conversation.conversationId);
    };

    const applyAction = (action) => {
        if (!action || typeof action !== 'object') throw new QQV2DomainError(t('AI 动作无效'), 'action_invalid');
        switch (action.type) {
        case 'create-private':
            createPrivate(action);
            applied.push({ type: action.type, reference: action.id });
            return;
        case 'create-group':
            createGroup(action);
            applied.push({ type: action.type, reference: action.id });
            return;
        case 'message': {
            const conv = resolveConv(action.conversation);
            const senderId = resolvePerson(action.senderPersonReference || action.sender);
            if (senderId === SELF_ID) throw new QQV2DomainError(t('AI 不能代替用户发言'), 'invalid_sender');
            if (conv.kind === 'private' && conv.status !== 'active') throw new QQV2DomainError(t('当前私聊不可发送消息'), 'private_read_only');
            const message = appendOneMessage(scope, conv, {
                senderId,
                senderType: 'person',
                type: action.messageType,
                content: action.content,
                storyTime,
                quoteMessageId: asText(action.quote, 256),
                mentionIds: (action.mentions || []).map(resolvePerson),
                mentionAll: action.mentionAll === true,
                stickerId: asText(action.stickerId, 256),
                transfer: action.messageType === 'transfer' ? { amount: action.amount, note: action.note, recipientId: resolvePerson(action.recipient), status: 'pending' } : null,
            });
            createdWithoutMessage.delete(conv.conversationId);
            applied.push({ type: action.type, messageId: message.messageId });
            return;
        }
        case 'read': {
            const conv = resolveConv(action.conversation);
            if (conv.kind !== 'private') throw new QQV2DomainError(t('read 只允许私聊'), 'read_invalid');
            if (conv.status !== 'active') throw new QQV2DomainError(t('当前私聊不可标为已读'), 'private_read_only');
            const lastSelf = latestConversationMessage(scope, conv, (m) => m.senderId === SELF_ID);
            conv.lastHandledUserSequence = lastSelf?.sequence || conv.lastHandledUserSequence || 0;
            conv.readMessageId = lastSelf?.messageId || '';
            applied.push({ type: action.type, conversationId: conv.conversationId });
            return;
        }
        case 'unread': {
            const conv = resolveConv(action.conversation);
            if (conv.kind !== 'private') throw new QQV2DomainError(t('unread 只允许私聊'), 'unread_invalid');
            unreadConversationIds.add(conv.conversationId);
            applied.push({
                type: 'unread', conversationId: conv.conversationId,
                statusText: asText(action.statusText, 64) || '忙碌中',
                deferTurns: Math.max(1, Math.min(3, Math.trunc(Number(action.deferTurns) || 1))),
            });
            return;
        }
        case 'pace': {
            const conv = resolveConv(action.conversation);
            applied.push({
                type: 'pace', conversationId: conv.conversationId,
                tier: ['instant', 'normal', 'busy'].includes(action.tier) ? action.tier : 'normal',
                statusText: asText(action.statusText, 64),
            });
            return;
        }
        case 'transfer': {
            const conv = resolveConv(action.conversation);
            const msg = getConversationMessage(scope, conv, action.message, t('转账消息不存在或不属于该会话'), 'transfer_not_found');
            if (msg.type !== 'transfer' || !msg.transfer) throw new QQV2DomainError(t('目标消息不是转账'), 'transfer_invalid');
            if (msg.transfer.status !== 'pending') throw new QQV2DomainError(t('该转账当前不能由 AI 处理'), 'transfer_not_pending');
            const actorId = action.actor ? resolvePerson(action.actor) : msg.transfer.recipientId;
            if (actorId === SELF_ID || (!action.actor && msg.senderId !== SELF_ID)) {
                throw new QQV2DomainError(t('AI 只能处理用户发给 NPC 的待收款转账'), 'transfer_recipient_invalid');
            }
            if (msg.senderId === actorId || msg.transfer.recipientId !== actorId) {
                throw new QQV2DomainError(t('转账处理人不是指定收款人'), 'transfer_recipient_invalid');
            }
            msg.transfer.status = action.action === 'accept' ? 'accepted' : 'rejected';
            msg.transfer.handledStoryTime = storyTime;
            applied.push({ type: action.type, messageId: msg.messageId, status: msg.transfer.status });
            return;
        }
        case 'none':
            applied.push({ type: action.type });
            return;
        case 'group': {
            if (resolvePerson(action.actor) === SELF_ID) throw new QQV2DomainError(t('AI 不能代替用户执行群管理'), 'permission_denied');
            const conv = resolveConv(action.conversation);
            if (conv.kind !== 'group') throw new QQV2DomainError(t('群管理动作目标必须是群聊'), 'group_action_target');
            let targetPersonId = resolvePerson(action.target);
            let allowNonFriend = false;
            if (action.action === 'add' && action.name) {
                if (!action.id || personRefs.has(action.id)) throw new QQV2DomainError(t('新增群成员引用缺失或重复'), 'action_reference_duplicate');
                const person = findOrCreatePrivatePerson(state, scope, exactContactFormalName(action.name), random);
                personRefs.set(action.id, person.personId);
                targetPersonId = person.personId;
                allowNonFriend = true;
            }
            applyGroupManagement(scope, {
                groupId: conv.groupId, action: action.action, actorId: resolvePerson(action.actor),
                targetPersonId, value: action.value, duration: action.duration, storyTime, allowNonFriend,
            });
            applied.push({ type: action.type, action: action.action, ...(action.id ? { reference: action.id } : {}) });
            return;
        }
        default:
            throw new QQV2DomainError(t('不支持的 AI 动作'), 'action_invalid');
        }
    };

    actions.forEach((action) => {
        try { applyAction(action); }
        catch (error) { if (action?.sourceLine) error.qqLine = action.sourceLine; throw error; }
    });
    if (createdWithoutMessage.size > 0) {
        throw new QQV2DomainError(t('AI 新建会话必须在同一批提供合法首条消息'), 'created_conversation_without_message');
    }
    applyHandledUserSequences(scope, opts.handledUserSequences, unreadConversationIds);
    const result = { applied, createdConversationIds };
    if (typeof opts.getOpenedConversationId === 'function') {
        const opened = opts.getOpenedConversationId(scopeId);
        const messageIds = applied.filter((a) => a.type === 'message').map((a) => a.messageId);
        result.unreadUpdates = updateIncomingUnread(scope, messageIds, (id) => id !== opened);
    }
    return result;
}

/** The stable v2 domain repository. Every mutation is a single state-store transaction. */
export function createQQV2Repository(options = {}) {
    const stateStore = options.stateStore;
    const random = typeof options.random === 'function' ? options.random : Math.random;
    if (!stateStore || typeof stateStore.read !== 'function' || typeof stateStore.transact !== 'function' || typeof stateStore.readMedia !== 'function') {
        throw new TypeError(t('QQ v2 repository 需要 stateStore'));
    }

    const assertScopeMutationCurrent = (scopeId, operationOptions = {}) => {
        if (operationOptions?.allowInactiveScope === true || !operationOptions?.scopeSession) return;
        const scopeSession = operationOptions.scopeSession;
        try {
            if (asText(scopeSession.scopeId, 512) !== asText(scopeId, 512)) throw new Error('scope mismatch');
            if (typeof scopeSession.assertCurrent === 'function') scopeSession.assertCurrent();
            else if (scopeSession.isCurrent?.() !== true) throw new Error('scope inactive');
            if (scopeSession.signal?.aborted === true) throw new Error('scope aborted');
        } catch {
            throw new QQV2DomainError(t('QQ 作用域已失效'), 'scope_inactive');
        }
    };

    const readSlice = (selector) => (
        typeof stateStore.readSlice === 'function'
            ? stateStore.readSlice(selector)
            : stateStore.read().then((state) => copy(selector(state)))
    );

    const readScope = (scopeId, selector) => readSlice((state) => selector(readRawScope(state, scopeId), state));

    const transactScoped = (scopeId, operationOptions, mutator) => stateStore.transact((state) => {
        assertScopeMutationCurrent(scopeId, operationOptions);
        return mutator(state);
    });

    const mutateScope = (scopeId, operationOptions, mutator, create = false) => transactScoped(
        scopeId, operationOptions, (state) => mutator(getScope(state, scopeId, create), state),
    );

    // 归一化只作用于仓储返回的独立副本，避免修改缓存中的原始数据。
    const finishScopeRead = ({ scope, worldbookEnabled }, { contextOnly, settingsOnly }) => {
        if (contextOnly || settingsOnly) normalizeScopeContext(scope, settingsOnly);
        else ensureScopeQQV2State(scope);
        scope.settings.worldbook.enabled = worldbookEnabled;
        return scope;
    };

    const mutateGroup = (scopeId, input) => stateStore.transact((state) => copy(applyGroupManagement(getScope(state, scopeId, false), input)));

    const saveImageLibraryAssets = async (scopeId, inputs = [], operationOptions = {}) => {
        if (!Array.isArray(inputs) || inputs.length === 0) {
            throw new QQV2DomainError('Image library assets must be a non-empty array', 'image_assets_required');
        }
        return mutateScope(scopeId, operationOptions, (_scope, state) => {
            const records = inputs.map((input) => {
                const { library, kind } = imageLibraryKind(input?.library);
                const blob = input?.blob instanceof Blob ? input.blob : null;
                if (!blob) throw new QQV2DomainError('Image library asset must provide a Blob', 'asset_blob_required');
                return { input, library, kind, blob };
            });
            if (!isObj(state.sharedResources)) state.sharedResources = {};
            if (!isObj(state.sharedResources[SHARED_IMAGE_LIBRARY_KEY])) state.sharedResources[SHARED_IMAGE_LIBRARY_KEY] = {};
            const table = state.sharedResources[SHARED_IMAGE_LIBRARY_KEY];
            const latestCreatedAt = Object.values(table).reduce((max, a) => Math.max(max, Number(a?.createdAt || 0)), 0);
            const newestCreatedAt = Math.max(Date.now(), latestCreatedAt + records.length);
            const assets = records.map(({ input, library, kind, blob }, index) => ({
                assetId: createId('asset'),
                scopeId: '',
                conversationId: '',
                kind,
                library,
                blob,
                mimeType: asText(input.mimeType || blob.type, 128),
                ...(library === 'avatar-frame' && input.avatarFrameTransform ? { avatarFrameTransform: normalizeAvatarFrameTransform(input.avatarFrameTransform) } : {}),
                createdAt: newestCreatedAt - index,
            }));
            assets.forEach((asset) => { table[asset.assetId] = asset; });
            return assets.map(copy);
        });
    };

    const findMessagePage = async (scopeId, conversationId, { beforeSequence, fromSequence, limit = 50 } = {}) => {
        if (fromSequence !== undefined && (!Number.isSafeInteger(fromSequence) || fromSequence < 0 || beforeSequence !== undefined)) {
            throw new QQV2DomainError(t('消息窗口起点无效'), 'message_window_invalid');
        }
        return readScope(scopeId, (scope) => {
            if (!scope.conversations?.[conversationId]) return null;
            const before = Number.isInteger(Number(beforeSequence)) ? Number(beforeSequence) : Number.POSITIVE_INFINITY;
            const size = Math.max(1, Math.min(200, Number(limit) || 50));
            const eligible = Object.values(scope.messages || {})
                .filter((m) => m.conversationId === conversationId && Number(m.sequence) < before)
                .sort((a, b) => a.sequence - b.sequence);
            let selected = fromSequence === undefined ? eligible.slice(-size) : eligible.filter((m) => Number(m.sequence) >= fromSequence);
            if (fromSequence !== undefined && selected.length === 0) selected = eligible.slice(-50);
            const items = selected.map((m) => messageWithQuoteForRead(scope, m));
            return { items, hasMore: eligible.length > items.length, nextBeforeSequence: items[0]?.sequence ?? null };
        });
    };

    return Object.freeze({
        listAssistantConversationTargets: (characterId) => readSlice((state) => Object.values(state.scopes || {}).flatMap((scope) => (
            Object.values(scope?.conversations || {})
                .filter((item) => item.assistantCharacterId === characterId)
                .map((item) => ({ scopeId: scope.scopeId, conversationId: item.conversationId }))
        ))),
        deleteAssistantCharacter: (scopeId, characterId, operationOptions = {}) => transactScoped(scopeId, operationOptions, (state) => {
            const library = assistantCharacterLibrary(state);
            const character = Object.hasOwn(library, characterId) ? library[characterId] : null;
            if (!character || character.isBuiltIn) throw new QQV2DomainError(t('不能删除该助手人物'), 'assistant_not_deletable');
            const results = [];
            for (const scope of Object.values(state.scopes)) {
                for (const conv of Object.values(scope.conversations || {})) {
                    if (conv.assistantCharacterId === characterId) results.push(deleteConversationState(state, scope.scopeId, conv.conversationId));
                }
            }
            delete library[characterId];
            return { deleted: true, releasedGeneratedImagePaths: results.flatMap((r) => r.releasedGeneratedImagePaths) };
        }),
        listAssistantCharacters: () => readSlice((state) => {
            const raw = state.sharedResources?.assistantCharacters;
            const snapshot = { sharedResources: { assistantCharacters: raw && typeof raw === 'object' ? copy(raw) : {} } };
            return Object.values(assistantCharacterLibrary(snapshot)).map(assistantCharacterView);
        }),
        saveAssistantCharacter: (scopeId, characterId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const library = assistantCharacterLibrary(state);
            const character = Object.hasOwn(library, characterId) ? library[characterId] : null;
            if (!character) throw new QQV2DomainError(t('助手人物不存在'), 'assistant_not_found');
            if (Object.hasOwn(patch, 'formalName')) character.formalName = requireText(patch.formalName, '姓名', 120);
            if (Object.hasOwn(patch, 'persona')) character.persona = String(patch.persona ?? '');
            if (Object.hasOwn(patch, 'avatarAssetId')) {
                const id = asText(patch.avatarAssetId, 256);
                if (id && !findImageLibraryAsset(state, id)) throw new QQV2DomainError(t('请选择图片资料中的头像'), 'asset_not_found');
                character.avatarAssetId = requireProfileAsset(state, scope, id, 'avatar');
                character.avatarUrl = '';
            }
            if (Object.hasOwn(patch, 'avatarFrameAssetId')) character.avatarFrameAssetId = requireProfileAsset(state, scope, patch.avatarFrameAssetId, 'avatar-frame');
            if (Object.hasOwn(patch, 'bubbleAssetId')) character.bubbleAssetId = requireProfileAsset(state, scope, patch.bubbleAssetId, 'bubble');
            if (Object.hasOwn(patch, 'messageTextColor')) character.messageTextColor = requireMessageTextColor(patch.messageTextColor);
            if (Object.hasOwn(patch, 'voiceId')) character.voiceId = asText(patch.voiceId, 256);
            for (const target of Object.values(state.scopes)) {
                const person = target.people?.[characterId];
                if (person?.assistantCharacterId !== characterId) continue;
                Object.assign(person, character, { normalizedName: character.formalName });
                syncSenderAvatar(target, person.personId, character.avatarAssetId);
            }
            return assistantCharacterView(character);
        }),
        openAssistant: (scopeId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const library = assistantCharacterLibrary(state);
            const requestedId = asText(input.characterId, 256);
            let character = Object.hasOwn(library, requestedId) ? library[requestedId] : null;
            if (!character && input.characterId) throw new QQV2DomainError(t('助手人物不存在'), 'assistant_not_found');
            if (!character) {
                const characterId = createId('assistant');
                character = {
                    characterId, formalName: requireText(input.name, '姓名', 120), persona: '',
                    avatarAssetId: chooseImageLibraryAssetId(state, 'avatar', random), avatarUrl: '',
                    messageTextColor: 'black', voiceId: '', isBuiltIn: false,
                };
                library[characterId] = character;
            }
            const existing = Object.values(scope.conversations).find((item) => item.assistantCharacterId === character.characterId);
            if (existing) return { created: false, conversation: copy(existing), person: copy(scope.people[existing.personId]) };
            const person = {
                ...createPrivatePerson(state, scope, character.formalName, random), ...character,
                personId: character.characterId, assistantCharacterId: character.characterId,
            };
            scope.people[person.personId] = person;
            const conversation = { ...createPrivateConversation(state, scope, person, random), assistantCharacterId: character.characterId };
            conversation.injection.enabled = false;
            scope.conversations[conversation.conversationId] = conversation;
            return { created: true, conversation: copy(conversation), person: copy(person) };
        }),
        async ensureScope(scopeId, hostMetadata = null, operationOptions = {}) {
            const { scopeSession, returnScope, contextOnly, settingsOnly } = operationOptions;
            if (!hostMetadata && (returnScope === false || contextOnly || settingsOnly) && scopeSession?.isReady?.()) {
                // 等待已排队的写入，避免为已初始化的聊天创建整份事务副本。
                const reusable = await readSlice((state) => {
                    const scope = state.scopes?.[scopeId];
                    if (scope?.settingsVersion !== SCOPE_SETTINGS_VERSION || scope.scopeId !== scopeId
                        || !scope.selfProfile || !scope.people || !scope.conversations || needsScopeAppearance(state, scope)) return null;
                    return returnScope === false ? scopeId : { scope: scopeView(scope, operationOptions), worldbookEnabled: isWorldbookEnabled(state) };
                });
                assertScopeMutationCurrent(scopeId, operationOptions);
                if (reusable) return returnScope === false ? scopeId : finishScopeRead(reusable, operationOptions);
            }
            return mutateScope(scopeId, operationOptions, (scope, state) => {
                const normalized = normalizeHostMetadata(hostMetadata, scope.scopeId);
                if (normalized) scope.hostMetadata = normalized;
                fillScopeAppearance(state, scope, random);
                if (returnScope === false) return scope.scopeId;
                return copyScope(state, scopeView(scope, operationOptions));
            }, true);
        },
        async getScope(scopeId, options = {}) {
            const slice = await readSlice((state) => {
                const raw = state.scopes?.[scopeId];
                if (!raw) return null;
                return { scope: scopeView(raw, options), worldbookEnabled: isWorldbookEnabled(state) };
            });
            return slice ? finishScopeRead(slice, options) : null;
        },
        getProactiveProgress: (scopeId) => readScope(scopeId, (scope) => normalizeProactiveProgress(scope.proactiveProgress)),
        updateProactiveProgress: (scopeId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const next = { ...scope.proactiveProgress };
            if (Object.hasOwn(patch, 'counter')) {
                const counter = Number(patch.counter);
                if (!Number.isInteger(counter) || counter < 0) throw new QQV2DomainError(t('QQ 主动消息计数必须是非负整数'), 'proactive_counter_invalid');
                next.counter = counter;
            }
            if (Object.hasOwn(patch, 'lastStoryMessageKey')) next.lastStoryMessageKey = asText(patch.lastStoryMessageKey, 512);
            if (Object.hasOwn(patch, 'targetTurns')) {
                if (patch.targetTurns === null || patch.targetTurns === 0 || patch.targetTurns === '') delete next.targetTurns;
                else if (Number.isInteger(Number(patch.targetTurns)) && Number(patch.targetTurns) > 0) next.targetTurns = Number(patch.targetTurns);
            }
            scope.proactiveProgress = next;
            return copy(next);
        }),
        listHostMetadata: () => readSlice((state) => Object.values(state.scopes || {})
            .map((s) => normalizeHostMetadata(s?.hostMetadata, s?.scopeId)).filter(Boolean)),
        deleteScope(scopeId) {
            const normalizedScopeId = requireText(scopeId, 'QQ scope ID', 512);
            return stateStore.transact((state) => {
                const scope = state.scopes?.[normalizedScopeId];
                if (!scope) return { deleted: false, releasedGeneratedImagePaths: [] };
                const paths = uniqueIds(Object.values(scope.messages || {}).map((m) => m.generatedImagePath), 2048);
                delete state.scopes[normalizedScopeId];
                return { deleted: true, releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, paths) };
            });
        },
        markScopeHostDeletionPending: (scopeId, pending = true) => stateStore.transact((state) => {
            const scope = getScope(state, scopeId, false);
            scope.pendingHostDeletion = pending === true;
            return scope.pendingHostDeletion;
        }),
        listPendingHostDeletionScopeIds: () => readSlice((state) => Object.values(state.scopes || {})
            .filter((s) => s?.pendingHostDeletion === true).map((s) => s.scopeId)),
        getWorldbookSettings: (scopeId) => readScope(scopeId, (scope, state) => ({
            ...normalizeWorldbookSettings(scope.settings?.worldbook),
            enabled: isWorldbookEnabled(state),
        })),
        initializeWorldbookDefault: (scopeId, bookName, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            if (!scope.worldbookDefaultResolved) {
                if (!scope.settings.worldbook.bookName) scope.settings.worldbook.bookName = asText(bookName, 256);
                scope.worldbookDefaultResolved = true;
            }
            return copy(getEffectiveWorldbookSettings(state, scope));
        }, true),
        updateWorldbookSettings: (scopeId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const current = scope.settings.worldbook;
            const next = { ...current };
            if (!isObj(state.sharedResources)) state.sharedResources = {};
            if (Object.hasOwn(patch, 'enabled')) state.sharedResources[SHARED_WORLDBOOK_ENABLED_KEY] = patch.enabled === true;
            if (Object.hasOwn(patch, 'bookName')) {
                next.bookName = asText(patch.bookName, 256);
                scope.worldbookDefaultResolved = true;
            }
            if (Object.hasOwn(patch, 'channelName')) next.channelName = asText(patch.channelName, 64) || 'QQ';
            if (Object.hasOwn(patch, 'timeWindow')) {
                const w = patch.timeWindow;
                if (w?.mode !== 'all' && (!WORLDBOOK_TIME_UNITS.has(w?.unit) || !Number.isInteger(Number(w?.value)) || Number(w.value) <= 0)) {
                    throw new QQV2DomainError(t('世界书时间窗口无效'), 'worldbook_window_invalid');
                }
                next.timeWindow = normalizeTimeWindow(w, current.timeWindow);
            }
            if (Object.hasOwn(patch, 'injectionCount')) {
                const n = Number(patch.injectionCount);
                if (!Number.isInteger(n) || n < 0) throw new QQV2DomainError(t('世界书注入条数无效'), 'worldbook_injection_count_invalid');
                next.injectionCount = n;
            }
            if (Object.hasOwn(patch, 'light')) {
                if (!WORLDBOOK_LIGHTS.has(patch.light)) throw new QQV2DomainError(t('世界书灯色无效'), 'worldbook_light_invalid');
                next.light = patch.light;
            }
            if (Object.hasOwn(patch, 'depth')) {
                const n = Number(patch.depth);
                if (!Number.isInteger(n) || n < 0) throw new QQV2DomainError(t('世界书深度无效'), 'worldbook_depth_invalid');
                next.depth = n;
            }
            if (Object.hasOwn(patch, 'keywords')) next.keywords = normalizeKeywords(patch.keywords);
            scope.settings.worldbook = next;
            return copy(getEffectiveWorldbookSettings(state, scope));
        }, true),
        listConversations: (scopeId, { includeTitles = false } = {}) => readScope(scopeId, (scope) => (
            orderedConversations(scope).map((item) => {
                const conv = normalizeConversationForRead(scope, item);
                if (includeTitles) {
                    const name = item.kind === 'group' ? scope.groups?.[item.groupId]?.name : scope.people?.[item.personId]?.formalName;
                    conv.title = asText(name, 120);
                }
                return conv;
            })
        )),
        listConversationSummaries: (scopeId, filters) => readScope(scopeId, (scope) => (
            orderedConversations(scope, filters).map((c) => conversationSummary(scope, c))
        )),
        listConversationUnread: (scopeId) => readScope(scopeId, (scope) => (
            Object.values(scope.conversations || {}).map(({ conversationId, platform, unreadCount }) => ({
                conversationId, platform: normalizeMessagingPlatform(platform), unreadCount: Number(unreadCount) || 0,
            }))
        )),
        getConversationSummary: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const c = scope.conversations?.[asText(conversationId, 256)];
            return c ? conversationSummary(scope, c) : null;
        }),
        getVoiceProfiles: (scopeId) => readScope(scopeId, voiceProfiles),
        getChatContextData: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const c = scope.conversations?.[asText(conversationId, 256)];
            return c ? { summary: conversationSummary(scope, c), ...voiceProfiles(scope) } : null;
        }),
        getConversation: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const c = scope.conversations?.[conversationId];
            return c ? normalizeConversationForRead(scope, c) : null;
        }),
        getPendingReplyState: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const conversation = scope.conversations?.[conversationId];
            if (!conversation) return null;
            let pendingUserMessageCount = 0;
            for (const message of Object.values(scope.messages || {})) {
                if (message.conversationId === conversationId && isPendingUserMessage(message, conversation)) pendingUserMessageCount++;
            }
            return { kind: conversation.kind, status: conversation.status, pendingUserMessageCount };
        }),
        getConversations: (scopeId, conversationIds = []) => readScope(scopeId, (scope) => (
            Object.fromEntries(uniqueIds(conversationIds).map((conversationId) => {
                const conversation = scope.conversations?.[conversationId];
                return [conversationId, conversation ? normalizeConversationForRead(scope, conversation) : null];
            }))
        )),
        openConversation: (scopeId, conversationId, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (operationOptions.isVisible?.() === false) {
                return { conversationId: conv.conversationId, unreadCount: conv.unreadCount, skipped: true };
            }
            const result = { conversationId: conv.conversationId, unreadCount: 0 };
            if (operationOptions.includeReadActivity && Number(conv.unreadCount) > 0) {
                const last = latestConversationMessage(scope, conv, (m) => m.senderType !== 'system' && m.senderId !== '__system__');
                result.readActivity = {
                    fromNpc: !!last && last.senderType !== 'self' && last.senderId !== SELF_ID,
                    mentionedSelf: conv.kind === 'group' && (last?.mentionAll === true
                        || (Array.isArray(last?.mentionIds) && last.mentionIds.includes(SELF_ID))),
                };
            }
            conv.unreadCount = 0;
            return result;
        }),
        incrementConversationUnread: (scopeId, conversationId, amount = 1, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const inc = Number(amount);
            if (!Number.isInteger(inc) || inc <= 0) throw new QQV2DomainError(t('未读数增量必须是正整数'), 'unread_increment_invalid');
            return incrementUnread(conv, inc);
        }),
        markIncomingMessagesUnread: (scopeId, conversationIds, messageIds, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const targets = new Set(conversationIds);
            return updateIncomingUnread(scope, uniqueIds(messageIds), (id) => targets.has(id));
        }),
        updateConversationInjection: (scopeId, conversationId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('助手不能注入世界书'), 'assistant_worldbook_forbidden');
            const current = conv.injection;
            const next = { ...current };
            if (Object.hasOwn(patch, 'enabled')) next.enabled = patch.enabled === true;
            if (Object.hasOwn(patch, 'followGlobal')) {
                next.useConversationLight = patch.followGlobal === false;
                next.useConversationDepth = patch.followGlobal === false;
            }
            if (Object.hasOwn(patch, 'useConversationLight')) next.useConversationLight = patch.useConversationLight === true;
            if (Object.hasOwn(patch, 'useConversationDepth')) next.useConversationDepth = patch.useConversationDepth === true;
            next.followGlobal = !(next.useConversationLight || next.useConversationDepth);
            if (Object.hasOwn(patch, 'light')) {
                if (!WORLDBOOK_LIGHTS.has(patch.light)) throw new QQV2DomainError(t('会话世界书灯色无效'), 'worldbook_light_invalid');
                next.light = patch.light;
            }
            if (Object.hasOwn(patch, 'depth')) {
                const n = Number(patch.depth);
                if (!Number.isInteger(n) || n < 0) throw new QQV2DomainError(t('会话世界书深度无效'), 'worldbook_depth_invalid');
                next.depth = n;
            }
            if (Object.hasOwn(patch, 'keywords')) next.keywords = normalizeKeywords(patch.keywords);
            conv.injection = { ...next, projection: current.projection };
            return copy(conv.injection);
        }),
        setMessageSelectedForInjection: (scopeId, conversationId, messageId, selected, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('助手不能注入世界书'), 'assistant_worldbook_forbidden');
            const message = getConversationMessage(scope, conv, messageId, t('手选世界书消息不存在'));
            message.selectedForInjection = selected === true;
            const selectedIds = new Set(conv.injection.selectedMessageIds);
            if (message.selectedForInjection) selectedIds.add(message.messageId);
            else selectedIds.delete(message.messageId);
            conv.injection.selectedMessageIds = [...selectedIds];
            return copy({ message, injection: conv.injection });
        }),
        setMessagesSelectedForInjection: (scopeId, conversationId, messageIds, selected, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('助手不能注入世界书'), 'assistant_worldbook_forbidden');
            const messages = uniqueIds(messageIds).map((id) => getConversationMessage(scope, conv, id, 'Selected worldbook message does not exist'));
            const selectedIds = new Set(conv.injection.selectedMessageIds);
            for (const msg of messages) {
                msg.selectedForInjection = selected === true;
                if (msg.selectedForInjection) selectedIds.add(msg.messageId);
                else selectedIds.delete(msg.messageId);
            }
            conv.injection.selectedMessageIds = [...selectedIds];
            return copy({ messages, injection: conv.injection });
        }),
        clearSelectedMessagesForInjection: (scopeId, conversationId, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            for (const msg of Object.values(scope.messages)) {
                if (msg.conversationId === conv.conversationId) msg.selectedForInjection = false;
            }
            conv.injection.selectedMessageIds = [];
            return copy(conv.injection);
        }),
        clearAllSelectedMessagesForInjection: (operationOptions = {}) => transactScoped(operationOptions?.scopeSession?.scopeId, operationOptions, (state) => {
            let cleared = 0;
            for (const scope of Object.values(state.scopes || {})) {
                ensureScopeQQV2State(scope);
                for (const msg of Object.values(scope.messages || {})) {
                    if (msg.selectedForInjection === true) cleared += 1;
                    msg.selectedForInjection = false;
                }
                for (const conv of Object.values(scope.conversations || {})) conv.injection.selectedMessageIds = [];
            }
            return cleared;
        }),
        setConversationProjection: (scopeId, conversationId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const next = { ...conv.injection.projection };
            if (Object.hasOwn(patch, 'bookName')) next.bookName = asText(patch.bookName, 256);
            if (Object.hasOwn(patch, 'entryUid')) next.entryUid = patch.entryUid ?? null;
            if (Object.hasOwn(patch, 'managedBookNames')) next.managedBookNames = uniqueIds(patch.managedBookNames);
            if (Object.hasOwn(patch, 'pending')) next.pending = patch.pending === true;
            conv.injection.projection = next;
            return copy(next);
        }),
        getWorldbookProjectionData: (scopeId, conversationId) => readScope(scopeId, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            const group = conv.kind === 'group' ? getGroup(scope, conv.groupId) : null;
            const messages = Object.values(scope.messages || {})
                .filter((m) => m.conversationId === conv.conversationId)
                .sort((a, b) => a.sequence - b.sequence)
                .map(normalizeMessageForRead);
            return {
                settings: { ...normalizeWorldbookSettings(scope.settings?.worldbook), enabled: isWorldbookEnabled(state) },
                conversation: normalizeConversationForRead(scope, conv),
                group,
                people: Object.values(scope.people || {}).map(normalizePersonForRead),
                messages,
            };
        }),
        getPerson: (scopeId, personId) => readScope(scopeId, (scope) => normalizePersonForRead(scope.people?.[personId] || null)),
        getCurrentProfile: (scopeId) => readScope(scopeId, (scope) => normalizeQQProfile(scope.selfProfile, 'white')),
        updateCurrentProfile: (scopeId, profile = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const current = scope.selfProfile;
            const prevAvatar = current.avatarAssetId;
            const prevAssets = collectProfileAssetIds(current);
            applyProfilePatch(state, scope, current, profile);
            if (prevAvatar !== current.avatarAssetId) syncSenderAvatar(scope, SELF_ID, current.avatarAssetId);
            removeUnreferencedAssets(scope, prevAssets);
            return copy(current);
        }),
        updatePrivateProfile: (scopeId, conversationId, profile = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId && Object.keys(profile).some((k) => k !== 'backgroundAssetId')) {
                throw new QQV2DomainError(t('请通过助手人物设置修改资料'), 'assistant_profile_managed');
            }
            if (conv.kind !== 'private') throw new QQV2DomainError(t('只有私聊会话可以修改人物资料'), 'private_conversation_required');
            const person = getPerson(scope, conv.personId);
            const prevAvatar = person.avatarAssetId;
            const prevAssets = [...collectProfileAssetIds(person), conv.backgroundAssetId];
            if (Object.hasOwn(profile, 'formalName')) {
                const formalName = exactContactFormalName(profile.formalName);
                const collision = Object.values(scope.people).find((c) => c.personId !== person.personId && !c.assistantCharacterId && c.formalName === formalName);
                if (collision) throw new QQV2DomainError(t('已存在同名联系人'), 'person_name_conflict');
                person.formalName = formalName;
                person.normalizedName = formalName;
            }
            if (Object.hasOwn(profile, 'remark')) conv.remark = asText(profile.remark, 120);
            applyProfilePatch(state, scope, person, profile);
            if (Object.hasOwn(profile, 'backgroundAssetId')) {
                conv.backgroundAssetId = requireProfileAsset(state, scope, profile.backgroundAssetId, 'background', conv.conversationId);
            }
            if (prevAvatar !== person.avatarAssetId) syncSenderAvatar(scope, person.personId, person.avatarAssetId);
            removeUnreferencedAssets(scope, prevAssets);
            return copy({ person, conversation: conv });
        }),
        updatePersonVoice: (scopeId, personId, voiceId, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const person = getPerson(scope, personId);
            person.voiceId = asText(voiceId, 256);
            delete person.voice;
            return copy({ person });
        }),
        async replaceVoiceBindings(previousVoiceId, nextVoiceId = '') {
            const [previous, next] = [asText(previousVoiceId, 256), asText(nextVoiceId, 256)];
            if (!previous || previous === next) return;
            return stateStore.transact((state) => {
                const replace = (p) => { if (!p?.voice && p?.voiceId === previous) p.voiceId = next; };
                for (const scope of Object.values(state.scopes)) {
                    replace(scope.selfProfile);
                    Object.values(scope.people || {}).forEach(replace);
                }
                Object.values(state.sharedResources?.assistantCharacters || {}).forEach(replace);
            });
        },
        updateGroupProfile: (scopeId, conversationId, profile = {}) => stateStore.transact((state) => {
            const scope = getScope(state, scopeId, false);
            const conv = getConversation(scope, conversationId);
            if (conv.kind !== 'group') throw new QQV2DomainError(t('只有群聊会话可以修改群资料'), 'group_conversation_required');
            const group = getGroup(scope, conv.groupId);
            const prevBg = conv.backgroundAssetId;
            if (Object.hasOwn(profile, 'backgroundAssetId')) {
                conv.backgroundAssetId = requireProfileAsset(state, scope, profile.backgroundAssetId, 'background', conv.conversationId);
            }
            if (prevBg !== conv.backgroundAssetId) removeUnreferencedAssets(scope, [prevBg]);
            return copy({ group, conversation: conv });
        }),
        async importPrivateContacts(scopeId, contacts = [], operationOptions = {}) {
            if (!Array.isArray(contacts)) throw new QQV2DomainError(t('导入联系人必须是数组'), 'contact_import_invalid');
            const imported = contacts.map(normalizeImportedPrivateContact);
            if (imported.length === 0) return [];
            return mutateScope(scopeId, operationOptions, (scope, state) => {
                if (!isObj(scope.assets)) scope.assets = {};
                const saveAsset = (conversationId, asset) => {
                    if (!asset) return '';
                    const record = { ...asset, assetId: createId('asset'), scopeId: scope.scopeId, conversationId };
                    scope.assets[record.assetId] = record;
                    return record.assetId;
                };
                return imported.map((contact) => {
                    const person = {
                        personId: createId('person'), scopeId: scope.scopeId, formalName: contact.formalName, normalizedName: contact.formalName,
                        avatarAssetId: '', signature: contact.signature, gender: contact.gender, birthday: contact.birthday,
                        voiceId: contact.voiceId || '', ...(contact.voice ? { voice: contact.voice } : {}),
                        messageTextColor: contact.messageTextColor, profileBackgroundAssetId: '',
                    };
                    const conversation = {
                        conversationId: createId('private'), scopeId: scope.scopeId, kind: 'private', personId: person.personId, groupId: '',
                        status: 'contact', remark: '', backgroundAssetId: '', unreadCount: 0, nextSequence: 1, lastSequence: 0, lastMessageId: '',
                        injection: createDefaultInjection(),
                    };
                    person.avatarAssetId = saveAsset(conversation.conversationId, contact.avatar);
                    person.profileBackgroundAssetId = saveAsset(conversation.conversationId, contact.profileBackground);
                    conversation.backgroundAssetId = saveAsset(conversation.conversationId, contact.chatBackground);
                    if (Object.hasOwn(contact, 'avatarFrame') || Object.hasOwn(contact, 'bubble')) {
                        person.avatarFrameAssetId = saveAsset(conversation.conversationId, contact.avatarFrame);
                        person.bubbleAssetId = saveAsset(conversation.conversationId, contact.bubble);
                    } else {
                        assignPersonAppearance(state, person, random);
                    }
                    scope.people[person.personId] = person;
                    scope.conversations[conversation.conversationId] = conversation;
                    return copy({ person, conversation });
                });
            });
        },
        createPrivateConversation: (scopeId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const { person, conversation, created } = findOrCreatePrivateConversation(state, scope, input, random);
            const restored = !created && activatePrivateContact(scope, conversation, person, input);
            return { created, ...(!created ? { restored } : {}), person: copy(person), conversation: copy(conversation) };
        }, true),
        updateConversationPlatform: (scopeId, conversationId, platform, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('陪聊会话不支持切换通讯软件'), 'assistant_platform_locked');
            const nextPlatform = normalizeMessagingPlatform(platform);
            const changed = normalizeMessagingPlatform(conv.platform) !== nextPlatform;
            conv.platform = nextPlatform;
            return { changed, conversation: copy(conv) };
        }),
        activatePrivateContact: (scopeId, conversationId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.kind !== 'private') throw new QQV2DomainError(t('只能激活私聊联系人'), 'private_conversation_required');
            if (!['contact', 'active'].includes(conv.status)) throw new QQV2DomainError(t('当前联系人不能激活会话'), 'contact_activation_invalid');
            const person = getPerson(scope, conv.personId);
            return copy({ activated: activatePrivateContact(scope, conv, person, input), person, conversation: conv });
        }),
        removePrivateFriend: (scopeId, conversationId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('请通过助手人物设置修改资料'), 'assistant_profile_managed');
            if (conv.kind !== 'private') throw new QQV2DomainError(t('只能删除私聊好友'), 'private_conversation_required');
            const person = getPerson(scope, conv.personId);
            if (conv.status === 'contact') return deleteUnactivatedPrivateContact(scope, conv, person);
            if (conv.status !== 'active') return { removed: false, conversation: copy(conv), person: copy(person) };
            conv.status = 'readonly';
            appendSystemMessage(scope, conv, t`${asText(input.userName, 120) || t('用户')}删除了${person.formalName}`, asText(input.storyTime, 128));
            return { removed: true, conversation: copy(conv), person: copy(person) };
        }),
        handleIncomingTransfer: (scopeId, conversationId, messageId, action, storyTime = '', operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (!['accept', 'return'].includes(action)) throw new QQV2DomainError('Transfer action is invalid', 'transfer_action_invalid');
            const msg = getConversationMessage(scope, conv, messageId, 'Transfer message is unavailable', 'transfer_not_found');
            if (msg.type !== 'transfer' || !msg.transfer) throw new QQV2DomainError('Message is not a transfer', 'transfer_invalid');
            const recipientId = asText(msg.transfer.recipientId, 256) || (conv.kind === 'private' ? SELF_ID : '');
            if (msg.senderId === SELF_ID || msg.transfer.status !== 'pending') throw new QQV2DomainError('Transfer is no longer pending', 'transfer_not_pending');
            if (recipientId !== SELF_ID) throw new QQV2DomainError('Only the recipient can handle this transfer', 'transfer_recipient_invalid');
            msg.transfer.status = action === 'accept' ? 'accepted' : 'returned';
            msg.transfer.handledStoryTime = asText(storyTime, 128);
            return copy(msg);
        }),
        createGroupConversation: (scopeId, input = {}) => stateStore.transact((state) => {
            const scope = getScope(state, scopeId, true);
            const name = requireText(input.name, '群名称', 120);
            const memberIds = uniqueIds(input.memberIds);
            if (memberIds.length < 2) throw new QQV2DomainError(t('创建群聊至少需要两名已有私聊好友'), 'group_member_count');
            memberIds.forEach((personId) => {
                getPerson(scope, personId);
                if (!isPrivateFriend(scope, personId)) throw new QQV2DomainError(t('群成员必须是已有私聊好友'), 'group_member_not_friend');
            });
            const ownerId = asText(input.ownerId, 256) || SELF_ID;
            if (ownerId !== SELF_ID && !memberIds.includes(ownerId)) throw new QQV2DomainError(t('NPC 群主必须是当前群成员'), 'group_owner_invalid');
            const platform = input.platform
                ? normalizeMessagingPlatform(input.platform)
                : (() => {
                    const unique = [...new Set(memberIds.map((pid) => {
                        const c = Object.values(scope.conversations).find((x) => x.kind === 'private' && !x.assistantCharacterId && x.personId === pid);
                        return normalizeMessagingPlatform(c?.platform);
                    }))];
                    return unique.length === 1 ? unique[0] : QQ_PLATFORM_ID;
                })();
            const { group, conversation } = buildGroupAndConversation(state, scope, {
                name, ownerId, memberIds, selfRole: ownerId === SELF_ID ? 'owner' : 'member', platform,
            }, random);
            return { group: copy(group), conversation: copy(conversation) };
        }),
        getGroup: (scopeId, groupId) => readScope(scopeId, (scope) => scope.groups?.[groupId] || null),
        listMessages: (scopeId, conversationId, { limit } = {}) => readScope(scopeId, scope => (
            conversationHistories(scope, [conversationId], limit)[conversationId]
        )),
        listMessagesByConversation: (scopeId, conversationIds, { limit } = {}) => readScope(scopeId, scope => (
            conversationHistories(scope, conversationIds, limit)
        )),
        findMessage: (scopeId, conversationId, messageId) => readScope(scopeId, (scope) => {
            getConversation(scope, conversationId);
            const m = scope.messages?.[asText(messageId, 256)];
            return m?.conversationId === conversationId ? messageWithQuoteForRead(scope, m) : null;
        }),
        findMessageFacts: (scopeId, messageIds, conversationId) => readScope(scopeId, (scope) => (
            messagesById(scope, conversationId, messageIds)
                .map(({ messageId, conversationId: cid, senderType }) => ({ messageId, conversationId: cid, senderType }))
        )),
        findMessages: (scopeId, conversationId, messageIds) => readScope(scopeId, (scope) => (
            messagesById(scope, conversationId, messageIds).map((m) => messageWithQuoteForRead(scope, m))
        )),
        findMessagePage,
        listMessagePage: async (scopeId, conversationId, opts = {}) => (
            await findMessagePage(scopeId, conversationId, opts) ?? { items: [], hasMore: false, nextBeforeSequence: null }
        ),
        appendMessages: (scopeId, conversationId, inputs, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (!Array.isArray(inputs) || inputs.length === 0) throw new QQV2DomainError(t('至少需要一条消息'), 'message_required');
            return inputs.map((input) => appendOneMessage(scope, conv, input));
        }),
        replaceGeneratedMessageImage: (scopeId, conversationId, messageId, image = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            const msg = getConversationMessage(scope, conv, requireText(messageId, 'QQ 消息 ID', 256));
            if (msg.type !== 'image') throw new QQV2DomainError(t('只有图片消息可以保存生成图片'), 'message_type_invalid');
            const generatedAt = Number(image.generatedAt);
            if (!Number.isFinite(generatedAt) || generatedAt <= 0) throw new QQV2DomainError(t('生成图片时间无效'), 'generated_image_time_invalid');
            const previousImagePath = asText(msg.generatedImagePath, 2048);
            msg.generatedImagePath = requireText(image.path, '生成图片路径', 2048);
            msg.generatedAt = Math.trunc(generatedAt);
            return {
                message: messageWithQuote(scope, msg),
                previousImagePath,
                releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, previousImagePath ? [previousImagePath] : []),
            };
        }),
        saveMessageVoice: (scopeId, conversationId, messageId, voice = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const msg = getConversationMessage(scope, conv, requireText(messageId, 'QQ 消息 ID', 256));
            if (msg.type !== 'voice') throw new QQV2DomainError(t('只有语音消息可以保存语音'), 'message_type_invalid');
            const blob = voice.blob instanceof Blob ? voice.blob : null;
            if (!blob) throw new QQV2DomainError(t('语音音频必须使用 Blob 保存'), 'voice_blob_required');
            const generatedAt = Number(voice.generatedAt);
            if (!Number.isFinite(generatedAt) || generatedAt <= 0) throw new QQV2DomainError(t('语音生成时间无效'), 'voice_generated_at_invalid');
            const mimeType = requireText(voice.mimeType, '语音音频类型', 64);
            const durationMs = posTrunc(voice.durationMs);
            const size = Math.max(0, Math.trunc(Number(voice.size) || blob.size || 0));
            const previousAssetId = asText(msg.voice?.assetId, 256);
            const assetId = createId('voice');
            scope.voiceAssets[assetId] = {
                assetId, scopeId: scope.scopeId, conversationId: conv.conversationId, messageId: msg.messageId,
                kind: 'voice', blob, mimeType, size, durationMs,
                voiceId: asText(voice.voiceId, 256), model: asText(voice.model, 120), createdAt: Math.trunc(generatedAt),
            };
            msg.voice = normalizeMessageVoice({ assetId, mimeType, size, durationMs, voiceId: voice.voiceId, generatedAt });
            removeVoiceAssetIfUnreferenced(scope, previousAssetId);
            return { message: messageWithQuote(scope, msg), voiceAssetId: assetId };
        }),
        async getVoiceAsset(scopeId, assetId) {
            const id = asText(assetId, 256);
            const asset = await readScope(scopeId, (scope) => {
                const raw = scope.voiceAssets?.[id];
                if (!raw) return null;
                const norm = normalizeVoiceAsset({ ...raw, assetId: asText(raw?.assetId, 256) || id }, scope.scopeId);
                return norm && voiceAssetStillReferenced(scope, norm.assetId) ? norm : null;
            });
            if (!asset) return null;
            const blob = asset.blob instanceof Blob ? asset.blob : await stateStore.readMedia(asset.mediaKey);
            return {
                asset: {
                    assetId: asset.assetId, kind: 'voice', mimeType: asset.mimeType, size: asset.size,
                    durationMs: asset.durationMs, voiceId: asset.voiceId, conversationId: asset.conversationId, messageId: asset.messageId,
                },
                blob: blob instanceof Blob ? blob : null,
            };
        },
        editMessage: (scopeId, conversationId, messageId, content, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const msg = getConversationMessage(scope, conv, messageId);
            if (msg.senderType === 'system' || !['text', 'voice', 'image', 'video', 'sticker', 'transfer'].includes(msg.type)) {
                throw new QQV2DomainError(t('此消息不能编辑'), 'message_not_editable');
            }
            if (typeof content !== 'string' || (msg.type !== 'transfer' && !content.trim())) {
                throw new QQV2DomainError(t('消息内容不能为空'), 'message_content_required');
            }
            const previousVoiceAssetId = asText(msg.voice?.assetId, 256);
            const previousContent = msg.content;
            if (msg.type === 'transfer') msg.transfer.note = content;
            else msg.content = content;
            if (previousVoiceAssetId && msg.content !== previousContent) {
                delete msg.voice;
                removeVoiceAssetIfUnreferenced(scope, previousVoiceAssetId);
            }
            return { message: messageWithQuote(scope, msg) };
        }),
        deleteMessages: (scopeId, conversationId, messageIds, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            let ids = uniqueIds(messageIds);
            let recalledMessage = null;
            if (operationOptions.recallMessageId) {
                const all = Object.values(scope.messages).filter((m) => m.conversationId === conversationId).sort((a, b) => a.sequence - b.sequence);
                const target = all.find((m) => m.messageId === operationOptions.recallMessageId);
                if (!target || target.senderType !== 'self' || target.type === 'system') {
                    throw new QQV2DomainError(t('只能撤回当前会话中存在的用户消息'), 'message_not_recallable');
                }
                recalledMessage = copy(target);
                ids = all.filter((m) => m.sequence >= target.sequence).map((m) => m.messageId);
            }
            const deletedMessages = ids.map((id) => scope.messages[id]).filter((m) => m?.conversationId === conversationId);
            const deletedMessageIds = deletedMessages.map((m) => m.messageId);
            const refs = collectRemovedMessageRefs(deletedMessages);
            deletedMessageIds.forEach((id) => delete scope.messages[id]);
            if (conv.injection?.selectedMessageIds) {
                const deletedSet = new Set(deletedMessageIds);
                conv.injection.selectedMessageIds = conv.injection.selectedMessageIds.filter((id) => !deletedSet.has(id));
            }
            updateConversationAfterMessageRemoval(scope, conv);
            removeUnreferencedAssets(scope, refs.assetIds);
            removeVoiceAssetsIfUnreferenced(scope, refs.voiceAssetIds);
            return {
                deletedMessageIds,
                ...(recalledMessage ? { recalledMessage } : {}),
                releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, refs.generatedImagePaths),
            };
        }),
        saveScopeAsset: (scopeId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conversationId = asText(input.conversationId, 256);
            if (conversationId) getConversation(scope, conversationId);
            const blob = input.blob instanceof Blob ? input.blob : null;
            if (!blob) throw new QQV2DomainError(t('图片资源必须使用 Blob 保存'), 'asset_blob_required');
            const asset = {
                assetId: createId('asset'), scopeId: scope.scopeId, conversationId,
                kind: requireText(input.kind, '资源类型', 32), blob, mimeType: asText(input.mimeType, 128),
            };
            scope.assets[asset.assetId] = asset;
            return copy(asset);
        }),
        listScopeAssets: (scopeId, conversationId = '') => readScope(scopeId, (scope) => (
            Object.values(scope.assets || {}).filter((a) => !conversationId || a.conversationId === conversationId)
        )),
        listExistingMediaAssets: (scopeId, references) => readScope(scopeId, (scope, state) => {
            let referencedVoice = null;
            const hasVoice = (assetId) => {
                if (!assetId || !scope.voiceAssets?.[assetId]) return false;
                if (!referencedVoice) {
                    referencedVoice = new Set(Object.values(scope.messages || {}).map((m) => normalizeMessageVoice(m.voice)?.assetId).filter(Boolean));
                }
                return referencedVoice.has(assetId);
            };
            return (Array.isArray(references) ? references : []).flatMap((ref) => {
                const assetId = asText(ref?.assetId, 256);
                const kind = ref?.kind === 'voice' ? 'voice' : 'media';
                const exists = kind === 'voice' ? hasVoice(assetId) : Boolean(scope.assets?.[assetId] || findImageLibraryAsset(state, assetId));
                return exists ? [{ kind, assetId }] : [];
            });
        }),
        async getMediaAsset(scopeId, assetId) {
            const id = asText(assetId, 256);
            const asset = await readScope(scopeId, (scope, state) => scope.assets?.[id] || findImageLibraryAsset(state, id) || null);
            if (!asset) return null;
            const blob = asset.blob instanceof Blob ? asset.blob : await stateStore.readMedia(asset.mediaKey);
            return blob ? { ...asset, blob } : asset;
        },
        saveImageLibraryAssets,
        saveImageLibraryAsset: async (scopeId, input = {}, operationOptions = {}) => (await saveImageLibraryAssets(scopeId, [input], operationOptions))[0],
        updateAvatarFrameTransform: (scopeId, assetId, transform, operationOptions = {}) => transactScoped(scopeId, operationOptions, state => {
            if (!Object.hasOwn(state.scopes, scopeId)) throw new QQV2DomainError(t('QQ 作用域不存在'), 'scope_not_found');
            const asset = findImageLibraryAsset(state, assetId);
            if (!asset) throw new QQV2DomainError(t('QQ 媒体资源不存在或不属于当前作用域'), 'asset_not_found');
            if (asset.library !== 'avatar-frame') throw new QQV2DomainError(t('QQ 媒体资源类型不匹配'), 'asset_kind_mismatch');
            asset.avatarFrameTransform = normalizeAvatarFrameTransform(transform);
            return copy(asset);
        }),
        listImageLibraryAssets: (scopeId, library) => readScope(scopeId, (_scope, state) => (
            imageLibraryAssets(state, library).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
        )),
        deleteImageLibraryAssets: (scopeId, assetIds, operationOptions = {}) => mutateScope(scopeId, operationOptions, (_scope, state) => {
            const libraryAssets = state.sharedResources?.[SHARED_IMAGE_LIBRARY_KEY] || {};
            const deletedAssetIds = uniqueIds(assetIds).filter((id) => Boolean(libraryAssets[id]?.library));
            const deleted = new Set(deletedAssetIds);
            for (const scope of Object.values(state.scopes || {})) {
                ensureScopeQQV2State(scope);
                for (const profile of [scope.selfProfile, ...Object.values(scope.people)]) {
                    if (deleted.has(profile.avatarFrameAssetId)) delete profile.avatarFrameAssetId;
                    if (deleted.has(profile.bubbleAssetId)) delete profile.bubbleAssetId;
                    if (deleted.has(profile.avatarAssetId)) profile.avatarAssetId = '';
                    if (deleted.has(profile.profileBackgroundAssetId)) profile.profileBackgroundAssetId = '';
                    for (const mapKey of ['platformAvatars', 'platformProfileBackgrounds']) {
                        if (!isObj(profile[mapKey])) continue;
                        for (const [pf, id] of Object.entries(profile[mapKey])) {
                            if (deleted.has(id)) delete profile[mapKey][pf];
                        }
                        if (Object.keys(profile[mapKey]).length === 0) delete profile[mapKey];
                    }
                }
                for (const conv of Object.values(scope.conversations)) {
                    if (deleted.has(conv.backgroundAssetId)) conv.backgroundAssetId = '';
                }
                for (const msg of Object.values(scope.messages)) {
                    if (deleted.has(msg.senderAvatarAssetId)) msg.senderAvatarAssetId = '';
                    if (deleted.has(msg.assetId)) msg.assetId = '';
                }
            }
            for (const ch of Object.values(state.sharedResources.assistantCharacters || {})) {
                for (const f of ['avatarAssetId', 'avatarFrameAssetId', 'bubbleAssetId']) if (deleted.has(ch[f])) ch[f] = '';
            }
            const outfits = state.sharedResources.imageLibraryOutfits || {};
            for (const [id, outfit] of Object.entries(outfits)) {
                if (deleted.has(outfit.avatarFrame) || deleted.has(outfit.bubble)) { delete outfits[id]; continue; }
                if (deleted.has(outfit.profileBackground)) delete outfit.profileBackground;
                if (deleted.has(outfit.chatBackground)) delete outfit.chatBackground;
            }
            deletedAssetIds.forEach((id) => delete libraryAssets[id]);
            return { deletedAssetIds };
        }),
        manageGroup: (scopeId, input = {}) => mutateGroup(scopeId, { ...input, actorId: SELF_ID }),
        appointAdministrator: (scopeId, groupId, actorId, targetId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'appoint-admin', storyTime }),
        muteGroupMember: (scopeId, groupId, actorId, targetId, duration, storyTime) => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'mute', duration, storyTime }),
        unmuteGroupMember: (scopeId, groupId, actorId, targetId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'unmute', storyTime }),
        kickGroupMember: (scopeId, groupId, actorId, targetId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'kick', storyTime }),
        reinviteSelf: (scopeId, groupId, actorId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: SELF_ID, action: 'reinvite', storyTime }),
        deleteConversation: (scopeId, conversationId, operationOptions = {}) => transactScoped(
            scopeId, operationOptions, (state) => deleteConversationState(state, scopeId, conversationId),
        ),
        applyAIActions: (scopeId, actions, opts = {}) => transactScoped(scopeId, opts, (state) => (
            applyActionBatch(state, scopeId, actions, opts, random)
        )),
    });
}

export const QQV2_SELF_ID = SELF_ID;
export const QQV2_GROUP_ROLES = GROUP_ROLES;
