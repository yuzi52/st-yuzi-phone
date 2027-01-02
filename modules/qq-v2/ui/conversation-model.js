import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { t } from '../../i18n/index.js';
import { QQ_PLATFORM_ID, normalizeMessagingPlatform } from '../platforms.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { asText } from './qq-elements.js';
import { orderByStoryTime } from './platform-shell-kit.js';

export function normalizeName(value) {
    return asText(value).normalize('NFKC').replace(/\s+/g, ' ');
}

function graphemeSegments(value) {
    const text = String(value ?? '');
    if (typeof Intl?.Segmenter === 'function') {
        return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
            .map((item) => item.segment);
    }
    return Array.from(text);
}

export function countGraphemes(value) {
    return graphemeSegments(value).length;
}

export function normalizeContactName(value) {
    const normalized = String(value ?? '')
        .normalize('NFKC')
        .replace(/\s+/gu, ' ')
        .trim();
    return graphemeSegments(normalized).slice(0, 32).join('');
}

function messagePreview(message) {
    if (!message) return '';
    const labels = {
        voice: t("[语音]"),
        image: t("[图片]"),
        video: t("[视频]"),
        transfer: t("[转账]"),
        sticker: t("[表情]"),
    };
    return labels[message.type] || parseQQVoiceText(message.content).displayText;
}

export function messageContent(message) {
    if (message.type === 'transfer') {
        const transfer = message.transfer || {};
        return `${asText(transfer.amount)} ${asText(transfer.currency)}`.trim();
    }
    return String(message.content ?? '');
}

function parseStoryTime(value) {
    const text = asText(value);
    if (!text) return null;
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
    if (!match) return null;
    const [, year, month, day, hour, minute] = match;
    const timestamp = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
    return Number.isFinite(timestamp) ? timestamp : null;
}

function storyDayStart(timestamp) {
    if (!timestamp) return null;
    const date = new Date(timestamp);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function formatListTimestamp(timestamp, currentDay) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const time = `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
    if (currentDay === null) return time;
    const dayDistance = Math.floor((currentDay
        - Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())) / (24 * 60 * 60 * 1000));
    if (dayDistance <= 0) return time;
    if (dayDistance === 1) return t("昨天");
    if (dayDistance < 7) return t`${dayDistance}天前`;
    if (dayDistance < 28) return t`${Math.floor(dayDistance / 7)}周前`;
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export function formatMessageTime(value, currentStoryTime) {
    const timestamp = parseStoryTime(value);
    const current = parseStoryTime(currentStoryTime);
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const time = `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
    if (!current) return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')} ${time}`;
    const dayDistance = Math.floor((Date.UTC(
        new Date(current).getUTCFullYear(),
        new Date(current).getUTCMonth(),
        new Date(current).getUTCDate(),
    ) - Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())) / (24 * 60 * 60 * 1000));
    if (dayDistance === 0) return t`今天 ${time}`;
    if (dayDistance === 1) return t`昨天 ${time}`;
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')} ${time}`;
}

export function needsTimeDivider(previous, message) {
    if (!previous) return Boolean(asText(message?.storyTime));
    const previousTime = parseStoryTime(previous.storyTime);
    const currentTime = parseStoryTime(message.storyTime);
    if (!previousTime || !currentTime) return false;
    return storyDayStart(previousTime) !== storyDayStart(currentTime)
        || currentTime - previousTime >= 30 * 60 * 1000;
}

export function chatTitle(conversation) {
    return asText(conversation?.remark)
        || asText(conversation?.title)
        || asText(conversation?.person?.formalName)
        || '?';
}

export function groupRoleLabel(group, personId) {
    const id = asText(personId);
    if (!id) return '';
    if (asText(group?.ownerId) === id) return t("群主");
    return asArray(group?.adminIds).includes(id) ? t("管理员") : '';
}

export function chatStatusText(conversation) {
    if (conversation?.kind !== 'group') return t("在线");
    const group = asObject(conversation.group);
    const memberCount = asArray(group.memberIds).length + (group.selfExited === true ? 0 : 1);
    return t`${group.selfExited === true ? t("已退出 · ") : ''}${memberCount}名成员`;
}

export function groupTransferRecipients(conversation) {
    if (conversation?.kind !== 'group') return [];
    return asArray(conversation?.group?.members).filter((member) => (
        asText(member?.personId) && member.personId !== '__self__'
    ));
}

