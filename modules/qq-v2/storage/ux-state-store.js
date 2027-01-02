/**
 * Zero-overhead, per-scope UX state store backed by IndexedDB `ux_scopes[scopeId]`
 * and ultra-lightweight lazy global settings in `extensionSettings.YuziPhone.chatUx`.
 */

import { getFreshSillyTavernContext } from '../../integration/context-bridge.js';
import { flushPhoneSettingsSave, savePhoneSetting } from '../../settings.js';
import { asText, isRecord } from '../../utils/value-coercion.js';

const EXTENSION_SETTINGS_NAMESPACE = 'YuziPhone';
const CHAT_UX_KEY = 'chatUx';
const LEGACY_EXTENSION_UX_NAMESPACE = 'yuzi_phone_multi_chat_ux';
const LEGACY_GLOBAL_STORAGE_KEY = 'yuzi-phone.multi-chat-ux.global.v1';
const WRITE_DEBOUNCE_MS = 120;
const MAX_CALL_RECORDS_PER_SCOPE = 200;
const MAX_BOOKMARKS_PER_SCOPE = 300;
const MAX_SOCIAL_POSTS_PER_SCOPE = 200;
const MAX_SOCIAL_POST_LIKES = 80;
const MAX_SOCIAL_POST_COMMENTS = 80;
const DEFAULT_LINE_THEME_ID = 'sky';

const VALID_PRESENCE_STATUSES = new Set(['online', 'busy', 'away', 'offline', 'typing']);
const VALID_CALL_STATUSES = new Set(['answered', 'missed', 'rejected']);
const VALID_LINE_THEME_IDS = new Set(['sky', 'sakura', 'clean', 'night']);
const PLATFORM_IDS = new Set(['qq', 'wechat', 'line', 'whatsapp', 'kakaotalk']);

export const DEFAULT_GLOBAL_UX_SETTINGS = Object.freeze({
    pacingEnabled: false,
    liveChatWindowMinutes: 10,
    dndMuted: false,
    notificationSoundEnabled: false,
    liveStatusWorldbookEnabled: false,
    liveStatusQuietTurns: 3,
    liveStatusUserChatEnabled: false,
    commGuideDismissed: false,
    socialFeedEnabled: false,
    socialFeedSyncWorldbook: false,
    socialFeedMaxCount: 30,
});

const DEFAULT_CONV_PREFS = Object.freeze({
    pinned: false, muted: false, favorite: false, waWallpaperId: '', ktBgId: '', customPhone: '', unreadOverride: null,
});
const DEFAULT_ACTIVITY = Object.freeze({
    arrivedFloor: null, arrivedStoryTime: '', readUnrepliedFloor: null, readUnrepliedMentionedSelf: false,
    deferredFloor: null, lastOnlineReplyAt: 0, lastOnlineReplyFloor: null,
    userChatFloor: null, userChatSentCount: 0, userChatReplyCount: 0, userChatUsedVoice: false,
});
const DEFAULT_PRESENCE = Object.freeze({
    status: 'online', statusText: '', lastSeenTime: '', readUpToSeq: 0, deliveredUpToSeq: 0, deferred: null, updatedAt: 0,
});

const GLOBAL_SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_GLOBAL_UX_SETTINGS));
const CONV_PREFS_KEYS = Object.freeze(Object.keys(DEFAULT_CONV_PREFS));
const ACTIVITY_KEYS = Object.freeze(Object.keys(DEFAULT_ACTIVITY));
const PRESENCE_SCALAR_KEYS = Object.freeze(['status', 'statusText', 'lastSeenTime', 'readUpToSeq', 'deliveredUpToSeq']);
const DEFERRED_KEYS = Object.freeze(['statusText', 'reason', 'createdAtFloor', 'unlockAtFloor']);

let attachedStore = null;
let fallbackGlobalSettings = null;
let legacyGlobalMemoRaw = null;
let legacyGlobalMemoParsed = null;

const cachedScopes = new Map();
const hydratedScopes = new Set();
const persistedScopes = new Set();
const dirtyScopes = new Set();
const debounceTimers = new Map();
const inFlightFlushes = new Map();
const scopeVersions = new Map();
const globalListeners = new Set();
const scopeListeners = new Map();

function clone(value) {
    if (typeof globalThis.structuredClone === 'function') return globalThis.structuredClone(value);
    if (Array.isArray(value)) return value.map(clone);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
}

const normalizeScopeId = (scopeId) => asText(scopeId, 512) || '__default_scope__';
const createId = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const clampInt = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : fallback;
};
const nonNegInt = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
};
const nullableNonNegInt = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
};
const shallowEqual = (a, b, keys) => keys.every((key) => a[key] === b[key]);
const utf8ByteLength = (text) => (!text ? 0 : (typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length));

function getHostExtensionContext() {
    try {
        const ctx = getFreshSillyTavernContext();
        if (ctx && ctx.extensionSettings && typeof ctx.extensionSettings === 'object') return ctx;
    } catch { /* ignore */ }
    return null;
}

// ---------- Global UX Settings (Lazy, Minimal, Never Auto-Writes) ----------

function normalizeGlobalSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
        pacingEnabled: s.pacingEnabled === true,
        liveChatWindowMinutes: clampInt(s.liveChatWindowMinutes, DEFAULT_GLOBAL_UX_SETTINGS.liveChatWindowMinutes, 0, 60),
        dndMuted: s.dndMuted === true,
        notificationSoundEnabled: s.notificationSoundEnabled === true,
        liveStatusWorldbookEnabled: s.liveStatusWorldbookEnabled === true,
        liveStatusQuietTurns: clampInt(s.liveStatusQuietTurns, DEFAULT_GLOBAL_UX_SETTINGS.liveStatusQuietTurns, 1, 20),
        liveStatusUserChatEnabled: s.liveStatusUserChatEnabled === true,
        commGuideDismissed: s.commGuideDismissed === true,
        socialFeedEnabled: s.socialFeedEnabled === true,
        socialFeedSyncWorldbook: s.socialFeedSyncWorldbook === true,
        socialFeedMaxCount: clampInt(s.socialFeedMaxCount, DEFAULT_GLOBAL_UX_SETTINGS.socialFeedMaxCount, 1, 200),
    };
}

function readLegacyGlobalSettingsReadOnly(ctx) {
    const entries = ctx?.extensionSettings?.[LEGACY_EXTENSION_UX_NAMESPACE]?.entries;
    const raw = entries && typeof entries === 'object' ? entries[LEGACY_GLOBAL_STORAGE_KEY] : null;
    if (typeof raw !== 'string' || !raw) return null;
    if (raw === legacyGlobalMemoRaw) return legacyGlobalMemoParsed;
    legacyGlobalMemoRaw = raw;
    try {
        const parsed = JSON.parse(raw);
        legacyGlobalMemoParsed = parsed && typeof parsed === 'object' ? normalizeGlobalSettings(parsed) : null;
    } catch {
        legacyGlobalMemoParsed = null;
    }
    return legacyGlobalMemoParsed;
}

