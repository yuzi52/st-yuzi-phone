import { asArray, asNumber, asObject, asText as coerceText } from '../../utils/value-coercion.js';
import { normalizeQQV2TagName, normalizeQQV2TagNames } from '../domain/story-context-tags.js';
import { normalizeAvatarFrameTransform } from '../resources/avatar-frame-transform.js';
import { normalizeQQContactVoice } from '../voice/contact-voice.js';
import { normalizeQQVoiceVolume } from '../voice/speech-controls.js';
import { MESSAGING_PLATFORMS, normalizeMessagingPlatform, QQ_PLATFORM_ID } from '../platforms.js';
import { pickProactivePatchFields, resolveProactiveTurnsFields } from './global-runtime-settings.js';

const freeze = Object.freeze;
const asText = (value, maxLength = 1024) => coerceText(value, maxLength);
const idText = (value) => asText(value, 256);
const nonNegInt = (value) => Math.max(0, Math.trunc(asNumber(value)));
const intOr = (value, fallback, min = -Infinity, max = Infinity) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const dto = (fn) => (value, extra) => freeze(fn(asObject(value), extra));
const nullableDto = (fn) => (value, extra) => (value && typeof value === 'object' ? freeze(fn(asObject(value), extra)) : null);
const frozenMap = (list, fn) => freeze(asArray(list).map(fn));
const frozenTexts = (value, maxLength = 256) => freeze(asArray(value).map((item) => asText(item, maxLength)).filter(Boolean));
const uniqueIds = (value) => [...new Set(asArray(value).map(idText).filter(Boolean))];
const exactContactName = (value) => {
    const name = String(value ?? '').slice(0, 120);
    return name.trim() ? name : '';
};

const GLOBAL_PRESET_ID_KEYS = [
    'activeApiPresetId', 'assistantReplyPresetId', 'privateReplyPresetId',
    'privateProactivePresetId', 'groupReplyPresetId', 'groupProactivePresetId',
];

const unavailable = (capability) => freeze({ ok: false, status: 'unavailable', reason: 'capability-unavailable', capability });
const disabled = (capability) => freeze({ ok: false, status: 'disabled', reason: 'private-only', capability });
const invalid = (reason) => freeze({ ok: false, status: 'invalid', reason });
const stale = (reason) => freeze({ ok: false, status: 'stale', reason });
const notFound = (reason) => freeze({ ok: false, status: 'not-found', reason });
const conversationNotFound = () => notFound('conversation-not-found');
const failed = (error) => (error?.code === 'private_only'
    ? disabled('group')
    : freeze({
        ok: false, status: 'failed',
        error: freeze({ code: asText(error?.code, 128) || 'runtime-failed', message: asText(error?.message, 1000) || 'QQ runtime request failed' }),
    }));

function parseStoryTime(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(asText(value, 128));
    if (!m) return null;
    const [year, month, day, hour, minute] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0)];
    const time = Date.UTC(year, month - 1, day, hour, minute);
    const date = new Date(time);
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? time : null;
}

function isGroupMuteActive(until, storyTime) {
    const muteUntil = asText(until, 128);
    if (!muteUntil) return false;
    if (muteUntil === 'permanent') return true;
    const [now, expiry] = [parseStoryTime(storyTime), parseStoryTime(muteUntil)];
    return now === null || expiry === null || now < expiry;
}

const cloneContext = dto((s) => {
    const u = asObject(s.user);
    return {
        scopeId: asText(s.scopeId, 512),
        user: freeze({ name: idText(u.name), avatar: asText(u.avatar, 1024) }),
        storyTime: asText(s.storyTime, 128),
    };
});

const cloneVoiceBinding = dto((s) => ({
    personId: idText(s.personId), name: asText(s.name, 120),
    voiceId: idText(s.voiceId), effectiveVoiceId: idText(s.effectiveVoiceId),
    isSelf: s.isSelf === true, isAssistant: s.isAssistant === true,
}));
const cloneVoiceBindings = (bindings) => frozenMap(bindings, cloneVoiceBinding);

const cloneContactVoice = (value) => {
    const voice = normalizeQQContactVoice(value);
    return voice ? freeze(voice) : null;
};

function clonePlatformAssetMap(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        const id = idText(v);
        if (k && id) out[normalizeMessagingPlatform(k)] = id;
    }
    return Object.keys(out).length ? freeze(out) : null;
}

const worldbookRuleFields = (s) => ({
    light: s.light === 'green' ? 'green' : 'blue',
    depth: intOr(s.depth, 999),
    keywords: frozenTexts(s.keywords, 160),
});

const cloneWorldbookSettings = dto((s) => {
    const tw = asObject(s.timeWindow);
    return {
        enabled: s.enabled === true,
        bookName: idText(s.bookName),
        channelName: asText(s.channelName, 64) || 'QQ',
        timeWindow: freeze(tw.mode === 'all'
            ? { mode: 'all' }
            : { mode: 'relative', value: intOr(tw.value, 1, 1), unit: ['hour', 'day', 'month', 'year'].includes(tw.unit) ? tw.unit : 'month' }),
        injectionCount: intOr(s.injectionCount, 30, 0),
        ...worldbookRuleFields(s),
    };
});

const cloneProactiveSettings = dto((s) => {
    const explicitPlatforms = Array.isArray(s.enabledPlatforms)
        ? [...new Set(s.enabledPlatforms.map((id) => normalizeMessagingPlatform(id)))]
        : null;
    const includePlatforms = explicitPlatforms !== null
        && !(explicitPlatforms.length === 1 && explicitPlatforms[0] === QQ_PLATFORM_ID);
    return {
        enabled: s.enabled === true,
        ...resolveProactiveTurnsFields(s),
        privateWeight: intOr(s.privateWeight, 50, 0, 100),
        ...(includePlatforms ? { enabledPlatforms: freeze(explicitPlatforms) } : {}),
    };
});

const cloneVoiceSettings = dto((s) => {
    const timeoutMs = Number(s.timeoutMs);
    return {
        baseUrl: asText(s.baseUrl, 2048), model: asText(s.model, 120),
        directFetch: s.directFetch === true, apiKeySaved: s.apiKeySaved === true,
        timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : 120000,
    };
});

const cloneGlobalSettings = dto((s) => ({
    sendButtonEnabled: s.sendButtonEnabled === true,
    ...Object.fromEntries(GLOBAL_PRESET_ID_KEYS.map((key) => [key, idText(s[key])])),
    hostContextTurns: intOr(s.hostContextTurns, 3),
    conversationHistoryLimit: intOr(s.conversationHistoryLimit, 100),
    hostContextExtractTag: Object.hasOwn(s, 'hostContextExtractTag')
        ? (asText(s.hostContextExtractTag) ? normalizeQQV2TagName(s.hostContextExtractTag) || 'content' : '')
        : 'content',
    hostContextExcludeTags: freeze(normalizeQQV2TagNames(s.hostContextExcludeTags)),
    worldbook: cloneWorldbookSettings(s.worldbook),
    proactive: cloneProactiveSettings(s.proactive),
    voice: cloneVoiceSettings(s.voice),
}));

const cloneVoiceEntry = dto((s) => ({
    entryId: idText(s.entryId), name: asText(s.name, 120), voiceId: idText(s.voiceId),
    volume: normalizeQQVoiceVolume(s.volume), category: asText(s.category, 8), note: asText(s.note, 120),
}));

const cloneAssistantCharacter = dto((s) => ({
    characterId: idText(s.characterId), formalName: asText(s.formalName, 120),
    persona: String(s.persona ?? ''), avatarAssetId: idText(s.avatarAssetId),
    ...(s.avatarFrameAssetId ? { avatarFrameAssetId: idText(s.avatarFrameAssetId) } : {}),
    ...(s.bubbleAssetId ? { bubbleAssetId: idText(s.bubbleAssetId) } : {}),
    avatarUrl: asText(s.avatarUrl, 1024), messageTextColor: asText(s.messageTextColor, 32) || 'black',
    voiceId: idText(s.voiceId), defaultPersona: String(s.defaultPersona ?? ''), isBuiltIn: s.isBuiltIn === true,
}));

const cloneVoiceImportResult = dto((s) => {
    const [lib, roles, bindings] = [asObject(s.library), asObject(s.roles), asObject(s.bindings)];
    return {
        format: asText(s.format, 64),
        libraryAdded: nonNegInt(lib.added), libraryUpdated: nonNegInt(lib.updated),
        rolesAdded: nonNegInt(roles.added), rolesUpdated: nonNegInt(roles.updated),
        settingsApplied: Boolean(s.settings),
        bindingsApplied: nonNegInt(bindings.applied),
        bindingsSkipped: frozenMap(bindings.skipped, (name) => asText(name, 120)),
        apiKeyImported: s.apiKeyImported === true,
    };
});

