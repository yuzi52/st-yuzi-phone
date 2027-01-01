import { asArray, asNumber, asObject, asText as coerceText } from '../../utils/value-coercion.js';
import { normalizeQQV2TagName, normalizeQQV2TagNames } from '../domain/story-context-tags.js';
import { normalizeAvatarFrameTransform } from '../resources/avatar-frame-transform.js';
import { normalizeQQContactVoice } from '../voice/contact-voice.js';
import { normalizeQQVoiceVolume } from '../voice/speech-controls.js';
import { MESSAGING_PLATFORMS, normalizeMessagingPlatform, QQ_PLATFORM_ID } from '../platforms.js';
import { pickProactivePatchFields, resolveProactiveTurnsFields } from './global-runtime-settings.js';

const freeze = Object.freeze;
const asText = (value, maxLength = 1024) => coerceText(value, maxLength);
const nonNegInt = (value) => Math.max(0, Math.trunc(asNumber(value)));
const intOr = (value, fallback) => (Number.isInteger(Number(value)) ? Number(value) : fallback);
const frozenMap = (list, fn) => freeze(asArray(list).map(fn));
const frozenTexts = (value, maxLength = 256) => freeze(asArray(value).map((item) => asText(item, maxLength)).filter(Boolean));
const uniqueIds = (value) => [...new Set(asArray(value).map((item) => asText(item, 256)).filter(Boolean))];
const exactContactName = (value) => {
    const name = String(value ?? '').slice(0, 120);
    return name.trim() ? name : '';
};