export function getGlobalUxSettings() {
    const ctx = getHostExtensionContext();
    if (ctx) {
        const yuziBucket = ctx.extensionSettings[EXTENSION_SETTINGS_NAMESPACE];
        const rawChatUx = yuziBucket && typeof yuziBucket === 'object' ? yuziBucket[CHAT_UX_KEY] : null;
        if (isRecord(rawChatUx)) return normalizeGlobalSettings(rawChatUx);
        const legacy = readLegacyGlobalSettingsReadOnly(ctx);
        return legacy ? { ...legacy } : { ...DEFAULT_GLOBAL_UX_SETTINGS };
    }
    return fallbackGlobalSettings ? { ...fallbackGlobalSettings } : { ...DEFAULT_GLOBAL_UX_SETTINGS };
}

export function updateGlobalUxSettings(patch = {}) {
    const prev = getGlobalUxSettings();
    const next = normalizeGlobalSettings({ ...prev, ...(patch && typeof patch === 'object' ? patch : {}) });
    if (shallowEqual(prev, next, GLOBAL_SETTING_KEYS)) return { ...prev };

    const ctx = getHostExtensionContext();
    if (ctx) {
        if (!isRecord(ctx.extensionSettings[EXTENSION_SETTINGS_NAMESPACE])) {
            ctx.extensionSettings[EXTENSION_SETTINGS_NAMESPACE] = {};
        }
        ctx.extensionSettings[EXTENSION_SETTINGS_NAMESPACE][CHAT_UX_KEY] = { ...next };
        let persistedViaMainline = false;
        try {
            if (typeof savePhoneSetting === 'function' && savePhoneSetting(CHAT_UX_KEY, { ...next })) {
                flushPhoneSettingsSave?.();
                persistedViaMainline = true;
            }
        } catch { /* fallback below */ }
        if (!persistedViaMainline) {
            try { ctx.saveSettingsDebounced?.(); } catch { /* ignore */ }
        }
    } else {
        fallbackGlobalSettings = { ...next };
    }

    for (const fn of [...globalListeners]) {
        try { fn({ prev: { ...prev }, next: { ...next } }); } catch { /* isolate UI listeners */ }
    }
    return { ...next };
}

export function subscribeGlobalUxSettings(listener) {
    if (typeof listener !== 'function') return () => {};
    globalListeners.add(listener);
    return () => globalListeners.delete(listener);
}

export function subscribeScopeUxState(scopeId, listener) {
    if (typeof listener !== 'function') return () => {};
    const key = normalizeScopeId(scopeId);
    let set = scopeListeners.get(key);
    if (!set) {
        set = new Set();
        scopeListeners.set(key, set);
    }
    set.add(listener);
    return () => {
        set.delete(listener);
        if (!set.size) scopeListeners.delete(key);
    };
}

function notifyScopeListeners(scopeId, reason = 'update') {
    const key = normalizeScopeId(scopeId);
    const listeners = scopeListeners.get(key);
    if (!listeners) return;
    for (const fn of [...listeners]) {
        try { fn({ scopeId: key, reason }); } catch { /* isolate UI listeners */ }
    }
}

// ---------- Per-Scope Bucket Normalization & Emptiness Checks ----------

const createEmptyScopeBucket = () => ({
    convPrefs: {}, convActivity: {}, presence: {}, callRecords: {},
    lineThemeId: DEFAULT_LINE_THEME_ID, bookmarks: [], reactions: {}, socialPosts: [],
});

const normalizeLineThemeId = (value) => {
    const id = asText(value, 32);
    return VALID_LINE_THEME_IDS.has(id) ? id : DEFAULT_LINE_THEME_ID;
};

function normalizeSocialPostComment(raw) {
    if (!isRecord(raw)) return null;
    const text = asText(raw.text, 600);
    if (!text) return null;
    return {
        id: asText(raw.id, 128) || createId('cmt'),
        authorName: asText(raw.authorName, 120) || '好友',
        replyTo: asText(raw.replyTo, 120),
        text,
        storyTime: asText(raw.storyTime, 64),
        createdAt: Number(raw.createdAt) || Date.now(),
    };
}

function normalizeSocialPost(raw) {
    if (!isRecord(raw)) return null;
    const [text, imageDesc, generatedImagePath] = [asText(raw.text, 2000), asText(raw.imageDesc, 400), asText(raw.generatedImagePath, 2048)];
    if (!text && !imageDesc && !generatedImagePath) return null;

    const likes = [];
    const seenLikes = new Set();
    for (const item of Array.isArray(raw.likes) ? raw.likes : []) {
        const name = asText(item, 120);
        if (!name || seenLikes.has(name)) continue;
        seenLikes.add(name);
        likes.push(name);
        if (likes.length >= MAX_SOCIAL_POST_LIKES) break;
    }

    const comments = [];
    const seenCommentIds = new Set();
    for (const item of Array.isArray(raw.comments) ? raw.comments : []) {
        const comment = normalizeSocialPostComment(item);
        if (!comment || seenCommentIds.has(comment.id)) continue;
        seenCommentIds.add(comment.id);
        comments.push(comment);
        if (comments.length >= MAX_SOCIAL_POST_COMMENTS) break;
    }

    const rawPlatform = asText(raw.platform, 32).toLowerCase();
    const isSelf = raw.isSelf === true;
    return {
        postId: asText(raw.postId, 128) || createId('post'),
        platform: PLATFORM_IDS.has(rawPlatform) ? rawPlatform : 'wechat',
        conversationId: asText(raw.conversationId, 256),
        authorId: asText(raw.authorId, 256),
        authorName: asText(raw.authorName, 120) || (isSelf ? '我' : '好友'),
        authorAvatarAssetId: asText(raw.authorAvatarAssetId, 256),
        isSelf,
        text,
        imageDesc,
        generatedImagePath,
        location: asText(raw.location, 120),
        storyTime: asText(raw.storyTime, 64),
        storyFloor: nullableNonNegInt(raw.storyFloor) ?? getCurrentStoryFloor(),
        createdAt: Number(raw.createdAt) || Date.now(),
        likes,
        comments,
    };
}

const cloneSocialPost = (post) => ({
    ...post,
    likes: Array.isArray(post.likes) ? [...post.likes] : [],
    comments: Array.isArray(post.comments) ? post.comments.map((c) => ({ ...c })) : [],
});

function dedupeSocialPosts(lists) {
    const out = [];
    const seenIds = new Set();
    for (const list of lists) {
        for (const item of list) {
            if (!item?.postId || seenIds.has(item.postId)) continue;
            seenIds.add(item.postId);
            out.push(cloneSocialPost(item));
        }
    }
    return out;
}

