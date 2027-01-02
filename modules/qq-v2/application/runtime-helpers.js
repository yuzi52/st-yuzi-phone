import { asArray, asObject, asText } from '../../utils/value-coercion.js';
import { MESSAGING_PLATFORMS, QQ_PLATFORM_ID, tryParseMessagingPlatform } from '../platforms.js';
import { resolveProactiveTurnsFields } from './global-runtime-settings.js';
import { QQ_V2_BUILT_IN_PROMPT_PRESET_IDS } from '../domain/prompt-preset-ids.js';
import { normalizeQQV2TagName, normalizeQQV2TagNames } from '../domain/story-context-tags.js';
import { createQQMessageReferences } from '../prompt/history.js';
import { resolveQQProfileVoice } from '../voice/contact-voice.js';
import { QQ_VOICE_SETTINGS_DEFAULTS, normalizeQQVoiceSettings } from '../voice/settings.js';

export { asArray, asObject, asText };

export const SELF_ID = '__self__';
const DEFAULT_WORLDBOOK_INJECTION_COUNT = 30;

export const BUILT_IN_PROMPT_PRESET_BY_SETTING = Object.freeze({
    assistantReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.assistantReply,
    privateReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply,
    privateProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive,
    groupReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupReply,
    groupProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupProactive,
});

const WORLDBOOK_SETTING_KEYS = Object.freeze([
    'enabled', 'bookName', 'channelName', 'timeWindow', 'injectionCount', 'light', 'depth', 'keywords',
]);

const intInRange = (value, fallback, min = -Infinity, max = Infinity) => {
    const number = Number(value);
    return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
};

export const hasOwn = (value, key) => Object.hasOwn(asObject(value), key);

export function pickOwnKeys(value, keys) {
    const source = asObject(value);
    const result = {};
    for (const key of keys) {
        if (Object.hasOwn(source, key)) result[key] = source[key];
    }
    return result;
}

export const uniqueIds = (value, maxLength = 256) => (
    [...new Set(asArray(value).map((id) => asText(id, maxLength)).filter(Boolean))]
);

export function cloneModelLoadDraft(draft) {
    const s = asObject(draft);
    return Object.freeze({
        endpoint: asText(s.endpoint, 2048),
        apiKey: asText(s.apiKey, 8192),
        model: asText(s.model, 240),
        temperature: s.temperature,
        maxOutput: s.maxOutput,
    });
}

export function nonNegativeInteger(value, label) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0) throw new TypeError(`${label} must be a non-negative integer`);
    return number;
}

export function safeRead(callback, fallback) {
    try {
        const value = callback();
        return value ?? fallback;
    } catch { return fallback; }
}

export async function safeReadAsync(callback, fallback) {
    try {
        const value = await callback();
        return value ?? fallback;
    } catch { return fallback; }
}

export function resolveObjectUrlApi(value) {
    const api = value ?? globalThis.URL;
    return api && typeof api.createObjectURL === 'function' && typeof api.revokeObjectURL === 'function' ? api : null;
}

export function codedError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

export const privateOnlyError = () => codedError('QQ currently supports private conversations only', 'private_only');
export const conversationDeletingError = () => codedError('QQ conversation is being deleted', 'conversation_deleting');
export const imageGenerationError = (message, code = 'image_generation_failed') => codedError(message, code);
export const voiceSynthesisError = (message, code = 'voice_synthesis_failed') => codedError(message, code);

export function normalizeEnabledPlatforms(value) {
    if (!Array.isArray(value)) return [QQ_PLATFORM_ID];
    const picked = new Set();
    for (const item of value) {
        const parsed = tryParseMessagingPlatform(item);
        if (parsed) picked.add(parsed);
    }
    return MESSAGING_PLATFORMS.map((p) => p.id).filter((id) => picked.has(id));
}

export const pickKnownWorldbookSettings = (value) => pickOwnKeys(value, WORLDBOOK_SETTING_KEYS);

