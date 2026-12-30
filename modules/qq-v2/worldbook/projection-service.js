import { t } from '../../i18n/index.js';
import { asText, isRecord } from '../../utils/value-coercion.js';
import { formatQQV2MessageSemantic } from '../domain/message-semantics.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { qqV2WorldbookPlacement } from './placement.js';
import { resolveMessagingPlatformLabel } from '../platforms.js';
import { getConversationPresence, getGlobalUxSettings, summarizeCallRecordById } from '../storage/ux-state-store.js';
import { buildConversationStatusMeta, UNREAD_DIVIDER_LINE } from './live-status-worldbook.js';

const MARKER_KEY = 'yuziPhoneQQV2';
const COMMENT_PREFIX = 'YuziQQ｜';
const LIVE_STATUS_MARKER_CONVERSATION_ID = '__live_status__';
const LIVE_STATUS_COMMENT = `${COMMENT_PREFIX}手机实时状态与防全知`;
const SOCIAL_FEED_MARKER_CONVERSATION_ID = '__social_feed__';
const SOCIAL_FEED_COMMENT = `${COMMENT_PREFIX}社交动态`;
const SELF_ID = '__self__';
const DEFAULT_WORLDBOOK_INJECTION_COUNT = 30;

const clone = (value) => (typeof globalThis.structuredClone === 'function' ? globalThis.structuredClone(value) : JSON.parse(JSON.stringify(value)));
const uniqueNames = (values) => [...new Set(values.map((v) => asText(v, 256)).filter(Boolean))];
const wbError = (message, code) => { const e = new Error(message); e.code = code; return e; };
const targetError = (message) => wbError(message, 'worldbook_target_invalid');
const disabledError = () => wbError(t('请先开启 QQ 世界书总闸和当前会话注入'), 'worldbook_injection_disabled');
const duplicateProjectionError = (conversationId) => wbError(t`QQ 世界书会话 ${conversationId} 存在重复新版投影，请手工删除到只剩一条后重试`, 'worldbook_projection_conflict');
const inactiveScopeError = () => wbError(t('QQ 作用域已切换，当前世界书操作已取消'), 'worldbook_scope_inactive');
const isInactiveScopeError = (error) => error?.code === 'scope_inactive' || error?.code === 'worldbook_scope_inactive';
const pendingResult = (error) => (error?.code === 'worldbook_projection_conflict'
    ? { status: 'pending', reason: 'projection-conflict', code: error.code, message: error.message }
    : { status: 'pending' });
const markerFor = (scopeId, conversationId) => ({ version: 2, scopeId, conversationId });
const ensureEntries = (book) => { if (!isRecord(book.entries)) book.entries = {}; return book.entries; };

function parseStoryTime(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(asText(value, 128));
    if (!m) return null;
    const [year, month, day, hour, minute] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0)];
    const hasClock = m[4] !== undefined && m[5] !== undefined;
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
        || (hasClock && (date.getUTCHours() !== hour || date.getUTCMinutes() !== minute))) return null;
    return date;
}

const two = (n) => String(n).padStart(2, '0');
const dateLabel = (date) => (!date ? '未知故事时间' : `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`);
const timeLabel = (value, date) => (date && /[ T]\d{2}:\d{2}$/.test(asText(value, 128)) ? `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}` : '');

function subtractStoryWindow(now, window) {
    const date = new Date(now.getTime());
    const amount = Number(window?.value);
    if (!Number.isInteger(amount) || amount <= 0) return null;
    if (window?.unit === 'hour') { date.setUTCHours(date.getUTCHours() - amount); return date; }
    if (window?.unit === 'day') { date.setUTCDate(date.getUTCDate() - amount); return date; }
    if (window?.unit === 'month' || window?.unit === 'year') {
        const day = date.getUTCDate();
        const month = date.getUTCMonth();
        date.setUTCDate(1);
        if (window.unit === 'month') date.setUTCMonth(month - amount);
        else date.setUTCFullYear(date.getUTCFullYear() - amount, month, 1);
        const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        date.setUTCDate(Math.min(day, lastDay));
        return date;
    }
    return null;
}

function createAutomaticWindowMatcher(settings, storyTime) {
    if (settings.timeWindow?.mode === 'all') return () => true;
    const now = parseStoryTime(storyTime);
    const cutoff = now ? subtractStoryWindow(now, settings.timeWindow) : null;
    return (message) => {
        const messageTime = parseStoryTime(message.storyTime);
        return Boolean(cutoff && messageTime && messageTime >= cutoff && messageTime <= now);
    };
}

function sortProjectionMessages(messages) {
    return [...messages].sort((a, b) => (Number(a.sequence || 0) - Number(b.sequence || 0))
        || ((parseStoryTime(a.storyTime)?.getTime() || 0) - (parseStoryTime(b.storyTime)?.getTime() || 0)));
}

function isInjectableMessage(message) {
    if (!asText(message?.messageId, 256)) return false;
    if (message.isTimeSeparator === true || message.kind === 'time-separator' || message.type === 'time-separator') return false;
    if (message.senderType === 'system' || message.senderId === '__system__' || message.type === 'system') return message.deletable !== false;
    return message.senderId === SELF_ID || message.senderType === 'self' || message.senderType === 'person';
}