function mergeSocialPosts(currentPosts = [], hydratedPosts = []) {
    const out = dedupeSocialPosts([currentPosts, hydratedPosts]);
    out.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    if (out.length > MAX_SOCIAL_POSTS_PER_SCOPE) out.length = MAX_SOCIAL_POSTS_PER_SCOPE;
    return out;
}

function normalizeBookmarkItem(raw) {
    if (!isRecord(raw)) return null;
    const isMemo = raw.isMemo === true;
    const platform = asText(raw.platform, 32) || (isMemo ? 'line' : 'wechat');
    const messageId = isMemo ? '' : asText(raw.messageId, 256);
    const content = asText(raw.content, 2000);
    if ((isMemo && !content) || (!isMemo && !messageId)) return null;
    return {
        id: asText(raw.id, 128) || createId(isMemo ? 'memo' : 'bm'),
        platform,
        conversationId: isMemo ? '' : asText(raw.conversationId, 256),
        conversationTitle: asText(raw.conversationTitle, 120) || (isMemo ? (platform === 'line' ? 'Keep 随手记' : '个人笔记') : '聊天记录'),
        messageId,
        senderName: asText(raw.senderName, 120) || (isMemo ? '我' : '好友'),
        content,
        storyTime: isMemo ? '' : asText(raw.storyTime, 64),
        isMemo,
        createdAt: Number(raw.createdAt) || Date.now(),
    };
}

function mergeBookmarks(currentList = [], hydratedList = []) {
    const out = [];
    const seenIds = new Set();
    const seenMsgKeys = new Set();
    for (const item of [...currentList, ...hydratedList]) {
        if (!item || out.length >= MAX_BOOKMARKS_PER_SCOPE || seenIds.has(item.id)) continue;
        if (!item.isMemo) {
            const msgKey = `${item.platform}\0${item.messageId}`;
            if (seenMsgKeys.has(msgKey)) continue;
            seenMsgKeys.add(msgKey);
        }
        seenIds.add(item.id);
        out.push({ ...item });
    }
    return out;
}

const normalizeConvPrefsEntry = (raw) => ({
    pinned: raw?.pinned === true,
    muted: raw?.muted === true,
    favorite: raw?.favorite === true,
    waWallpaperId: asText(raw?.waWallpaperId, 64),
    ktBgId: asText(raw?.ktBgId, 64),
    customPhone: raw?.customPhone === undefined ? '' : String(raw.customPhone ?? '').slice(0, 64),
    unreadOverride: typeof raw?.unreadOverride === 'boolean' ? raw.unreadOverride : null,
});
const isConvPrefsDefault = (entry) => shallowEqual(entry, DEFAULT_CONV_PREFS, CONV_PREFS_KEYS);

const normalizeActivityEntry = (raw) => ({
    arrivedFloor: nullableNonNegInt(raw?.arrivedFloor),
    arrivedStoryTime: asText(raw?.arrivedStoryTime, 64),
    readUnrepliedFloor: nullableNonNegInt(raw?.readUnrepliedFloor),
    readUnrepliedMentionedSelf: raw?.readUnrepliedMentionedSelf === true,
    deferredFloor: nullableNonNegInt(raw?.deferredFloor),
    lastOnlineReplyAt: Number(raw?.lastOnlineReplyAt) || 0,
    lastOnlineReplyFloor: nullableNonNegInt(raw?.lastOnlineReplyFloor),
    userChatFloor: nullableNonNegInt(raw?.userChatFloor),
    userChatSentCount: nonNegInt(raw?.userChatSentCount),
    userChatReplyCount: nonNegInt(raw?.userChatReplyCount),
    userChatUsedVoice: raw?.userChatUsedVoice === true,
});
const isActivityDefault = (entry) => shallowEqual(entry, DEFAULT_ACTIVITY, ACTIVITY_KEYS);

const normalizeDeferredEntry = (raw) => (!raw || typeof raw !== 'object' ? null : {
    statusText: asText(raw.statusText, 64) || '忙碌中',
    reason: asText(raw.reason, 200),
    createdAtFloor: Math.max(0, Math.trunc(Number(raw.createdAtFloor) || 0)),
    unlockAtFloor: Math.max(0, Math.trunc(Number(raw.unlockAtFloor) || 0)),
    createdAtMs: Number(raw.createdAtMs) || Date.now(),
});

const normalizePresenceEntry = (raw) => ({
    status: VALID_PRESENCE_STATUSES.has(raw?.status) ? raw.status : 'online',
    statusText: asText(raw?.statusText, 64),
    lastSeenTime: asText(raw?.lastSeenTime, 64),
    readUpToSeq: Math.max(0, Math.trunc(Number(raw?.readUpToSeq) || 0)),
    deliveredUpToSeq: Math.max(0, Math.trunc(Number(raw?.deliveredUpToSeq) || 0)),
    deferred: normalizeDeferredEntry(raw?.deferred),
    updatedAt: Number(raw?.updatedAt) || 0,
});
const isPresenceDefault = (entry) => shallowEqual(entry, DEFAULT_PRESENCE, PRESENCE_SCALAR_KEYS) && entry.deferred === null;
const deferredEqual = (a, b) => a === b || (Boolean(a && b) && shallowEqual(a, b, DEFERRED_KEYS));
const presenceMeaningfullyEqual = (a, b) => shallowEqual(a, b, PRESENCE_SCALAR_KEYS) && deferredEqual(a.deferred, b.deferred);

function normalizeCallRecord(input = {}) {
    return {
        callId: asText(input.callId, 128) || createId('call'),
        platform: asText(input.platform, 32) || 'wechat',
        conversationId: asText(input.conversationId, 256),
        contactName: asText(input.contactName, 120) || '联系人',
        mode: input.mode === 'video' ? 'video' : 'voice',
        direction: input.direction === 'incoming' ? 'incoming' : 'outgoing',
        status: VALID_CALL_STATUSES.has(input.status) ? input.status : 'answered',
        durationSec: Math.max(0, Math.trunc(Number(input.durationSec) || 0)),
        storyTime: asText(input.storyTime, 64),
        storyFloor: nullableNonNegInt(input.storyFloor) ?? getCurrentStoryFloor(),
        createdAt: Number(input.createdAt) || Date.now(),
        transcript: Array.isArray(input.transcript)
            ? input.transcript.map((l) => ({
                sender: asText(l?.sender, 120), isSelf: l?.isSelf === true, text: asText(l?.text, 1000), time: asText(l?.time, 32),
            })).filter((l) => l.text)
            : [],
    };
}

const cloneCallRecord = (rec) => ({
    ...rec,
    transcript: Array.isArray(rec.transcript) ? rec.transcript.map((l) => ({ ...l })) : [],
});