export function defaultGlobalSettings() {
    return {
        sendButtonEnabled: false,
        activeApiPresetId: '',
        ...BUILT_IN_PROMPT_PRESET_BY_SETTING,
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

export function cloneGlobalSettings(settings) {
    const s = asObject(settings);
    const d = defaultGlobalSettings();
    const wb = pickKnownWorldbookSettings(s.worldbook);
    const explicitPlatforms = Array.isArray(s.proactive?.enabledPlatforms)
        ? normalizeEnabledPlatforms(s.proactive.enabledPlatforms)
        : null;
    const includePlatforms = explicitPlatforms !== null
        && !(explicitPlatforms.length === 1 && explicitPlatforms[0] === QQ_PLATFORM_ID);
    return {
        ...d,
        sendButtonEnabled: s.sendButtonEnabled === true,
        activeApiPresetId: asText(s.activeApiPresetId, 256),
        ...Object.fromEntries(Object.entries(BUILT_IN_PROMPT_PRESET_BY_SETTING).map(([k, def]) => [k, asText(s[k], 256) || def])),
        hostContextTurns: intInRange(s.hostContextTurns, d.hostContextTurns),
        conversationHistoryLimit: intInRange(s.conversationHistoryLimit, d.conversationHistoryLimit),
        hostContextExtractTag: Object.hasOwn(s, 'hostContextExtractTag')
            ? (asText(s.hostContextExtractTag) ? normalizeQQV2TagName(s.hostContextExtractTag) || d.hostContextExtractTag : '')
            : d.hostContextExtractTag,
        hostContextExcludeTags: normalizeQQV2TagNames(s.hostContextExcludeTags),
        worldbook: {
            ...d.worldbook,
            ...wb,
            injectionCount: intInRange(wb.injectionCount, DEFAULT_WORLDBOOK_INJECTION_COUNT, 0),
        },
        proactive: {
            enabled: s.proactive?.enabled === true,
            ...resolveProactiveTurnsFields(s.proactive, d.proactive.everyTurns),
            privateWeight: intInRange(s.proactive?.privateWeight, d.proactive.privateWeight, 0, 100),
            ...(includePlatforms ? { enabledPlatforms: explicitPlatforms } : {}),
        },
        voice: normalizeQQVoiceSettings({ ...d.voice, ...asObject(s.voice) }),
    };
}

export function runtimeSettingsPatch(settings) {
    const s = asObject(settings);
    const patch = {};
    if (Object.hasOwn(s, 'sendButtonEnabled')) patch.sendButtonEnabled = s.sendButtonEnabled === true;
    if (Object.hasOwn(s, 'activeApiPresetId')) patch.activeApiPresetId = asText(s.activeApiPresetId, 256);
    for (const [key, def] of Object.entries(BUILT_IN_PROMPT_PRESET_BY_SETTING)) {
        if (Object.hasOwn(s, key)) patch[key] = asText(s[key], 256) || def;
    }
    if (Object.hasOwn(s, 'hostContextTurns')) patch.hostContextTurns = nonNegativeInteger(s.hostContextTurns, 'hostContextTurns');
    if (Object.hasOwn(s, 'conversationHistoryLimit')) patch.conversationHistoryLimit = nonNegativeInteger(s.conversationHistoryLimit, 'conversationHistoryLimit');
    if (Object.hasOwn(s, 'hostContextExtractTag')) patch.hostContextExtractTag = asText(s.hostContextExtractTag, 128);
    if (Object.hasOwn(s, 'hostContextExcludeTags')) patch.hostContextExcludeTags = s.hostContextExcludeTags;
    if (Object.hasOwn(s, 'voice')) patch.voice = asObject(s.voice);
    return patch;
}

export function truncateConversationHistory(messages, limit) {
    const n = Number(limit);
    return !Number.isInteger(n) || n <= 0 ? [...messages] : messages.slice(-n);
}

export async function readConversationHistories(repository, scopeId, ids, { limit, optional = false } = {}) {
    if (!ids.length) return {};
    if (typeof repository.listMessagesByConversation === 'function') {
        try { return await repository.listMessagesByConversation(scopeId, ids, { limit }); }
        catch (error) {
            if (!optional) throw error;
            // 动态生成期间可能有会话被删除，逐个保留其余会话。
        }
    }
    return Object.fromEntries(await Promise.all(ids.map(async (id) => {
        try {
            return [id, truncateConversationHistory(await repository.listMessages(scopeId, id, { limit }), limit)];
        } catch (error) {
            if (!optional) throw error;
            return [id, []];
        }
    })));
}

export function currentContext(host, scope) {
    const identity = safeRead(() => host.readUserIdentity(), {});
    return {
        scopeId: asText(scope?.scopeId, 512),
        user: { name: asText(identity?.name, 256), avatar: asText(identity?.avatar, 1024) },
        storyTime: asText(safeRead(() => host.readStoryTime(), ''), 128),
    };
}

export function voiceBindingsForRead(selfProfile, people, library, selfName) {
    const describe = (personId, name, profile, extra) => {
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
        ...people.map((person) => describe(person?.personId, person?.formalName, person, { isAssistant: Boolean(person?.assistantCharacterId) })),
    ].filter((binding) => binding.name);
}

export function resolveHeaders(host) {
    const context = safeRead(() => host.readRawContext?.(), null);
    return context && typeof context.getRequestHeaders === 'function' ? context.getRequestHeaders() : {};
}

export function createMessageReferences(history) {
    const messageReferences = createQQMessageReferences(history);
    return { messageReferences, visibleMessageRefs: new Set(Object.keys(messageReferences)) };
}

export function resolveConversationFacts(scope, conversation) {
    const group = conversation?.kind === 'group' ? scope.groups[conversation.groupId] || null : null;
    const personIds = conversation?.kind === 'private' ? [conversation.personId] : asArray(group?.memberIds);
    const people = personIds.map((personId) => scope.people[personId]).filter(Boolean);
    return { group, people, peopleById: new Map(people.map((person) => [person.personId, person])) };
}

export function createPersonReferences(people) {
    const personReferences = {};
    const referenceByPersonId = new Map();
    people.forEach((person, index) => {
        const ref = `N${index + 1}`;
        referenceByPersonId.set(person.personId, ref);
        personReferences[ref] = person.personId;
    });
    return { personReferences, referenceByPersonId };
}

export function buildPrivateIdentity(conversation, people, referenceByPersonId) {
    const person = people[0];
    return person ? `P1：${person.formalName}（人物引用 ${referenceByPersonId.get(person.personId) || 'N1'}）` : '无';
}

export function buildGroupIdentity(conversation, group, peopleById, referenceByPersonId, friends = []) {
    if (!group) return '无';
    const label = (personId) => {
        if (personId === SELF_ID) return '用户';
        const person = peopleById.get(personId);
        const ref = referenceByPersonId.get(personId);
        return person ? `${person.formalName}${ref ? `（${ref}）` : ''}` : '未知成员';
    };
    const joinList = (ids) => asArray(ids).map(label).join('、') || '无';
    return [
        `G1：${group.name || conversation?.conversationId || '未命名群聊'}`,
        `成员：${joinList(group.memberIds)}`,
        `群主：${label(group.ownerId)}`,
        `管理员：${joinList(group.adminIds)}`,
        `用户：${group.selfExited ? '已退出' : '在群内'}`,
        `禁言：${Object.entries(group.mutes || {}).map(([id, until]) => `${label(id)}（${until}）`).join('、') || '无'}`,
        `可加入群聊的已有好友：${friends.map((p) => `${p.formalName}（${referenceByPersonId.get(p.personId)}）`).join('、') || '无'}`,
    ].join('\n');
}