function cloneVoicePresetState(value) {
    const s = asObject(value);
    return {
        selectedPresetId: idText(s.selectedPresetId),
        presets: frozenMap(s.presets, (preset) => freeze({
            ...cloneVoiceSettings(preset), presetId: idText(preset?.presetId), name: asText(preset?.name, 120),
        })),
    };
}

function cloneMessageVoice(value) {
    const s = asObject(value);
    const assetId = idText(s.assetId);
    if (!assetId) return null;
    return freeze({
        assetId, mimeType: asText(s.mimeType, 64), size: nonNegInt(s.size),
        durationMs: nonNegInt(s.durationMs), voiceId: idText(s.voiceId), generatedAt: nonNegInt(s.generatedAt),
    });
}

const presetMeta = (s) => ({ presetId: idText(s.presetId || s.id), name: idText(s.name) });
const clonePresetName = dto(presetMeta);

const cloneApiPreset = dto((s) => ({
    ...presetMeta(s),
    endpoint: asText(s.endpoint || s.baseUrl, 2048), model: idText(s.model),
    temperature: asNumber(s.temperature, 1), maxOutput: asNumber(s.maxOutput ?? s.maxTokens, 4096),
    hasApiKey: s.hasApiKey === true,
    ...(s.readOnly === true ? { readOnly: true } : {}),
}));

const cloneModelLoadDraft = dto((s) => ({
    endpoint: asText(s.endpoint, 2048), apiKey: asText(s.apiKey, 8192), model: asText(s.model, 240),
    temperature: asNumber(s.temperature, 1), maxOutput: asNumber(s.maxOutput, 4096),
}));

const clonePromptMessage = dto((m) => ({
    id: idText(m.id), name: idText(m.name), role: asText(m.role, 32), content: String(m.content ?? ''),
}));
const clonePromptPreset = dto((s) => ({
    ...presetMeta(s),
    isBuiltIn: s.isBuiltIn === true,
    messages: frozenMap(s.messages, clonePromptMessage),
}));

const normalizeImageGenEntry = (entry) => {
    const i = asObject(entry);
    return {
        id: idText(i.id), name: idText(i.name), role: asText(i.role, 32), content: String(i.content ?? ''),
        enabled: i.enabled !== false, triggerMode: asText(i.triggerMode, 128) || 'always',
        triggerWords: String(i.triggerWords ?? ''), andTriggerWords: String(i.andTriggerWords ?? ''),
    };
};

const cloneImageGenerationPreset = dto((s) => ({
    ...presetMeta(s), entries: frozenMap(s.entries, (entry) => freeze(normalizeImageGenEntry(entry))),
}));

const cloneImageGenerationPresetExport = (source) => Object.fromEntries(
    Object.entries(asObject(source)).map(([name, preset]) => [
        name, { entries: asArray(asObject(preset).entries).map(normalizeImageGenEntry) },
    ]),
);

const cloneSticker = dto((s) => ({
    stickerId: idText(s.stickerId || s.id), description: asText(s.description, 4000),
    mimeType: asText(s.mimeType, 128), size: asNumber(s.size), order: asNumber(s.order),
}));

const cloneInjection = dto((s) => {
    const proj = asObject(s.projection);
    const hasExplicit = Object.hasOwn(s, 'useConversationLight') || Object.hasOwn(s, 'useConversationDepth');
    const useConversationLight = s.useConversationLight === true || (!hasExplicit && s.followGlobal === false);
    const useConversationDepth = s.useConversationDepth === true || (!hasExplicit && s.followGlobal === false);
    return {
        enabled: s.enabled === true,
        followGlobal: !(useConversationLight || useConversationDepth),
        useConversationLight, useConversationDepth,
        ...worldbookRuleFields(s),
        selectedMessageIds: frozenTexts(s.selectedMessageIds),
        projection: freeze({ bookName: idText(proj.bookName), entryUid: proj.entryUid === undefined ? null : proj.entryUid, pending: proj.pending === true }),
    };
});

const cloneRequestState = dto((s) => ({
    phase: asText(s.phase, 32) || 'idle',
    pendingUserMessageCount: nonNegInt(s.pendingUserMessageCount),
    error: asText(s.error, 1000),
}));

const cloneMessagePreview = nullableDto((s) => ({
    messageId: idText(s.messageId || s.id), type: asText(s.type, 32), content: String(s.content ?? ''),
    senderId: idText(s.senderId), senderType: asText(s.senderType, 32),
    senderName: idText(s.senderName), storyTime: asText(s.storyTime, 128),
}));

function cosmeticFields(source, fallback = {}) {
    const platformAvatars = clonePlatformAssetMap(source.platformAvatars || fallback.platformAvatars);
    const platformProfileBackgrounds = clonePlatformAssetMap(source.platformProfileBackgrounds || fallback.platformProfileBackgrounds);
    const avatarFrameAssetId = source.avatarFrameAssetId || fallback.avatarFrameAssetId;
    const bubbleAssetId = source.bubbleAssetId || fallback.bubbleAssetId;
    return {
        avatarAssetId: idText(source.avatarAssetId || fallback.avatarAssetId),
        ...(platformAvatars ? { platformAvatars } : {}),
        ...(platformProfileBackgrounds ? { platformProfileBackgrounds } : {}),
        ...(avatarFrameAssetId ? { avatarFrameAssetId: idText(avatarFrameAssetId) } : {}),
        ...(bubbleAssetId ? { bubbleAssetId: idText(bubbleAssetId) } : {}),
        messageTextColor: asText(source.messageTextColor || fallback.messageTextColor, 32),
        profileBackgroundAssetId: idText(source.profileBackgroundAssetId || fallback.profileBackgroundAssetId),
    };
}

function sharedProfileFields(source) {
    const voice = cloneContactVoice(source.voice);
    return {
        ...cosmeticFields(source),
        signature: asText(source.signature, 1000), gender: asText(source.gender, 120), birthday: asText(source.birthday, 120),
        voiceId: idText(source.voiceId),
        ...(voice ? { voice } : {}),
    };
}

const clonePerson = dto((s) => ({ personId: idText(s.personId || s.id), formalName: idText(s.formalName || s.name), ...sharedProfileFields(s) }));
const cloneProfile = dto(sharedProfileFields);

const cloneGroup = nullableDto((s, storyTime = '') => {
    const mutes = Object.fromEntries(
        Object.entries(asObject(s.mutes))
            .map(([personId, until]) => [idText(personId), asText(until, 128)])
            .filter(([personId, until]) => personId && isGroupMuteActive(until, storyTime)),
    );
    return {
        groupId: idText(s.groupId || s.id), name: idText(s.name),
        status: asText(s.status, 32) || 'active', ownerId: idText(s.ownerId),
        adminIds: frozenTexts(s.adminIds), memberIds: frozenTexts(s.memberIds), members: frozenMap(s.members, clonePerson),
        selfRole: asText(s.selfRole, 32) || 'member', selfExited: s.selfExited === true,
        selfMuted: s.selfMuted === true || Boolean(mutes.__self__), mutes: freeze(mutes),
    };
});

const cloneConversation = dto((s, storyTime = '') => {
    const kind = s.kind === 'group' ? 'group' : 'private';
    const isPrivate = kind === 'private';
    const p = asObject(s.person);
    const priv = (key, max = 256) => (isPrivate ? asText(s[key] || p[key], max) : '');
    const voice = isPrivate ? cloneContactVoice(s.voice || p.voice) : null;
    const group = cloneGroup(s.group, storyTime);
    const status = asText(s.status, 32) || 'active';
    const muted = kind === 'group' && group?.selfMuted === true;
    const readOnly = status !== 'active' || (kind === 'group' && (group?.status !== 'active' || group?.selfExited === true));
    const voiceId = isPrivate ? (s.voiceId || p.voiceId) : '';
    return {
        conversationId: idText(s.conversationId || s.id), kind, platform: normalizeMessagingPlatform(s.platform),
        ...(s.assistantCharacterId ? { assistantCharacterId: idText(s.assistantCharacterId), avatarUrl: asText(s.avatarUrl || p.avatarUrl, 2048) } : {}),
        status, formalName: priv('formalName'),
        title: idText(s.title || (kind === 'group' ? group?.name : s.remark || p.formalName)),
        personId: priv('personId'), groupId: kind === 'group' ? idText(s.groupId || group?.groupId) : '',
        ...cosmeticFields(s, p),
        ...(voiceId ? { voiceId: idText(voiceId) } : {}),
        ...(voice ? { voice } : {}),
        backgroundAssetId: idText(s.backgroundAssetId), remark: asText(s.remark, 120),
        signature: priv('signature', 1000), gender: priv('gender', 120), birthday: priv('birthday', 120),
        unreadCount: nonNegInt(s.unreadCount), hiddenFromMessages: s.hiddenFromMessages === true,
        canSend: !readOnly && !muted, readOnly, muted,
        lastMessage: cloneMessagePreview(s.lastMessage), readMessageId: idText(s.readMessageId),
        injection: cloneInjection(s.injection), request: cloneRequestState(s.request), group,
    };
});