function normalizeMapEntries(rawMap, normalizeEntry, isDefault) {
    const out = {};
    if (!isRecord(rawMap)) return out;
    for (const [rawCid, val] of Object.entries(rawMap)) {
        const cid = asText(rawCid, 256);
        if (!cid || !val || typeof val !== 'object') continue;
        const entry = normalizeEntry(val);
        if (!isDefault(entry)) out[cid] = entry;
    }
    return out;
}

export function normalizeScopeBucket(raw) {
    const out = createEmptyScopeBucket();
    if (!isRecord(raw)) return out;

    out.convPrefs = normalizeMapEntries(raw.convPrefs, normalizeConvPrefsEntry, isConvPrefsDefault);
    out.convActivity = normalizeMapEntries(raw.convActivity, normalizeActivityEntry, isActivityDefault);
    out.presence = normalizeMapEntries(raw.presence, normalizePresenceEntry, isPresenceDefault);

    if (Array.isArray(raw.callRecords)) {
        for (const item of raw.callRecords) {
            if (!item || typeof item !== 'object') continue;
            const rec = normalizeCallRecord(item);
            out.callRecords[rec.callId] = rec;
        }
    } else if (raw.callRecords && typeof raw.callRecords === 'object') {
        for (const [rawId, item] of Object.entries(raw.callRecords)) {
            if (!item || typeof item !== 'object') continue;
            const rec = normalizeCallRecord({ ...item, callId: item.callId || rawId });
            out.callRecords[rec.callId] = rec;
        }
    }

    out.lineThemeId = normalizeLineThemeId(raw.lineThemeId);
    if (Array.isArray(raw.bookmarks)) {
        out.bookmarks = mergeBookmarks(raw.bookmarks.map(normalizeBookmarkItem).filter(Boolean));
    }
    if (isRecord(raw.reactions)) {
        for (const [rawMid, list] of Object.entries(raw.reactions)) {
            const mid = asText(rawMid, 256);
            if (!mid || !Array.isArray(list)) continue;
            const cleaned = [...new Set(list.map((e) => asText(e, 16)).filter(Boolean))];
            if (cleaned.length > 0) out.reactions[mid] = cleaned;
        }
    }
    if (Array.isArray(raw.socialPosts)) {
        out.socialPosts = dedupeSocialPosts([raw.socialPosts.map(normalizeSocialPost).filter(Boolean)]).slice(0, MAX_SOCIAL_POSTS_PER_SCOPE);
    }
    return out;
}

export function serializeScopeBucket(bucket) {
    const normalized = normalizeScopeBucket(bucket);
    const out = {
        convPrefs: clone(normalized.convPrefs),
        convActivity: clone(normalized.convActivity),
        presence: clone(normalized.presence),
        callRecords: clone(normalized.callRecords),
    };
    if (normalized.lineThemeId && normalized.lineThemeId !== DEFAULT_LINE_THEME_ID) out.lineThemeId = normalized.lineThemeId;
    if (normalized.bookmarks.length > 0) out.bookmarks = normalized.bookmarks.map((item) => ({ ...item }));
    const reactionEntries = Object.entries(normalized.reactions).filter(([, list]) => Array.isArray(list) && list.length > 0);
    if (reactionEntries.length > 0) out.reactions = Object.fromEntries(reactionEntries.map(([mid, list]) => [mid, [...list]]));
    if (normalized.socialPosts.length > 0) out.socialPosts = normalized.socialPosts.map(cloneSocialPost);
    return out;
}

export function isScopeStateEmpty(bucket) {
    if (!bucket || typeof bucket !== 'object') return true;
    const hasReactions = isRecord(bucket.reactions) && Object.values(bucket.reactions).some((list) => Array.isArray(list) && list.length > 0);
    return Object.keys(bucket.convPrefs || {}).length === 0
        && Object.keys(bucket.convActivity || {}).length === 0
        && Object.keys(bucket.presence || {}).length === 0
        && Object.keys(bucket.callRecords || {}).length === 0
        && normalizeLineThemeId(bucket.lineThemeId) === DEFAULT_LINE_THEME_ID
        && !(Array.isArray(bucket.bookmarks) && bucket.bookmarks.length > 0)
        && !hasReactions
        && !(Array.isArray(bucket.socialPosts) && bucket.socialPosts.length > 0);
}

function getOrCreateScopeBucket(scopeId) {
    const key = normalizeScopeId(scopeId);
    let bucket = cachedScopes.get(key);
    if (!bucket) {
        bucket = createEmptyScopeBucket();
        cachedScopes.set(key, bucket);
    }
    return bucket;
}

function bumpScopeVersion(key) {
    const next = (scopeVersions.get(key) || 0) + 1;
    scopeVersions.set(key, next);
    return next;
}

function cancelDebounceTimer(key) {
    const timer = debounceTimers.get(key);
    if (timer !== undefined) {
        clearTimeout(timer);
        debounceTimers.delete(key);
    }
}

function persistScopeNow(key) {
    cancelDebounceTimer(key);
    if (inFlightFlushes.has(key)) return inFlightFlushes.get(key);
    dirtyScopes.delete(key);
    const bucket = cachedScopes.get(key);
    const isEmpty = !bucket || isScopeStateEmpty(bucket);
    if (isEmpty) cachedScopes.delete(key);
    const store = attachedStore;
    if (!store) return Promise.resolve();

    const versionAtStart = scopeVersions.get(key) || 0;
    const run = (async () => {
        if (isEmpty) {
            await store.deleteUxScope?.(key);
            if ((scopeVersions.get(key) || 0) === versionAtStart) persistedScopes.delete(key);
        } else if (typeof store.writeUxScope === 'function') {
            await store.writeUxScope(key, serializeScopeBucket(bucket));
            persistedScopes.add(key);
        }
    })().finally(() => {
        if (inFlightFlushes.get(key) === run) inFlightFlushes.delete(key);
    });
    inFlightFlushes.set(key, run);
    return run;
}

function markScopeDirty(scopeId, reason = 'update') {
    const key = normalizeScopeId(scopeId);
    bumpScopeVersion(key);
    const bucket = cachedScopes.get(key);
    if (!bucket || isScopeStateEmpty(bucket)) {
        cachedScopes.delete(key);
        if (!persistedScopes.has(key) && !inFlightFlushes.has(key)) {
            cancelDebounceTimer(key);
            dirtyScopes.delete(key);
            notifyScopeListeners(key, reason);
            return;
        }
    }
    dirtyScopes.add(key);
    cancelDebounceTimer(key);
    debounceTimers.set(key, setTimeout(() => {
        debounceTimers.delete(key);
        void persistScopeNow(key).catch(() => {});
    }, WRITE_DEBOUNCE_MS));
    notifyScopeListeners(key, reason);
}

// ---------- Store Lifecycle ----------

export function attachUxStateStore(stateStore) {
    const nextStore = stateStore && typeof stateStore === 'object' ? stateStore : null;
    if (attachedStore !== nextStore) hydratedScopes.clear();
    attachedStore = nextStore;
    return attachedStore;
}

