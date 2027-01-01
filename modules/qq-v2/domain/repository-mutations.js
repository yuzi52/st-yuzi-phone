import { asText, isRecord as isObj } from '../../utils/value-coercion.js';
import { assignPersonAppearance, outfitChatBackground } from './appearance.js';
import { t } from '../../i18n/index.js';
import { normalizeAvatarFrameTransform } from '../resources/avatar-frame-transform.js';
import { normalizeBubbleStyle } from '../resources/appearance-contract.js';
import { normalizeQQContactVoice } from '../voice/contact-voice.js';
import {
    normalizeMessagingPlatform, QQ_PLATFORM_ID, resolveMessagingPlatformLabel, tryParseMessagingPlatform,
} from '../platforms.js';
import {
    QQV2DomainError, SELF_ID, MESSAGE_TYPES, SHARED_IMAGE_LIBRARY_KEY, PERSON_ASSET_FIELDS,
    IMAGE_LIBRARY_KINDS, MUTE_DURATIONS, nonNegIntOr, posTrunc, uniqueIds, requireText, copy,
    createId, exactContactFormalName, collectProfileAssetIds, createDefaultInjection,
    getScope, getPerson, groupMemberDisplayName, getConversation, getConversationMessage, getGroup,
} from './repository-normalization.js';
import { latestConversationMessage } from './repository-queries.js';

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

function findOrCreatePrivatePerson(state, scope, formalName, random, byName) {
    let person = byName ? byName.get(formalName)
        : Object.values(scope.people).find(c => !c.assistantCharacterId && c.formalName === formalName);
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

function insertPrivateConversation(state, scope, person, random, platform) {
    const conversation = createPrivateConversation(state, scope, person, random, platform);
    scope.conversations[conversation.conversationId] = conversation;
    return conversation;
}

function findOrCreatePrivateConversation(state, scope, input, random) {
    const person = findOrCreatePrivatePerson(state, scope, exactContactFormalName(input.name), random);
    const existing = Object.values(scope.conversations).find((c) => c.kind === 'private' && c.personId === person.personId);
    if (existing) return { person, conversation: existing, created: false };
    const conversation = insertPrivateConversation(state, scope, person, random, input.platform);
    return { person, conversation, created: true };
}

function addPrivateFriends(state, scope, { names, platform }, random) {
    // 仅本次事务使用。复用群里已有的人物，资料包同名时沿用单人查找的先后顺序。
    const byName = new Map(), existing = new Set();
    for (const person of Object.values(scope.people)) {
        if (!person.assistantCharacterId && !byName.has(person.formalName)) byName.set(person.formalName, person);
    }
    for (const c of Object.values(scope.conversations)) {
        if (c.kind === 'private' && !c.assistantCharacterId) existing.add(scope.people[c.personId]?.formalName?.trim());
    }
    const added = [];
    for (const rawName of names) {
        const name = exactContactFormalName(rawName).trim();
        if (existing.has(name)) continue;
        const person = findOrCreatePrivatePerson(state, scope, name, random, byName);
        insertPrivateConversation(state, scope, person, random, platform);
        existing.add(name);
        added.push(copy(person));
    }
    return added;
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

export {
    findImageLibraryAsset, imageLibraryKind, imageLibraryAssets, chooseImageLibraryAssetId,
    requireProfileAsset, requireMessageTextColor, applyProfilePatch, createPrivatePerson,
    findOrCreatePrivatePerson, createPrivateConversation, findOrCreatePrivateConversation, addPrivateFriends,
    buildGroupAndConversation, normalizeImportedPrivateContact, activatePrivateContact,
    deleteUnactivatedPrivateContact, syncSenderAvatar, appendSystemMessage, appendOneMessage,
    updateConversationAfterMessageRemoval, isPrivateFriend, removeUnreferencedAssets,
    unreferencedGeneratedImagePaths, voiceAssetStillReferenced, removeVoiceAssetIfUnreferenced,
    removeVoiceAssetsIfUnreferenced, collectRemovedMessageRefs, applyGroupManagement,
    deleteConversationState, incrementUnread, updateIncomingUnread, applyActionBatch,
};
