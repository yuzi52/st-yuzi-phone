import { asText } from '../../utils/value-coercion.js';
import { normalizeMessagingPlatform } from '../platforms.js';
import {
    copy, uniqueIds, getConversation, groupMemberDisplayName,
    normalizeConversationForRead, normalizeMessageForRead, normalizePersonForRead,
} from './repository-normalization.js';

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

const EMPTY_MESSAGE_LIST = Object.freeze([]);

function getScopeMessageIndex(scope, cache) {
    const messagesMap = scope?.messages;
    if (!messagesMap || typeof messagesMap !== 'object') return null;
    if (cache) {
        const cached = cache.get(messagesMap);
        if (cached) return cached;
    }
    const byConversation = new Map();
    for (const msg of Object.values(messagesMap)) {
        const cid = msg?.conversationId;
        if (!cid) continue;
        let bucket = byConversation.get(cid);
        if (!bucket) {
            bucket = [];
            byConversation.set(cid, bucket);
        }
        bucket.push(msg);
    }
    const entry = { byConversation, sortedByConversation: new Map(), pageSortedByConversation: new Map() };
    if (cache) cache.set(messagesMap, entry);
    return entry;
}

function getConversationMessagesRaw(scope, conversationId, cache) {
    const index = getScopeMessageIndex(scope, cache);
    return index?.byConversation.get(conversationId) || EMPTY_MESSAGE_LIST;
}

function getConversationMessagesSorted(scope, conversationId, cache) {
    const index = getScopeMessageIndex(scope, cache);
    if (!index) return EMPTY_MESSAGE_LIST;
    const cached = index.sortedByConversation.get(conversationId);
    if (cached) return cached;
    const raw = index.byConversation.get(conversationId);
    if (!raw || raw.length === 0) return EMPTY_MESSAGE_LIST;
    const sorted = raw.length > 1 ? [...raw].sort((a, b) => a.sequence - b.sequence) : raw;
    index.sortedByConversation.set(conversationId, sorted);
    return sorted;
}

function getConversationMessagesForPage(scope, conversationId, cache) {
    const index = getScopeMessageIndex(scope, cache);
    if (!index) return EMPTY_MESSAGE_LIST;
    const cached = index.pageSortedByConversation.get(conversationId);
    if (cached) return cached;
    const raw = index.byConversation.get(conversationId);
    if (!raw || raw.length === 0) return EMPTY_MESSAGE_LIST;
    // Filter out non-numeric / Infinity sequences BEFORE sorting so NaN comparisons
    // can never disrupt TimSort ordering on legacy or corrupted archives.
    const eligible = [];
    for (let i = 0; i < raw.length; i += 1) {
        const s = Number(raw[i].sequence);
        if (s < Number.POSITIVE_INFINITY) eligible.push(raw[i]);
    }
    if (eligible.length > 1) eligible.sort((a, b) => Number(a.sequence) - Number(b.sequence));
    index.pageSortedByConversation.set(conversationId, eligible);
    return eligible;
}

function lowerBoundBySequence(list, target, hi = list.length) {
    let lo = 0;
    let high = hi;
    while (lo < high) {
        const mid = (lo + high) >>> 1;
        if (Number(list[mid].sequence) < target) lo = mid + 1;
        else high = mid;
    }
    return lo;
}

function conversationHistories(scope, conversationIds, limit, cache = null) {
    if (!conversationIds.length) return {};
    const size = Number(limit);
    const hasLimit = Number.isInteger(size) && size > 0;
    const result = {};
    for (const id of conversationIds) {
        getConversation(scope, id);
        const sorted = getConversationMessagesSorted(scope, id, cache);
        const selected = hasLimit ? sorted.slice(-size) : sorted;
        result[id] = selected.map((message) => messageWithQuoteForRead(scope, message));
    }
    return result;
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


export {
    messageQuoteView, messageWithQuote, messageWithQuoteForRead, messagesById,
    getScopeMessageIndex, getConversationMessagesRaw, getConversationMessagesSorted,
    getConversationMessagesForPage, lowerBoundBySequence, conversationHistories,
    latestConversationMessage, orderedConversations, conversationSummary,
};