export async function hydrateUxScope(scopeId) {
    const rawKey = asText(scopeId, 512);
    if (!rawKey) return createEmptyScopeBucket();
    const key = normalizeScopeId(rawKey);
    const store = attachedStore;
    if (!store || typeof store.readUxScope !== 'function' || hydratedScopes.has(key)
        || dirtyScopes.has(key) || debounceTimers.has(key) || inFlightFlushes.has(key)) {
        const existing = cachedScopes.get(key);
        return existing ? clone(existing) : createEmptyScopeBucket();
    }

    const versionBefore = scopeVersions.get(key) || 0;
    const raw = await store.readUxScope(key);
    const versionAfter = scopeVersions.get(key) || 0;
    hydratedScopes.add(key);

    const hydrated = normalizeScopeBucket(raw);
    const hydratedEmpty = isScopeStateEmpty(hydrated);
    if (versionAfter !== versionBefore || dirtyScopes.has(key) || debounceTimers.has(key)) {
        const current = cachedScopes.get(key);
        if (!current) return createEmptyScopeBucket();
        if (!hydratedEmpty) {
            persistedScopes.add(key);
            const merged = {
                convPrefs: { ...hydrated.convPrefs, ...current.convPrefs },
                convActivity: { ...hydrated.convActivity, ...current.convActivity },
                presence: { ...hydrated.presence, ...current.presence },
                callRecords: { ...hydrated.callRecords, ...current.callRecords },
                lineThemeId: current.lineThemeId !== DEFAULT_LINE_THEME_ID ? current.lineThemeId : hydrated.lineThemeId,
                bookmarks: mergeBookmarks(current.bookmarks, hydrated.bookmarks),
                reactions: { ...clone(hydrated.reactions), ...clone(current.reactions) },
                socialPosts: mergeSocialPosts(current.socialPosts, hydrated.socialPosts),
            };
            cachedScopes.set(key, merged);
            notifyScopeListeners(key, 'hydrate');
            return clone(merged);
        }
        return clone(current);
    }

    if (hydratedEmpty) {
        cachedScopes.delete(key);
        persistedScopes.delete(key);
        return createEmptyScopeBucket();
    }
    persistedScopes.add(key);
    cachedScopes.set(key, hydrated);
    notifyScopeListeners(key, 'hydrate');
    return clone(hydrated);
}

export async function deleteUxScopeState(scopeId) {
    const rawKey = asText(scopeId, 512);
    if (!rawKey) return;
    const key = normalizeScopeId(rawKey);
    cancelDebounceTimer(key);
    const versionAtDelete = bumpScopeVersion(key);
    cachedScopes.delete(key);
    hydratedScopes.delete(key);
    dirtyScopes.delete(key);
    persistedScopes.delete(key);
    notifyScopeListeners(key, 'delete');

    const priorFlush = inFlightFlushes.get(key);
    if (priorFlush) { try { await priorFlush; } catch { /* ignore */ } }
    await attachedStore?.deleteUxScope?.(key);
    if ((scopeVersions.get(key) || 0) === versionAtDelete) persistedScopes.delete(key);
}

export async function flushUxState() {
    while (debounceTimers.size > 0 || dirtyScopes.size > 0 || inFlightFlushes.size > 0) {
        const pendingKeys = new Set([...debounceTimers.keys(), ...dirtyScopes]);
        pendingKeys.forEach(cancelDebounceTimer);
        if (!attachedStore) {
            dirtyScopes.clear();
            break;
        }
        const tasks = [...[...pendingKeys].map(persistScopeNow), ...inFlightFlushes.values()];
        if (tasks.length === 0) break;
        await Promise.all(tasks);
    }
}

export function resetUxStateForTest() {
    for (const timer of debounceTimers.values()) clearTimeout(timer);
    debounceTimers.clear();
    cachedScopes.clear();
    hydratedScopes.clear();
    persistedScopes.clear();
    dirtyScopes.clear();
    inFlightFlushes.clear();
    scopeVersions.clear();
    globalListeners.clear();
    scopeListeners.clear();
    attachedStore = null;
    fallbackGlobalSettings = null;
    legacyGlobalMemoRaw = null;
    legacyGlobalMemoParsed = null;
}

// ---------- Story Floor Bridge ----------

export function getCurrentStoryFloor() {
    try {
        if (typeof globalThis.__YUZI_PREVIEW_STORY_FLOOR__ === 'number' && Number.isFinite(globalThis.__YUZI_PREVIEW_STORY_FLOOR__)) {
            return Math.max(0, Math.trunc(globalThis.__YUZI_PREVIEW_STORY_FLOOR__));
        }
        const ctx = getFreshSillyTavernContext();
        if (Array.isArray(ctx?.chat)) {
            let aiTurns = 0;
            for (const msg of ctx.chat) {
                if (!msg || msg.is_user === true || msg.is_system === true || msg.is_hidden === true) continue;
                aiTurns += 1;
            }
            return aiTurns;
        }
    } catch { /* ignore */ }
    return 0;
}

// ---------- Scoped Map Entry Helpers (ConvPrefs / Activity / Presence) ----------

function isActivityOrPresenceTrackingEnabled() {
    const ux = getGlobalUxSettings();
    return ux.pacingEnabled === true || ux.liveStatusWorldbookEnabled === true;
}

export function isLiveStatusUserChatTrackingEnabled() {
    const ux = getGlobalUxSettings();
    return ux.liveStatusWorldbookEnabled === true && ux.liveStatusUserChatEnabled === true;
}

function getScopedMapEntry(scopeId, conversationId, mapKey, normalize) {
    const cid = asText(conversationId, 256);
    const raw = cid ? cachedScopes.get(normalizeScopeId(scopeId))?.[mapKey]?.[cid] : null;
    return normalize(raw);
}

function patchScopedMapEntry(scopeId, conversationId, patch, {
    mapKey, reason, normalize, isDefault, isEqual, merge, requireTracking = false,
    allowDeleteWhenOff, finalize, formatEmpty = (v) => v,
}) {
    const cid = asText(conversationId, 256);
    if (!cid) return normalize(null);
    const safePatch = patch && typeof patch === 'object' ? patch : {};
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const hasStored = Boolean(existing?.[mapKey] && Object.hasOwn(existing[mapKey], cid));
    const current = normalize(hasStored ? existing[mapKey][cid] : null);
    const next = merge(current, safePatch);

    if (requireTracking && !isActivityOrPresenceTrackingEnabled()) {
        if (hasStored && allowDeleteWhenOff(next, safePatch)) {
            delete existing[mapKey][cid];
            markScopeDirty(key, reason);
            return formatEmpty(next);
        }
        return current;
    }
    if (isEqual(current, next)) return current;
    if (isDefault(next)) {
        if (hasStored) {
            delete existing[mapKey][cid];
            markScopeDirty(key, reason);
        }
        return formatEmpty(next);
    }
    const stored = finalize ? finalize(next) : next;
    getOrCreateScopeBucket(key)[mapKey][cid] = stored;
    markScopeDirty(key, reason);
    return finalize ? normalize(stored) : { ...stored };
}