const groupPairFields = (r) => ({ group: cloneGroup(r.group), conversation: cloneConversation({ ...asObject(r.conversation), group: r.group }) });
const privatePairFields = (r, extra = {}, storyTime = '') => ({ ...extra, person: clonePerson(r.person), conversation: cloneConversation(r.conversation, storyTime) });

const cloneQuote = nullableDto((s) => {
    const [senderName, storyTime] = [idText(s.senderName), asText(s.storyTime, 128)];
    return {
        status: asText(s.status, 32) || 'available', messageId: idText(s.messageId), content: String(s.content ?? ''),
        ...(senderName ? { senderName } : {}), ...(storyTime ? { storyTime } : {}),
    };
});

const cloneTransfer = nullableDto((s) => ({
    amount: asText(s.amount, 64), currency: asText(s.currency, 32), note: String(s.note ?? ''),
    status: asText(s.status, 32) || 'pending', recipientId: idText(s.recipientId),
}));

const cloneMessage = dto((s) => {
    const [senderName, senderAvatarAssetId] = [asText(s.senderName, 120), idText(s.senderAvatarAssetId)];
    return {
        messageId: idText(s.messageId || s.id), conversationId: idText(s.conversationId), sequence: nonNegInt(s.sequence),
        senderId: idText(s.senderId), senderType: asText(s.senderType, 32),
        ...(senderName ? { senderName } : {}), ...(senderAvatarAssetId ? { senderAvatarAssetId } : {}),
        type: asText(s.type, 32), content: String(s.content ?? ''), storyTime: asText(s.storyTime, 128),
        quote: cloneQuote(s.quote), mentionIds: frozenTexts(s.mentionIds), mentionAll: s.mentionAll === true,
        transfer: cloneTransfer(s.transfer), stickerId: idText(s.stickerId), assetId: idText(s.assetId),
        generatedImagePath: asText(s.generatedImagePath, 2048), generatedAt: nonNegInt(s.generatedAt),
        voice: cloneMessageVoice(s.voice), selectedForInjection: s.selectedForInjection === true,
    };
});

function normalizeMessagePage(value) {
    if (Array.isArray(value)) return freeze({ items: frozenMap(value, cloneMessage), hasMore: false, nextBeforeSequence: null });
    const s = asObject(value);
    return freeze({
        items: frozenMap(s.items || s.messages, cloneMessage),
        hasMore: s.hasMore === true,
        nextBeforeSequence: intOr(s.nextBeforeSequence, null, 0),
    });
}

const cloneMedia = dto((s) => ({
    assetId: idText(s.assetId || s.id), conversationId: idText(s.conversationId), kind: asText(s.kind, 32),
    mimeType: asText(s.mimeType, 128), size: nonNegInt(s.blob?.size ?? s.size), library: asText(s.library, 64),
    ...(s.avatarFrameTransform ? { avatarFrameTransform: freeze(normalizeAvatarFrameTransform(s.avatarFrameTransform)) } : {}),
    ...(s.bubble ? { bubble: freeze({ ...s.bubble }) } : {}),
    createdAt: nonNegInt(s.createdAt),
}));

const cloneMediaRender = dto((s) => ({ leaseId: idText(s.leaseId), url: asText(s.url, 4096) }));

function cloneUnreadState(counts, platforms, includePlatforms) {
    const byConversationId = Object.fromEntries(
        Object.entries(asObject(counts))
            .map(([id, count]) => [idText(id), nonNegInt(count)])
            .filter(([id]) => id && Object.hasOwn(platforms, id)),
    );
    const total = Object.values(byConversationId).reduce((sum, count) => sum + count, 0);
    const unread = { total, display: total > 99 ? '99+' : String(total), byConversationId: freeze(byConversationId) };
    if (includePlatforms) {
        unread.platformById = freeze(Object.fromEntries(Object.keys(byConversationId).map((id) => [id, normalizeMessagingPlatform(platforms[id])])));
    }
    return freeze(unread);
}

const cloneWorldbook = dto((s) => ({ bookName: idText(s.bookName || s.name), entryCount: nonNegInt(s.entryCount) }));
const cloneModelState = dto((s) => ({
    ok: s.ok === true, apiPresetId: idText(s.apiPresetId), models: frozenTexts(s.models),
    manualModel: idText(s.manualModel), error: asText(s.error, 1000),
}));

/**
 * Stable application boundary for the future Figma QQ UI.
 * The runtime is intentionally injected: this module never reaches into IndexedDB,
 * SillyTavern host objects, or a previous QQ controller.
 */