const unavailable = (capability) => freeze({ ok: false, status: 'unavailable', reason: 'capability-unavailable', capability });
const disabled = (capability) => freeze({ ok: false, status: 'disabled', reason: 'private-only', capability });
const invalid = (reason) => freeze({ ok: false, status: 'invalid', reason });
const notFound = (reason) => freeze({ ok: false, status: 'not-found', reason });
const conversationNotFound = () => notFound('conversation-not-found');
const failed = (error) => (error?.code === 'private_only'
    ? disabled('group')
    : freeze({
        ok: false,
        status: 'failed',
        error: freeze({
            code: asText(error?.code, 128) || 'runtime-failed',
            message: asText(error?.message, 1000) || 'QQ runtime request failed',
        }),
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
    const now = parseStoryTime(storyTime);
    const expiry = parseStoryTime(muteUntil);
    return now === null || expiry === null || now < expiry;
}

function cloneContext(context) {
    const s = asObject(context);
    const u = asObject(s.user);
    return freeze({
        scopeId: asText(s.scopeId, 512),
        user: freeze({ name: asText(u.name, 256), avatar: asText(u.avatar, 1024) }),
        storyTime: asText(s.storyTime, 128),
    });
}

function cloneVoiceBindings(bindings) {
    return frozenMap(bindings, (binding) => {
        const s = asObject(binding);
        return freeze({
            personId: asText(s.personId, 256),
            name: asText(s.name, 120),
            voiceId: asText(s.voiceId, 256),
            effectiveVoiceId: asText(s.effectiveVoiceId, 256),
            isSelf: s.isSelf === true,
            isAssistant: s.isAssistant === true,
        });
    });
}

function cloneContactVoice(value) {
    const voice = normalizeQQContactVoice(value);
    return voice ? freeze(voice) : null;
}

function clonePlatformAssetMap(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        const id = asText(v, 256);
        if (k && id) out[normalizeMessagingPlatform(k)] = id;
    }
    return Object.keys(out).length ? freeze(out) : null;
}

function cloneWorldbookSettings(settings) {
    const s = asObject(settings);
    const tw = asObject(s.timeWindow);
    const injectionCount = Number(s.injectionCount);
    return freeze({
        enabled: s.enabled === true,
        bookName: asText(s.bookName, 256),
        channelName: asText(s.channelName, 64) || 'QQ',
        timeWindow: freeze(tw.mode === 'all'
            ? { mode: 'all' }
            : {
                mode: 'relative',
                value: Number.isInteger(Number(tw.value)) && Number(tw.value) > 0 ? Number(tw.value) : 1,
                unit: ['hour', 'day', 'month', 'year'].includes(tw.unit) ? tw.unit : 'month',
            }),
        injectionCount: Number.isInteger(injectionCount) && injectionCount >= 0 ? injectionCount : 30,
        light: s.light === 'green' ? 'green' : 'blue',
        depth: intOr(s.depth, 999),
        keywords: frozenTexts(s.keywords, 160),
    });
}

function cloneProactiveSettings(settings) {
    const s = asObject(settings);
    const privateWeight = Number(s.privateWeight);
    const explicitPlatforms = Array.isArray(s.enabledPlatforms)
        ? [...new Set(s.enabledPlatforms.map((id) => normalizeMessagingPlatform(id)))]
        : null;
    const includePlatforms = explicitPlatforms !== null
        && !(explicitPlatforms.length === 1 && explicitPlatforms[0] === QQ_PLATFORM_ID);
    return freeze({
        enabled: s.enabled === true,
        ...resolveProactiveTurnsFields(s),
        privateWeight: Number.isInteger(privateWeight) && privateWeight >= 0 && privateWeight <= 100 ? privateWeight : 50,
        ...(includePlatforms ? { enabledPlatforms: freeze(explicitPlatforms) } : {}),
    });
}

function cloneVoiceSettings(settings) {
    const s = asObject(settings);
    const timeoutMs = Number(s.timeoutMs);
    return freeze({
        baseUrl: asText(s.baseUrl, 2048),
        model: asText(s.model, 120),
        directFetch: s.directFetch === true,
        apiKeySaved: s.apiKeySaved === true,
        timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : 120000,
    });
}

function cloneGlobalSettings(settings) {
    const s = asObject(settings);
    return freeze({
        sendButtonEnabled: s.sendButtonEnabled === true,
        activeApiPresetId: asText(s.activeApiPresetId, 256),
        assistantReplyPresetId: asText(s.assistantReplyPresetId, 256),
        privateReplyPresetId: asText(s.privateReplyPresetId, 256),
        privateProactivePresetId: asText(s.privateProactivePresetId, 256),
        groupReplyPresetId: asText(s.groupReplyPresetId, 256),
        groupProactivePresetId: asText(s.groupProactivePresetId, 256),
        hostContextTurns: intOr(s.hostContextTurns, 3),
        conversationHistoryLimit: intOr(s.conversationHistoryLimit, 100),
        hostContextExtractTag: Object.hasOwn(s, 'hostContextExtractTag')
            ? (asText(s.hostContextExtractTag) ? normalizeQQV2TagName(s.hostContextExtractTag) || 'content' : '')
            : 'content',
        hostContextExcludeTags: freeze(normalizeQQV2TagNames(s.hostContextExcludeTags)),
        worldbook: cloneWorldbookSettings(s.worldbook),
        proactive: cloneProactiveSettings(s.proactive),
        voice: cloneVoiceSettings(s.voice),
    });
}

function cloneVoiceEntry(entry) {
    const s = asObject(entry);
    return freeze({
        entryId: asText(s.entryId, 256),
        name: asText(s.name, 120),
        voiceId: asText(s.voiceId, 256),
        volume: normalizeQQVoiceVolume(s.volume),
        category: asText(s.category, 8),
        note: asText(s.note, 120),
    });
}

function cloneAssistantCharacter(character) {
    const s = asObject(character);
    return freeze({
        characterId: asText(s.characterId, 256),
        formalName: asText(s.formalName, 120),
        persona: String(s.persona ?? ''),
        avatarAssetId: asText(s.avatarAssetId, 256),
        ...(s.avatarFrameAssetId ? { avatarFrameAssetId: asText(s.avatarFrameAssetId, 256) } : {}),
        ...(s.bubbleAssetId ? { bubbleAssetId: asText(s.bubbleAssetId, 256) } : {}),
        avatarUrl: asText(s.avatarUrl, 1024),
        messageTextColor: asText(s.messageTextColor, 32) || 'black',
        voiceId: asText(s.voiceId, 256),
        defaultPersona: String(s.defaultPersona ?? ''),
        isBuiltIn: s.isBuiltIn === true,
    });
}

function cloneVoiceImportResult(result) {
    const s = asObject(result);
    const [lib, roles, bindings] = [asObject(s.library), asObject(s.roles), asObject(s.bindings)];
    return freeze({
        format: asText(s.format, 64),
        libraryAdded: nonNegInt(lib.added),
        libraryUpdated: nonNegInt(lib.updated),
        rolesAdded: nonNegInt(roles.added),
        rolesUpdated: nonNegInt(roles.updated),
        settingsApplied: Boolean(s.settings),
        bindingsApplied: nonNegInt(bindings.applied),
        bindingsSkipped: frozenMap(bindings.skipped, (name) => asText(name, 120)),
        apiKeyImported: s.apiKeyImported === true,
    });
}

function cloneVoicePresetState(value) {
    const s = asObject(value);
    return {
        selectedPresetId: asText(s.selectedPresetId, 256),
        presets: frozenMap(s.presets, (preset) => freeze({
            ...cloneVoiceSettings(preset),
            presetId: asText(preset?.presetId, 256),
            name: asText(preset?.name, 120),
        })),
    };
}

function cloneMessageVoice(value) {
    const s = asObject(value);
    const assetId = asText(s.assetId, 256);
    if (!assetId) return null;
    return freeze({
        assetId,
        mimeType: asText(s.mimeType, 64),
        size: nonNegInt(s.size),
        durationMs: nonNegInt(s.durationMs),
        voiceId: asText(s.voiceId, 256),
        generatedAt: nonNegInt(s.generatedAt),
    });
}

function clonePresetName(preset) {
    return freeze({ presetId: asText(preset?.presetId || preset?.id, 256), name: asText(preset?.name, 256) });
}

function cloneApiPreset(preset) {
    const s = asObject(preset);
    return freeze({
        presetId: asText(s.presetId || s.id, 256),
        name: asText(s.name, 256),
        endpoint: asText(s.endpoint || s.baseUrl, 2048),
        model: asText(s.model, 256),
        temperature: asNumber(s.temperature, 1),
        maxOutput: asNumber(s.maxOutput ?? s.maxTokens, 4096),
        hasApiKey: s.hasApiKey === true,
        ...(s.readOnly === true ? { readOnly: true } : {}),
    });
}

function cloneModelLoadDraft(draft) {
    const s = asObject(draft);
    return freeze({
        endpoint: asText(s.endpoint, 2048),
        apiKey: asText(s.apiKey, 8192),
        model: asText(s.model, 240),
        temperature: asNumber(s.temperature, 1),
        maxOutput: asNumber(s.maxOutput, 4096),
    });
}

function clonePromptPreset(preset) {
    const s = asObject(preset);
    return freeze({
        presetId: asText(s.presetId || s.id, 256),
        name: asText(s.name, 256),
        isBuiltIn: s.isBuiltIn === true,
        messages: frozenMap(s.messages, (msg) => {
            const m = asObject(msg);
            return freeze({ id: asText(m.id, 256), name: asText(m.name, 256), role: asText(m.role, 32), content: String(m.content ?? '') });
        }),
    });
}

function normalizeImageGenEntry(entry) {
    const i = asObject(entry);
    return {
        id: asText(i.id, 256),
        name: asText(i.name, 256),
        role: asText(i.role, 32),
        content: String(i.content ?? ''),
        enabled: i.enabled !== false,
        triggerMode: asText(i.triggerMode, 128) || 'always',
        triggerWords: String(i.triggerWords ?? ''),
        andTriggerWords: String(i.andTriggerWords ?? ''),
    };
}

function cloneImageGenerationPreset(preset) {
    const s = asObject(preset);
    return freeze({
        presetId: asText(s.presetId || s.id, 256),
        name: asText(s.name, 256),
        entries: frozenMap(s.entries, (entry) => freeze(normalizeImageGenEntry(entry))),
    });
}

function cloneImageGenerationPresetExport(source) {
    return Object.fromEntries(
        Object.entries(asObject(source)).map(([name, preset]) => [
            name, { entries: asArray(asObject(preset).entries).map(normalizeImageGenEntry) },
        ]),
    );
}

function cloneSticker(sticker) {
    const s = asObject(sticker);
    return freeze({
        stickerId: asText(s.stickerId || s.id, 256),
        description: asText(s.description, 4000),
        mimeType: asText(s.mimeType, 128),
        size: asNumber(s.size),
        order: asNumber(s.order),
    });
}

function cloneInjection(injection) {
    const s = asObject(injection);
    const proj = asObject(s.projection);
    const hasExplicit = Object.hasOwn(s, 'useConversationLight') || Object.hasOwn(s, 'useConversationDepth');
    const useConversationLight = s.useConversationLight === true || (!hasExplicit && s.followGlobal === false);
    const useConversationDepth = s.useConversationDepth === true || (!hasExplicit && s.followGlobal === false);
    return freeze({
        enabled: s.enabled === true,
        followGlobal: !(useConversationLight || useConversationDepth),
        useConversationLight,
        useConversationDepth,
        light: s.light === 'green' ? 'green' : 'blue',
        depth: intOr(s.depth, 999),
        keywords: frozenTexts(s.keywords, 160),
        selectedMessageIds: frozenTexts(s.selectedMessageIds, 256),
        projection: freeze({
            bookName: asText(proj.bookName, 256),
            entryUid: proj.entryUid === undefined ? null : proj.entryUid,
            pending: proj.pending === true,
        }),
    });
}

function cloneRequestState(request) {
    const s = asObject(request);
    return freeze({ phase: asText(s.phase, 32) || 'idle', pendingUserMessageCount: nonNegInt(s.pendingUserMessageCount), error: asText(s.error, 1000) });
}

function cloneMessagePreview(message) {
    if (!message || typeof message !== 'object') return null;
    const s = asObject(message);
    return freeze({
        messageId: asText(s.messageId || s.id, 256),
        type: asText(s.type, 32),
        content: String(s.content ?? ''),
        senderId: asText(s.senderId, 256),
        senderType: asText(s.senderType, 32),
        senderName: asText(s.senderName, 256),
        storyTime: asText(s.storyTime, 128),
    });
}

function sharedProfileFields(source) {
    const voice = cloneContactVoice(source.voice);
    const platformAvatars = clonePlatformAssetMap(source.platformAvatars);
    const platformProfileBackgrounds = clonePlatformAssetMap(source.platformProfileBackgrounds);
    return {
        avatarAssetId: asText(source.avatarAssetId, 256),
        ...(platformAvatars ? { platformAvatars } : {}),
        ...(platformProfileBackgrounds ? { platformProfileBackgrounds } : {}),
        ...(source.avatarFrameAssetId ? { avatarFrameAssetId: asText(source.avatarFrameAssetId, 256) } : {}),
        ...(source.bubbleAssetId ? { bubbleAssetId: asText(source.bubbleAssetId, 256) } : {}),
        messageTextColor: asText(source.messageTextColor, 32),
        signature: asText(source.signature, 1000),
        gender: asText(source.gender, 120),
        birthday: asText(source.birthday, 120),
        profileBackgroundAssetId: asText(source.profileBackgroundAssetId, 256),
        voiceId: asText(source.voiceId, 256),
        ...(voice ? { voice } : {}),
    };
}

const clonePerson = (person) => {
    const s = asObject(person);
    return freeze({ personId: asText(s.personId || s.id, 256), formalName: asText(s.formalName || s.name, 256), ...sharedProfileFields(s) });
};
const cloneProfile = (profile) => freeze(sharedProfileFields(asObject(profile)));

function cloneGroup(group, storyTime = '') {
    if (!group || typeof group !== 'object') return null;
    const s = asObject(group);
    const mutes = Object.fromEntries(
        Object.entries(asObject(s.mutes))
            .map(([personId, until]) => [asText(personId, 256), asText(until, 128)])
            .filter(([personId, until]) => personId && isGroupMuteActive(until, storyTime)),
    );
    return freeze({
        groupId: asText(s.groupId || s.id, 256),
        name: asText(s.name, 256),
        status: asText(s.status, 32) || 'active',
        ownerId: asText(s.ownerId, 256),
        adminIds: frozenTexts(s.adminIds, 256),
        memberIds: frozenTexts(s.memberIds, 256),
        members: frozenMap(s.members, clonePerson),
        selfRole: asText(s.selfRole, 32) || 'member',
        selfExited: s.selfExited === true,
        selfMuted: s.selfMuted === true || Boolean(mutes.__self__),
        mutes: freeze(mutes),
    });
}

function cloneConversation(conversation, storyTime = '') {
    const s = asObject(conversation);
    const kind = s.kind === 'group' ? 'group' : 'private';
    const p = asObject(s.person);
    const voice = kind === 'private' ? cloneContactVoice(s.voice || p.voice) : null;
    const group = cloneGroup(s.group, storyTime);
    const status = asText(s.status, 32) || 'active';
    const muted = kind === 'group' && group?.selfMuted === true;
    const readOnly = status !== 'active' || (kind === 'group' && (group?.status !== 'active' || group?.selfExited === true));
    const platformAvatars = s.platformAvatars || p.platformAvatars;
    const platformProfileBackgrounds = s.platformProfileBackgrounds || p.platformProfileBackgrounds;
    const avatarFrameAssetId = s.avatarFrameAssetId || p.avatarFrameAssetId;
    const bubbleAssetId = s.bubbleAssetId || p.bubbleAssetId;
    const voiceId = s.voiceId || p.voiceId;
    return freeze({
        conversationId: asText(s.conversationId || s.id, 256),
        kind,
        platform: normalizeMessagingPlatform(s.platform),
        ...(s.assistantCharacterId ? { assistantCharacterId: asText(s.assistantCharacterId, 256), avatarUrl: asText(s.avatarUrl || p.avatarUrl, 2048) } : {}),
        status,
        formalName: kind === 'private' ? asText(s.formalName || p.formalName, 256) : '',
        title: asText(s.title || (kind === 'group' ? group?.name : s.remark || p.formalName), 256),
        personId: kind === 'private' ? asText(s.personId || p.personId, 256) : '',
        groupId: kind === 'group' ? asText(s.groupId || group?.groupId, 256) : '',
        avatarAssetId: asText(s.avatarAssetId || p.avatarAssetId, 256),
        ...(platformAvatars ? { platformAvatars: clonePlatformAssetMap(platformAvatars) } : {}),
        ...(platformProfileBackgrounds ? { platformProfileBackgrounds: clonePlatformAssetMap(platformProfileBackgrounds) } : {}),
        ...(avatarFrameAssetId ? { avatarFrameAssetId: asText(avatarFrameAssetId, 256) } : {}),
        ...(bubbleAssetId ? { bubbleAssetId: asText(bubbleAssetId, 256) } : {}),
        messageTextColor: asText(s.messageTextColor || p.messageTextColor, 32),
        ...(kind === 'private' && voiceId ? { voiceId: asText(voiceId, 256) } : {}),
        ...(voice ? { voice } : {}),
        backgroundAssetId: asText(s.backgroundAssetId, 256),
        remark: asText(s.remark, 120),
        profileBackgroundAssetId: asText(s.profileBackgroundAssetId || p.profileBackgroundAssetId, 256),
        signature: kind === 'private' ? asText(s.signature || p.signature, 1000) : '',
        gender: kind === 'private' ? asText(s.gender || p.gender, 120) : '',
        birthday: kind === 'private' ? asText(s.birthday || p.birthday, 120) : '',
        unreadCount: nonNegInt(s.unreadCount),
        hiddenFromMessages: s.hiddenFromMessages === true,
        canSend: !readOnly && !muted,
        readOnly,
        muted,
        lastMessage: cloneMessagePreview(s.lastMessage),
        readMessageId: asText(s.readMessageId, 256),
        injection: cloneInjection(s.injection),
        request: cloneRequestState(s.request),
        group,
    });
}

function cloneQuote(quote) {
    if (!quote || typeof quote !== 'object') return null;
    const s = asObject(quote);
    const senderName = asText(s.senderName, 256);
    const storyTime = asText(s.storyTime, 128);
    return freeze({
        status: asText(s.status, 32) || 'available',
        messageId: asText(s.messageId, 256),
        content: String(s.content ?? ''),
        ...(senderName ? { senderName } : {}),
        ...(storyTime ? { storyTime } : {}),
    });
}

function cloneTransfer(transfer) {
    if (!transfer || typeof transfer !== 'object') return null;
    const s = asObject(transfer);
    return freeze({
        amount: asText(s.amount, 64),
        currency: asText(s.currency, 32),
        note: String(s.note ?? ''),
        status: asText(s.status, 32) || 'pending',
        recipientId: asText(s.recipientId, 256),
    });
}

function cloneMessage(message) {
    const s = asObject(message);
    const senderName = asText(s.senderName, 120);
    const senderAvatarAssetId = asText(s.senderAvatarAssetId, 256);
    return freeze({
        messageId: asText(s.messageId || s.id, 256),
        conversationId: asText(s.conversationId, 256),
        sequence: nonNegInt(s.sequence),
        senderId: asText(s.senderId, 256),
        senderType: asText(s.senderType, 32),
        ...(senderName ? { senderName } : {}),
        ...(senderAvatarAssetId ? { senderAvatarAssetId } : {}),
        type: asText(s.type, 32),
        content: String(s.content ?? ''),
        storyTime: asText(s.storyTime, 128),
        quote: cloneQuote(s.quote),
        mentionIds: frozenTexts(s.mentionIds, 256),
        mentionAll: s.mentionAll === true,
        transfer: cloneTransfer(s.transfer),
        stickerId: asText(s.stickerId, 256),
        assetId: asText(s.assetId, 256),
        generatedImagePath: asText(s.generatedImagePath, 2048),
        generatedAt: nonNegInt(s.generatedAt),
        voice: cloneMessageVoice(s.voice),
        selectedForInjection: s.selectedForInjection === true,
    });
}

function normalizeMessagePage(value) {
    if (Array.isArray(value)) return freeze({ items: frozenMap(value, cloneMessage), hasMore: false, nextBeforeSequence: null });
    const s = asObject(value);
    const next = Number(s.nextBeforeSequence);
    return freeze({
        items: frozenMap(s.items || s.messages, cloneMessage),
        hasMore: s.hasMore === true,
        nextBeforeSequence: Number.isInteger(next) && next >= 0 ? next : null,
    });
}

function cloneMedia(media) {
    const s = asObject(media);
    return freeze({
        assetId: asText(s.assetId || s.id, 256),
        conversationId: asText(s.conversationId, 256),
        kind: asText(s.kind, 32),
        mimeType: asText(s.mimeType, 128),
        size: nonNegInt(s.blob?.size ?? s.size),
        library: asText(s.library, 64),
        ...(s.avatarFrameTransform ? { avatarFrameTransform: freeze(normalizeAvatarFrameTransform(s.avatarFrameTransform)) } : {}),
        ...(s.bubble ? { bubble: freeze({ ...s.bubble }) } : {}),
        createdAt: nonNegInt(s.createdAt),
    });
}

const cloneMediaRender = (render) => {
    const s = asObject(render);
    return freeze({ leaseId: asText(s.leaseId, 256), url: asText(s.url, 4096) });
};

function cloneUnreadState(counts, platforms, includePlatforms) {
    const byConversationId = Object.fromEntries(
        Object.entries(asObject(counts))
            .map(([id, count]) => [asText(id, 256), nonNegInt(count)])
            .filter(([id]) => id && Object.hasOwn(platforms, id)),
    );
    const total = Object.values(byConversationId).reduce((sum, count) => sum + count, 0);
    const unread = { total, display: total > 99 ? '99+' : String(total), byConversationId: freeze(byConversationId) };
    if (includePlatforms) {
        unread.platformById = freeze(Object.fromEntries(Object.keys(byConversationId).map(id => [id, normalizeMessagingPlatform(platforms[id])])));
    }
    return freeze(unread);
}

const cloneWorldbook = (wb) => {
    const s = asObject(wb);
    return freeze({ bookName: asText(s.bookName || s.name, 256), entryCount: nonNegInt(s.entryCount) });
};

const cloneModelState = (state) => {
    const s = asObject(state);
    return freeze({
        ok: s.ok === true,
        apiPresetId: asText(s.apiPresetId, 256),
        models: frozenTexts(s.models, 256),
        manualModel: asText(s.manualModel, 256),
        error: asText(s.error, 1000),
    });
};

/**
 * Stable application boundary for the future Figma QQ UI.
 * The runtime is intentionally injected: this module never reaches into IndexedDB,
 * SillyTavern host objects, or a previous QQ controller.
 */
export function createQQV2Facade(options = {}) {
    const runtime = asObject(options.runtime);
    const canReadContext = () => typeof runtime.getReadContext === 'function' || typeof runtime.getSnapshot === 'function';
    const readContextSnapshot = () => (typeof runtime.getReadContext === 'function'
        ? runtime.getReadContext()
        : runtime.getSnapshot());
    const ready = (data, status = 'ready') => freeze({ ok: true, status, ...data });
    const accepted = (data) => freeze({ ok: true, status: 'accepted', ...data });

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

    const runScoped = async (methods, fn, options = {}) => {
        if (!canReadContext()) return unavailable(options.unavailableName || 'getSnapshot');
        return run(methods, async () => {
            const snapshot = asObject(await readContextSnapshot());
            const context = cloneContext(snapshot.context);
            if (!context.scopeId) return unavailable('currentScope');
            return fn({
                context,
                status: asText(snapshot.phase, 32) || 'ready',
                ctx: { scopeId: context.scopeId, userName: context.user.name, storyTime: context.storyTime },
            });
        }, options);
    };

    const runConv = (methods, input, fn, { kind = 'any', catchErrors = true, unavailableName, validate } = {}) => (
        runScoped(['getConversation', ...methods], async (env) => {
            const conversationId = asText(input.conversationId, 256);
            if (validate) {
                const early = validate(env, conversationId);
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
        const messageId = asText(input.messageId, 256);
        return runConv(methods, input, (env) => fn({ ...env, messageId }), {
            ...opts,
            validate: (env, convId) => {
                if (opts.validate) {
                    const early = opts.validate(env, convId, messageId);
                    if (early) return early;
                }
                if (!convId) return invalid('conversation-required');
                return messageId ? null : invalid('message-required');
            },
        });
    };

    const byIdQuery = (method, idKey, invalidReason, notFoundReason, outKey, cloner) => (input = {}) => (
        runScoped([method], async ({ context, status }) => {
            const id = asText(input[idKey], 256);
            if (!id) return invalid(invalidReason);
            const item = await runtime[method]({ scopeId: context.scopeId, [idKey]: id });
            return item ? ready({ [outKey]: cloner(item, context.storyTime) }, status) : notFound(notFoundReason);
        }, { catchErrors: false })
    );

    const boolIdIntent = (method, idKey, invalidReason, outKey, { scoped = false, alias } = {}) => (input = {}) => {
        const exec = async (extra = {}) => {
            const id = asText(input[idKey] || (alias ? input[alias] : ''), 256);
            if (!id) return invalid(invalidReason);
            return accepted({ [outKey]: await runtime[method]({ ...extra, [idKey]: id }) === true });
        };
        return scoped ? runScoped([method], ({ context }) => exec({ scopeId: context.scopeId })) : run([method], () => exec());
    };

    const runAssistant = (fn) => runScoped([], ({ context }) => fn(context));

    const readConversations = async ({ scopeId, storyTime }, assistant, input) => {
        const request = { scopeId, assistant };
        if (input?.platform) request.platform = normalizeMessagingPlatform(input.platform);
        if (Array.isArray(input?.conversationIds)) request.conversationIds = input.conversationIds;
        if (input?.kind === 'private') {
            request.kind = 'private';
            if (input.formalName) request.formalName = asText(input.formalName, 256);
        }
        const list = await runtime.listConversations(request);
        // 旧运行时会忽略筛选条件，普通会话与陪聊仍须隔离。
        return asArray(list).filter(c => Boolean(c.assistantCharacterId) === assistant)
            .map(c => cloneConversation(c, storyTime));
    };

    const query = freeze({
        async bootstrap() {
            if (typeof runtime.getSnapshot !== 'function') return unavailable('getSnapshot');
            const s = asObject(await runtime.getSnapshot());
            return ready({ context: cloneContext(s.context), globalSettings: cloneGlobalSettings(s.globalSettings) }, asText(s.phase, 32) || 'ready');
        },
        async currentContext() {
            if (!canReadContext()) return unavailable('getSnapshot');
            const s = asObject(await readContextSnapshot());
            return ready({ context: cloneContext(s.context) }, asText(s.phase, 32) || 'ready');
        },
        chatContext: (input = {}) => runScoped(['getChatContext'], async ({ context, status }) => {
            const conversationId = asText(input.conversationId, 256);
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
        async globalSettings() {
            if (typeof runtime.getSnapshot !== 'function') return unavailable('getSnapshot');
            const s = asObject(await runtime.getSnapshot());
            return ready({ settings: cloneGlobalSettings(s.globalSettings) }, asText(s.phase, 32) || 'ready');
        },
        currentProfile: () => runScoped(['getCurrentProfile'], async ({ context, status }) => (
            ready({ profile: cloneProfile(await runtime.getCurrentProfile({ scopeId: context.scopeId })) }, status)
        ), { catchErrors: false }),
        imageLibrary: (input = {}) => runScoped(['listImageLibraryAssets'], async ({ context, status }) => {
            const library = asText(input.library, 64);
            if (!library) return invalid('image-library-required');
            return ready({ assets: frozenMap(await runtime.listImageLibraryAssets({ scopeId: context.scopeId, library }), cloneMedia) }, status);
        }, { catchErrors: false }),
        imageLibraryPack: () => run(['exportImageLibraryPack'], async () => ready({ pack: freeze(await runtime.exportImageLibraryPack()) })),
        contactPack: () => runScoped(['exportContactPack'], async ({ context, status }) => (
            ready({ pack: freeze(await runtime.exportContactPack({ scopeId: context.scopeId })) }, status)
        )),
        contactPackPreview: (input = {}) => run(['previewContactPack'], async () => {
            const source = String(input.source ?? '');
            if (!source.trim()) return invalid('contact-pack-required');
            return ready({ contacts: nonNegInt(asObject(await runtime.previewContactPack({ source })).contacts) });
        }),
        sharedResources: input => run(['listSharedResources'], async () => {
            const r = asObject(await runtime.listSharedResources(input));
            return ready({
                apiPresets: frozenMap(r.apiPresets, input?.presetNamesOnly ? clonePresetName : cloneApiPreset),
                promptPresets: frozenMap(r.promptPresets, input?.presetNamesOnly ? clonePresetName : clonePromptPreset),
                imageGenerationPresets: frozenMap(r.imageGenerationPresets, cloneImageGenerationPreset),
                stickers: frozenMap(r.stickers, cloneSticker),
            });
        }, { catchErrors: false }),
        stickers: () => run(['listStickers'], async () => ready({ stickers: frozenMap(await runtime.listStickers(), cloneSticker) }), { catchErrors: false }),
        async assistantCharacters() {
            try { return { ok: true, characters: asArray(await runtime.listAssistantCharacters()).map(cloneAssistantCharacter) }; }
            catch (error) { return failed(error); }
        },
        assistantConversations: () => runAssistant(async context => ({
            ok: true, conversations: await readConversations(context, true),
        })),
        conversations: input => runScoped(['listConversations'], async ({ context, status }) => (
            ready({ conversations: freeze(await readConversations(context, false, input)) }, status)
        ), { catchErrors: false }),
        async messages(input = {}) {
            if (Object.hasOwn(input, 'fromSequence')
                && (!Number.isSafeInteger(input.fromSequence) || input.fromSequence < 0 || Object.hasOwn(input, 'beforeSequence'))) {
                return invalid('message-window-invalid');
            }
            const canFindPage = typeof runtime.findMessagePage === 'function';
            return runScoped(canFindPage ? [] : ['getConversation', 'listMessages'], async ({ context, status }) => {
                const conversationId = asText(input.conversationId, 256);
                if (!conversationId) return invalid('conversation-required');
                const beforeSequence = Number(input.beforeSequence);
                const limit = Number(input.limit);
                const req = {
                    scopeId: context.scopeId,
                    conversationId,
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
        avatarBlob: byIdQuery('getMedia', 'assetId', 'asset-required', 'media-not-found', 'blob', asset => asset.blob),
        mediaRender: (input = {}) => runScoped(['acquireMediaRender'], async ({ context, status }) => {
            const assetId = asText(input.assetId, 256);
            if (!assetId) return invalid('asset-required');
            const r = asObject(await runtime.acquireMediaRender({ scopeId: context.scopeId, assetId }));
            const render = cloneMediaRender(r);
            return render.leaseId && render.url ? ready({ media: cloneMedia(r), render }, status) : notFound('media-not-found');
        }),
        voiceRender: (input = {}) => runScoped(['acquireVoiceRender'], async ({ context, status }) => {
            const assetId = asText(input.assetId, 256);
            if (!assetId) return invalid('asset-required');
            const r = asObject(await runtime.acquireVoiceRender({ scopeId: context.scopeId, assetId }));
            const render = cloneMediaRender(r);
            if (!render.leaseId || !render.url) return notFound('voice-not-found');
            return ready({
                voice: freeze({ assetId: asText(r.assetId, 256), mimeType: asText(r.mimeType, 64), size: nonNegInt(r.size), durationMs: nonNegInt(r.durationMs) }),
                render,
            }, status);
        }),
        stickerRender: (input = {}) => run(['acquireStickerRender'], async () => {
            const stickerId = asText(input.stickerId, 256);
            if (!stickerId) return invalid('sticker-required');
            const render = cloneMediaRender(await runtime.acquireStickerRender({ stickerId }));
            return render.leaseId && render.url ? ready({ stickerId, render }) : notFound('sticker-not-found');
        }),
        requestState: (input = {}) => runConv(['getRequestState'], input, async ({ context, conversationId, status }) => (
            ready({ request: cloneRequestState(await runtime.getRequestState({ scopeId: context.scopeId, conversationId })) }, status)
        ), { catchErrors: false }),
        unread: input => runScoped(['getUnreadState', 'listConversations'], async ({ context, status }) => {
            const { scopeId } = context;
            const counts = asObject(await runtime.getUnreadState({ scopeId, includePlatforms: true }));
            // 旧运行时没有平台映射，仍需用会话列表排除已删除的编号。
            const platforms = counts.platformById ?? Object.fromEntries(asArray(await runtime.listConversations({ scopeId }))
                .map(c => [asText(c?.conversationId, 256), c?.platform]));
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
        worldbooks: () => runScoped(['listWorldbooks'], async ({ context, status }) => (
            ready({ worldbooks: frozenMap(await runtime.listWorldbooks({ scopeId: context.scopeId }), cloneWorldbook) }, status)
        ), { catchErrors: false }),
        proactiveState: () => runScoped(['getProactiveState'], async ({ context, status }) => (
            ready({ proactive: cloneProactiveSettings(await runtime.getProactiveState({ scopeId: context.scopeId })) }, status)
        ), { catchErrors: false }),
        voiceSettings: () => run(['getVoiceSettings'], async () => ready({ settings: cloneVoiceSettings(await runtime.getVoiceSettings()) })),
        voicePresets: () => run(['getVoicePresets'], async () => ready(cloneVoicePresetState(await runtime.getVoicePresets()))),
        voiceLibrary: () => run(['listVoiceLibrary'], async () => ready({ entries: frozenMap(await runtime.listVoiceLibrary(), cloneVoiceEntry) })),
        voiceBindings: () => runScoped(['listVoiceBindings'], async ({ context }) => (
            ready({ bindings: cloneVoiceBindings(asObject(await runtime.listVoiceBindings({ scopeId: context.scopeId })).bindings) })
        )),
        fishVoicePack: () => run(['readFishVoicePack'], async () => {
            const r = asObject(await runtime.readFishVoicePack());
            const s = asObject(r.settings);
            return ready({
                available: r.available === true,
                format: asText(r.format, 64),
                libraryCount: nonNegInt(r.libraryCount),
                bindingCount: nonNegInt(r.bindingCount),
                hasApiKey: r.hasApiKey === true,
                settings: freeze({ baseUrl: asText(s.baseUrl, 2048), model: asText(s.model, 120) }),
            });
        }),
    });

    const sendTyped = (input, message) => intent.sendMessage({ conversationId: input.conversationId, silent: input.silent === true, message });

    const intent = freeze({
        deleteAssistantCharacter: (input = {}) => runAssistant(async ({ scopeId }) => ({
            ok: true, result: await runtime.deleteAssistantCharacter({ scopeId, characterId: asText(input.characterId, 256) }),
        })),
        saveAssistantCharacter: (input = {}) => runAssistant(async ({ scopeId }) => ({
            ok: true, character: await runtime.saveAssistantCharacter({ scopeId, characterId: asText(input.characterId, 256), patch: asObject(input.patch) }),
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
                    avatars: nonNegInt(imp.avatars),
                    profileBackgrounds: nonNegInt(imp.profileBackgrounds),
                    chatBackgrounds: nonNegInt(imp.chatBackgrounds),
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
        exportAllPromptPresets: () => run(['exportAllPromptPresets'], async () => (
            accepted({ promptPresets: frozenMap(await runtime.exportAllPromptPresets(), clonePromptPreset) })
        )),
        exportPromptPreset: (input = {}) => run(['exportPromptPreset'], async () => {
            const promptPresetId = asText(input.promptPresetId || input.presetId, 256);
            if (!promptPresetId) return invalid('prompt-preset-required');
            const p = await runtime.exportPromptPreset({ promptPresetId });
            return p ? accepted({ promptPreset: clonePromptPreset(p) }) : notFound('prompt-preset-not-found');
        }),
        importPromptPresets: (input = {}) => run(['importPromptPresets'], async () => (
            accepted({ promptPresets: frozenMap(await runtime.importPromptPresets({ source: input.source }), clonePromptPreset) })
        )),
        importImageGenerationPresets: (input = {}) => run(['importImageGenerationPresets'], async () => (
            accepted({ imageGenerationPresets: frozenMap(await runtime.importImageGenerationPresets({ source: input.source }), cloneImageGenerationPreset) })
        )),
        translateImagePrompt: (input = {}) => run(['translateImagePrompt'], async () => {
            const r = await runtime.translateImagePrompt({
                prompt: typeof input.prompt === 'string' ? input.prompt : '',
                apiPresetId: asText(input.apiPresetId || input.promptTranslationApiPresetId, 256),
                imageGenerationPresetId: asText(input.imageGenerationPresetId || input.promptTranslationPresetId, 256),
                timeoutMs: input.timeoutMs,
                signal: input.signal,
            });
            return freeze({
                ok: r?.ok === true,
                status: asText(r?.status, 32) || 'failed',
                ...(r?.reason ? { reason: asText(r.reason, 128) } : {}),
                ...(r?.content !== undefined ? { content: r.content } : {}),
                ...(r?.error ? { error: freeze({ code: asText(r.error.code, 128), message: asText(r.error.message, 1000) }) } : {}),
            });
        }),
        exportImageGenerationPreset: (input = {}) => run(['exportImageGenerationPreset'], async () => {
            const imageGenerationPresetId = asText(input.imageGenerationPresetId || input.presetId, 256);
            if (!imageGenerationPresetId) return invalid('image-generation-preset-required');
            const source = await runtime.exportImageGenerationPreset({ imageGenerationPresetId });
            return source ? accepted({ source: cloneImageGenerationPresetExport(source) }) : notFound('image-generation-preset-not-found');
        }),
        deleteImageGenerationPreset: (input = {}) => run(['deleteImageGenerationPreset'], async () => {
            const imageGenerationPresetId = asText(input.imageGenerationPresetId || input.presetId, 256);
            if (!imageGenerationPresetId) return invalid('image-generation-preset-required');
            const deleted = await runtime.deleteImageGenerationPreset({ imageGenerationPresetId }) === true;
            return freeze({ ok: deleted, status: deleted ? 'accepted' : 'not-found', deleted });
        }),
        restoreAllBuiltInPromptPresets: () => run(['restoreAllBuiltInPromptPresets'], async () => (
            accepted({ promptPresets: frozenMap(await runtime.restoreAllBuiltInPromptPresets(), clonePromptPreset) })
        )),
        moveSticker: (input = {}) => run(['moveSticker'], async () => {
            const stickerId = asText(input.stickerId, 256);
            const targetIndex = Number(input.targetIndex);
            if (!stickerId) return invalid('sticker-required');
            if (!Number.isInteger(targetIndex) || targetIndex < 0) return invalid('sticker-index-invalid');
            return accepted({ sticker: cloneSticker(await runtime.moveSticker({ stickerId, targetIndex })) });
        }),
        deleteSticker: boolIdIntent('deleteSticker', 'stickerId', 'sticker-required', 'deleted'),
        deleteStickers: (input = {}) => run(['deleteStickers'], async () => {
            const stickerIds = uniqueIds(input.stickerIds);
            if (stickerIds.length === 0) return invalid('stickers-required');
            return accepted({ result: freeze({ deletedStickerIds: frozenTexts(asObject(await runtime.deleteStickers({ stickerIds })).deletedStickerIds) }) });
        }),
        openConversation: (input = {}) => runConv(['openConversation'], input, async ({ context, conversationId }) => (
            accepted({ unreadCount: nonNegInt(asObject(await runtime.openConversation({
                scopeId: context.scopeId, conversationId,
                ...(typeof input.isVisible === 'function' ? { isVisible: input.isVisible } : {}),
            })).unreadCount) })
        )),
        closeConversation: (input = {}) => runScoped(['closeConversation'], async ({ context }) => {
            const conversationId = asText(input.conversationId, 256);
            const r = asObject(await runtime.closeConversation({ scopeId: context.scopeId, conversationId }));
            return accepted({ conversationId: asText(r.conversationId || conversationId, 256), closed: r.closed === true });
        }),
        updateGroupProfile: (input = {}) => runConv(['updateGroupProfile'], input, async ({ context, conversationId }) => {
            const r = asObject(await runtime.updateGroupProfile({ scopeId: context.scopeId, conversationId, profile: asObject(input.profile) }));
            return accepted({ result: freeze({ group: cloneGroup(r.group), conversation: cloneConversation({ ...asObject(r.conversation), group: r.group }) }) });
        }, { kind: 'group' }),
        updateCurrentProfile: (input = {}) => runScoped(['updateCurrentProfile'], async ({ context }) => (
            accepted({ profile: cloneProfile(await runtime.updateCurrentProfile({ scopeId: context.scopeId, profile: asObject(input.profile) })) })
        )),
        saveImageLibraryAsset: (input = {}) => {
            const library = asText(input.library, 64);
            return runScoped(['saveImageLibraryAsset'], async ({ context }) => (
                accepted({ asset: cloneMedia(await runtime.saveImageLibraryAsset({ scopeId: context.scopeId, library, blob: input.blob, mimeType: asText(input.mimeType, 128) })) })
            ), { preCheck: () => (!library ? invalid('image-library-required') : null) });
        },
        saveImageLibraryAssets: (input = {}) => {
            const assets = asArray(input.assets).map((a) => ({
                library: asText(a?.library, 64),
                blob: a?.blob,
                mimeType: asText(a?.mimeType, 128),
                ...(a?.avatarFrameTransform ? { avatarFrameTransform: normalizeAvatarFrameTransform(a.avatarFrameTransform) } : {}),
            }));
            return runScoped(['saveImageLibraryAssets'], async ({ context }) => (
                accepted({ assets: frozenMap(await runtime.saveImageLibraryAssets({ scopeId: context.scopeId, assets }), cloneMedia) })
            ), { preCheck: () => (assets.length === 0 || assets.some((a) => !a.library) ? invalid('image-assets-required') : null) });
        },
        updateAvatarFrameTransform: (input = {}) => runScoped(['updateAvatarFrameTransform'], async ({ context }) => {
            const assetId = asText(input.assetId, 256);
            if (!assetId || !input.transform) return invalid('avatar-frame-required');
            const asset = await runtime.updateAvatarFrameTransform({ scopeId: context.scopeId, assetId, transform: input.transform });
            return accepted({ asset: cloneMedia(asset) });
        }),
        deleteImageLibraryAssets: (input = {}) => {
            const assetIds = uniqueIds(input.assetIds);
            return runScoped(['deleteImageLibraryAssets'], async ({ context }) => (
                accepted({ result: freeze({ deletedAssetIds: frozenTexts(asObject(await runtime.deleteImageLibraryAssets({ scopeId: context.scopeId, assetIds })).deletedAssetIds) }) })
            ), { preCheck: () => (assetIds.length === 0 ? invalid('image-assets-required') : null) });
        },
        updatePrivateProfile: (input = {}) => runConv(['updatePrivateProfile'], input, async ({ context, conversationId }) => {
            const r = asObject(await runtime.updatePrivateProfile({ scopeId: context.scopeId, conversationId, profile: asObject(input.profile) }));
            return accepted({ result: freeze({ person: clonePerson(r.person), conversation: cloneConversation(r.conversation) }) });
        }, { kind: 'private' }),
        removePrivateFriend: (input = {}) => runConv(['removePrivateFriend'], input, async ({ conversationId, ctx }) => {
            const r = asObject(await runtime.removePrivateFriend({ ...ctx, conversationId }));
            return accepted({ result: freeze({ removed: r.removed === true, person: clonePerson(r.person), conversation: cloneConversation(r.conversation) }) });
        }, { kind: 'private' }),
        handleIncomingTransfer: (input = {}) => {
            const action = asText(input.action, 32);
            return runConvMsg(['handleIncomingTransfer'], input, async ({ context, conversationId, messageId }) => (
                accepted({
                    result: freeze({
                        message: cloneMessage(await runtime.handleIncomingTransfer({
                            scopeId: context.scopeId, conversationId, messageId, action, storyTime: context.storyTime,
                        })),
                    }),
                })
            ), {
                validate: (_, convId, msgId) => (convId && msgId && !['accept', 'return'].includes(action) ? invalid('transfer-action-invalid') : null),
            });
        },
        saveMedia: (input = {}) => runScoped(['saveMedia'], async ({ context }) => (
            accepted({ media: cloneMedia(await runtime.saveMedia({ scopeId: context.scopeId, media: asObject(input.media) })) })
        )),
        releaseMediaRender: boolIdIntent('releaseMediaRender', 'leaseId', 'media-render-required', 'released', { scoped: true }),
        releaseStickerRender: boolIdIntent('releaseStickerRender', 'leaseId', 'sticker-render-required', 'released'),
        manageGroup: (input = {}) => runScoped(['manageGroup'], async ({ ctx }) => {
            const groupId = asText(input.groupId, 256);
            const action = asText(input.action, 64);
            if (!groupId) return invalid('group-required');
            if (!action) return invalid('group-action-required');
            const [targetPersonId, duration, value] = [asText(input.targetPersonId, 256), asText(input.duration, 64), asText(input.value, 256)];
            return accepted({
                group: cloneGroup(await runtime.manageGroup({
                    ...ctx, groupId, action,
                    ...(targetPersonId ? { targetPersonId } : {}),
                    ...(duration ? { duration } : {}),
                    ...(value ? { value } : {}),
                })),
            });
        }),
        saveSticker: (input = {}) => run(['saveSticker'], async () => accepted({ sticker: cloneSticker(await runtime.saveSticker({ sticker: asObject(input.sticker) })) })),
        saveStickers: (input = {}) => run(['saveStickers'], async () => {
            const stickers = asArray(input.stickers).map(asObject);
            if (stickers.length === 0) return invalid('stickers-required');
            return accepted({ stickers: frozenMap(await runtime.saveStickers({ stickers }), cloneSticker) });
        }),
        restoreBuiltInPromptPreset: (input = {}) => run(['restoreBuiltInPromptPreset'], async () => {
            const promptPresetId = asText(input.promptPresetId || input.presetId, 256);
            if (!promptPresetId) return invalid('prompt-preset-required');
            return accepted({ promptPreset: clonePromptPreset(await runtime.restoreBuiltInPromptPreset({ promptPresetId })) });
        }),
        deletePromptPreset: boolIdIntent('deletePromptPreset', 'promptPresetId', 'prompt-preset-required', 'deleted', { alias: 'presetId' }),
        savePromptPreset: (input = {}) => run(['savePromptPreset'], async () => (
            accepted({ promptPreset: clonePromptPreset(await runtime.savePromptPreset({ preset: asObject(input.preset) })) })
        )),
        deleteApiPreset: boolIdIntent('deleteApiPreset', 'apiPresetId', 'api-preset-required', 'deleted', { alias: 'presetId' }),
        loadModels: (input = {}) => run(['loadModels'], async () => {
            const apiPresetId = asText(input.apiPresetId, 256);
            const hasDraft = input.draft !== undefined;
            if (!apiPresetId && !hasDraft) return invalid('api-preset-or-draft-required');
            return accepted({
                modelState: cloneModelState(await runtime.loadModels({
                    ...(apiPresetId ? { apiPresetId } : {}),
                    ...(hasDraft ? { draft: cloneModelLoadDraft(input.draft) } : {}),
                })),
            });
        }),
        saveApiPreset: (input = {}) => run(['saveApiPreset'], async () => (
            accepted({ apiPreset: cloneApiPreset(await runtime.saveApiPreset({ preset: asObject(input.preset) })) })
        )),
        triggerProactive: (input = {}) => {
            const conversationId = asText(input.conversationId, 256);
            return runScoped(['triggerProactive'], async ({ context }) => {
                const r = asObject(await runtime.triggerProactive({ scopeId: context.scopeId, conversationId }));
                return accepted({ result: freeze({ queued: r.queued === true, skipped: asText(r.skipped, 128) }) });
            }, { preCheck: () => (!conversationId ? invalid('conversation-required') : null) });
        },
        triggerProactiveCycle: (input = {}) => runScoped(['triggerProactiveCycle'], async ({ context }) => {
            const kind = ['private', 'group'].includes(input.kind) ? input.kind : '';
            const r = asObject(await runtime.triggerProactiveCycle({ scopeId: context.scopeId, ...(kind ? { kind } : {}) }));
            return accepted({ result: freeze({ queued: r.queued === true, skipped: asText(r.skipped, 128), cycleKind: asText(r.cycleKind, 32) }) });
        }),
        configureProactive: (input = {}) => runScoped(['configureProactive'], async ({ context }) => (
            accepted({ proactive: cloneProactiveSettings(await runtime.configureProactive({ scopeId: context.scopeId, settings: pickProactivePatchFields(input) })) })
        )),
        retryPendingWorldbook: () => runScoped(['retryPendingWorldbook'], async ({ ctx }) => {
            const r = asObject(await runtime.retryPendingWorldbook(ctx));
            return accepted({
                result: freeze({ syncedConversationIds: frozenTexts(r.syncedConversationIds), pendingConversationIds: frozenTexts(r.pendingConversationIds) }),
            });
        }),
        setMessageInjection: (input = {}) => runConvMsg(['setMessageSelectedForInjection'], input, async ({ conversationId, messageId, ctx }) => {
            const r = asObject(await runtime.setMessageSelectedForInjection({ ...ctx, conversationId, messageId, selected: input.selected === true }));
            return accepted({ result: freeze({ message: cloneMessage(r.message), injection: cloneInjection(r.injection) }) });
        }),
        setMessagesInjection: (input = {}) => {
            const messageIds = uniqueIds(input.messageIds);
            return runConv(['setMessagesSelectedForInjection'], input, async ({ conversationId, ctx }) => {
                const r = asObject(await runtime.setMessagesSelectedForInjection({ ...ctx, conversationId, messageIds, selected: input.selected === true }));
                return accepted({ result: freeze({ messages: frozenMap(r.messages, cloneMessage), injection: cloneInjection(r.injection) }) });
            }, { validate: (_, convId) => (!convId ? invalid('conversation-required') : (messageIds.length === 0 ? invalid('messages-required') : null)) });
        },
        setConversationInjection: (input = {}) => runConv(['setConversationInjection'], input, async ({ conversationId, ctx }) => (
            accepted({ injection: cloneInjection(await runtime.setConversationInjection({ ...ctx, conversationId, injection: asObject(input.injection) })) })
        )),
        updateGlobalSettings: (input = {}) => runScoped(['updateGlobalSettings'], async ({ context, ctx }) => {
            const expectedScopeId = asText(input.scopeId, 512);
            if (expectedScopeId && expectedScopeId !== context.scopeId) return freeze({ ok: false, status: 'stale', reason: 'scope-changed' });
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
            return accepted({ result: freeze({ deleted: true, mode: asText(r.mode, 64) }) });
        }),
        generateMessageImage: (input = {}) => runConvMsg(['generateMessageImage'], input, async ({ context, conversationId, messageId }) => {
            const r = asObject(await runtime.generateMessageImage({ scopeId: context.scopeId, conversationId, messageId }));
            return accepted({ result: freeze({ message: cloneMessage(r.message), previousImagePath: asText(r.previousImagePath, 2048) }) });
        }),
        synthesizeVoice: (input = {}) => runConvMsg(['synthesizeVoice'], input, async ({ context, conversationId, messageId }) => {
            const r = asObject(await runtime.synthesizeVoice({ scopeId: context.scopeId, conversationId, messageId }));
            return accepted({ result: freeze({ message: cloneMessage(r.message), durationMs: nonNegInt(r.durationMs), voiceId: asText(r.voiceId, 256) }) });
        }),
        releaseVoiceRender: boolIdIntent('releaseVoiceRender', 'leaseId', 'voice-render-required', 'released', { scoped: true }),
        previewVoice: (input = {}) => run(['previewVoice'], async () => {
            const text = typeof input.text === 'string' ? input.text : '';
            const voiceId = asText(input.voiceId, 256);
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
        updateVoiceSettings: (input = {}) => run(['updateVoiceSettings'], async () => (
            accepted({ settings: cloneVoiceSettings(await runtime.updateVoiceSettings({ settings: asObject(input.settings) })) })
        )),
        saveVoicePreset: (input = {}) => run(['saveVoicePreset'], async () => (
            accepted(cloneVoicePresetState(await runtime.saveVoicePreset({ preset: asObject(input.preset) })))
        )),
        selectVoicePreset: (input = {}) => run(['selectVoicePreset'], async () => (
            accepted(cloneVoicePresetState(await runtime.selectVoicePreset({ presetId: asText(input.presetId, 256) })))
        )),
        deleteVoicePreset: (input = {}) => run(['deleteVoicePreset'], async () => (
            accepted(cloneVoicePresetState(await runtime.deleteVoicePreset({ presetId: asText(input.presetId, 256) })))
        )),
        loadVoiceModels: (input = {}) => run(['loadVoiceModels'], async () => {
            const r = await runtime.loadVoiceModels({ draft: asObject(input.draft), signal: input.signal });
            return ready({ models: frozenMap(r.models, (m) => asText(m, 120)), source: asText(r.source, 32) });
        }),
        saveVoiceEntry: (input = {}) => run(['saveVoiceEntry'], async () => (
            accepted({ entry: cloneVoiceEntry(await runtime.saveVoiceEntry({ entry: asObject(input.entry) })) })
        )),
        deleteVoiceEntry: boolIdIntent('deleteVoiceEntry', 'entryId', 'entry-required', 'deleted'),
        importVoicePack: (input = {}) => run(['importVoicePack'], async () => (
            accepted({
                result: cloneVoiceImportResult(await runtime.importVoicePack({
                    source: input.source,
                    apiKey: typeof input.apiKey === 'string' ? input.apiKey : '',
                    applySettings: input.applySettings !== false,
                    applyLibrary: input.applyLibrary !== false,
                })),
            })
        )),
        importFishVoiceSettings: (input = {}) => run(['importFishVoiceSettings'], async () => (
            accepted({
                result: cloneVoiceImportResult(await runtime.importFishVoiceSettings({
                    includeApiKey: input.includeApiKey === true,
                    applySettings: input.applySettings !== false,
                    applyLibrary: input.applyLibrary !== false,
                })),
            })
        )),
        setVoiceApiKey: (input = {}) => run(['setVoiceApiKey'], async () => (
            accepted({ hasApiKey: asObject(await runtime.setVoiceApiKey({ apiKey: typeof input.apiKey === 'string' ? input.apiKey : '' })).hasApiKey === true })
        )),
        updatePersonVoice: (input = {}) => runScoped(['updatePersonVoice'], async ({ context }) => {
            const personId = asText(input.personId, 256);
            if (!personId) return invalid('person-required');
            const r = asObject(await runtime.updatePersonVoice({ scopeId: context.scopeId, personId, voiceId: asText(input.voiceId, 256) }));
            return accepted({ person: clonePerson(r.person) });
        }),
        editMessage: (input = {}) => runConvMsg(['editMessage'], input, async ({ conversationId, messageId, ctx }) => (
            accepted({ result: freeze({ message: cloneMessage((await runtime.editMessage({ ...ctx, conversationId, messageId, content: input.content })).message) }) })
        ), {
            unavailableName: 'editMessage',
            validate: (_, convId, msgId) => (!convId || !msgId ? invalid('message-required') : (typeof input.content !== 'string' ? invalid('content-required') : null)),
        }),
        recallMessage: (input = {}) => runConvMsg(['deleteMessages'], input, async ({ conversationId, messageId, ctx }) => {
            const r = await runtime.deleteMessages({ ...ctx, conversationId, recallMessageId: messageId, messageIds: [] });
            return accepted({ result: freeze({ recalledMessage: cloneMessage(r.recalledMessage), deletedMessageIds: frozenMap(r.deletedMessageIds, (id) => asText(id, 256)) }) });
        }, {
            unavailableName: 'recallMessage',
            validate: (_, convId, msgId) => (!convId || !msgId ? invalid('message-required') : null),
        }),
        deleteMessages: (input = {}) => {
            const messageIds = uniqueIds(input.messageIds);
            return runConv(['deleteMessages'], input, async ({ conversationId, ctx }) => (
                accepted({ result: freeze({ deletedMessageIds: frozenTexts(asObject(await runtime.deleteMessages({ ...ctx, conversationId, messageIds })).deletedMessageIds) }) })
            ), { validate: (_, convId) => (!convId ? invalid('conversation-required') : (messageIds.length === 0 ? invalid('messages-required') : null)) });
        },
        retryRequest: (input = {}) => runConv(['retryManual'], input, async ({ conversationId, ctx }) => {
            const r = asObject(await runtime.retryManual({ ...ctx, conversationId }));
            return accepted({ result: freeze({ queued: r.queued === true, pendingUserMessageCount: nonNegInt(r.pendingUserMessageCount) }) });
        }, {
            validate: ({ context }) => (input.scopeId && asText(input.scopeId, 512) !== context.scopeId ? freeze({ ok: false, status: 'stale', reason: 'scope-changed' }) : null),
        }),
        cancelManualRequest: (input = {}) => runConv(['cancelManualRequest'], input, async ({ context, conversationId }) => {
            const r = asObject(await runtime.cancelManualRequest({ scopeId: context.scopeId, conversationId }));
            return accepted({
                result: freeze({ cancelled: r.cancelled === true, phase: asText(r.phase, 32) || 'idle', pendingUserMessageCount: nonNegInt(r.pendingUserMessageCount) }),
            });
        }),
        createGroupConversation: (input = {}) => runScoped(['createGroupConversation'], async ({ context }) => {
            const name = asText(input.name, 120);
            if (!name) return invalid('name-required');
            const ownerId = asText(input.ownerId, 256);
            const r = asObject(await runtime.createGroupConversation({
                scopeId: context.scopeId,
                name,
                memberIds: uniqueIds(input.memberIds),
                ...(ownerId ? { ownerId } : {}),
                ...(input.platform ? { platform: normalizeMessagingPlatform(input.platform) } : {}),
            }));
            return accepted({ result: freeze({ group: cloneGroup(r.group), conversation: cloneConversation({ ...asObject(r.conversation), group: r.group }) }) });
        }),
        addPrivateFriends: (input = {}) => runScoped(['addPrivateFriends'], async ({ context }) => {
            if (input.scopeId !== context.scopeId) return invalid('scope-changed');
            const names = asArray(input.names).map(name => String(name ?? '').trim());
            if (!names.length || names.some(name => !name || exactContactName(name) !== name)) return invalid('invalid-name');
            const added = await runtime.addPrivateFriends({
                scopeId: context.scopeId, names, platform: normalizeMessagingPlatform(input.platform),
            });
            return accepted({ added: frozenMap(added, clonePerson) });
        }),
        createPrivateConversation: (input = {}) => runScoped(['createPrivateConversation'], async ({ ctx }) => {
            if (input.scopeId && input.scopeId !== ctx.scopeId) return invalid('scope-changed');
            const name = exactContactName(input.name);
            if (!name) return invalid('name-required');
            const r = asObject(await runtime.createPrivateConversation({
                ...ctx, name, ...(input.platform ? { platform: normalizeMessagingPlatform(input.platform) } : {}),
            }));
            return accepted({
                result: freeze({ created: r.created === true, restored: r.restored === true, person: clonePerson(r.person), conversation: cloneConversation(r.conversation) }),
            });
        }),
        updateConversationPlatform: (input = {}) => runScoped(['updateConversationPlatform'], async ({ context }) => {
            if (input.scopeId && input.scopeId !== context.scopeId) return invalid('scope-changed');
            const conversationId = asText(input.conversationId, 256);
            if (!conversationId) return invalid('conversation-required');
            const r = asObject(await runtime.updateConversationPlatform({ scopeId: context.scopeId, conversationId, platform: normalizeMessagingPlatform(input.platform) }));
            return accepted({ result: freeze({ changed: r.changed === true, conversation: cloneConversation(r.conversation) }) });
        }),
        activatePrivateContact: (input = {}) => runConv(['activatePrivateContact'], input, async ({ context, conversationId, ctx }) => {
            const r = asObject(await runtime.activatePrivateContact({ ...ctx, conversationId }));
            return accepted({ result: freeze({ activated: r.activated === true, person: clonePerson(r.person), conversation: cloneConversation(r.conversation, context.storyTime) }) });
        }, { kind: 'private' }),
        sendMessage: (input = {}) => runConv(['sendManual'], input, async ({ conversationId, ctx }) => {
            const r = asObject(await runtime.sendManual({
                ...ctx, conversationId, message: asObject(input.message), ...(input.silent === true ? { silent: true } : {}),
            }));
            return accepted({ result: freeze({ message: cloneMessage(r.message) }) });
        }),
        sendText: (input = {}) => sendTyped(input, {
            type: 'text',
            content: asText(input.content, 12000),
            ...(input.quoteMessageId ? { quoteMessageId: asText(input.quoteMessageId, 256) } : {}),
        }),
        sendImage: (input = {}) => sendTyped(input, {
            type: 'image',
            content: asText(input.content, 4000) || '[图片]',
            ...(input.assetId ? { assetId: asText(input.assetId, 256) } : {}),
        }),
        sendVideo: (input = {}) => sendTyped(input, { type: 'video', content: asText(input.content, 4000) || '[视频]' }),
        sendVoice: (input = {}) => sendTyped(input, { type: 'voice', content: asText(input.content, 4000) }),
        sendSticker: (input = {}) => sendTyped(input, { type: 'sticker', stickerId: asText(input.stickerId, 256), content: asText(input.content, 1000) || '[表情]' }),
        sendTransfer(input = {}) {
            const amount = asText(input.amount, 64);
            const note = asText(input.note, 500);
            return sendTyped(input, {
                type: 'transfer',
                content: note || amount,
                transfer: {
                    amount,
                    note,
                    ...(input.currency ? { currency: asText(input.currency, 16) } : {}),
                    ...(input.recipientId ? { recipientId: asText(input.recipientId, 256) } : {}),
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
                scopeId: context.scopeId,
                conversationId: asText(input.conversationId, 256),
                mode: input.mode === 'video' ? 'video' : 'voice',
                phase: input.phase === 'turn' ? 'turn' : 'ring',
                statusHint: asText(input.statusHint, 120),
                transcript: asArray(input.transcript),
                userLine: asText(input.userLine, 500),
                cameraOn: input.cameraOn !== false,
            }));
            return freeze({ ...r, ok: r.ok === true });
        }),
        syncLiveStatusWorldbook: (input = {}) => runScoped(['syncLiveStatusWorldbook'], async ({ context }) => {
            const r = asObject(await runtime.syncLiveStatusWorldbook({ scopeId: context.scopeId, reconcileConversations: input.reconcileConversations === true }));
            return freeze({ ok: true, status: asText(r.status, 32) || 'saved' });
        }),
        syncSocialFeedWorldbook: (input = {}) => runScoped(['syncSocialFeedWorldbook'], async ({ context }) => {
            const r = asObject(await runtime.syncSocialFeedWorldbook({ scopeId: context.scopeId, forceCleanup: input.forceCleanup === true }));
            return freeze({ ok: true, status: asText(r.status, 32) || 'saved' });
        }),
        runSocialFeedPrompt: (input = {}) => runScoped(['runSocialFeedPrompt'], async ({ context }) => {
            const r = asObject(await runtime.runSocialFeedPrompt({
                scopeId: context.scopeId,
                platform: normalizeMessagingPlatform(input.platform),
                candidateConversationIds: asArray(input.candidateConversationIds).map((id) => asText(id, 256)).filter(Boolean),
                userPrompt: String(input.userPrompt ?? ''),
                purpose: asText(input.purpose, 64) || 'social-feed',
            }));
            const text = String(r.text ?? r.content ?? '');
            return accepted({
                ok: r.ok !== false,
                text,
                content: text,
                platform: normalizeMessagingPlatform(r.platform || input.platform),
                storyTime: asText(r.storyTime, 128),
            });
        }),
        generateSocialPostImage: (input = {}) => runScoped(['generateSocialPostImage'], async ({ context }) => {
            const postId = asText(input.postId, 128);
            const description = asText(input.description, 1000);
            if (!postId) return invalid('social-post-required');
            if (!description) return invalid('description-required');
            const r = asObject(await runtime.generateSocialPostImage({
                scopeId: context.scopeId, postId, authorName: asText(input.authorName, 120), isSelf: input.isSelf === true, description,
            }));
            const path = asText(r.path || r.generatedImagePath, 2048);
            return freeze({
                ok: Boolean(path),
                status: path ? 'accepted' : 'failed',
                postId: asText(r.postId || postId, 128),
                path,
                generatedImagePath: path,
                previousImagePath: asText(r.previousImagePath, 2048),
            });
        }),
    });

    return freeze({
        query,
        intent,
        async subscribe(listener) {
            if (typeof listener !== 'function') return () => {};
            if (!canReadContext() || typeof runtime.subscribe !== 'function') return () => {};
            const initialScopeId = cloneContext(asObject(await readContextSnapshot()).context).scopeId;
            if (!initialScopeId) return () => {};

            let active = true;
            const unsubscribeRuntime = runtime.subscribe(async (event) => {
                if (!active) return;
                let notifiedScopeId = asText(event?.scopeId, 512);
                if (!notifiedScopeId) notifiedScopeId = cloneContext(asObject(await readContextSnapshot()).context).scopeId;
                if (!active || notifiedScopeId !== initialScopeId) return;
                try {
                    const reason = asText(event?.reason, 64);
                    const conversationId = asText(event?.conversationId, 256);
                    listener(freeze({
                        status: 'changed',
                        scopeId: initialScopeId,
                        ...(reason ? { reason } : {}),
                        ...(conversationId ? { conversationId } : {}),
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