export const getConvPrefs = (scopeId, conversationId) => getScopedMapEntry(scopeId, conversationId, 'convPrefs', normalizeConvPrefsEntry);

export const patchConvPrefs = (scopeId, conversationId, patch = {}) => patchScopedMapEntry(scopeId, conversationId, patch, {
    mapKey: 'convPrefs',
    reason: 'conv-prefs',
    normalize: normalizeConvPrefsEntry,
    isDefault: isConvPrefsDefault,
    isEqual: (a, b) => shallowEqual(a, b, CONV_PREFS_KEYS),
    merge: (current, p) => ({
        ...current,
        ...(Object.hasOwn(p, 'pinned') ? { pinned: p.pinned === true } : {}),
        ...(Object.hasOwn(p, 'muted') ? { muted: p.muted === true } : {}),
        ...(Object.hasOwn(p, 'favorite') ? { favorite: p.favorite === true } : {}),
        ...(Object.hasOwn(p, 'waWallpaperId') ? { waWallpaperId: asText(p.waWallpaperId, 64) } : {}),
        ...(Object.hasOwn(p, 'ktBgId') ? { ktBgId: asText(p.ktBgId, 64) } : {}),
        ...(Object.hasOwn(p, 'customPhone') ? { customPhone: String(p.customPhone ?? '').slice(0, 64) } : {}),
        ...(Object.hasOwn(p, 'unreadOverride') ? { unreadOverride: typeof p.unreadOverride === 'boolean' ? p.unreadOverride : null } : {}),
    }),
});

export const getConversationActivity = (scopeId, conversationId) => getScopedMapEntry(scopeId, conversationId, 'convActivity', normalizeActivityEntry);

export const patchConversationActivity = (scopeId, conversationId, patch = {}) => patchScopedMapEntry(scopeId, conversationId, patch, {
    mapKey: 'convActivity',
    reason: 'conv-activity',
    normalize: normalizeActivityEntry,
    isDefault: isActivityDefault,
    isEqual: (a, b) => shallowEqual(a, b, ACTIVITY_KEYS),
    requireTracking: true,
    allowDeleteWhenOff: (next) => isActivityDefault(next),
    merge: (current, p) => {
        const allowUserChat = isLiveStatusUserChatTrackingEnabled();
        const pickUserChat = (key, normalize, fallback) => {
            if (!Object.hasOwn(p, key)) return {};
            const value = normalize(p[key]);
            return allowUserChat || value === fallback ? { [key]: value } : {};
        };
        return {
            ...current,
            ...(Object.hasOwn(p, 'arrivedFloor') ? { arrivedFloor: nullableNonNegInt(p.arrivedFloor) } : {}),
            ...(Object.hasOwn(p, 'arrivedStoryTime') ? { arrivedStoryTime: asText(p.arrivedStoryTime, 64) } : {}),
            ...(Object.hasOwn(p, 'readUnrepliedFloor') ? { readUnrepliedFloor: nullableNonNegInt(p.readUnrepliedFloor) } : {}),
            ...(Object.hasOwn(p, 'readUnrepliedMentionedSelf') ? { readUnrepliedMentionedSelf: p.readUnrepliedMentionedSelf === true } : {}),
            ...(Object.hasOwn(p, 'deferredFloor') ? { deferredFloor: nullableNonNegInt(p.deferredFloor) } : {}),
            ...(Object.hasOwn(p, 'lastOnlineReplyAt') ? { lastOnlineReplyAt: Number(p.lastOnlineReplyAt) || 0 } : {}),
            ...(Object.hasOwn(p, 'lastOnlineReplyFloor') ? { lastOnlineReplyFloor: nullableNonNegInt(p.lastOnlineReplyFloor) } : {}),
            ...pickUserChat('userChatFloor', nullableNonNegInt, null),
            ...pickUserChat('userChatSentCount', nonNegInt, 0),
            ...pickUserChat('userChatReplyCount', nonNegInt, 0),
            ...pickUserChat('userChatUsedVoice', (v) => v === true, false),
        };
    },
});

export function listConversationActivities(scopeId) {
    const raw = cachedScopes.get(normalizeScopeId(scopeId))?.convActivity;
    return raw ? Object.fromEntries(Object.keys(raw).map((cid) => [cid, normalizeActivityEntry(raw[cid])])) : {};
}

export const getConversationPresence = (scopeId, conversationId) => getScopedMapEntry(scopeId, conversationId, 'presence', normalizePresenceEntry);

export const patchConversationPresence = (scopeId, conversationId, patch = {}) => patchScopedMapEntry(scopeId, conversationId, patch, {
    mapKey: 'presence',
    reason: 'presence',
    normalize: normalizePresenceEntry,
    isDefault: isPresenceDefault,
    isEqual: presenceMeaningfullyEqual,
    requireTracking: true,
    allowDeleteWhenOff: (_next, p) => Object.hasOwn(p, 'deferred') && p.deferred === null,
    finalize: (next) => ({ ...next, updatedAt: Date.now() }),
    formatEmpty: () => normalizePresenceEntry(null),
    merge: (current, p) => ({
        ...current,
        ...(Object.hasOwn(p, 'status') && VALID_PRESENCE_STATUSES.has(p.status) ? { status: p.status } : {}),
        ...(Object.hasOwn(p, 'statusText') ? { statusText: asText(p.statusText, 64) } : {}),
        ...(Object.hasOwn(p, 'lastSeenTime') ? { lastSeenTime: asText(p.lastSeenTime, 64) } : {}),
        ...(Object.hasOwn(p, 'readUpToSeq') ? { readUpToSeq: Math.max(0, Math.trunc(Number(p.readUpToSeq) || 0)) } : {}),
        ...(Object.hasOwn(p, 'deliveredUpToSeq') ? { deliveredUpToSeq: Math.max(0, Math.trunc(Number(p.deliveredUpToSeq) || 0)) } : {}),
        ...(Object.hasOwn(p, 'deferred') ? { deferred: normalizeDeferredEntry(p.deferred) } : {}),
    }),
});

export function listDeferredConversations(scopeId) {
    const map = cachedScopes.get(normalizeScopeId(scopeId))?.presence;
    if (!map) return [];
    return Object.entries(map)
        .filter(([, raw]) => Boolean(raw?.deferred))
        .map(([conversationId, raw]) => ({ conversationId, presence: normalizePresenceEntry(raw) }));
}

// ---------- Call Records & Transcripts ----------