export function createQQV2Facade(options = {}) {
    const runtime = asObject(options.runtime);
    const canReadContext = () => typeof runtime.getReadContext === 'function' || typeof runtime.getSnapshot === 'function';
    const readContextSnapshot = () => (typeof runtime.getReadContext === 'function' ? runtime.getReadContext() : runtime.getSnapshot());
    const ready = (data, status = 'ready') => freeze({ ok: true, status, ...data });
    const accepted = (data) => freeze({ ok: true, status: 'accepted', ...data });
    const acceptedResult = (data) => accepted({ result: freeze(data) });

    const checkMethods = (methods, overrideName) => {
        for (const name of methods) {
            if (typeof runtime[name] !== 'function') return unavailable(overrideName || name);
        }
        return null;
    };

    const run = async (methods, fn, { catchErrors = true, unavailableName, preCheck } = {}) => {
        const missing = checkMethods(methods, unavailableName);
        if (missing) return missing;
        const early = preCheck?.();
        if (early) return early;
        if (!catchErrors) return fn();
        try { return await fn(); } catch (error) { return failed(error); }
    };

    const runScoped = async (methods, fn, opts = {}) => {
        if (!canReadContext()) return unavailable(opts.unavailableName || 'getSnapshot');
        return run(methods, async () => {
            const snapshot = asObject(await readContextSnapshot());
            const context = cloneContext(snapshot.context);
            if (!context.scopeId) return unavailable('currentScope');
            return fn({
                context,
                status: asText(snapshot.phase, 32) || 'ready',
                ctx: { scopeId: context.scopeId, userName: context.user.name, storyTime: context.storyTime },
            });
        }, opts);
    };

    const runConv = (methods, input, fn, { kind = 'any', catchErrors = true, unavailableName, validate } = {}) => (
        runScoped(['getConversation', ...methods], async (env) => {
            const conversationId = idText(input.conversationId);
            if (validate) {
                const early = validate(env, conversationId, input);
                if (early) return early;
            }
            if (!conversationId) return invalid('conversation-required');
            const conversation = await runtime.getConversation({ scopeId: env.context.scopeId, conversationId });
            if (!conversation || (kind === 'private' && conversation.kind === 'group') || (kind === 'group' && conversation.kind !== 'group')) {
                return conversationNotFound();
            }
            return fn({ ...env, conversationId, conversation });
        }, { catchErrors, unavailableName })
    );

    const runConvMsg = (methods, input, fn, opts = {}) => {
        const messageId = idText(input.messageId);
        return runConv(methods, input, (env) => fn({ ...env, messageId }), {
            ...opts,
            validate: (env, convId) => {
                if (opts.validate) {
                    const early = opts.validate(env, convId, messageId, input);
                    if (early) return early;
                }
                if (!convId) return invalid('conversation-required');
                return messageId ? null : invalid('message-required');
            },
        });
    };

    const snapshotQuery = (format) => async () => {
        if (typeof runtime.getSnapshot !== 'function') return unavailable('getSnapshot');
        const s = asObject(await runtime.getSnapshot());
        return ready(format(s), asText(s.phase, 32) || 'ready');
    };

    const simpleQuery = (method, format, { scoped = false, catchErrors = true, keepStatus = scoped } = {}) => () => (
        scoped
            ? runScoped([method], async ({ context, status }) => (
                ready(format(await runtime[method]({ scopeId: context.scopeId })), keepStatus ? status : 'ready')
            ), { catchErrors })
            : run([method], async () => ready(format(await runtime[method]())), { catchErrors })
    );

    const byIdQuery = (method, idKey, invalidReason, notFoundReason, outKey, cloner) => (input = {}) => (
        runScoped([method], async ({ context, status }) => {
            const id = idText(input[idKey]);
            if (!id) return invalid(invalidReason);
            const item = await runtime[method]({ scopeId: context.scopeId, [idKey]: id });
            return item ? ready({ [outKey]: cloner(item, context.storyTime) }, status) : notFound(notFoundReason);
        }, { catchErrors: false })
    );

    const renderQuery = (method, idKey, invalidReason, notFoundReason, buildOut, { scoped = true } = {}) => (input = {}) => {
        const exec = async (extra, status) => {
            const id = idText(input[idKey]);
            if (!id) return invalid(invalidReason);
            const raw = await runtime[method]({ ...extra, [idKey]: id });
            const render = cloneMediaRender(raw);
            return render.leaseId && render.url ? ready(buildOut(raw, render, id), status) : notFound(notFoundReason);
        };
        return scoped
            ? runScoped([method], ({ context, status }) => exec({ scopeId: context.scopeId }, status))
            : run([method], () => exec({}, 'ready'));
    };

    const simpleIntent = (method, extraArgs, format, { scoped = false, withCtx = false, wrapResult = false } = {}) => (input = {}) => {
        const exec = async (env) => {
            const base = scoped ? (withCtx ? env.ctx : { scopeId: env.context.scopeId }) : null;
            const args = extraArgs ? { ...base, ...extraArgs(input, env) } : base;
            const result = args ? await runtime[method](args) : await runtime[method]();
            return wrapResult ? acceptedResult(format(asObject(result), env)) : accepted(format(result, env));
        };
        return scoped ? runScoped([method], exec) : run([method], () => exec());
    };

    const makeConvIntent = (runner, includeMsg) => (method, extraArgs, format, { withCtx = false, wrapResult = true, ...opts } = {}) => (input = {}) => (
        runner([method], input, async (env) => {
            const base = {
                ...(withCtx ? env.ctx : { scopeId: env.context.scopeId }),
                conversationId: env.conversationId,
                ...(includeMsg ? { messageId: env.messageId } : {}),
            };
            const r = asObject(await runtime[method](extraArgs ? { ...base, ...extraArgs(input, env) } : base));
            return wrapResult ? acceptedResult(format(r, env)) : accepted(format(r, env));
        }, opts)
    );
    const convIntent = makeConvIntent(runConv, false);
    const convMsgIntent = makeConvIntent(runConvMsg, true);

    const boolIdIntent = (method, idKey, invalidReason, outKey, { scoped = false, alias } = {}) => (input = {}) => {
        const exec = async (extra = {}) => {
            const id = idText(input[idKey] || (alias ? input[alias] : ''));
            if (!id) return invalid(invalidReason);
            return accepted({ [outKey]: await runtime[method]({ ...extra, [idKey]: id }) === true });
        };
        return scoped ? runScoped([method], ({ context }) => exec({ scopeId: context.scopeId })) : run([method], () => exec());
    };

    const presetIdIntent = (method, idKey, invalidReason, format, { notFoundReason } = {}) => (input = {}) => (
        run([method], async () => {
            const id = idText(input[idKey] || input.presetId);
            if (!id) return invalid(invalidReason);
            const result = await runtime[method]({ [idKey]: id });
            return notFoundReason && !result ? notFound(notFoundReason) : accepted(format(result));
        })
    );

    const syncWorldbookIntent = (method, flagKey) => (input = {}) => runScoped([method], async ({ context }) => {
        const r = asObject(await runtime[method]({ scopeId: context.scopeId, [flagKey]: input[flagKey] === true }));
        return freeze({ ok: true, status: asText(r.status, 32) || 'saved' });
    });

    const runAssistant = (fn) => runScoped([], ({ context }) => fn(context));

    const readConversations = async ({ scopeId, storyTime }, assistant, input) => {
        const request = { scopeId, assistant };
        if (input?.platform) request.platform = normalizeMessagingPlatform(input.platform);
        if (Array.isArray(input?.conversationIds)) request.conversationIds = input.conversationIds;
        if (input?.kind === 'private') {
            request.kind = 'private';
            if (input.formalName) request.formalName = idText(input.formalName);
        }
        const list = await runtime.listConversations(request);
        // 旧运行时会忽略筛选条件，普通会话与陪聊仍须隔离。
        return asArray(list)
            .filter((c) => Boolean(c.assistantCharacterId) === assistant)
            .map((c) => cloneConversation(c, storyTime));
    };

    const query = freeze({
        bootstrap: snapshotQuery((s) => ({ context: cloneContext(s.context), globalSettings: cloneGlobalSettings(s.globalSettings) })),
        async currentContext() {
            if (!canReadContext()) return unavailable('getSnapshot');
            const s = asObject(await readContextSnapshot());
            return ready({ context: cloneContext(s.context) }, asText(s.phase, 32) || 'ready');
        },
        chatContext: (input = {}) => runScoped(['getChatContext'], async ({ context, status }) => {
            const conversationId = idText(input.conversationId);
            if (!conversationId) return invalid('conversation-required');
            const r = await runtime.getChatContext({ scopeId: context.scopeId, conversationId });
            if (!r?.conversation) return conversationNotFound();
            return ready({
                context,
                conversation: cloneConversation(r.conversation, context.storyTime),
                profile: cloneProfile(r.profile),
                settings: freeze({ sendButtonEnabled: r.settings?.sendButtonEnabled === true, worldbook: freeze({ enabled: r.settings?.worldbook?.enabled === true }) }),
                bindings: cloneVoiceBindings(r.bindings),
            }, status);
        }, { catchErrors: false }),
        globalSettings: snapshotQuery((s) => ({ settings: cloneGlobalSettings(s.globalSettings) })),
        currentProfile: simpleQuery('getCurrentProfile', (r) => ({ profile: cloneProfile(r) }), { scoped: true, catchErrors: false }),
        imageLibrary: (input = {}) => runScoped(['listImageLibraryAssets'], async ({ context, status }) => {
            const library = asText(input.library, 64);
            if (!library) return invalid('image-library-required');
            return ready({ assets: frozenMap(await runtime.listImageLibraryAssets({ scopeId: context.scopeId, library }), cloneMedia) }, status);
        }, { catchErrors: false }),
        imageLibraryPack: simpleQuery('exportImageLibraryPack', (r) => ({ pack: freeze(r) })),
        contactPack: simpleQuery('exportContactPack', (r) => ({ pack: freeze(r) }), { scoped: true }),
        contactPackPreview: (input = {}) => run(['previewContactPack'], async () => {
            const source = String(input.source ?? '');
            if (!source.trim()) return invalid('contact-pack-required');
            return ready({ contacts: nonNegInt(asObject(await runtime.previewContactPack({ source })).contacts) });
        }),
        sharedResources: (input) => run(['listSharedResources'], async () => {
            const r = asObject(await runtime.listSharedResources(input));
            return ready({
                apiPresets: frozenMap(r.apiPresets, input?.presetNamesOnly ? clonePresetName : cloneApiPreset),
                promptPresets: frozenMap(r.promptPresets, input?.presetNamesOnly ? clonePresetName : clonePromptPreset),
                imageGenerationPresets: frozenMap(r.imageGenerationPresets, cloneImageGenerationPreset),
                stickers: frozenMap(r.stickers, cloneSticker),
            });
        }, { catchErrors: false }),
        stickers: simpleQuery('listStickers', (r) => ({ stickers: frozenMap(r, cloneSticker) }), { catchErrors: false }),
        async assistantCharacters() {
            try { return { ok: true, characters: asArray(await runtime.listAssistantCharacters()).map(cloneAssistantCharacter) }; }
            catch (error) { return failed(error); }
        },
        assistantConversations: () => runAssistant(async (context) => ({ ok: true, conversations: await readConversations(context, true) })),
        conversations: (input) => runScoped(['listConversations'], async ({ context, status }) => (
            ready({ conversations: freeze(await readConversations(context, false, input)) }, status)
        ), { catchErrors: false }),
        async messages(input = {}) {
            if (Object.hasOwn(input, 'fromSequence')
                && (!Number.isSafeInteger(input.fromSequence) || input.fromSequence < 0 || Object.hasOwn(input, 'beforeSequence'))) {
                return invalid('message-window-invalid');
            }
            const canFindPage = typeof runtime.findMessagePage === 'function';
            return runScoped(canFindPage ? [] : ['getConversation', 'listMessages'], async ({ context, status }) => {
                const conversationId = idText(input.conversationId);
                if (!conversationId) return invalid('conversation-required');
                const [beforeSequence, limit] = [Number(input.beforeSequence), Number(input.limit)];
                const req = {
                    scopeId: context.scopeId, conversationId,
                    ...(Number.isInteger(beforeSequence) && beforeSequence >= 0 ? { beforeSequence } : {}),
                    ...(input.fromSequence !== undefined ? { fromSequence: input.fromSequence } : {}),
                    ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}),
                };
                let page;
                if (canFindPage) {
                    page = await runtime.findMessagePage(req);
                    if (!page) return conversationNotFound();
                } else {
                    if (!await runtime.getConversation({ scopeId: context.scopeId, conversationId })) return conversationNotFound();
                    page = await runtime.listMessages(req);
                }
                return ready({ page: normalizeMessagePage(page) }, status);
            }, { catchErrors: false });
        },
        conversation: byIdQuery('getConversation', 'conversationId', 'conversation-required', 'conversation-not-found', 'conversation', cloneConversation),
        person: byIdQuery('getPerson', 'personId', 'person-required', 'person-not-found', 'person', clonePerson),
        media: byIdQuery('getMedia', 'assetId', 'asset-required', 'media-not-found', 'media', cloneMedia),
        avatarBlob: byIdQuery('getMedia', 'assetId', 'asset-required', 'media-not-found', 'blob', (asset) => asset.blob),
        mediaRender: renderQuery('acquireMediaRender', 'assetId', 'asset-required', 'media-not-found', (raw, render) => ({ media: cloneMedia(raw), render })),
        voiceRender: renderQuery('acquireVoiceRender', 'assetId', 'asset-required', 'voice-not-found', (raw, render) => {
            const r = asObject(raw);
            return { voice: freeze({ assetId: idText(r.assetId), mimeType: asText(r.mimeType, 64), size: nonNegInt(r.size), durationMs: nonNegInt(r.durationMs) }), render };
        }),
        stickerRender: renderQuery('acquireStickerRender', 'stickerId', 'sticker-required', 'sticker-not-found', (_, render, stickerId) => ({ stickerId, render }), { scoped: false }),
        requestState: (input = {}) => runConv(['getRequestState'], input, async ({ context, conversationId, status }) => (
            ready({ request: cloneRequestState(await runtime.getRequestState({ scopeId: context.scopeId, conversationId })) }, status)
        ), { catchErrors: false }),
        unread: (input) => runScoped(['getUnreadState', 'listConversations'], async ({ context, status }) => {
            const { scopeId } = context;
            const counts = asObject(await runtime.getUnreadState({ scopeId, includePlatforms: true }));
            // 旧运行时没有平台映射，仍需用会话列表排除已删除的编号。
            const platforms = counts.platformById ?? Object.fromEntries(asArray(await runtime.listConversations({ scopeId }))
                .map((c) => [idText(c?.conversationId), c?.platform]));
            return ready({ unread: cloneUnreadState(counts.byConversationId, platforms, input?.includePlatforms) }, status);
        }, { catchErrors: false }),
        async unreadByPlatform() {
            const result = await query.unread({ includePlatforms: true });
            if (!result.ok) return result;
            const { total, byConversationId, platformById } = result.unread;
            const byPlatform = Object.fromEntries(MESSAGING_PLATFORMS.map(({ id }) => [id, 0]));
            for (const [id, count] of Object.entries(byConversationId)) byPlatform[platformById[id]] += count;
            return ready({ unread: freeze({ total, byPlatform: freeze(byPlatform) }) }, result.status);
        },
        worldbooks: simpleQuery('listWorldbooks', (r) => ({ worldbooks: frozenMap(r, cloneWorldbook) }), { scoped: true, catchErrors: false }),
        proactiveState: simpleQuery('getProactiveState', (r) => ({ proactive: cloneProactiveSettings(r) }), { scoped: true, catchErrors: false }),
        voiceSettings: simpleQuery('getVoiceSettings', (r) => ({ settings: cloneVoiceSettings(r) })),
        voicePresets: simpleQuery('getVoicePresets', cloneVoicePresetState),
        voiceLibrary: simpleQuery('listVoiceLibrary', (r) => ({ entries: frozenMap(r, cloneVoiceEntry) })),
        voiceBindings: simpleQuery('listVoiceBindings', (r) => ({ bindings: cloneVoiceBindings(asObject(r).bindings) }), { scoped: true, keepStatus: false }),
        fishVoicePack: simpleQuery('readFishVoicePack', (raw) => {
            const r = asObject(raw);
            const s = asObject(r.settings);
            return {
                available: r.available === true, format: asText(r.format, 64),
                libraryCount: nonNegInt(r.libraryCount), bindingCount: nonNegInt(r.bindingCount),
                hasApiKey: r.hasApiKey === true,
                settings: freeze({ baseUrl: asText(s.baseUrl, 2048), model: asText(s.model, 120) }),
            };
        }),
    });

    const sendTyped = (input, message) => intent.sendMessage({ conversationId: input.conversationId, silent: input.silent === true, message });

    const intent = freeze({
        deleteAssistantCharacter: (input = {}) => runAssistant(async ({ scopeId }) => ({
            ok: true, result: await runtime.deleteAssistantCharacter({ scopeId, characterId: idText(input.characterId) }),
        })),
        saveAssistantCharacter: (input = {}) => runAssistant(async ({ scopeId }) => ({
            ok: true, character: await runtime.saveAssistantCharacter({ scopeId, characterId: idText(input.characterId), patch: asObject(input.patch) }),
        })),
        openAssistant: (input = {}) => runAssistant(async ({ scopeId }) => {
            const result = await runtime.openAssistant({ scopeId, characterId: input.characterId, name: input.name });
            return { ok: true, result: { ...result, conversation: cloneConversation(result.conversation) } };
        }),
        importBeautifyPreset: (input = {}) => run(['importBeautifyPreset'], async () => (
            freeze({ ok: true, imported: await runtime.importBeautifyPreset({ preset: input.preset }) })
        )),
        importImageLibraryPack: (input = {}) => run(['importImageLibraryPack'], async () => {
            const source = String(input.source ?? '');
            if (!source.trim()) return invalid('image-library-pack-required');
            const imp = asObject(await runtime.importImageLibraryPack({ source }));
            return accepted({
                imported: freeze({
                    avatars: nonNegInt(imp.avatars), profileBackgrounds: nonNegInt(imp.profileBackgrounds), chatBackgrounds: nonNegInt(imp.chatBackgrounds),
                    ...(Object.hasOwn(imp, 'avatarFrames') ? { avatarFrames: nonNegInt(imp.avatarFrames) } : {}),
                    ...(Object.hasOwn(imp, 'bubbles') ? { bubbles: nonNegInt(imp.bubbles) } : {}),
                    ...(Object.hasOwn(imp, 'outfits') ? { outfits: nonNegInt(imp.outfits) } : {}),
                    stickers: nonNegInt(imp.stickers),
                }),
            });
        }),
        importContactPack: (input = {}) => {
            const source = String(input.source ?? '');
            return runScoped(['importContactPack'], async ({ context }) => (
                accepted({ imported: freeze({ contacts: nonNegInt(asObject(await runtime.importContactPack({ scopeId: context.scopeId, source })).contacts) }) })
            ), { preCheck: () => (!source.trim() ? invalid('contact-pack-required') : null) });
        },
        exportAllPromptPresets: simpleIntent('exportAllPromptPresets', null, (r) => ({ promptPresets: frozenMap(r, clonePromptPreset) })),
        exportPromptPreset: presetIdIntent('exportPromptPreset', 'promptPresetId', 'prompt-preset-required', (p) => ({ promptPreset: clonePromptPreset(p) }), { notFoundReason: 'prompt-preset-not-found' }),
        importPromptPresets: simpleIntent('importPromptPresets', (i) => ({ source: i.source }), (r) => ({ promptPresets: frozenMap(r, clonePromptPreset) })),
        importImageGenerationPresets: simpleIntent('importImageGenerationPresets', (i) => ({ source: i.source }), (r) => ({ imageGenerationPresets: frozenMap(r, cloneImageGenerationPreset) })),
        translateImagePrompt: (input = {}) => run(['translateImagePrompt'], async () => {
            const r = await runtime.translateImagePrompt({
                prompt: typeof input.prompt === 'string' ? input.prompt : '',
                apiPresetId: idText(input.apiPresetId || input.promptTranslationApiPresetId),
                imageGenerationPresetId: idText(input.imageGenerationPresetId || input.promptTranslationPresetId),
                timeoutMs: input.timeoutMs, signal: input.signal,
            });
            return freeze({
                ok: r?.ok === true, status: asText(r?.status, 32) || 'failed',
                ...(r?.reason ? { reason: asText(r.reason, 128) } : {}),
                ...(r?.content !== undefined ? { content: r.content } : {}),
                ...(r?.error ? { error: freeze({ code: asText(r.error.code, 128), message: asText(r.error.message, 1000) }) } : {}),
            });
        }),
        exportImageGenerationPreset: presetIdIntent('exportImageGenerationPreset', 'imageGenerationPresetId', 'image-generation-preset-required', (source) => ({ source: cloneImageGenerationPresetExport(source) }), { notFoundReason: 'image-generation-preset-not-found' }),
        deleteImageGenerationPreset: (input = {}) => run(['deleteImageGenerationPreset'], async () => {
            const imageGenerationPresetId = idText(input.imageGenerationPresetId || input.presetId);
            if (!imageGenerationPresetId) return invalid('image-generation-preset-required');
            const deleted = await runtime.deleteImageGenerationPreset({ imageGenerationPresetId }) === true;
            return freeze({ ok: deleted, status: deleted ? 'accepted' : 'not-found', deleted });
        }),
        restoreAllBuiltInPromptPresets: simpleIntent('restoreAllBuiltInPromptPresets', null, (r) => ({ promptPresets: frozenMap(r, clonePromptPreset) })),
        moveSticker: (input = {}) => run(['moveSticker'], async () => {
            const [stickerId, targetIndex] = [idText(input.stickerId), Number(input.targetIndex)];
            if (!stickerId) return invalid('sticker-required');
            if (!Number.isInteger(targetIndex) || targetIndex < 0) return invalid('sticker-index-invalid');
            return accepted({ sticker: cloneSticker(await runtime.moveSticker({ stickerId, targetIndex })) });
        }),
        deleteSticker: boolIdIntent('deleteSticker', 'stickerId', 'sticker-required', 'deleted'),
        deleteStickers: (input = {}) => run(['deleteStickers'], async () => {
            const stickerIds = uniqueIds(input.stickerIds);
            if (stickerIds.length === 0) return invalid('stickers-required');
            return acceptedResult({ deletedStickerIds: frozenTexts(asObject(await runtime.deleteStickers({ stickerIds })).deletedStickerIds) });
        }),
        openConversation: convIntent('openConversation', (i) => (typeof i.isVisible === 'function' ? { isVisible: i.isVisible } : null), (r) => ({ unreadCount: nonNegInt(r.unreadCount) }), { wrapResult: false }),
        closeConversation: (input = {}) => runScoped(['closeConversation'], async ({ context }) => {
            const conversationId = idText(input.conversationId);
            const r = asObject(await runtime.closeConversation({ scopeId: context.scopeId, conversationId }));
            return accepted({ conversationId: idText(r.conversationId || conversationId), closed: r.closed === true });
        }),
        updateGroupProfile: convIntent('updateGroupProfile', (i) => ({ profile: asObject(i.profile) }), groupPairFields, { kind: 'group' }),
        updateCurrentProfile: simpleIntent('updateCurrentProfile', (i) => ({ profile: asObject(i.profile) }), (r) => ({ profile: cloneProfile(r) }), { scoped: true }),
        saveImageLibraryAsset: (input = {}) => {
            const library = asText(input.library, 64);
            return runScoped(['saveImageLibraryAsset'], async ({ context }) => (
                accepted({ asset: cloneMedia(await runtime.saveImageLibraryAsset({ scopeId: context.scopeId, library, blob: input.blob, mimeType: asText(input.mimeType, 128) })) })
            ), { preCheck: () => (!library ? invalid('image-library-required') : null) });
        },
        saveImageLibraryAssets: (input = {}) => {
            const assets = asArray(input.assets).map((a) => ({
                library: asText(a?.library, 64), blob: a?.blob, mimeType: asText(a?.mimeType, 128),
                ...(a?.avatarFrameTransform ? { avatarFrameTransform: normalizeAvatarFrameTransform(a.avatarFrameTransform) } : {}),
            }));
            return runScoped(['saveImageLibraryAssets'], async ({ context }) => (
                accepted({ assets: frozenMap(await runtime.saveImageLibraryAssets({ scopeId: context.scopeId, assets }), cloneMedia) })
            ), { preCheck: () => (assets.length === 0 || assets.some((a) => !a.library) ? invalid('image-assets-required') : null) });
        },
        updateAvatarFrameTransform: (input = {}) => runScoped(['updateAvatarFrameTransform'], async ({ context }) => {
            const assetId = idText(input.assetId);
            if (!assetId || !input.transform) return invalid('avatar-frame-required');
            return accepted({ asset: cloneMedia(await runtime.updateAvatarFrameTransform({ scopeId: context.scopeId, assetId, transform: input.transform })) });
        }),
        deleteImageLibraryAssets: (input = {}) => {
            const assetIds = uniqueIds(input.assetIds);
            return runScoped(['deleteImageLibraryAssets'], async ({ context }) => (
                acceptedResult({ deletedAssetIds: frozenTexts(asObject(await runtime.deleteImageLibraryAssets({ scopeId: context.scopeId, assetIds })).deletedAssetIds) })
            ), { preCheck: () => (assetIds.length === 0 ? invalid('image-assets-required') : null) });
        },
        updatePrivateProfile: convIntent('updatePrivateProfile', (i) => ({ profile: asObject(i.profile) }), (r) => privatePairFields(r), { kind: 'private' }),
        removePrivateFriend: convIntent('removePrivateFriend', null, (r) => privatePairFields(r, { removed: r.removed === true }), { kind: 'private', withCtx: true }),
        handleIncomingTransfer: convMsgIntent(
            'handleIncomingTransfer',
            (i, { context }) => ({ action: asText(i.action, 32), storyTime: context.storyTime }),
            (r) => ({ message: cloneMessage(r) }),
            { validate: (_, convId, msgId, i) => (convId && msgId && !['accept', 'return'].includes(asText(i.action, 32)) ? invalid('transfer-action-invalid') : null) },
        ),
        saveMedia: simpleIntent('saveMedia', (i) => ({ media: asObject(i.media) }), (r) => ({ media: cloneMedia(r) }), { scoped: true }),
        releaseMediaRender: boolIdIntent('releaseMediaRender', 'leaseId', 'media-render-required', 'released', { scoped: true }),
        releaseStickerRender: boolIdIntent('releaseStickerRender', 'leaseId', 'sticker-render-required', 'released'),
        manageGroup: (input = {}) => runScoped(['manageGroup'], async ({ ctx }) => {
            const [groupId, action] = [idText(input.groupId), asText(input.action, 64)];
            if (!groupId) return invalid('group-required');
            if (!action) return invalid('group-action-required');
            const [targetPersonId, duration, value] = [idText(input.targetPersonId), asText(input.duration, 64), idText(input.value)];
            return accepted({
                group: cloneGroup(await runtime.manageGroup({
                    ...ctx, groupId, action,
                    ...(targetPersonId ? { targetPersonId } : {}),
                    ...(duration ? { duration } : {}),
                    ...(value ? { value } : {}),
                })),
            });
        }),
        saveSticker: simpleIntent('saveSticker', (i) => ({ sticker: asObject(i.sticker) }), (r) => ({ sticker: cloneSticker(r) })),
        saveStickers: (input = {}) => run(['saveStickers'], async () => {
            const stickers = asArray(input.stickers).map(asObject);
            if (stickers.length === 0) return invalid('stickers-required');
            return accepted({ stickers: frozenMap(await runtime.saveStickers({ stickers }), cloneSticker) });
        }),
        restoreBuiltInPromptPreset: presetIdIntent('restoreBuiltInPromptPreset', 'promptPresetId', 'prompt-preset-required', (p) => ({ promptPreset: clonePromptPreset(p) })),
        deletePromptPreset: boolIdIntent('deletePromptPreset', 'promptPresetId', 'prompt-preset-required', 'deleted', { alias: 'presetId' }),
        savePromptPreset: simpleIntent('savePromptPreset', (i) => ({ preset: asObject(i.preset) }), (r) => ({ promptPreset: clonePromptPreset(r) })),
        deleteApiPreset: boolIdIntent('deleteApiPreset', 'apiPresetId', 'api-preset-required', 'deleted', { alias: 'presetId' }),
        loadModels: (input = {}) => run(['loadModels'], async () => {
            const [apiPresetId, hasDraft] = [idText(input.apiPresetId), input.draft !== undefined];
            if (!apiPresetId && !hasDraft) return invalid('api-preset-or-draft-required');
            return accepted({
                modelState: cloneModelState(await runtime.loadModels({
                    ...(apiPresetId ? { apiPresetId } : {}),
                    ...(hasDraft ? { draft: cloneModelLoadDraft(input.draft) } : {}),
                })),
            });
        }),
        saveApiPreset: simpleIntent('saveApiPreset', (i) => ({ preset: asObject(i.preset) }), (r) => ({ apiPreset: cloneApiPreset(r) })),
        triggerProactive: (input = {}) => {
            const conversationId = idText(input.conversationId);
            return runScoped(['triggerProactive'], async ({ context }) => {
                const r = asObject(await runtime.triggerProactive({ scopeId: context.scopeId, conversationId }));
                return acceptedResult({ queued: r.queued === true, skipped: asText(r.skipped, 128) });
            }, { preCheck: () => (!conversationId ? invalid('conversation-required') : null) });
        },
        triggerProactiveCycle: simpleIntent(
            'triggerProactiveCycle',
            (i) => (['private', 'group'].includes(i.kind) ? { kind: i.kind } : null),
            (r) => ({ queued: r.queued === true, skipped: asText(r.skipped, 128), cycleKind: asText(r.cycleKind, 32) }),
            { scoped: true, wrapResult: true },
        ),
        configureProactive: simpleIntent('configureProactive', (i) => ({ settings: pickProactivePatchFields(i) }), (r) => ({ proactive: cloneProactiveSettings(r) }), { scoped: true }),
        retryPendingWorldbook: simpleIntent('retryPendingWorldbook', null, (r) => ({
            syncedConversationIds: frozenTexts(r.syncedConversationIds), pendingConversationIds: frozenTexts(r.pendingConversationIds),
        }), { scoped: true, withCtx: true, wrapResult: true }),
        setMessageInjection: convMsgIntent('setMessageSelectedForInjection', (i) => ({ selected: i.selected === true }), (r) => ({
            message: cloneMessage(r.message), injection: cloneInjection(r.injection),
        }), { withCtx: true }),
        setMessagesInjection: (input = {}) => {
            const messageIds = uniqueIds(input.messageIds);
            return runConv(['setMessagesSelectedForInjection'], input, async ({ conversationId, ctx }) => {
                const r = asObject(await runtime.setMessagesSelectedForInjection({ ...ctx, conversationId, messageIds, selected: input.selected === true }));
                return acceptedResult({ messages: frozenMap(r.messages, cloneMessage), injection: cloneInjection(r.injection) });
            }, { validate: (_, convId) => (!convId ? invalid('conversation-required') : (messageIds.length === 0 ? invalid('messages-required') : null)) });
        },
        setConversationInjection: convIntent('setConversationInjection', (i) => ({ injection: asObject(i.injection) }), (r) => ({ injection: cloneInjection(r) }), { withCtx: true, wrapResult: false }),
        updateGlobalSettings: (input = {}) => runScoped(['updateGlobalSettings'], async ({ context, ctx }) => {
            const expectedScopeId = asText(input.scopeId, 512);
            if (expectedScopeId && expectedScopeId !== context.scopeId) return stale('scope-changed');
            const rawSettings = input.settings && typeof input.settings === 'object'
                ? input.settings
                : Object.fromEntries(Object.entries(asObject(input)).filter(([k]) => k !== 'scopeId'));
            return accepted({ settings: cloneGlobalSettings(await runtime.updateGlobalSettings({ ...ctx, settings: { ...asObject(rawSettings) } })) });
        }),
        deleteConversation: (input = {}) => runConv(['deleteConversation'], input, async ({ conversationId, ctx }) => {
            const r = asObject(await runtime.deleteConversation({ ...ctx, conversationId }));
            if (r.deleted !== true) {
                return failed({
                    code: r.mode === 'deleting' ? 'conversation_deleting' : 'conversation_delete_failed',
                    message: r.mode === 'deleting' ? 'QQ conversation is being deleted' : 'QQ conversation deletion failed',
                });
            }
            return acceptedResult({ deleted: true, mode: asText(r.mode, 64) });
        }),
        generateMessageImage: convMsgIntent('generateMessageImage', null, (r) => ({ message: cloneMessage(r.message), previousImagePath: asText(r.previousImagePath, 2048) })),
        synthesizeVoice: convMsgIntent('synthesizeVoice', null, (r) => ({ message: cloneMessage(r.message), durationMs: nonNegInt(r.durationMs), voiceId: idText(r.voiceId) })),
        releaseVoiceRender: boolIdIntent('releaseVoiceRender', 'leaseId', 'voice-render-required', 'released', { scoped: true }),
        previewVoice: (input = {}) => run(['previewVoice'], async () => {
            const [text, voiceId] = [typeof input.text === 'string' ? input.text : '', idText(input.voiceId)];
            if (!text.trim()) return invalid('text-required');
            if (!voiceId) return invalid('voice-required');
            const r = asObject(await runtime.previewVoice({ text, voiceId }));
            const render = cloneMediaRender(r);
            if (!render.leaseId || !render.url) return freeze({ ok: false, status: 'failed', reason: 'voice-preview-failed' });
            return accepted({
                render,
                voice: freeze({ mimeType: asText(r.mimeType, 64), byteLength: nonNegInt(r.byteLength), durationMs: nonNegInt(r.durationMs) }),
            });
        }),
        releaseVoicePreview: boolIdIntent('releaseVoicePreview', 'leaseId', 'voice-preview-required', 'released'),
        updateVoiceSettings: simpleIntent('updateVoiceSettings', (i) => ({ settings: asObject(i.settings) }), (r) => ({ settings: cloneVoiceSettings(r) })),
        saveVoicePreset: simpleIntent('saveVoicePreset', (i) => ({ preset: asObject(i.preset) }), cloneVoicePresetState),
        selectVoicePreset: simpleIntent('selectVoicePreset', (i) => ({ presetId: idText(i.presetId) }), cloneVoicePresetState),
        deleteVoicePreset: simpleIntent('deleteVoicePreset', (i) => ({ presetId: idText(i.presetId) }), cloneVoicePresetState),
        loadVoiceModels: (input = {}) => run(['loadVoiceModels'], async () => {
            const r = await runtime.loadVoiceModels({ draft: asObject(input.draft), signal: input.signal });
            return ready({ models: frozenMap(r.models, (m) => asText(m, 120)), source: asText(r.source, 32) });
        }),
        saveVoiceEntry: simpleIntent('saveVoiceEntry', (i) => ({ entry: asObject(i.entry) }), (r) => ({ entry: cloneVoiceEntry(r) })),
        deleteVoiceEntry: boolIdIntent('deleteVoiceEntry', 'entryId', 'entry-required', 'deleted'),
        importVoicePack: simpleIntent('importVoicePack', (i) => ({
            source: i.source, apiKey: typeof i.apiKey === 'string' ? i.apiKey : '',
            applySettings: i.applySettings !== false, applyLibrary: i.applyLibrary !== false,
        }), (r) => ({ result: cloneVoiceImportResult(r) })),
        importFishVoiceSettings: simpleIntent('importFishVoiceSettings', (i) => ({
            includeApiKey: i.includeApiKey === true, applySettings: i.applySettings !== false, applyLibrary: i.applyLibrary !== false,
        }), (r) => ({ result: cloneVoiceImportResult(r) })),
        setVoiceApiKey: simpleIntent('setVoiceApiKey', (i) => ({ apiKey: typeof i.apiKey === 'string' ? i.apiKey : '' }), (r) => ({ hasApiKey: asObject(r).hasApiKey === true })),
        updatePersonVoice: (input = {}) => runScoped(['updatePersonVoice'], async ({ context }) => {
            const personId = idText(input.personId);
            if (!personId) return invalid('person-required');
            const r = asObject(await runtime.updatePersonVoice({ scopeId: context.scopeId, personId, voiceId: idText(input.voiceId) }));
            return accepted({ person: clonePerson(r.person) });
        }),
        editMessage: convMsgIntent('editMessage', (i) => ({ content: i.content }), (r) => ({ message: cloneMessage(r.message) }), {
            withCtx: true, unavailableName: 'editMessage',
            validate: (_, convId, msgId, i) => (!convId || !msgId ? invalid('message-required') : (typeof i.content !== 'string' ? invalid('content-required') : null)),
        }),
        recallMessage: (input = {}) => runConvMsg(['deleteMessages'], input, async ({ conversationId, messageId, ctx }) => {
            const r = await runtime.deleteMessages({ ...ctx, conversationId, recallMessageId: messageId, messageIds: [] });
            return acceptedResult({ recalledMessage: cloneMessage(r.recalledMessage), deletedMessageIds: frozenMap(r.deletedMessageIds, idText) });
        }, {
            unavailableName: 'recallMessage',
            validate: (_, convId, msgId) => (!convId || !msgId ? invalid('message-required') : null),
        }),
        deleteMessages: (input = {}) => {
            const messageIds = uniqueIds(input.messageIds);
            return runConv(['deleteMessages'], input, async ({ conversationId, ctx }) => (
                acceptedResult({ deletedMessageIds: frozenTexts(asObject(await runtime.deleteMessages({ ...ctx, conversationId, messageIds })).deletedMessageIds) })
            ), { validate: (_, convId) => (!convId ? invalid('conversation-required') : (messageIds.length === 0 ? invalid('messages-required') : null)) });
        },
        retryRequest: convIntent('retryManual', null, (r) => ({ queued: r.queued === true, pendingUserMessageCount: nonNegInt(r.pendingUserMessageCount) }), {
            withCtx: true,
            validate: ({ context }, _convId, i) => (i.scopeId && asText(i.scopeId, 512) !== context.scopeId ? stale('scope-changed') : null),
        }),
        cancelManualRequest: convIntent('cancelManualRequest', null, (r) => ({
            cancelled: r.cancelled === true, phase: asText(r.phase, 32) || 'idle', pendingUserMessageCount: nonNegInt(r.pendingUserMessageCount),
        })),
        createGroupConversation: (input = {}) => runScoped(['createGroupConversation'], async ({ context }) => {
            const name = asText(input.name, 120);
            if (!name) return invalid('name-required');
            const ownerId = idText(input.ownerId);
            const r = asObject(await runtime.createGroupConversation({
                scopeId: context.scopeId, name, memberIds: uniqueIds(input.memberIds),
                ...(ownerId ? { ownerId } : {}),
                ...(input.platform ? { platform: normalizeMessagingPlatform(input.platform) } : {}),
            }));
            return acceptedResult(groupPairFields(r));
        }),
        addPrivateFriends: (input = {}) => runScoped(['addPrivateFriends'], async ({ context }) => {
            if (input.scopeId !== context.scopeId) return invalid('scope-changed');
            const names = asArray(input.names).map((name) => String(name ?? '').trim());
            if (!names.length || names.some((name) => !name || exactContactName(name) !== name)) return invalid('invalid-name');
            return accepted({
                added: frozenMap(await runtime.addPrivateFriends({ scopeId: context.scopeId, names, platform: normalizeMessagingPlatform(input.platform) }), clonePerson),
            });
        }),
        createPrivateConversation: (input = {}) => runScoped(['createPrivateConversation'], async ({ ctx }) => {
            if (input.scopeId && input.scopeId !== ctx.scopeId) return invalid('scope-changed');
            const name = exactContactName(input.name);
            if (!name) return invalid('name-required');
            const r = asObject(await runtime.createPrivateConversation({
                ...ctx, name, ...(input.platform ? { platform: normalizeMessagingPlatform(input.platform) } : {}),
            }));
            return acceptedResult(privatePairFields(r, { created: r.created === true, restored: r.restored === true }));
        }),
        updateConversationPlatform: (input = {}) => runScoped(['updateConversationPlatform'], async ({ context }) => {
            if (input.scopeId && input.scopeId !== context.scopeId) return invalid('scope-changed');
            const conversationId = idText(input.conversationId);
            if (!conversationId) return invalid('conversation-required');
            const r = asObject(await runtime.updateConversationPlatform({ scopeId: context.scopeId, conversationId, platform: normalizeMessagingPlatform(input.platform) }));
            return acceptedResult({ changed: r.changed === true, conversation: cloneConversation(r.conversation) });
        }),
        activatePrivateContact: convIntent('activatePrivateContact', null, (r, { context }) => privatePairFields(r, { activated: r.activated === true }, context.storyTime), { kind: 'private', withCtx: true }),
        sendMessage: convIntent('sendManual', (i) => ({ message: asObject(i.message), ...(i.silent === true ? { silent: true } : {}) }), (r) => ({ message: cloneMessage(r.message) }), { withCtx: true }),
        sendText: (input = {}) => sendTyped(input, { type: 'text', content: asText(input.content, 12000), ...(input.quoteMessageId ? { quoteMessageId: idText(input.quoteMessageId) } : {}) }),
        sendImage: (input = {}) => sendTyped(input, { type: 'image', content: asText(input.content, 4000) || '[图片]', ...(input.assetId ? { assetId: idText(input.assetId) } : {}) }),
        sendVideo: (input = {}) => sendTyped(input, { type: 'video', content: asText(input.content, 4000) || '[视频]' }),
        sendVoice: (input = {}) => sendTyped(input, { type: 'voice', content: asText(input.content, 4000) }),
        sendSticker: (input = {}) => sendTyped(input, { type: 'sticker', stickerId: idText(input.stickerId), content: asText(input.content, 1000) || '[表情]' }),
        sendTransfer(input = {}) {
            const [amount, note] = [asText(input.amount, 64), asText(input.note, 500)];
            return sendTyped(input, {
                type: 'transfer', content: note || amount,
                transfer: {
                    amount, note,
                    ...(input.currency ? { currency: asText(input.currency, 16) } : {}),
                    ...(input.recipientId ? { recipientId: idText(input.recipientId) } : {}),
                },
            });
        },
        stopGeneration: (input = {}) => intent.cancelManualRequest(input),
        synthesizeMessageVoice: (input = {}) => intent.synthesizeVoice(input),
        updateConversationWorldbookSettings: (input = {}) => intent.setConversationInjection({
            conversationId: input.conversationId, injection: asObject(input.settings || input.injection),
        }),
        runCallTurn: (input = {}) => runScoped(['runCallTurn'], async ({ context }) => {
            const r = asObject(await runtime.runCallTurn({
                scopeId: context.scopeId, conversationId: idText(input.conversationId),
                mode: input.mode === 'video' ? 'video' : 'voice', phase: input.phase === 'turn' ? 'turn' : 'ring',
                statusHint: asText(input.statusHint, 120), transcript: asArray(input.transcript),
                userLine: asText(input.userLine, 500), cameraOn: input.cameraOn !== false,
            }));
            return freeze({ ...r, ok: r.ok === true });
        }),
        syncLiveStatusWorldbook: syncWorldbookIntent('syncLiveStatusWorldbook', 'reconcileConversations'),
        syncSocialFeedWorldbook: syncWorldbookIntent('syncSocialFeedWorldbook', 'forceCleanup'),
        runSocialFeedPrompt: (input = {}) => runScoped(['runSocialFeedPrompt'], async ({ context }) => {
            const r = asObject(await runtime.runSocialFeedPrompt({
                scopeId: context.scopeId, platform: normalizeMessagingPlatform(input.platform),
                candidateConversationIds: asArray(input.candidateConversationIds).map(idText).filter(Boolean),
                userPrompt: String(input.userPrompt ?? ''), purpose: asText(input.purpose, 64) || 'social-feed',
            }));
            const text = String(r.text ?? r.content ?? '');
            return accepted({
                ok: r.ok !== false, text, content: text,
                platform: normalizeMessagingPlatform(r.platform || input.platform), storyTime: asText(r.storyTime, 128),
            });
        }),
        generateSocialPostImage: (input = {}) => runScoped(['generateSocialPostImage'], async ({ context }) => {
            const [postId, description] = [asText(input.postId, 128), asText(input.description, 1000)];
            if (!postId) return invalid('social-post-required');
            if (!description) return invalid('description-required');
            const r = asObject(await runtime.generateSocialPostImage({
                scopeId: context.scopeId, postId, authorName: asText(input.authorName, 120), isSelf: input.isSelf === true, description,
            }));
            const path = asText(r.path || r.generatedImagePath, 2048);
            return freeze({
                ok: Boolean(path), status: path ? 'accepted' : 'failed',
                postId: asText(r.postId || postId, 128), path, generatedImagePath: path,
                previousImagePath: asText(r.previousImagePath, 2048),
            });
        }),
    });

    return freeze({
        query,
        intent,
        async subscribe(listener) {
            if (typeof listener !== 'function' || !canReadContext() || typeof runtime.subscribe !== 'function') return () => {};
            const initialScopeId = cloneContext(asObject(await readContextSnapshot()).context).scopeId;
            if (!initialScopeId) return () => {};

            let active = true;
            const unsubscribeRuntime = runtime.subscribe(async (event) => {
                if (!active) return;
                const notifiedScopeId = asText(event?.scopeId, 512)
                    || cloneContext(asObject(await readContextSnapshot()).context).scopeId;
                if (!active || notifiedScopeId !== initialScopeId) return;
                try {
                    const [reason, conversationId] = [asText(event?.reason, 64), idText(event?.conversationId)];
                    listener(freeze({
                        status: 'changed', scopeId: initialScopeId,
                        ...(reason ? { reason } : {}), ...(conversationId ? { conversationId } : {}),
                    }));
                } catch {
                    // Subscriber failures must not break the runtime notification path.
                }
            });
            return () => {
                if (!active) return;
                active = false;
                if (typeof unsubscribeRuntime === 'function') unsubscribeRuntime();
            };
        },
    });
}