function selectProjectionMessages(data, storyTime) {
    const selectedIds = new Set(data.conversation.injection.selectedMessageIds || []);
    const uniqueMessages = new Map();
    for (const msg of data.messages || []) {
        if (isInjectableMessage(msg) && !uniqueMessages.has(msg.messageId)) uniqueMessages.set(msg.messageId, msg);
    }
    const manualMessages = [];
    const manualIds = new Set();
    const automaticMessages = [];
    let inWindow;
    for (const msg of uniqueMessages.values()) {
        if (msg.selectedForInjection === true || selectedIds.has(msg.messageId)) {
            manualMessages.push(msg);
            manualIds.add(msg.messageId);
            continue;
        }
        inWindow ||= createAutomaticWindowMatcher(data.settings, storyTime);
        if (inWindow(msg)) automaticMessages.push(msg);
    }
    const rawCount = Number(data.settings?.injectionCount);
    const count = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : DEFAULT_WORLDBOOK_INJECTION_COUNT;
    let selectedAutomatic = automaticMessages;
    if (count > 0) {
        const source = automaticMessages.length > 0
            ? automaticMessages
            : [...uniqueMessages.values()].filter((m) => !manualIds.has(m.messageId));
        selectedAutomatic = sortProjectionMessages(source).slice(-count);
    }
    return sortProjectionMessages([...manualMessages, ...selectedAutomatic]);
}