export function saveCallRecord(scopeId, record = {}) {
    const key = normalizeScopeId(scopeId);
    const normalized = normalizeCallRecord(record);
    const bucket = getOrCreateScopeBucket(key);
    if (Object.hasOwn(bucket.callRecords, normalized.callId)) delete bucket.callRecords[normalized.callId];
    bucket.callRecords[normalized.callId] = normalized;

    const ids = Object.keys(bucket.callRecords);
    if (ids.length > MAX_CALL_RECORDS_PER_SCOPE) {
        const sortedOldest = ids
            .map((id, idx) => ({ id, createdAt: Number(bucket.callRecords[id]?.createdAt) || 0, idx }))
            .sort((a, b) => (a.createdAt - b.createdAt) || (a.idx - b.idx));
        for (let i = 0; i < ids.length - MAX_CALL_RECORDS_PER_SCOPE; i += 1) delete bucket.callRecords[sortedOldest[i].id];
    }
    markScopeDirty(key, 'call-record');
    return cloneCallRecord(normalized);
}

export function getCallRecord(scopeId, callId) {
    const id = asText(callId, 128);
    const found = id ? cachedScopes.get(normalizeScopeId(scopeId))?.callRecords?.[id] : null;
    return found ? cloneCallRecord(found) : null;
}

export function listCallRecords(scopeId, conversationId = '') {
    const map = cachedScopes.get(normalizeScopeId(scopeId))?.callRecords;
    if (!map) return [];
    const all = Object.values(map).reverse().sort((a, b) => (Number(b?.createdAt) || 0) - (Number(a?.createdAt) || 0));
    const filter = asText(conversationId, 256);
    if (!filter) return all.map(cloneCallRecord);
    const byConv = all.filter((c) => c.conversationId === filter);
    return (byConv.length > 0 || !PLATFORM_IDS.has(filter) ? byConv : all.filter((c) => c.platform === filter)).map(cloneCallRecord);
}

export function summarizeCallRecordById(scopeId, callId, { maxLines = 2, maxCharsPerLine = 32 } = {}) {
    const rec = getCallRecord(scopeId, callId);
    if (!rec || rec.status !== 'answered' || !Array.isArray(rec.transcript) || !rec.transcript.length) return '';
    return rec.transcript.slice(-Math.max(1, maxLines)).map((line) => {
        const who = line.isSelf ? '主角' : (asText(line.sender, 40) || asText(rec.contactName, 40) || '对方');
        const body = asText(line.text, maxCharsPerLine);
        return body ? `${who}：${body}` : '';
    }).filter(Boolean).join(' / ');
}

// ---------- LINE Theme ----------

export const getLineThemeId = (scopeId) => normalizeLineThemeId(cachedScopes.get(normalizeScopeId(scopeId))?.lineThemeId);

export function setLineThemeId(scopeId, themeId) {
    const valid = normalizeLineThemeId(themeId);
    const key = normalizeScopeId(scopeId);
    if (getLineThemeId(key) === valid) return valid;
    if (valid === DEFAULT_LINE_THEME_ID) {
        const existing = cachedScopes.get(key);
        if (existing) {
            existing.lineThemeId = DEFAULT_LINE_THEME_ID;
            markScopeDirty(key, 'line-theme');
        }
        return valid;
    }
    getOrCreateScopeBucket(key).lineThemeId = valid;
    markScopeDirty(key, 'line-theme');
    return valid;
}

// ---------- Bookmarks / Keep / Starred ----------

export function listBookmarks(scopeId, platform = '') {
    const list = cachedScopes.get(normalizeScopeId(scopeId))?.bookmarks;
    if (!Array.isArray(list) || !list.length) return [];
    const filter = asText(platform, 32);
    return (filter ? list.filter((item) => item.platform === filter) : list).map((item) => ({ ...item }));
}

export function isMessageBookmarked(scopeId, messageId, platform = '') {
    const mid = asText(messageId, 256);
    const list = mid ? cachedScopes.get(normalizeScopeId(scopeId))?.bookmarks : null;
    if (!Array.isArray(list) || !list.length) return false;
    const filter = asText(platform, 32);
    return list.some((item) => item.messageId === mid && (!filter || item.platform === filter));
}

function pushBookmark(scopeId, item) {
    const key = normalizeScopeId(scopeId);
    const bucket = getOrCreateScopeBucket(key);
    bucket.bookmarks.unshift(item);
    if (bucket.bookmarks.length > MAX_BOOKMARKS_PER_SCOPE) bucket.bookmarks.length = MAX_BOOKMARKS_PER_SCOPE;
    markScopeDirty(key, 'bookmarks');
    return { ...item };
}

export function toggleMessageBookmark(scopeId, entry = {}) {
    const mid = asText(entry?.messageId, 256);
    const platform = asText(entry?.platform, 32) || 'wechat';
    if (!mid) return { saved: false, item: null };
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const idx = Array.isArray(existing?.bookmarks) ? existing.bookmarks.findIndex((i) => i.messageId === mid && i.platform === platform) : -1;
    if (idx >= 0) {
        const [removed] = existing.bookmarks.splice(idx, 1);
        markScopeDirty(key, 'bookmarks');
        return { saved: false, item: { ...removed } };
    }
    const item = normalizeBookmarkItem({ ...entry, id: '', platform, messageId: mid, isMemo: false, createdAt: Date.now() });
    return { saved: true, item: pushBookmark(key, item) };
}

export function addKeepMemo(scopeId, content, platform = 'line') {
    const item = normalizeBookmarkItem({ id: '', platform: asText(platform, 32) || 'line', content, isMemo: true, createdAt: Date.now() });
    return item ? pushBookmark(scopeId, item) : null;
}

export function removeBookmarkById(scopeId, bookmarkId) {
    const id = asText(bookmarkId, 128);
    const key = normalizeScopeId(scopeId);
    const list = id ? cachedScopes.get(key)?.bookmarks : null;
    const idx = Array.isArray(list) ? list.findIndex((item) => item.id === id) : -1;
    if (idx < 0) return false;
    list.splice(idx, 1);
    markScopeDirty(key, 'bookmarks');
    return true;
}

// ---------- Message Emoji Reactions ----------

export function getMessageReactions(scopeId, messageId) {
    const mid = asText(messageId, 256);
    const list = mid ? cachedScopes.get(normalizeScopeId(scopeId))?.reactions?.[mid] : null;
    return Array.isArray(list) ? [...list] : [];
}

export function toggleMessageReaction(scopeId, messageId, emoji) {
    const [mid, em] = [asText(messageId, 256), asText(emoji, 16)];
    if (!mid || !em) return [];
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const cur = [...(Array.isArray(existing?.reactions?.[mid]) ? existing.reactions[mid] : [])];
    const idx = cur.indexOf(em);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(em);

    if (cur.length > 0) getOrCreateScopeBucket(key).reactions[mid] = [...cur];
    else if (existing?.reactions && Object.hasOwn(existing.reactions, mid)) delete existing.reactions[mid];
    markScopeDirty(key, 'reactions');
    return cur;
}