export function transferRecipientName(conversation, message) {
    const recipientId = asText(message?.transfer?.recipientId);
    if (!recipientId) return '';
    if (recipientId === '__self__') return t("你");
    const person = groupTransferRecipients(conversation)
        .find((member) => member.personId === recipientId);
    return asText(person?.formalName) || recipientId;
}

export function canCurrentUserHandleTransfer(conversation, message) {
    if (message?.senderType === 'self' || message?.transfer?.status !== 'pending') return false;
    if (conversation?.kind !== 'group') return true;
    return asText(message?.transfer?.recipientId) === '__self__';
}

export function groupMemberManagementActions(group, personId) {
    const source = asObject(group);
    const targetId = asText(personId);
    if (!targetId || source.status !== 'active' || source.selfExited === true) return [];
    const targetRole = asText(source.ownerId) === targetId ? 'owner'
        : asArray(source.adminIds).includes(targetId) ? 'admin' : 'member';
    if (targetRole === 'owner') return [];
    const muted = Boolean(asObject(source.mutes)[targetId]);
    if (source.selfRole === 'owner') {
        return [
            targetRole === 'admin' ? 'revoke-admin' : 'appoint-admin',
            muted ? 'unmute' : 'mute',
            'kick',
            'transfer-owner',
        ];
    }
    if (source.selfRole === 'admin' && targetRole === 'member') {
        return [muted ? 'unmute' : 'mute', 'kick'];
    }
    return [];
}

export function groupLifecycleAction(group) {
    const source = asObject(group);
    if (source.status !== 'active' || source.selfExited === true) return '';
    if (source.selfRole === 'owner') return 'dissolve';
    return source.selfRole === 'admin' || source.selfRole === 'member' ? 'leave' : '';
}

function isQQPlatformConversation(conversation) {
    return normalizeMessagingPlatform(conversation?.platform) === QQ_PLATFORM_ID;
}

export function groupFriendCandidates(conversations, excludedPersonIds = []) {
    const excluded = new Set(asArray(excludedPersonIds).map(asText).filter(Boolean));
    return asArray(conversations).filter((conversation) => (
        conversation?.kind === 'private'
        && ['active', 'contact'].includes(conversation.status)
        && isQQPlatformConversation(conversation)
        && asText(conversation.personId)
        && !excluded.has(conversation.personId)
    ));
}

export function canCreateUserGroup(name, memberIds) {
    return Boolean(asText(name) && new Set(asArray(memberIds).map(asText).filter(Boolean)).size >= 2);
}

export function shouldRenameGroup(group, nextName) {
    const source = asObject(group);
    const name = asText(nextName);
    return Boolean(
        name
        && source.status === 'active'
        && source.selfExited !== true
        && ['owner', 'admin'].includes(source.selfRole)
        && name !== asText(source.name),
    );
}

export function conversationDeletionCopy(conversation) {
    const activeGroup = conversation?.kind === 'group'
        && conversation.status === 'active'
        && conversation.group?.status === 'active'
        && conversation.group?.selfExited !== true;
    if (activeGroup) {
        return Object.freeze({
            title: t("清空聊天记录"),
            message: t("只会清空当前群聊历史并从消息页隐藏，群联系人仍会保留。"),
            confirmLabel: t("清空"),
        });
    }
    if (conversation?.kind === 'group') {
        return Object.freeze({
            title: t("删除群聊"),
            message: t("将永久删除该群聊及本地历史，删除后不可恢复。"),
            confirmLabel: t("删除"),
        });
    }
    return Object.freeze({
        title: t("删除会话"),
        message: t("确定删除该会话吗？删除后不可恢复"),
        confirmLabel: t("删除"),
    });
}

export function isNearMessageBottom({ scrollTop = 0, clientHeight = 0, scrollHeight = 0, threshold = 32 } = {}) {
    return Number(scrollHeight) - (Number(scrollTop) + Number(clientHeight)) <= Number(threshold);
}
function isVisibleConversation(conversation) {
    if (!isQQPlatformConversation(conversation)) return false;
    if (conversation?.kind === 'group') return conversation.hiddenFromMessages !== true;
    return conversation?.kind === 'private' && conversation.status !== 'contact';
}

export function formatUnreadBadge(count) {
    const safeCount = Number.isFinite(Number(count)) ? Math.max(0, Math.trunc(Number(count))) : 0;
    if (safeCount <= 0) return '';
    return safeCount > 99 ? '99+' : String(safeCount);
}

export function countIncomingJumpMessages(messages, knownMessageIds = new Set(), { atBottom = false } = {}) {
    if (atBottom) return 0;
    const known = knownMessageIds instanceof Set ? knownMessageIds : new Set(asArray(knownMessageIds));
    return asArray(messages).filter((message) => (
        message?.senderType === 'person' && !known.has(asText(message.messageId))
    )).length;
}