function dedupeKeywords(values) {
    const seen = new Set();
    return values.map((item) => asText(item, 160)).filter((item) => {
        const key = item.toLocaleLowerCase('zh-CN');
        if (!item || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function currentProjectionConversationId(entry) {
    const comment = asText(entry?.comment);
    if (!comment.startsWith(`${COMMENT_PREFIX}私聊｜`) && !comment.startsWith(`${COMMENT_PREFIX}群聊｜`)) return '';
    const sep = comment.lastIndexOf('｜');
    return sep >= 0 ? asText(comment.slice(sep + 1)) : '';
}

const isOwnedEntry = (entry, _scopeId, conversationId = '') => {
    const cid = currentProjectionConversationId(entry);
    return Boolean(cid && (!conversationId || cid === conversationId));
};

const isLiveStatusEntry = (entry) => (
    entry?.extensions?.[MARKER_KEY]?.conversationId === LIVE_STATUS_MARKER_CONVERSATION_ID || asText(entry?.comment) === LIVE_STATUS_COMMENT
);
const isSocialFeedEntry = (entry) => (
    entry?.extensions?.[MARKER_KEY]?.conversationId === SOCIAL_FEED_MARKER_CONVERSATION_ID || asText(entry?.comment) === SOCIAL_FEED_COMMENT
);
const isAuxProjectionEntryForScope = (entry, scopeId) => {
    if (!isLiveStatusEntry(entry) && !isSocialFeedEntry(entry)) return false;
    const markerScope = asText(entry?.extensions?.[MARKER_KEY]?.scopeId, 512);
    const normScope = asText(scopeId, 512);
    return !markerScope || !normScope || markerScope === normScope;
};

function nextUid(entries) {
    const ids = Object.keys(entries).map((k) => Number(entries[k]?.uid ?? k)).filter((v) => Number.isInteger(v) && v >= 0);
    return ids.length ? Math.max(...ids) + 1 : 0;
}

const filterBookEntries = (book, predicate) => Object.entries(ensureEntries(book)).filter(([, entry]) => predicate(entry));
const ownedEntries = (book, scopeId, conversationId = '') => filterBookEntries(book, (e) => isOwnedEntry(e, scopeId, conversationId));
const ownedEntriesForConversations = (book, ids) => {
    const set = ids instanceof Set ? ids : new Set(ids);
    return filterBookEntries(book, (e) => set.has(currentProjectionConversationId(e)));
};
const auxProjectionEntriesForScope = (book, scopeId) => filterBookEntries(book, (e) => isAuxProjectionEntryForScope(e, scopeId));

function removeMatchingEntries(book, predicate) {
    const entries = ensureEntries(book);
    let removed = false;
    for (const [key, entry] of Object.entries(entries)) {
        if (!predicate(entry)) continue;
        delete entries[key];
        removed = true;
    }
    return removed;
}

const removeOwnedEntries = (book, scopeId, conversationId = '') => removeMatchingEntries(book, (e) => isOwnedEntry(e, scopeId, conversationId));
const removeEntriesForConversations = (book, ids) => {
    const set = ids instanceof Set ? ids : new Set(ids);
    return removeMatchingEntries(book, (e) => set.has(currentProjectionConversationId(e)));
};
const removeAuxProjectionEntriesForScope = (book, scopeId) => removeMatchingEntries(book, (e) => isAuxProjectionEntryForScope(e, scopeId));

function assertNoDuplicateProjectionEntries(entries) {
    const seen = new Set();
    for (const [, entry] of entries) {
        const cid = currentProjectionConversationId(entry);
        if (seen.has(cid)) throw duplicateProjectionError(cid);
        seen.add(cid);
    }
}

function restoreEntries(book, snapshot, isReplaceable) {
    const entries = ensureEntries(book);
    for (const [key, entry] of snapshot) {
        if (entries[key] && !isReplaceable(entries[key])) throw new Error(t`QQ 世界书条目 ${key} 已被占用`);
        entries[key] = clone(entry);
    }
}

function trackedBookNames(data) {
    const proj = data?.conversation?.injection?.projection || {};
    return uniqueNames([data?.settings?.bookName, proj.bookName, ...(proj.pending === true && Array.isArray(proj.managedBookNames) ? proj.managedBookNames : [])]);
}

function resolveParticipantNames(data) {
    const people = new Map((data.people || []).map((p) => [p.personId, p.formalName]));
    const ids = data.conversation.kind === 'private' ? [data.conversation.personId] : (data.group?.memberIds || []);
    return ids.map((id) => asText(people.get(id))).filter(Boolean);
}

const resolveEntryName = (data) => (data.conversation.kind === 'private'
    ? resolveParticipantNames(data)[0] || '未命名人物'
    : asText(data.group?.name) || '未命名群聊');

const conversationTitle = (data) => (
    `${COMMENT_PREFIX}${data.conversation.kind === 'private' ? '私聊' : '群聊'}｜${resolveEntryName(data)}｜${data.conversation.conversationId}`
);

function senderName(message, people, userName) {
    if (message.senderType === 'system' || message.senderId === '__system__') return '系统';
    if (message.senderId === SELF_ID || message.senderType === 'self') return userName || '用户';
    return asText(message.senderName) || asText(people.get(message.senderId)) || '未知成员';
}

function buildProjectionContent(data, userName, storyTime) {
    const people = new Map((data.people || []).map((p) => [p.personId, p.formalName]));
    const participants = resolveParticipantNames(data);
    const channelName = resolveMessagingPlatformLabel(data.conversation?.platform, asText(data.settings?.channelName, 64) || 'QQ');
    const header = data.conversation.kind === 'private'
        ? [`【${channelName} 私聊：${resolveEntryName(data)}】`, `参与者：${[userName || '用户', ...participants].filter(Boolean).join('、')}`]
        : [`【${channelName}群聊：${resolveEntryName(data)}】`, `当前成员：${participants.join('、') || '无'}`];
    const messages = selectProjectionMessages(data, storyTime);
    if (!messages.length) return { content: '', hasMessages: false };
    const ux = getGlobalUxSettings();
    const sid = data.scopeId || data.conversation?.scopeId || '';
    const statusMeta = ux.liveStatusWorldbookEnabled === true
        ? buildConversationStatusMeta({
            conversation: data.conversation,
            messages,
            presence: sid && data.conversation?.conversationId && ux.pacingEnabled === true
                ? getConversationPresence(sid, data.conversation.conversationId)
                : null,
            liveStatusEnabled: true,
            pacingEnabled: ux.pacingEnabled === true,
        })
        : { statusLine: '', unreadDividerIndex: -1, unreadSliceCount: 0 };
    const quoteCount = data.conversation.kind === 'group' ? messages.reduce((c, m) => c + Boolean(m.quoteMessageId), 0) : 0;
    const existingIds = quoteCount > 1 ? new Set((data.messages || []).map((m) => m.messageId)) : null;
    let lastDate = '';
    const lines = ['<yuzi>', ...header, ...(statusMeta.statusLine ? [statusMeta.statusLine] : []), ''];
    for (let index = 0; index < messages.length; index += 1) {
        const message = messages[index];
        if (statusMeta.unreadDividerIndex === index) lines.push(UNREAD_DIVIDER_LINE);
        const parsedTime = parseStoryTime(message.storyTime);
        const date = dateLabel(parsedTime);
        if (date !== lastDate) {
            lines.push(`[${date}]`);
            lastDate = date;
        }
        const deletedQuote = data.conversation?.kind === 'group'
            && message.quoteMessageId
            && !(existingIds ? existingIds.has(message.quoteMessageId) : (data.messages || []).some((c) => c.messageId === message.quoteMessageId));
        const time = timeLabel(message.storyTime, parsedTime);
        const messageForProjection = message.type === 'voice'
            ? { ...message, content: parseQQVoiceText(message.content).displayText }
            : message;
        lines.push(`${time ? `[${time}] ` : ''}${senderName(message, people, userName)}：${formatQQV2MessageSemantic(messageForProjection, {
            selfName: userName,
            resolvePersonName: (personId) => people.get(personId),
            resolveCallSummary: sid ? (callId) => summarizeCallRecordById(sid, callId) : null,
        })}${deletedQuote ? '（引用原消息已删除）' : ''}`);
    }
    lines.push('</yuzi>');
    return { content: lines.join('\n'), hasMessages: true };
}

function effectiveInjection(data) {
    const [global, local] = [data.settings, data.conversation.injection];
    const hasExplicit = Object.hasOwn(local, 'useConversationLight') || Object.hasOwn(local, 'useConversationDepth');
    const useLight = local.useConversationLight === true || (!hasExplicit && local.followGlobal === false);
    const useDepth = local.useConversationDepth === true || (!hasExplicit && local.followGlobal === false);
    const light = useLight ? local.light : global.light;
    const depth = useDepth ? local.depth : global.depth;
    return {
        light,
        depth,
        keywords: light === 'green' ? dedupeKeywords([...resolveParticipantNames(data), ...(global.keywords || []), ...(local.keywords || [])]) : [],
    };
}

function writeEntry(book, data, content, scopeId) {
    const entries = ensureEntries(book);
    const conversationId = data.conversation.conversationId;
    const matches = filterBookEntries(book, (e) => currentProjectionConversationId(e) === conversationId);
    if (matches.length > 1) throw duplicateProjectionError(conversationId);
    const preferredUid = data.conversation.injection.projection.entryUid;
    const first = (preferredUid !== null && preferredUid !== undefined
        ? matches.find(([k, e]) => k === String(preferredUid) || e?.uid === preferredUid)
        : null) || matches[0];
    for (const [k] of matches) if (k !== first?.[0]) delete entries[k];
    const existing = first?.[1] || null;
    const uid = existing?.uid ?? (preferredUid !== null && !entries[String(preferredUid)] ? preferredUid : nextUid(entries));
    const key = String(uid);
    const injection = effectiveInjection(data);
    const entry = {
        ...(existing ? clone(existing) : {}),
        uid,
        key: injection.keywords,
        keysecondary: [],
        comment: conversationTitle(data),
        content,
        constant: injection.light === 'blue',
        selective: false,
        addMemo: true,
        disable: false,
        ...qqV2WorldbookPlacement(injection.depth),
        extensions: { ...(existing?.extensions || {}), [MARKER_KEY]: markerFor(scopeId, conversationId) },
    };
    entries[key] = entry;
    if (existing && String(existing.uid) !== key) delete entries[String(existing.uid)];
    return entry;
}

/** QQ 消息到世界书条目的唯一投影模块。只处理调用方传入的作用域和明确记录过的目标书。 */
export function createQQV2WorldbookProjectionService(options = {}) {
    const { repository, worldbookGateway } = options;
    if (!repository || typeof repository.getWorldbookProjectionData !== 'function') {
        throw new TypeError(t('QQ v2 worldbook projection service 需要 repository'));
    }
    if (typeof repository.clearAllSelectedMessagesForInjection !== 'function'
        || typeof repository.clearSelectedMessagesForInjection !== 'function'
        || typeof repository.setMessagesSelectedForInjection !== 'function') {
        throw new TypeError(t('QQ v2 worldbook projection service 需要批量手选消息仓储接口'));
    }
    if (!worldbookGateway || typeof worldbookGateway.loadBook !== 'function' || typeof worldbookGateway.saveBook !== 'function') {
        throw new TypeError(t('QQ v2 worldbook projection service 需要 worldbookGateway'));
    }

    const worldbookSettings = options.worldbookSettings || {
        get: typeof repository.getWorldbookSettings === 'function' ? (scopeId) => repository.getWorldbookSettings(scopeId) : null,
        update: typeof repository.updateWorldbookSettings === 'function'
            ? (scopeId, patch, opts) => repository.updateWorldbookSettings(scopeId, patch, opts)
            : null,
    };
    if (options.worldbookSettings && (typeof worldbookSettings.get !== 'function' || typeof worldbookSettings.update !== 'function')) {
        throw new TypeError(t('QQ v2 worldbook projection service 需要有效的 worldbookSettings'));
    }

    const assertScopeSessionCurrent = (scopeSession, allowInactiveScope = false) => {
        if (allowInactiveScope || !scopeSession) return;
        try { if (scopeSession.isCurrent?.() === true && scopeSession.signal?.aborted !== true) return; } catch { /* fall through */ }
        throw inactiveScopeError();
    };

    const runScoped = async (operation, scopeSession, allowInactiveScope = false) => {
        assertScopeSessionCurrent(scopeSession, allowInactiveScope);
        const result = await operation();
        assertScopeSessionCurrent(scopeSession, allowInactiveScope);
        return result;
    };

    const getProjectionData = async (scopeId, conversationId, scopeSession = null, allowInactiveScope = false) => {
        const data = await runScoped(() => repository.getWorldbookProjectionData(scopeId, conversationId), scopeSession, allowInactiveScope);
        if (typeof worldbookSettings.get !== 'function') return { ...data, scopeId };
        const settings = await runScoped(() => worldbookSettings.get(scopeId, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
        return { ...data, scopeId, settings: clone(settings) };
    };

    const loadOptionalBook = async (name, scopeId, allowInactiveScope = false, scopeSession = null) => {
        const bookName = asText(name, 256);
        if (!bookName) return null;
        const book = await runScoped(() => worldbookGateway.loadBook(bookName, scopeId, { allowInactiveScope, scopeSession }), scopeSession, allowInactiveScope);
        return book ? clone(book) : null;
    };

    const loadBook = async (name, scopeId, allowInactiveScope = false, scopeSession = null) => {
        const bookName = asText(name, 256);
        if (!bookName) throw targetError('请先选择 QQ 目标世界书');
        const book = await loadOptionalBook(bookName, scopeId, allowInactiveScope, scopeSession);
        if (!book) throw targetError(`QQ 世界书 ${bookName} 不存在`);
        return book;
    };

    const saveBook = (name, book, scopeId, allowInactiveScope = false, scopeSession = null) => runScoped(
        () => worldbookGateway.saveBook(name, book, scopeId, { allowInactiveScope, scopeSession }),
        scopeSession, allowInactiveScope,
    );

    const scopeConversations = async (scopeId, scopeSession = null, allowInactiveScope = false) => (
        (await runScoped(() => repository.listConversations(scopeId), scopeSession, allowInactiveScope))
            .filter((c) => !c.assistantCharacterId && (c.kind === 'private' || c.kind === 'group'))
    );

    const setPending = (scopeId, conversationId, names = [], scopeSession = null, allowInactiveScope = false) => runScoped(
        () => repository.setConversationProjection(scopeId, conversationId, { managedBookNames: uniqueNames(names), pending: true }, { scopeSession, allowInactiveScope }),
        scopeSession, allowInactiveScope,
    );

    const markPendingMany = async (scopeId, conversationIds, names, scopeSession, allowInactiveScope, { throwInactive = true } = {}) => {
        for (const cid of conversationIds) {
            try { await setPending(scopeId, cid, names, scopeSession, allowInactiveScope); }
            catch (err) {
                if (isInactiveScopeError(err)) {
                    if (throwInactive) throw err;
                    return false;
                }
            }
        }
        return true;
    };

    const restoreBook = async ({ name, entries, scopeId, conversationId = '', conversationIds = null, includeAux = false, allowInactiveScope = false, scopeSession = null }) => {
        const current = await loadBook(name, scopeId, allowInactiveScope, scopeSession);
        if (conversationIds) {
            const ids = conversationIds instanceof Set ? conversationIds : new Set(conversationIds);
            removeEntriesForConversations(current, ids);
            if (includeAux) removeAuxProjectionEntriesForScope(current, scopeId);
            restoreEntries(current, entries, (e) => ids.has(currentProjectionConversationId(e)) || (includeAux && isAuxProjectionEntryForScope(e, scopeId)));
        } else {
            removeOwnedEntries(current, scopeId, conversationId);
            restoreEntries(current, entries, (e) => isOwnedEntry(e, scopeId, conversationId));
        }
        await saveBook(name, current, scopeId, allowInactiveScope, scopeSession);
    };

    const removeProjection = async (scopeId, conversationId, data, { clearSelected = false, allowInactiveScope = false, scopeSession = null } = {}) => {
        if (clearSelected) {
            await runScoped(() => repository.clearSelectedMessagesForInjection(scopeId, conversationId, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
        }
        const names = trackedBookNames(data);
        const snapshots = [];
        try {
            const loadedBooks = [];
            for (const name of names) {
                const book = await loadOptionalBook(name, scopeId, allowInactiveScope, scopeSession);
                if (!book) continue;
                const matches = ownedEntries(book, scopeId, conversationId);
                if (matches.length > 1) throw duplicateProjectionError(conversationId);
                loadedBooks.push({ name, book, matches });
            }
            for (const { name, book, matches } of loadedBooks) {
                if (removeOwnedEntries(book, scopeId, conversationId)) {
                    snapshots.push({ name, entries: matches.map(([k, e]) => [k, clone(e)]) });
                    await saveBook(name, book, scopeId, allowInactiveScope, scopeSession);
                }
            }
            const previousProjection = clone(data.conversation.injection.projection);
            await runScoped(() => repository.setConversationProjection(scopeId, conversationId, {
                bookName: '', entryUid: null, managedBookNames: [], pending: false,
            }, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
            return {
                status: 'removed',
                rollback: async () => {
                    try {
                        for (const snapshot of snapshots) await restoreBook({ ...snapshot, scopeId, conversationId, allowInactiveScope, scopeSession });
                        await runScoped(() => repository.setConversationProjection(scopeId, conversationId, previousProjection, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
                        return { status: 'restored' };
                    } catch (error) {
                        if (isInactiveScopeError(error)) return { status: 'pending', reason: 'scope-inactive' };
                        if (!await markPendingMany(scopeId, [conversationId], names, scopeSession, allowInactiveScope, { throwInactive: false })) {
                            return { status: 'pending', reason: 'scope-inactive' };
                        }
                        return pendingResult(error);
                    }
                },
            };
        } catch (error) {
            if (isInactiveScopeError(error)) throw error;
            await markPendingMany(scopeId, [conversationId], names, scopeSession, allowInactiveScope);
            return pendingResult(error);
        }
    };

    const syncConversation = async ({ scopeId, scopeSession = null, conversationId, userName = '', storyTime = '' } = {}) => {
        const data = await getProjectionData(scopeId, conversationId, scopeSession);
        if (data.conversation.assistantCharacterId) return { status: 'empty' };
        if (!data.settings.enabled || !data.conversation.injection.enabled) return removeProjection(scopeId, conversationId, data, { scopeSession });
        const targetName = asText(data.settings.bookName, 256);
        const names = trackedBookNames(data);
        try {
            const target = await loadBook(targetName, scopeId, false, scopeSession);
            const staleBooks = [];
            for (const name of names.filter((item) => item !== targetName)) {
                const book = await loadOptionalBook(name, scopeId, false, scopeSession);
                if (book) staleBooks.push({ name, book });
            }
            assertNoDuplicateProjectionEntries(ownedEntries(target, scopeId, conversationId));
            for (const { book } of staleBooks) assertNoDuplicateProjectionEntries(ownedEntries(book, scopeId, conversationId));
            const projection = buildProjectionContent(data, asText(userName, 256), storyTime);
            let entry = null;
            if (projection.hasMessages) entry = writeEntry(target, data, projection.content, scopeId);
            else removeOwnedEntries(target, scopeId, conversationId);
            await saveBook(targetName, target, scopeId, false, scopeSession);

            for (const { name, book } of staleBooks) {
                if (removeOwnedEntries(book, scopeId, conversationId)) await saveBook(name, book, scopeId, false, scopeSession);
            }
            await runScoped(() => repository.setConversationProjection(scopeId, conversationId, {
                bookName: entry ? targetName : '', entryUid: entry?.uid ?? null, managedBookNames: entry ? [targetName] : [], pending: false,
            }, { scopeSession }), scopeSession);
            return entry ? { status: 'synced', entryUid: entry.uid } : { status: 'empty' };
        } catch (error) {
            if (error?.code === 'worldbook_target_invalid' || isInactiveScopeError(error)) throw error;
            await markPendingMany(scopeId, [conversationId], uniqueNames([...names, targetName]), scopeSession, false);
            return pendingResult(error);
        }
    };

    const reconcileScope = async ({ scopeId, scopeSession = null, userName = '', storyTime = '' } = {}) => {
        const results = [];
        for (const conv of await scopeConversations(scopeId, scopeSession)) {
            assertScopeSessionCurrent(scopeSession);
            results.push(await syncConversation({ scopeId, scopeSession, conversationId: conv.conversationId, userName, storyTime }));
        }
        return results;
    };

    const removeScopeProjections = async ({ scopeId, allowInactiveScope = true, scopeSession = null } = {}) => {
        const conversations = await scopeConversations(scopeId, scopeSession, allowInactiveScope);
        const convIdsList = conversations.map((c) => c.conversationId);
        const conversationIds = new Set(convIdsList);
        const dataList = [];
        for (const c of conversations) dataList.push(await getProjectionData(scopeId, c.conversationId, scopeSession, allowInactiveScope));
        const settings = await runScoped(() => worldbookSettings.get(scopeId, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
        const names = uniqueNames([settings.bookName, ...dataList.flatMap(trackedBookNames)]);
        const snapshots = [];
        try {
            const loadedBooks = [];
            for (const name of names) {
                const book = await loadOptionalBook(name, scopeId, allowInactiveScope, scopeSession);
                if (!book) continue;
                const convEntries = ownedEntriesForConversations(book, conversationIds).map(([k, e]) => [k, clone(e)]);
                assertNoDuplicateProjectionEntries(convEntries);
                const auxEntries = auxProjectionEntriesForScope(book, scopeId).map(([k, e]) => [k, clone(e)]);
                loadedBooks.push({ name, book, entries: [...convEntries, ...auxEntries] });
            }
            for (const { name, book, entries } of loadedBooks) {
                const removedConv = removeEntriesForConversations(book, conversationIds);
                const removedAux = removeAuxProjectionEntriesForScope(book, scopeId);
                if (removedConv || removedAux) {
                    snapshots.push({ name, entries });
                    await saveBook(name, book, scopeId, allowInactiveScope, scopeSession);
                }
            }
            const previous = new Map(dataList.map((d) => [d.conversation.conversationId, clone(d.conversation.injection.projection)]));
            for (const cid of convIdsList) {
                await runScoped(() => repository.setConversationProjection(scopeId, cid, {
                    bookName: '', entryUid: null, managedBookNames: [], pending: false,
                }, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
            }
            return {
                status: 'removed',
                rollback: async () => {
                    try {
                        for (const snapshot of snapshots) await restoreBook({ ...snapshot, scopeId, conversationIds, includeAux: true, allowInactiveScope, scopeSession });
                        for (const [cid, projection] of previous) {
                            await runScoped(() => repository.setConversationProjection(scopeId, cid, projection, { scopeSession, allowInactiveScope }), scopeSession, allowInactiveScope);
                        }
                        return { status: 'restored' };
                    } catch (error) {
                        if (isInactiveScopeError(error)) return { status: 'pending', reason: 'scope-inactive' };
                        if (!await markPendingMany(scopeId, convIdsList, names, scopeSession, allowInactiveScope, { throwInactive: false })) {
                            return { status: 'pending', reason: 'scope-inactive' };
                        }
                        return pendingResult(error);
                    }
                },
            };
        } catch (error) {
            if (isInactiveScopeError(error)) throw error;
            await markPendingMany(scopeId, convIdsList, names, scopeSession, allowInactiveScope);
            return pendingResult(error);
        }
    };

    const migrateTarget = async ({ scopeId, scopeSession = null, current, next, userName, storyTime }) => {
        const [oldName, newName] = [asText(current.bookName, 256), asText(next.bookName, 256)];
        const conversations = await scopeConversations(scopeId, scopeSession);
        const convIdsList = conversations.map((c) => c.conversationId);
        const conversationIds = new Set(convIdsList);
        const dataList = [];
        for (const c of conversations) dataList.push(await getProjectionData(scopeId, c.conversationId, scopeSession));
        const [oldBook, newBook] = [await loadBook(oldName, scopeId, false, scopeSession), await loadBook(newName, scopeId, false, scopeSession)];
        const [oldConvEntries, newConvEntries] = [ownedEntriesForConversations(oldBook, conversationIds), ownedEntriesForConversations(newBook, conversationIds)];
        const [oldAuxEntries, newAuxEntries] = [auxProjectionEntriesForScope(oldBook, scopeId), auxProjectionEntriesForScope(newBook, scopeId)];
        const [oldSnapshot, newSnapshot] = [[...oldConvEntries, ...oldAuxEntries].map(([k, e]) => [k, clone(e)]), [...newConvEntries, ...newAuxEntries].map(([k, e]) => [k, clone(e)])];
        try {
            assertNoDuplicateProjectionEntries(oldConvEntries);
            assertNoDuplicateProjectionEntries(newConvEntries);
        } catch (error) {
            for (const cid of convIdsList) await setPending(scopeId, cid, [oldName, newName], scopeSession);
            return pendingResult(error);
        }
        const previousProjections = new Map(dataList.map((d) => [d.conversation.conversationId, clone(d.conversation.injection.projection)]));
        const states = new Map();
        removeEntriesForConversations(newBook, conversationIds);
        removeAuxProjectionEntriesForScope(newBook, scopeId);
        for (const data of dataList) {
            data.settings = clone(next);
            if (!data.conversation.injection.enabled) {
                states.set(data.conversation.conversationId, { bookName: '', entryUid: null });
                continue;
            }
            const projection = buildProjectionContent(data, asText(userName, 256), storyTime);
            const entry = projection.hasMessages ? writeEntry(newBook, data, projection.content, scopeId) : null;
            states.set(data.conversation.conversationId, { bookName: entry ? newName : '', entryUid: entry?.uid ?? null });
        }
        const migratedAuxKinds = new Set();
        const migratedDepth = Number.isFinite(Number(next?.depth)) ? Math.max(0, Math.trunc(Number(next.depth))) : 4;
        for (const [, auxEntry] of oldAuxEntries) {
            const auxKind = isSocialFeedEntry(auxEntry) ? SOCIAL_FEED_MARKER_CONVERSATION_ID : (isLiveStatusEntry(auxEntry) ? LIVE_STATUS_MARKER_CONVERSATION_ID : '');
            if (!auxKind || migratedAuxKinds.has(auxKind)) continue;
            migratedAuxKinds.add(auxKind);
            const targetEntries = ensureEntries(newBook);
            const uid = nextUid(targetEntries);
            targetEntries[String(uid)] = {
                ...clone(auxEntry), uid, ...qqV2WorldbookPlacement(migratedDepth),
                extensions: { ...(auxEntry?.extensions || {}), [MARKER_KEY]: markerFor(scopeId, auxKind) },
            };
        }

        let newWriteStarted = false;
        let oldWriteStarted = false;
        let settingsWriteStarted = false;
        try {
            newWriteStarted = true;
            await saveBook(newName, newBook, scopeId, false, scopeSession);
            const removedOldConv = removeEntriesForConversations(oldBook, conversationIds);
            const removedOldAux = removeAuxProjectionEntriesForScope(oldBook, scopeId);
            if (removedOldConv || removedOldAux) {
                oldWriteStarted = true;
                await saveBook(oldName, oldBook, scopeId, false, scopeSession);
            }
            settingsWriteStarted = true;
            await runScoped(() => worldbookSettings.update(scopeId, next, { scopeSession }), scopeSession);
            for (const cid of convIdsList) {
                const st = states.get(cid) || { bookName: '', entryUid: null };
                await runScoped(() => repository.setConversationProjection(scopeId, cid, {
                    ...st, managedBookNames: st.bookName ? [newName] : [], pending: false,
                }, { scopeSession }), scopeSession);
            }
            return { status: 'migrated' };
        } catch (error) {
            if (isInactiveScopeError(error)) throw error;
            let rollbackPending = false;
            const rollbackStep = async (op) => {
                try { await op(); }
                catch (err) { if (isInactiveScopeError(err)) throw err; rollbackPending = true; }
            };
            if (oldWriteStarted) await rollbackStep(() => restoreBook({ name: oldName, entries: oldSnapshot, scopeId, conversationIds, includeAux: true, scopeSession }));
            if (newWriteStarted) await rollbackStep(() => restoreBook({ name: newName, entries: newSnapshot, scopeId, conversationIds, includeAux: true, scopeSession }));
            if (settingsWriteStarted) await rollbackStep(() => runScoped(() => worldbookSettings.update(scopeId, current, { scopeSession }), scopeSession));
            for (const [cid, projection] of previousProjections) {
                await rollbackStep(() => runScoped(() => repository.setConversationProjection(scopeId, cid, projection, { scopeSession }), scopeSession));
            }
            if (rollbackPending) await markPendingMany(scopeId, convIdsList, [oldName, newName], scopeSession, false);
            error.rollbackPending = rollbackPending;
            throw error;
        }
    };

    const syncAuxEntry = ({ matcher, markerId, comment, maxLength, order }) => async ({
        scopeId, scopeSession = null, bookName: overrideBookName = '', enabled = false, content = '',
    } = {}) => {
        const global = await runScoped(() => worldbookSettings.get(scopeId, { scopeSession }), scopeSession);
        const bookName = asText(overrideBookName, 256) || asText(global?.bookName, 256);
        if (!bookName) return { status: 'skipped' };
        const book = await loadOptionalBook(bookName, scopeId, false, scopeSession);
        if (!book) return { status: 'skipped' };
        const entries = ensureEntries(book);
        const existing = Object.entries(entries).filter(([, entry]) => matcher(entry));
        const trimmed = asText(content, maxLength);
        if (!enabled || !trimmed) {
            if (existing.length) {
                for (const [k] of existing) delete entries[k];
                await saveBook(bookName, book, scopeId, false, scopeSession);
                worldbookGateway.refreshEditors?.([bookName]);
            }
            return { status: 'removed' };
        }
        const firstEntry = existing[0]?.[1] || null;
        const parsedUid = Number(firstEntry?.uid);
        const uid = Number.isInteger(parsedUid) && parsedUid >= 0 ? parsedUid : nextUid(entries);
        const key = String(uid);
        for (const [k] of existing) if (k !== key) delete entries[k];
        const depth = Number.isFinite(Number(global?.depth)) ? Math.max(0, Math.trunc(Number(global.depth))) : 4;
        entries[key] = {
            ...(firstEntry ? clone(firstEntry) : {}),
            uid, comment, content: trimmed, key: [], keysecondary: [], constant: true, disable: false, selective: false, order,
            ...qqV2WorldbookPlacement(depth),
            extensions: { ...(firstEntry?.extensions || {}), [MARKER_KEY]: markerFor(scopeId, markerId) },
        };
        await saveBook(bookName, book, scopeId, false, scopeSession);
        worldbookGateway.refreshEditors?.([bookName]);
        return { status: 'saved', uid };
    };

    const setMessagesSelected = async ({ scopeId, scopeSession = null, conversationId, messageIds = [], selected, userName = '', storyTime = '' } = {}) => {
        const global = await runScoped(() => worldbookSettings.get(scopeId, { scopeSession }), scopeSession);
        const conv = await runScoped(() => repository.getConversation(scopeId, conversationId), scopeSession);
        if (!global.enabled || !conv?.injection?.enabled) throw disabledError();
        const ids = [...new Set(messageIds.map((id) => asText(id, 256)).filter(Boolean))];
        await runScoped(() => repository.setMessagesSelectedForInjection(scopeId, conversationId, ids, selected, { scopeSession }), scopeSession);
        return syncConversation({ scopeId, scopeSession, conversationId, userName, storyTime });
    };

    return Object.freeze({
        async setGlobalSettings({ scopeId, scopeSession = null, settings = {}, userName = '', storyTime = '' } = {}) {
            const current = await runScoped(() => worldbookSettings.get(scopeId, { scopeSession }), scopeSession);
            const next = { ...current, ...settings, ...(settings.timeWindow ? { timeWindow: settings.timeWindow } : {}) };
            if (next.enabled) await loadBook(next.bookName, scopeId, false, scopeSession);
            if (current.enabled && next.enabled && current.bookName && next.bookName && current.bookName !== next.bookName) {
                return migrateTarget({ scopeId, scopeSession, current, next, userName, storyTime });
            }
            const channelChanged = (asText(current.channelName, 64) || 'QQ') !== (asText(next.channelName, 64) || 'QQ');
            const refreshBooks = current.enabled !== next.enabled || (next.enabled && channelChanged)
                ? uniqueNames([current.bookName, next.bookName, ...(await scopeConversations(scopeId, scopeSession)).flatMap((c) => trackedBookNames({ conversation: c }))])
                : [];
            const saved = await runScoped(() => worldbookSettings.update(scopeId, settings, { scopeSession }), scopeSession);
            if (!saved.enabled) {
                if (Object.keys(settings).length === 1 && Object.hasOwn(settings, 'channelName')) return { status: 'saved' };
                await runScoped(() => repository.clearAllSelectedMessagesForInjection({ scopeSession }), scopeSession);
                const result = await removeScopeProjections({ scopeId, allowInactiveScope: false, scopeSession });
                if (result.status === 'removed' && refreshBooks.length) worldbookGateway.refreshEditors?.(refreshBooks);
                return { ...result, status: result.status === 'removed' ? 'disabled' : result.status };
            }
            const results = await reconcileScope({ scopeId, scopeSession, userName, storyTime });
            const status = results.some((r) => r.status === 'pending') ? 'pending' : 'saved';
            if (status === 'saved' && refreshBooks.length) worldbookGateway.refreshEditors?.(refreshBooks);
            return { status, results };
        },
        async setConversationInjection({ scopeId, scopeSession = null, conversationId, injection = {}, userName = '', storyTime = '' } = {}) {
            const global = await runScoped(() => worldbookSettings.get(scopeId, { scopeSession }), scopeSession);
            const current = await runScoped(() => repository.getConversation(scopeId, conversationId), scopeSession);
            const nextEnabled = Object.hasOwn(injection, 'enabled') ? injection.enabled === true : current?.injection?.enabled === true;
            if (global.enabled && nextEnabled) await loadBook(global.bookName, scopeId, false, scopeSession);
            await runScoped(() => repository.updateConversationInjection(scopeId, conversationId, injection, { scopeSession }), scopeSession);
            if (!nextEnabled) await runScoped(() => repository.clearSelectedMessagesForInjection(scopeId, conversationId, { scopeSession }), scopeSession);
            const result = await syncConversation({ scopeId, scopeSession, conversationId, userName, storyTime });
            if (result.status !== 'pending' && nextEnabled !== (current?.injection?.enabled === true)) {
                worldbookGateway.refreshEditors?.(trackedBookNames({ settings: global, conversation: current }));
            }
            return result;
        },
        setMessageSelected: ({ messageId, ...rest } = {}) => setMessagesSelected({ ...rest, messageIds: [messageId] }),
        setMessagesSelected,
        syncConversation,
        reconcileScope,
        removeScopeProjections,
        async removeConversationProjection({ scopeId, scopeSession = null, conversationId } = {}) {
            const data = await getProjectionData(scopeId, conversationId, scopeSession);
            return data.conversation.assistantCharacterId ? { status: 'removed' } : removeProjection(scopeId, conversationId, data, { scopeSession });
        },
        syncLiveStatusEntry: syncAuxEntry({
            matcher: isLiveStatusEntry, markerId: LIVE_STATUS_MARKER_CONVERSATION_ID, comment: LIVE_STATUS_COMMENT, maxLength: 12000, order: 98,
        }),
        syncSocialFeedEntry: syncAuxEntry({
            matcher: isSocialFeedEntry, markerId: SOCIAL_FEED_MARKER_CONVERSATION_ID, comment: SOCIAL_FEED_COMMENT, maxLength: 24000, order: 97,
        }),
        async retryPending({ scopeId, scopeSession = null, userName = '', storyTime = '' } = {}) {
            const results = [];
            for (const c of await scopeConversations(scopeId, scopeSession)) {
                assertScopeSessionCurrent(scopeSession);
                if (c.injection?.projection?.pending) results.push(await syncConversation({ scopeId, scopeSession, conversationId: c.conversationId, userName, storyTime }));
            }
            return results;
        },
    });
}

export const QQ_V2_WORLDBOOK_MARKER_KEY = MARKER_KEY;