// ---------- Social Feed Posts ----------

function findSocialPostRecord(scopeId, postId) {
    const id = asText(postId, 128);
    if (!id) return null;
    const key = normalizeScopeId(scopeId);
    const post = cachedScopes.get(key)?.socialPosts?.find((item) => item.postId === id);
    return post ? { key, post } : null;
}

export function listSocialPosts(scopeId, platform = '') {
    const list = cachedScopes.get(normalizeScopeId(scopeId))?.socialPosts;
    if (!Array.isArray(list) || !list.length) return [];
    const filter = asText(platform, 32).toLowerCase();
    return (filter ? list.filter((p) => p.platform === filter) : list).map(cloneSocialPost);
}

export function getSocialPost(scopeId, postId) {
    const hit = findSocialPostRecord(scopeId, postId);
    return hit ? cloneSocialPost(hit.post) : null;
}

export function addSocialPost(scopeId, postInput = {}) {
    const post = normalizeSocialPost(postInput);
    if (!post) return null;
    const key = normalizeScopeId(scopeId);
    const bucket = getOrCreateScopeBucket(key);
    const idx = bucket.socialPosts.findIndex((item) => item.postId === post.postId);
    if (idx >= 0) bucket.socialPosts.splice(idx, 1);
    bucket.socialPosts.unshift(post);
    if (bucket.socialPosts.length > MAX_SOCIAL_POSTS_PER_SCOPE) bucket.socialPosts.length = MAX_SOCIAL_POSTS_PER_SCOPE;
    markScopeDirty(key, 'social-posts');
    return cloneSocialPost(post);
}

export function deleteSocialPost(scopeId, postId) {
    const id = asText(postId, 128);
    const key = normalizeScopeId(scopeId);
    const list = id ? cachedScopes.get(key)?.socialPosts : null;
    const idx = Array.isArray(list) ? list.findIndex((p) => p.postId === id) : -1;
    if (idx < 0) return false;
    list.splice(idx, 1);
    markScopeDirty(key, 'social-posts');
    return true;
}

export function toggleSocialPostLike(scopeId, postId, likerName, selfAliases = []) {
    const hit = findSocialPostRecord(scopeId, postId);
    if (!hit) return { liked: false, post: null };
    const { key, post } = hit;
    const name = asText(likerName, 120);
    if (!name) return { liked: false, post: cloneSocialPost(post) };

    const matchSet = new Set([name, ...(Array.isArray(selfAliases) ? selfAliases : [])].map((i) => asText(i, 120)).filter(Boolean));
    if (post.likes.some((existing) => matchSet.has(existing))) {
        post.likes = post.likes.filter((existing) => !matchSet.has(existing));
        markScopeDirty(key, 'social-posts');
        return { liked: false, post: cloneSocialPost(post) };
    }
    if (post.likes.length < MAX_SOCIAL_POST_LIKES) {
        post.likes.push(name);
        markScopeDirty(key, 'social-posts');
        return { liked: true, post: cloneSocialPost(post) };
    }
    return { liked: false, post: cloneSocialPost(post) };
}

export function addSocialPostLikes(scopeId, postId, names = []) {
    const hit = findSocialPostRecord(scopeId, postId);
    if (!hit) return null;
    const { key, post } = hit;
    const existing = new Set(post.likes);
    let changed = false;
    for (const raw of Array.isArray(names) ? names : [names]) {
        if (post.likes.length >= MAX_SOCIAL_POST_LIKES) break;
        const name = asText(raw, 120);
        if (!name || existing.has(name)) continue;
        existing.add(name);
        post.likes.push(name);
        changed = true;
    }
    if (changed) markScopeDirty(key, 'social-posts');
    return cloneSocialPost(post);
}

export function addSocialPostComment(scopeId, postId, { authorName, replyTo = '', text, storyTime = '' } = {}) {
    const comment = normalizeSocialPostComment({ id: '', authorName, replyTo, text, storyTime, createdAt: Date.now() });
    const hit = comment ? findSocialPostRecord(scopeId, postId) : null;
    if (!hit) return null;
    const { key, post } = hit;
    post.comments.push(comment);
    if (post.comments.length > MAX_SOCIAL_POST_COMMENTS) post.comments.splice(0, post.comments.length - MAX_SOCIAL_POST_COMMENTS);
    markScopeDirty(key, 'social-posts');
    return cloneSocialPost(post);
}

export function updateSocialPostImage(scopeId, postId, imagePath) {
    const hit = findSocialPostRecord(scopeId, postId);
    if (!hit) return null;
    const nextPath = asText(imagePath, 2048);
    if (hit.post.generatedImagePath !== nextPath) {
        hit.post.generatedImagePath = nextPath;
        markScopeDirty(hit.key, 'social-posts');
    }
    return cloneSocialPost(hit.post);
}

export function clearSocialPosts(scopeId, platform = '') {
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    if (!bucket || !Array.isArray(bucket.socialPosts) || bucket.socialPosts.length === 0) return 0;
    const filter = asText(platform, 32).toLowerCase();
    const before = bucket.socialPosts.length;
    bucket.socialPosts = filter ? bucket.socialPosts.filter((post) => post.platform !== filter) : [];
    const removed = before - bucket.socialPosts.length;
    if (removed > 0) markScopeDirty(key, 'social-posts');
    return removed;
}

// ---------- Storage Telemetry & Test Verification ----------

export function getUxStorageStats(scopeId = '') {
    const rawKey = asText(scopeId, 512);
    const key = rawKey ? normalizeScopeId(rawKey) : '';
    const bucket = key ? cachedScopes.get(key) : null;
    const scopeRecordBytes = bucket && !isScopeStateEmpty(bucket) ? utf8ByteLength(JSON.stringify(serializeScopeBucket(bucket))) : 0;
    const hasPendingWrite = key
        ? Boolean(dirtyScopes.has(key) || debounceTimers.has(key) || inFlightFlushes.has(key))
        : Boolean(dirtyScopes.size > 0 || debounceTimers.size > 0 || inFlightFlushes.size > 0);
    const ctx = getHostExtensionContext();
    const rawChatUx = ctx?.extensionSettings?.[EXTENSION_SETTINGS_NAMESPACE]?.[CHAT_UX_KEY];
    return {
        scopeRecordBytes,
        hasPendingWrite,
        extSettingsChatUxBytes: rawChatUx && typeof rawChatUx === 'object' ? utf8ByteLength(JSON.stringify(rawChatUx)) : 0,
        legacyExtKeyPresent: Boolean(ctx?.extensionSettings && Object.hasOwn(ctx.extensionSettings, LEGACY_EXTENSION_UX_NAMESPACE) && ctx.extensionSettings[LEGACY_EXTENSION_UX_NAMESPACE] !== undefined),
    };
}