function hasRealMessage(conversation) {
    return Boolean(asText(conversation?.lastMessage?.messageId));
}

function createMessageRootRow(conversation, index, currentDay) {
    const preview = messagePreview(conversation?.lastMessage);
    const senderName = conversation?.lastMessage?.senderType === 'self'
        ? t("我")
        : asText(conversation?.lastMessage?.senderName);
    const timestamp = parseStoryTime(conversation?.lastMessage?.storyTime);
    return Object.freeze({
        conversation,
        index,
        hasMessage: hasRealMessage(conversation),
        activityTimestamp: timestamp ?? Number.NEGATIVE_INFINITY,
        preview: conversation?.kind === 'group' && senderName && preview
            ? `${senderName}：${preview}`
            : preview,
        time: formatListTimestamp(timestamp, currentDay),
        unreadLabel: formatUnreadBadge(conversation?.unreadCount),
    });
}


export async function loadMessageRootModel(facade, assistant = false) {
    const query = facade?.query || {};
    const [conversationResult, contextResult] = await Promise.all([
        assistant ? query.assistantConversations() : query.conversations?.({ platform: QQ_PLATFORM_ID }),
        typeof query.currentContext === 'function' ? query.currentContext() : undefined,
    ]);
    const currentStoryTime = contextResult?.ok ? asText(contextResult.context?.storyTime) : '';
    const currentDay = storyDayStart(parseStoryTime(currentStoryTime));
    const entries = (conversationResult?.ok ? asArray(conversationResult.conversations) : [])
        .filter(isVisibleConversation)
        .map((conversation, index) => createMessageRootRow(conversation, index, currentDay));
    const rows = orderByStoryTime(entries.filter(row => row.hasMessage)).concat(entries.filter(row => !row.hasMessage));
    return Object.freeze({
        chrome: Object.freeze({ hasSearch: true, hasPresence: true, hasAddMount: true }),
        currentStoryTime,
        rows: Object.freeze(rows),
    });
}

export function planConversationListAnchor({
    previousConversationIds = [],
    nextConversationIds = [],
    anchorConversationId = '',
    previousScrollTop = 0,
    previousAnchorOffset = 0,
    nextAnchorOffset = 0,
} = {}) {
    const conversationId = asText(anchorConversationId);
    if (!conversationId || !previousConversationIds.includes(conversationId) || !nextConversationIds.includes(conversationId)) {
        return null;
    }
    return Object.freeze({
        conversationId,
        scrollTop: Number(previousScrollTop) + Number(nextAnchorOffset) - Number(previousAnchorOffset),
    });
}

export function messageScrollKeys(root) {
    return Array.from(root.querySelectorAll('[data-qq-scroll-key]'), node => node.dataset.qqScrollKey);
}

function conversationListRows(root) {
    if (typeof root?.querySelectorAll !== 'function') return [];
    return [...root.querySelectorAll('[data-qq-conversation-id]')];
}

export function captureConversationListAnchor(root) {
    if (!root || typeof root.getBoundingClientRect !== 'function') return null;
    const rows = conversationListRows(root);
    const rootRect = root.getBoundingClientRect();
    const anchor = rows.find((row) => {
        const rect = row.getBoundingClientRect?.();
        return rect && rect.bottom > rootRect.top && rect.top < rootRect.bottom;
    });
    const anchorConversationId = asText(anchor?.dataset?.qqConversationId);
    if (!anchorConversationId) return null;
    return Object.freeze({
        previousConversationIds: Object.freeze(rows.map((row) => row.dataset?.qqConversationId).map(asText).filter(Boolean)),
        anchorConversationId,
        previousScrollTop: Number(root.scrollTop) || 0,
        previousAnchorOffset: anchor.getBoundingClientRect().top - rootRect.top,
    });
}

export function restoreConversationListAnchor(root, anchor) {
    if (!root || !anchor || typeof root.getBoundingClientRect !== 'function') return false;
    const rows = conversationListRows(root);
    const target = rows.find((row) => row.dataset?.qqConversationId === anchor.anchorConversationId);
    if (!target) return false;
    const plan = planConversationListAnchor({
        ...anchor,
        nextConversationIds: rows.map((row) => row.dataset?.qqConversationId).map(asText).filter(Boolean),
        nextAnchorOffset: target.getBoundingClientRect().top - root.getBoundingClientRect().top,
    });
    if (!plan) return false;
    root.scrollTop = plan.scrollTop;
    return true;
}

export function scheduleConversationListAnchorRestore({
    anchor,
    token,
    isActive,
    getRoot,
    enqueue = queueMicrotask,
} = {}) {
    if (!anchor || typeof isActive !== 'function' || typeof getRoot !== 'function' || typeof enqueue !== 'function') return;
    enqueue(() => {
        if (!isActive(token)) return;
        restoreConversationListAnchor(getRoot(), anchor);
    });
}

function isContact(conversation) {
    if (conversation?.kind === 'group') {
        return conversation.status !== 'dissolved' && conversation.group?.status !== 'dissolved';
    }
    return conversation?.kind === 'private' && (conversation.status === 'active' || conversation.status === 'contact');
}

export function contactFormalName(conversation) {
    return asText(conversation?.formalName)
        || asText(conversation?.person?.formalName)
        || asText(conversation?.title)
        || '?';
}

const CONTACT_SECTION_KEYS = Object.freeze([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']);
const CONTACT_PINYIN_BOUNDARIES = Object.freeze([
    ['A', '\u963f'], ['B', '\u516b'], ['C', '\u64e6'], ['D', '\u642d'], ['E', '\u86fe'], ['F', '\u53d1'],
    ['G', '\u5676'], ['H', '\u54c8'], ['J', '\u51fb'], ['K', '\u5496'], ['L', '\u62c9'], ['M', '\u5988'],
    ['N', '\u62ff'], ['O', '\u54e6'], ['P', '\u556a'], ['Q', '\u671f'], ['R', '\u7136'], ['S', '\u6492'],
    ['T', '\u584c'], ['W', '\u6316'], ['X', '\u6614'], ['Y', '\u538b'], ['Z', '\u531d'],
]);
const CONTACT_COLLATOR = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base' });

export function contactDirectoryBucket(value) {
    const first = Array.from(asText(value))[0] || '';
    const latin = first.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toUpperCase();
    if (/^[A-Z]$/.test(latin)) return latin;
    if (!/[\u3400-\u9fff]/.test(first)) return '#';
    let bucket = '#';
    for (const [letter, boundary] of CONTACT_PINYIN_BOUNDARIES) {
        if (CONTACT_COLLATOR.compare(first, boundary) < 0) break;
        bucket = letter;
    }
    return bucket;
}

const defaultContactName = (contact) => contact?.formalName;

export function groupContactsForDirectory(contacts, { getName = defaultContactName } = {}) {
    const nameOf = typeof getName === 'function' ? getName : defaultContactName;
    const grouped = new Map();
    asArray(contacts).forEach((contact) => {
        const letter = contactDirectoryBucket(nameOf(contact));
        if (!grouped.has(letter)) grouped.set(letter, []);
        grouped.get(letter).push(contact);
    });
    return Object.freeze(CONTACT_SECTION_KEYS
        .filter((letter) => grouped.has(letter))
        .map((letter) => Object.freeze({
            letter,
            contacts: Object.freeze(grouped.get(letter).sort((left, right) => CONTACT_COLLATOR.compare(nameOf(left), nameOf(right)))),
        })));
}

export function profileViewModel(conversation) {
    const status = asText(conversation?.status);
    const isFriend = status === 'active' || status === 'contact';
    const isReadonly = status === 'readonly';
    return Object.freeze({
        conversationId: asText(conversation?.conversationId),
        formalName: contactFormalName(conversation),
        status,
        isFriend,
        messageLabel: isReadonly ? t("查看消息") : t("发消息"),
        actions: Object.freeze(isFriend
            ? ['remove-friend', 'edit-profile', 'message']
            : isReadonly
                ? ['restore-friend', 'edit-profile', 'message']
                : []),
    });
}

export async function loadContactsRootModel(facade) {
    const result = await facade?.query?.conversations?.({ platform: QQ_PLATFORM_ID });
    const conversations = result?.ok ? asArray(result.conversations) : [];
    const contacts = Object.freeze(conversations
        .filter((conversation) => isQQPlatformConversation(conversation) && isContact(conversation))
        .map((conversation) => Object.freeze({
            ...profileViewModel(conversation),
            conversation,
        })));
    return Object.freeze({ contacts, sections: groupContactsForDirectory(contacts) });
}

export function shouldCloseConversationSwipe(openedConversationId, targetConversationId, actionConversationId) {
    const opened = asText(openedConversationId);
    return Boolean(opened && opened !== asText(targetConversationId) && opened !== asText(actionConversationId));
}
