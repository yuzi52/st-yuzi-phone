/**
 * Zero-overhead, per-scope UX state store backed by IndexedDB `ux_scopes[scopeId]`
 * and ultra-lightweight lazy global settings in `extensionSettings.YuziPhone.chatUx`.
 *
 * Guarantees:
 * - Default-off reads NEVER touch `extensionSettings` or trigger `saveSettingsDebounced()`.
 * - Per-scope state (`convPrefs`, `convActivity`, `presence`, `callRecords`,
 *   `lineThemeId`, `bookmarks`, `reactions`, `socialPosts`) is NEVER written to
 *   `settings.json` / `extensionSettings`; it persists strictly in the dedicated
 *   IndexedDB `ux_scopes` object store (independent of `state` root doc).
 * - Synchronous O(1) reads from in-memory Maps; debounced lazy writes ONLY when
 *   meaningful state actually changes; auto-deletes empty scope records in IndexedDB.
 */

import { flushPhoneSettingsSave, savePhoneSetting } from '../../settings.js';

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
    commGuideDismissed: false,
    socialFeedEnabled: false,
    socialFeedSyncWorldbook: false,
    socialFeedMaxCount: 30,
});

const GLOBAL_SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_GLOBAL_UX_SETTINGS));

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
    if (typeof globalThis.structuredClone === 'function') {
        return globalThis.structuredClone(value);
    }
    if (Array.isArray(value)) return value.map(clone);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
}

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function normalizeScopeId(scopeId) {
    return asText(scopeId, 512) || '__default_scope__';
}

function clampInt(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(n)));
}

function nullableNonNegInt(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

function createId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function utf8ByteLength(text) {
    if (!text) return 0;
    if (typeof TextEncoder === 'function') {
        return new TextEncoder().encode(text).length;
    }
    return text.length;
}

function getHostExtensionContext() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.() || globalThis.window?.getContext?.() || null;
        if (ctx && ctx.extensionSettings && typeof ctx.extensionSettings === 'object') return ctx;
    } catch { /* ignore */ }
    return null;
}

// ---------- Global UX Settings (Lazy, Minimal, Never Auto-Writes) ----------

function normalizeGlobalSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
        pacingEnabled: s.pacingEnabled === true,
        liveChatWindowMinutes: clampInt(
            s.liveChatWindowMinutes,
            DEFAULT_GLOBAL_UX_SETTINGS.liveChatWindowMinutes,
            0,
            60,
        ),
        dndMuted: s.dndMuted === true,
        notificationSoundEnabled: s.notificationSoundEnabled === true,
        liveStatusWorldbookEnabled: s.liveStatusWorldbookEnabled === true,
        liveStatusQuietTurns: clampInt(
            s.liveStatusQuietTurns,
            DEFAULT_GLOBAL_UX_SETTINGS.liveStatusQuietTurns,
            1,
            20,
        ),
        commGuideDismissed: s.commGuideDismissed === true,
        socialFeedEnabled: s.socialFeedEnabled === true,
        socialFeedSyncWorldbook: s.socialFeedSyncWorldbook === true,
        socialFeedMaxCount: clampInt(
            s.socialFeedMaxCount,
            DEFAULT_GLOBAL_UX_SETTINGS.socialFeedMaxCount,
            1,
            200,
        ),
    };
}

function globalSettingsEqual(a, b) {
    for (const key of GLOBAL_SETTING_KEYS) {
        if (a[key] !== b[key]) return false;
    }
    return true;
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
        if (rawChatUx && typeof rawChatUx === 'object' && !Array.isArray(rawChatUx)) {
            return normalizeGlobalSettings(rawChatUx);
        }
        const legacy = readLegacyGlobalSettingsReadOnly(ctx);
        if (legacy) return { ...legacy };
        return { ...DEFAULT_GLOBAL_UX_SETTINGS };
    }
    return fallbackGlobalSettings ? { ...fallbackGlobalSettings } : { ...DEFAULT_GLOBAL_UX_SETTINGS };
}

export function updateGlobalUxSettings(patch = {}) {
    const prev = getGlobalUxSettings();
    const safePatch = patch && typeof patch === 'object' ? patch : {};
    const next = normalizeGlobalSettings({ ...prev, ...safePatch });
    if (globalSettingsEqual(prev, next)) {
        return { ...prev };
    }

    const ctx = getHostExtensionContext();
    if (ctx) {
        let yuziBucket = ctx.extensionSettings[EXTENSION_SETTINGS_NAMESPACE];
        if (!yuziBucket || typeof yuziBucket !== 'object' || Array.isArray(yuziBucket)) {
            yuziBucket = {};
            ctx.extensionSettings[EXTENSION_SETTINGS_NAMESPACE] = yuziBucket;
        }
        yuziBucket[CHAT_UX_KEY] = { ...next };
        // 同步写入主线 settings.js（含 appearanceContext 影子副本），防止其他设置保存时冲掉 chatUx
        let persistedViaMainline = false;
        try {
            if (typeof savePhoneSetting === 'function' && savePhoneSetting(CHAT_UX_KEY, { ...next })) {
                flushPhoneSettingsSave?.();
                persistedViaMainline = true;
            }
        } catch { /* fallback below */ }
        if (!persistedViaMainline) {
            try {
                ctx.saveSettingsDebounced?.();
            } catch { /* ignore */ }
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

function createEmptyScopeBucket() {
    return {
        convPrefs: {},
        convActivity: {},
        presence: {},
        callRecords: {},
        lineThemeId: DEFAULT_LINE_THEME_ID,
        bookmarks: [],
        reactions: {},
        socialPosts: [],
    };
}

function normalizeSocialPostComment(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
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
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const text = asText(raw.text, 2000);
    const imageDesc = asText(raw.imageDesc, 400);
    const generatedImagePath = asText(raw.generatedImagePath, 2048);
    if (!text && !imageDesc && !generatedImagePath) return null;

    const likes = [];
    const seenLikes = new Set();
    if (Array.isArray(raw.likes)) {
        for (const item of raw.likes) {
            const name = asText(item, 120);
            if (!name || seenLikes.has(name)) continue;
            seenLikes.add(name);
            likes.push(name);
            if (likes.length >= MAX_SOCIAL_POST_LIKES) break;
        }
    }

    const comments = [];
    const seenCommentIds = new Set();
    if (Array.isArray(raw.comments)) {
        for (const item of raw.comments) {
            const comment = normalizeSocialPostComment(item);
            if (!comment || seenCommentIds.has(comment.id)) continue;
            seenCommentIds.add(comment.id);
            comments.push(comment);
            if (comments.length >= MAX_SOCIAL_POST_COMMENTS) break;
        }
    }

    const rawPlatform = asText(raw.platform, 32).toLowerCase();
    const platform = PLATFORM_IDS.has(rawPlatform) ? rawPlatform : 'wechat';
    const isSelf = raw.isSelf === true;

    return {
        postId: asText(raw.postId, 128) || createId('post'),
        platform,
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

function cloneSocialPost(post) {
    return {
        ...post,
        likes: Array.isArray(post.likes) ? [...post.likes] : [],
        comments: Array.isArray(post.comments) ? post.comments.map((c) => ({ ...c })) : [],
    };
}

function mergeSocialPosts(currentPosts = [], hydratedPosts = []) {
    const out = [];
    const seenIds = new Set();
    const pushIfNew = (item) => {
        if (!item || !item.postId || seenIds.has(item.postId)) return;
        seenIds.add(item.postId);
        out.push(cloneSocialPost(item));
    };
    for (const item of currentPosts) pushIfNew(item);
    for (const item of hydratedPosts) pushIfNew(item);
    out.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    if (out.length > MAX_SOCIAL_POSTS_PER_SCOPE) {
        out.length = MAX_SOCIAL_POSTS_PER_SCOPE;
    }
    return out;
}

function normalizeLineThemeId(value) {
    const id = asText(value, 32);
    return VALID_LINE_THEME_IDS.has(id) ? id : DEFAULT_LINE_THEME_ID;
}

function normalizeBookmarkItem(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const isMemo = raw.isMemo === true;
    const platform = asText(raw.platform, 32) || (isMemo ? 'line' : 'wechat');
    const messageId = isMemo ? '' : asText(raw.messageId, 256);
    const content = asText(raw.content, 2000);
    if (isMemo && !content) return null;
    if (!isMemo && !messageId) return null;
    return {
        id: asText(raw.id, 128) || createId(isMemo ? 'memo' : 'bm'),
        platform,
        conversationId: isMemo ? '' : asText(raw.conversationId, 256),
        conversationTitle: asText(raw.conversationTitle, 120)
            || (isMemo ? (platform === 'line' ? 'Keep 随手记' : '个人笔记') : '聊天记录'),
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
    const pushIfNew = (item) => {
        if (!item || out.length >= MAX_BOOKMARKS_PER_SCOPE) return;
        if (seenIds.has(item.id)) return;
        if (!item.isMemo) {
            const msgKey = `${item.platform}\0${item.messageId}`;
            if (seenMsgKeys.has(msgKey)) return;
            seenMsgKeys.add(msgKey);
        }
        seenIds.add(item.id);
        out.push({ ...item });
    };
    for (const item of currentList) pushIfNew(item);
    for (const item of hydratedList) pushIfNew(item);
    return out;
}

function normalizeConvPrefsEntry(raw) {
    return {
        pinned: raw?.pinned === true,
        muted: raw?.muted === true,
        favorite: raw?.favorite === true,
        waWallpaperId: asText(raw?.waWallpaperId, 64),
        ktBgId: asText(raw?.ktBgId, 64),
        customPhone: raw?.customPhone === undefined ? '' : String(raw.customPhone ?? '').slice(0, 64),
        unreadOverride: typeof raw?.unreadOverride === 'boolean' ? raw.unreadOverride : null,
    };
}

function isConvPrefsDefault(entry) {
    return entry.pinned === false
        && entry.muted === false
        && entry.favorite === false
        && entry.waWallpaperId === ''
        && entry.ktBgId === ''
        && entry.customPhone === ''
        && entry.unreadOverride === null;
}

function convPrefsEqual(a, b) {
    return a.pinned === b.pinned
        && a.muted === b.muted
        && a.favorite === b.favorite
        && a.waWallpaperId === b.waWallpaperId
        && a.ktBgId === b.ktBgId
        && a.customPhone === b.customPhone
        && a.unreadOverride === b.unreadOverride;
}

function normalizeActivityEntry(raw) {
    return {
        arrivedFloor: nullableNonNegInt(raw?.arrivedFloor),
        arrivedStoryTime: asText(raw?.arrivedStoryTime, 64),
        readUnrepliedFloor: nullableNonNegInt(raw?.readUnrepliedFloor),
        readUnrepliedMentionedSelf: raw?.readUnrepliedMentionedSelf === true,
        deferredFloor: nullableNonNegInt(raw?.deferredFloor),
        lastOnlineReplyAt: Number(raw?.lastOnlineReplyAt) || 0,
        lastOnlineReplyFloor: nullableNonNegInt(raw?.lastOnlineReplyFloor),
    };
}

function isActivityDefault(entry) {
    return entry.arrivedFloor === null
        && entry.arrivedStoryTime === ''
        && entry.readUnrepliedFloor === null
        && entry.readUnrepliedMentionedSelf === false
        && entry.deferredFloor === null
        && entry.lastOnlineReplyAt === 0
        && entry.lastOnlineReplyFloor === null;
}

function activityEqual(a, b) {
    return a.arrivedFloor === b.arrivedFloor
        && a.arrivedStoryTime === b.arrivedStoryTime
        && a.readUnrepliedFloor === b.readUnrepliedFloor
        && a.readUnrepliedMentionedSelf === b.readUnrepliedMentionedSelf
        && a.deferredFloor === b.deferredFloor
        && a.lastOnlineReplyAt === b.lastOnlineReplyAt
        && a.lastOnlineReplyFloor === b.lastOnlineReplyFloor;
}

function normalizeDeferredEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
        statusText: asText(raw.statusText, 64) || '忙碌中',
        reason: asText(raw.reason, 200),
        createdAtFloor: Math.max(0, Math.trunc(Number(raw.createdAtFloor) || 0)),
        unlockAtFloor: Math.max(0, Math.trunc(Number(raw.unlockAtFloor) || 0)),
        createdAtMs: Number(raw.createdAtMs) || Date.now(),
    };
}

function normalizePresenceEntry(raw) {
    return {
        status: VALID_PRESENCE_STATUSES.has(raw?.status) ? raw.status : 'online',
        statusText: asText(raw?.statusText, 64),
        lastSeenTime: asText(raw?.lastSeenTime, 64),
        readUpToSeq: Math.max(0, Math.trunc(Number(raw?.readUpToSeq) || 0)),
        deliveredUpToSeq: Math.max(0, Math.trunc(Number(raw?.deliveredUpToSeq) || 0)),
        deferred: normalizeDeferredEntry(raw?.deferred),
        updatedAt: Number(raw?.updatedAt) || 0,
    };
}

function isPresenceDefault(entry) {
    return entry.status === 'online'
        && entry.statusText === ''
        && entry.lastSeenTime === ''
        && entry.readUpToSeq === 0
        && entry.deliveredUpToSeq === 0
        && entry.deferred === null;
}

function deferredEqual(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.statusText === b.statusText
        && a.reason === b.reason
        && a.createdAtFloor === b.createdAtFloor
        && a.unlockAtFloor === b.unlockAtFloor;
}

function presenceMeaningfullyEqual(a, b) {
    return a.status === b.status
        && a.statusText === b.statusText
        && a.lastSeenTime === b.lastSeenTime
        && a.readUpToSeq === b.readUpToSeq
        && a.deliveredUpToSeq === b.deliveredUpToSeq
        && deferredEqual(a.deferred, b.deferred);
}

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
                sender: asText(l?.sender, 120),
                isSelf: l?.isSelf === true,
                text: asText(l?.text, 1000),
                time: asText(l?.time, 32),
            })).filter((l) => l.text)
            : [],
    };
}

function cloneCallRecord(rec) {
    return {
        ...rec,
        transcript: Array.isArray(rec.transcript) ? rec.transcript.map((l) => ({ ...l })) : [],
    };
}

export function normalizeScopeBucket(raw) {
    const out = createEmptyScopeBucket();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;

    if (raw.convPrefs && typeof raw.convPrefs === 'object' && !Array.isArray(raw.convPrefs)) {
        for (const [rawCid, val] of Object.entries(raw.convPrefs)) {
            const cid = asText(rawCid, 256);
            if (!cid || !val || typeof val !== 'object') continue;
            const entry = normalizeConvPrefsEntry(val);
            if (!isConvPrefsDefault(entry)) out.convPrefs[cid] = entry;
        }
    }

    if (raw.convActivity && typeof raw.convActivity === 'object' && !Array.isArray(raw.convActivity)) {
        for (const [rawCid, val] of Object.entries(raw.convActivity)) {
            const cid = asText(rawCid, 256);
            if (!cid || !val || typeof val !== 'object') continue;
            const entry = normalizeActivityEntry(val);
            if (!isActivityDefault(entry)) out.convActivity[cid] = entry;
        }
    }

    if (raw.presence && typeof raw.presence === 'object' && !Array.isArray(raw.presence)) {
        for (const [rawCid, val] of Object.entries(raw.presence)) {
            const cid = asText(rawCid, 256);
            if (!cid || !val || typeof val !== 'object') continue;
            const entry = normalizePresenceEntry(val);
            if (!isPresenceDefault(entry)) out.presence[cid] = entry;
        }
    }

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
        const seenIds = new Set();
        const seenMsgKeys = new Set();
        for (const item of raw.bookmarks) {
            const normalized = normalizeBookmarkItem(item);
            if (!normalized) continue;
            if (seenIds.has(normalized.id)) continue;
            if (!normalized.isMemo) {
                const msgKey = `${normalized.platform}\0${normalized.messageId}`;
                if (seenMsgKeys.has(msgKey)) continue;
                seenMsgKeys.add(msgKey);
            }
            seenIds.add(normalized.id);
            out.bookmarks.push(normalized);
            if (out.bookmarks.length >= MAX_BOOKMARKS_PER_SCOPE) break;
        }
    }

    if (raw.reactions && typeof raw.reactions === 'object' && !Array.isArray(raw.reactions)) {
        for (const [rawMid, list] of Object.entries(raw.reactions)) {
            const mid = asText(rawMid, 256);
            if (!mid || !Array.isArray(list)) continue;
            const seen = new Set();
            const cleaned = [];
            for (const rawEmoji of list) {
                const em = asText(rawEmoji, 16);
                if (!em || seen.has(em)) continue;
                seen.add(em);
                cleaned.push(em);
            }
            if (cleaned.length > 0) {
                out.reactions[mid] = cleaned;
            }
        }
    }

    if (Array.isArray(raw.socialPosts)) {
        const seenPostIds = new Set();
        for (const item of raw.socialPosts) {
            const post = normalizeSocialPost(item);
            if (!post || seenPostIds.has(post.postId)) continue;
            seenPostIds.add(post.postId);
            out.socialPosts.push(post);
            if (out.socialPosts.length >= MAX_SOCIAL_POSTS_PER_SCOPE) break;
        }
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
    if (normalized.lineThemeId && normalized.lineThemeId !== DEFAULT_LINE_THEME_ID) {
        out.lineThemeId = normalized.lineThemeId;
    }
    if (normalized.bookmarks.length > 0) {
        out.bookmarks = normalized.bookmarks.map((item) => ({ ...item }));
    }
    const reactionEntries = Object.entries(normalized.reactions)
        .filter(([, list]) => Array.isArray(list) && list.length > 0);
    if (reactionEntries.length > 0) {
        out.reactions = Object.fromEntries(reactionEntries.map(([mid, list]) => [mid, [...list]]));
    }
    if (normalized.socialPosts.length > 0) {
        out.socialPosts = normalized.socialPosts.map(cloneSocialPost);
    }
    return out;
}

export function isScopeStateEmpty(bucket) {
    if (!bucket || typeof bucket !== 'object') return true;
    const hasCustomLineTheme = normalizeLineThemeId(bucket.lineThemeId) !== DEFAULT_LINE_THEME_ID;
    const hasBookmarks = Array.isArray(bucket.bookmarks) && bucket.bookmarks.length > 0;
    const hasReactions = Boolean(
        bucket.reactions
        && typeof bucket.reactions === 'object'
        && !Array.isArray(bucket.reactions)
        && Object.values(bucket.reactions).some((list) => Array.isArray(list) && list.length > 0),
    );
    const hasSocialPosts = Array.isArray(bucket.socialPosts) && bucket.socialPosts.length > 0;
    return Object.keys(bucket.convPrefs || {}).length === 0
        && Object.keys(bucket.convActivity || {}).length === 0
        && Object.keys(bucket.presence || {}).length === 0
        && Object.keys(bucket.callRecords || {}).length === 0
        && !hasCustomLineTheme
        && !hasBookmarks
        && !hasReactions
        && !hasSocialPosts;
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
    if (inFlightFlushes.has(key)) {
        return inFlightFlushes.get(key);
    }
    dirtyScopes.delete(key);
    const bucket = cachedScopes.get(key);
    const isEmpty = !bucket || isScopeStateEmpty(bucket);
    if (isEmpty) {
        cachedScopes.delete(key);
    }
    const store = attachedStore;
    if (!store) {
        return Promise.resolve();
    }

    const versionAtStart = scopeVersions.get(key) || 0;
    const run = (async () => {
        if (isEmpty) {
            if (typeof store.deleteUxScope === 'function') {
                await store.deleteUxScope(key);
            }
            if ((scopeVersions.get(key) || 0) === versionAtStart) {
                persistedScopes.delete(key);
            }
        } else {
            const snapshot = serializeScopeBucket(bucket);
            if (typeof store.writeUxScope === 'function') {
                await store.writeUxScope(key, snapshot);
                persistedScopes.add(key);
            }
        }
    })().finally(() => {
        if (inFlightFlushes.get(key) === run) {
            inFlightFlushes.delete(key);
        }
    });

    inFlightFlushes.set(key, run);
    return run;
}

function markScopeDirty(scopeId, reason = 'update') {
    const key = normalizeScopeId(scopeId);
    bumpScopeVersion(key);
    const bucket = cachedScopes.get(key);
    const isEmpty = !bucket || isScopeStateEmpty(bucket);

    if (isEmpty) {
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
    const timer = setTimeout(() => {
        debounceTimers.delete(key);
        void persistScopeNow(key).catch(() => {});
    }, WRITE_DEBOUNCE_MS);
    debounceTimers.set(key, timer);
    notifyScopeListeners(key, reason);
}

// ---------- Store Lifecycle ----------

export function attachUxStateStore(stateStore) {
    const nextStore = stateStore && typeof stateStore === 'object' ? stateStore : null;
    if (attachedStore !== nextStore) {
        hydratedScopes.clear();
    }
    attachedStore = nextStore;
    return attachedStore;
}

export async function hydrateUxScope(scopeId) {
    const rawKey = asText(scopeId, 512);
    if (!rawKey) return createEmptyScopeBucket();
    const key = normalizeScopeId(rawKey);
    const store = attachedStore;
    if (
        !store
        || typeof store.readUxScope !== 'function'
        || hydratedScopes.has(key)
        || dirtyScopes.has(key)
        || debounceTimers.has(key)
        || inFlightFlushes.has(key)
    ) {
        const existing = cachedScopes.get(key);
        return existing ? clone(existing) : createEmptyScopeBucket();
    }

    const versionBefore = scopeVersions.get(key) || 0;
    const raw = await store.readUxScope(key);
    const versionAfter = scopeVersions.get(key) || 0;
    hydratedScopes.add(key);

    // If scope was deleted or mutated locally while read was in flight, merge safely
    const hydrated = normalizeScopeBucket(raw);
    const hydratedEmpty = isScopeStateEmpty(hydrated);

    if (versionAfter !== versionBefore || dirtyScopes.has(key) || debounceTimers.has(key)) {
        const current = cachedScopes.get(key);
        if (!current) {
            // Deleted while reading — honor local deletion
            return createEmptyScopeBucket();
        }
        if (!hydratedEmpty) {
            persistedScopes.add(key);
            const merged = {
                convPrefs: { ...hydrated.convPrefs, ...current.convPrefs },
                convActivity: { ...hydrated.convActivity, ...current.convActivity },
                presence: { ...hydrated.presence, ...current.presence },
                callRecords: { ...hydrated.callRecords, ...current.callRecords },
                lineThemeId: current.lineThemeId !== DEFAULT_LINE_THEME_ID
                    ? current.lineThemeId
                    : hydrated.lineThemeId,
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
    if (priorFlush) {
        try { await priorFlush; } catch { /* ignore */ }
    }
    const store = attachedStore;
    if (store && typeof store.deleteUxScope === 'function') {
        await store.deleteUxScope(key);
    }
    if ((scopeVersions.get(key) || 0) === versionAtDelete) {
        persistedScopes.delete(key);
    }
}

export async function flushUxState() {
    while (debounceTimers.size > 0 || dirtyScopes.size > 0 || inFlightFlushes.size > 0) {
        const pendingKeys = new Set([...debounceTimers.keys(), ...dirtyScopes]);
        for (const key of pendingKeys) {
            cancelDebounceTimer(key);
        }
        if (!attachedStore) {
            dirtyScopes.clear();
            break;
        }
        const tasks = [];
        for (const key of pendingKeys) {
            tasks.push(persistScopeNow(key));
        }
        for (const running of inFlightFlushes.values()) {
            tasks.push(running);
        }
        if (tasks.length === 0) break;
        await Promise.all(tasks);
    }
}

export function resetUxStateForTest() {
    for (const timer of debounceTimers.values()) {
        clearTimeout(timer);
    }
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
        if (typeof globalThis.__YUZI_PREVIEW_STORY_FLOOR__ === 'number'
            && Number.isFinite(globalThis.__YUZI_PREVIEW_STORY_FLOOR__)) {
            return Math.max(0, Math.trunc(globalThis.__YUZI_PREVIEW_STORY_FLOOR__));
        }
        const ctx = globalThis.SillyTavern?.getContext?.() || globalThis.window?.getContext?.();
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

// ---------- Conversation Preferences ----------

export function getConvPrefs(scopeId, conversationId) {
    const cid = asText(conversationId, 256);
    const key = normalizeScopeId(scopeId);
    const raw = cid ? cachedScopes.get(key)?.convPrefs?.[cid] : null;
    return normalizeConvPrefsEntry(raw);
}

export function patchConvPrefs(scopeId, conversationId, patch = {}) {
    const cid = asText(conversationId, 256);
    if (!cid) return getConvPrefs(scopeId, '');
    const safePatch = patch && typeof patch === 'object' ? patch : {};
    const current = getConvPrefs(scopeId, cid);
    const next = {
        ...current,
        ...(Object.hasOwn(safePatch, 'pinned') ? { pinned: safePatch.pinned === true } : {}),
        ...(Object.hasOwn(safePatch, 'muted') ? { muted: safePatch.muted === true } : {}),
        ...(Object.hasOwn(safePatch, 'favorite') ? { favorite: safePatch.favorite === true } : {}),
        ...(Object.hasOwn(safePatch, 'waWallpaperId') ? { waWallpaperId: asText(safePatch.waWallpaperId, 64) } : {}),
        ...(Object.hasOwn(safePatch, 'ktBgId') ? { ktBgId: asText(safePatch.ktBgId, 64) } : {}),
        ...(Object.hasOwn(safePatch, 'customPhone')
            ? { customPhone: String(safePatch.customPhone ?? '').slice(0, 64) }
            : {}),
        ...(Object.hasOwn(safePatch, 'unreadOverride')
            ? { unreadOverride: typeof safePatch.unreadOverride === 'boolean' ? safePatch.unreadOverride : null }
            : {}),
    };
    if (convPrefsEqual(current, next)) return current;

    const key = normalizeScopeId(scopeId);
    if (isConvPrefsDefault(next)) {
        const existing = cachedScopes.get(key);
        if (existing?.convPrefs && Object.hasOwn(existing.convPrefs, cid)) {
            delete existing.convPrefs[cid];
            markScopeDirty(key, 'conv-prefs');
        }
        return next;
    }

    const bucket = getOrCreateScopeBucket(key);
    bucket.convPrefs[cid] = next;
    markScopeDirty(key, 'conv-prefs');
    return { ...next };
}

// ---------- Conversation Activity (Zero-Overhead When Switches Are Off) ----------

function isActivityOrPresenceTrackingEnabled() {
    const ux = getGlobalUxSettings();
    return ux.pacingEnabled === true || ux.liveStatusWorldbookEnabled === true;
}

export function getConversationActivity(scopeId, conversationId) {
    const cid = asText(conversationId, 256);
    const key = normalizeScopeId(scopeId);
    const raw = cid ? cachedScopes.get(key)?.convActivity?.[cid] : null;
    return normalizeActivityEntry(raw);
}

export function patchConversationActivity(scopeId, conversationId, patch = {}) {
    const cid = asText(conversationId, 256);
    if (!cid) return getConversationActivity(scopeId, '');
    const safePatch = patch && typeof patch === 'object' ? patch : {};
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const hasStoredEntry = Boolean(existing?.convActivity && Object.hasOwn(existing.convActivity, cid));
    const current = getConversationActivity(key, cid);
    const next = {
        ...current,
        ...(Object.hasOwn(safePatch, 'arrivedFloor') ? { arrivedFloor: nullableNonNegInt(safePatch.arrivedFloor) } : {}),
        ...(Object.hasOwn(safePatch, 'arrivedStoryTime')
            ? { arrivedStoryTime: asText(safePatch.arrivedStoryTime, 64) }
            : {}),
        ...(Object.hasOwn(safePatch, 'readUnrepliedFloor')
            ? { readUnrepliedFloor: nullableNonNegInt(safePatch.readUnrepliedFloor) }
            : {}),
        ...(Object.hasOwn(safePatch, 'readUnrepliedMentionedSelf')
            ? { readUnrepliedMentionedSelf: safePatch.readUnrepliedMentionedSelf === true }
            : {}),
        ...(Object.hasOwn(safePatch, 'deferredFloor')
            ? { deferredFloor: nullableNonNegInt(safePatch.deferredFloor) }
            : {}),
        ...(Object.hasOwn(safePatch, 'lastOnlineReplyAt')
            ? { lastOnlineReplyAt: Number(safePatch.lastOnlineReplyAt) || 0 }
            : {}),
        ...(Object.hasOwn(safePatch, 'lastOnlineReplyFloor')
            ? { lastOnlineReplyFloor: nullableNonNegInt(safePatch.lastOnlineReplyFloor) }
            : {}),
    };

    if (!isActivityOrPresenceTrackingEnabled()) {
        // Switches OFF: zero overhead — never create/write activity; only allow pruning an existing entry to empty.
        if (hasStoredEntry && isActivityDefault(next)) {
            delete existing.convActivity[cid];
            markScopeDirty(key, 'conv-activity');
            return next;
        }
        return current;
    }

    if (activityEqual(current, next)) return current;

    if (isActivityDefault(next)) {
        if (hasStoredEntry) {
            delete existing.convActivity[cid];
            markScopeDirty(key, 'conv-activity');
        }
        return next;
    }

    const bucket = getOrCreateScopeBucket(key);
    bucket.convActivity[cid] = next;
    markScopeDirty(key, 'conv-activity');
    return { ...next };
}

export function listConversationActivities(scopeId) {
    const key = normalizeScopeId(scopeId);
    const raw = cachedScopes.get(key)?.convActivity;
    if (!raw) return {};
    const out = {};
    for (const cid of Object.keys(raw)) {
        out[cid] = normalizeActivityEntry(raw[cid]);
    }
    return out;
}

// ---------- Conversation Presence & Deferred Queue ----------

export function getConversationPresence(scopeId, conversationId) {
    const cid = asText(conversationId, 256);
    const key = normalizeScopeId(scopeId);
    const raw = cid ? cachedScopes.get(key)?.presence?.[cid] : null;
    return normalizePresenceEntry(raw);
}

export function patchConversationPresence(scopeId, conversationId, patch = {}) {
    const cid = asText(conversationId, 256);
    if (!cid) return getConversationPresence(scopeId, '');
    const safePatch = patch && typeof patch === 'object' ? patch : {};
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const hasStoredEntry = Boolean(existing?.presence && Object.hasOwn(existing.presence, cid));
    const current = getConversationPresence(key, cid);
    const next = {
        ...current,
        ...(Object.hasOwn(safePatch, 'status') && VALID_PRESENCE_STATUSES.has(safePatch.status)
            ? { status: safePatch.status }
            : {}),
        ...(Object.hasOwn(safePatch, 'statusText') ? { statusText: asText(safePatch.statusText, 64) } : {}),
        ...(Object.hasOwn(safePatch, 'lastSeenTime') ? { lastSeenTime: asText(safePatch.lastSeenTime, 64) } : {}),
        ...(Object.hasOwn(safePatch, 'readUpToSeq')
            ? { readUpToSeq: Math.max(0, Math.trunc(Number(safePatch.readUpToSeq) || 0)) }
            : {}),
        ...(Object.hasOwn(safePatch, 'deliveredUpToSeq')
            ? { deliveredUpToSeq: Math.max(0, Math.trunc(Number(safePatch.deliveredUpToSeq) || 0)) }
            : {}),
        ...(Object.hasOwn(safePatch, 'deferred')
            ? { deferred: normalizeDeferredEntry(safePatch.deferred) }
            : {}),
    };

    if (!isActivityOrPresenceTrackingEnabled()) {
        // Switches OFF: zero overhead — never persist new presence; only allow clearing an old deferred/stored entry.
        if (hasStoredEntry && Object.hasOwn(safePatch, 'deferred') && safePatch.deferred === null) {
            delete existing.presence[cid];
            markScopeDirty(key, 'presence');
            return normalizePresenceEntry(null);
        }
        return current;
    }

    if (presenceMeaningfullyEqual(current, next)) return current;

    if (isPresenceDefault(next)) {
        if (hasStoredEntry) {
            delete existing.presence[cid];
            markScopeDirty(key, 'presence');
        }
        return normalizePresenceEntry(null);
    }

    const stored = { ...next, updatedAt: Date.now() };
    const bucket = getOrCreateScopeBucket(key);
    bucket.presence[cid] = stored;
    markScopeDirty(key, 'presence');
    return normalizePresenceEntry(stored);
}

export function listDeferredConversations(scopeId) {
    const key = normalizeScopeId(scopeId);
    const map = cachedScopes.get(key)?.presence;
    if (!map) return [];
    const out = [];
    for (const [conversationId, raw] of Object.entries(map)) {
        if (raw?.deferred) {
            out.push({ conversationId, presence: normalizePresenceEntry(raw) });
        }
    }
    return out;
}

// ---------- Call Records & Transcripts ----------

export function saveCallRecord(scopeId, record = {}) {
    const key = normalizeScopeId(scopeId);
    const normalized = normalizeCallRecord(record);
    const bucket = getOrCreateScopeBucket(key);
    // Re-insert so newer saves stay at tail for deterministic same-ms ordering
    if (Object.hasOwn(bucket.callRecords, normalized.callId)) {
        delete bucket.callRecords[normalized.callId];
    }
    bucket.callRecords[normalized.callId] = normalized;

    const ids = Object.keys(bucket.callRecords);
    if (ids.length > MAX_CALL_RECORDS_PER_SCOPE) {
        const sortedOldest = ids
            .map((id, idx) => ({ id, createdAt: Number(bucket.callRecords[id]?.createdAt) || 0, idx }))
            .sort((a, b) => (a.createdAt - b.createdAt) || (a.idx - b.idx));
        const excess = ids.length - MAX_CALL_RECORDS_PER_SCOPE;
        for (let i = 0; i < excess; i += 1) {
            delete bucket.callRecords[sortedOldest[i].id];
        }
    }

    markScopeDirty(key, 'call-record');
    return cloneCallRecord(normalized);
}

export function getCallRecord(scopeId, callId) {
    const id = asText(callId, 128);
    if (!id) return null;
    const key = normalizeScopeId(scopeId);
    const found = cachedScopes.get(key)?.callRecords?.[id];
    return found ? cloneCallRecord(found) : null;
}

export function listCallRecords(scopeId, conversationId = '') {
    const key = normalizeScopeId(scopeId);
    const map = cachedScopes.get(key)?.callRecords;
    if (!map) return [];
    const all = Object.values(map)
        .reverse()
        .sort((a, b) => (Number(b?.createdAt) || 0) - (Number(a?.createdAt) || 0));
    const filter = asText(conversationId, 256);
    if (!filter) return all.map(cloneCallRecord);
    const byConv = all.filter((c) => c.conversationId === filter);
    if (byConv.length > 0 || !PLATFORM_IDS.has(filter)) {
        return byConv.map(cloneCallRecord);
    }
    return all.filter((c) => c.platform === filter).map(cloneCallRecord);
}

export function summarizeCallRecordById(scopeId, callId, { maxLines = 2, maxCharsPerLine = 32 } = {}) {
    const rec = getCallRecord(scopeId, callId);
    if (!rec || rec.status !== 'answered' || !Array.isArray(rec.transcript) || !rec.transcript.length) return '';
    const parts = rec.transcript
        .slice(-Math.max(1, maxLines))
        .map((line) => {
            const who = line.isSelf ? '主角' : (asText(line.sender, 40) || asText(rec.contactName, 40) || '对方');
            const body = asText(line.text, maxCharsPerLine);
            return body ? `${who}：${body}` : '';
        })
        .filter(Boolean);
    return parts.join(' / ');
}

// ---------- LINE Theme (Per-Scope, Persisted Lazily in ux_scopes) ----------

export function getLineThemeId(scopeId) {
    const key = normalizeScopeId(scopeId);
    const stored = cachedScopes.get(key)?.lineThemeId;
    return normalizeLineThemeId(stored);
}

export function setLineThemeId(scopeId, themeId) {
    const valid = normalizeLineThemeId(themeId);
    const key = normalizeScopeId(scopeId);
    const current = getLineThemeId(key);
    if (current === valid) return valid;

    if (valid === DEFAULT_LINE_THEME_ID) {
        const existing = cachedScopes.get(key);
        if (existing) {
            existing.lineThemeId = DEFAULT_LINE_THEME_ID;
            markScopeDirty(key, 'line-theme');
        }
        return valid;
    }

    const bucket = getOrCreateScopeBucket(key);
    bucket.lineThemeId = valid;
    markScopeDirty(key, 'line-theme');
    return valid;
}

// ---------- Bookmarks / Keep / Starred (Per-Scope, Persisted Lazily in ux_scopes) ----------

export function listBookmarks(scopeId, platform = '') {
    const key = normalizeScopeId(scopeId);
    const list = cachedScopes.get(key)?.bookmarks;
    if (!Array.isArray(list) || !list.length) return [];
    const filter = asText(platform, 32);
    return (filter ? list.filter((item) => item.platform === filter) : list).map((item) => ({ ...item }));
}

export function isMessageBookmarked(scopeId, messageId, platform = '') {
    const mid = asText(messageId, 256);
    if (!mid) return false;
    const key = normalizeScopeId(scopeId);
    const list = cachedScopes.get(key)?.bookmarks;
    if (!Array.isArray(list) || !list.length) return false;
    const filter = asText(platform, 32);
    return list.some((item) => item.messageId === mid && (!filter || item.platform === filter));
}

export function toggleMessageBookmark(scopeId, entry = {}) {
    const mid = asText(entry?.messageId, 256);
    const platform = asText(entry?.platform, 32) || 'wechat';
    if (!mid) return { saved: false, item: null };
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const idx = Array.isArray(existing?.bookmarks)
        ? existing.bookmarks.findIndex((item) => item.messageId === mid && item.platform === platform)
        : -1;
    if (idx >= 0) {
        const [removed] = existing.bookmarks.splice(idx, 1);
        markScopeDirty(key, 'bookmarks');
        return { saved: false, item: { ...removed } };
    }
    const bucket = getOrCreateScopeBucket(key);
    const item = {
        id: createId('bm'),
        platform,
        conversationId: asText(entry?.conversationId, 256),
        conversationTitle: asText(entry?.conversationTitle, 120) || '聊天记录',
        messageId: mid,
        senderName: asText(entry?.senderName, 120) || '好友',
        content: asText(entry?.content, 2000),
        storyTime: asText(entry?.storyTime, 64),
        isMemo: false,
        createdAt: Date.now(),
    };
    bucket.bookmarks.unshift(item);
    if (bucket.bookmarks.length > MAX_BOOKMARKS_PER_SCOPE) {
        bucket.bookmarks.length = MAX_BOOKMARKS_PER_SCOPE;
    }
    markScopeDirty(key, 'bookmarks');
    return { saved: true, item: { ...item } };
}

export function addKeepMemo(scopeId, content, platform = 'line') {
    const text = asText(content, 2000);
    if (!text) return null;
    const key = normalizeScopeId(scopeId);
    const normalizedPlatform = asText(platform, 32) || 'line';
    const bucket = getOrCreateScopeBucket(key);
    const item = {
        id: createId('memo'),
        platform: normalizedPlatform,
        conversationId: '',
        conversationTitle: normalizedPlatform === 'line' ? 'Keep 随手记' : '个人笔记',
        messageId: '',
        senderName: '我',
        content: text,
        storyTime: '',
        isMemo: true,
        createdAt: Date.now(),
    };
    bucket.bookmarks.unshift(item);
    if (bucket.bookmarks.length > MAX_BOOKMARKS_PER_SCOPE) {
        bucket.bookmarks.length = MAX_BOOKMARKS_PER_SCOPE;
    }
    markScopeDirty(key, 'bookmarks');
    return { ...item };
}

export function removeBookmarkById(scopeId, bookmarkId) {
    const id = asText(bookmarkId, 128);
    if (!id) return false;
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    if (!bucket || !Array.isArray(bucket.bookmarks)) return false;
    const idx = bucket.bookmarks.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    bucket.bookmarks.splice(idx, 1);
    markScopeDirty(key, 'bookmarks');
    return true;
}

// ---------- Message Emoji Reactions (Per-Scope, Persisted Lazily in ux_scopes) ----------

export function getMessageReactions(scopeId, messageId) {
    const mid = asText(messageId, 256);
    if (!mid) return [];
    const key = normalizeScopeId(scopeId);
    const list = cachedScopes.get(key)?.reactions?.[mid];
    return Array.isArray(list) ? [...list] : [];
}

export function toggleMessageReaction(scopeId, messageId, emoji) {
    const mid = asText(messageId, 256);
    const em = asText(emoji, 16);
    if (!mid || !em) return [];
    const key = normalizeScopeId(scopeId);
    const existing = cachedScopes.get(key);
    const prev = Array.isArray(existing?.reactions?.[mid]) ? existing.reactions[mid] : [];
    const cur = [...prev];
    const idx = cur.indexOf(em);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(em);

    if (cur.length > 0) {
        const bucket = getOrCreateScopeBucket(key);
        bucket.reactions[mid] = [...cur];
    } else if (existing?.reactions && Object.hasOwn(existing.reactions, mid)) {
        delete existing.reactions[mid];
    }

    markScopeDirty(key, 'reactions');
    return cur;
}

// ---------- Social Feed Posts (Per-Scope, Persisted Lazily in ux_scopes) ----------

export function listSocialPosts(scopeId, platform = '') {
    const key = normalizeScopeId(scopeId);
    const list = cachedScopes.get(key)?.socialPosts;
    if (!Array.isArray(list) || !list.length) return [];
    const filter = asText(platform, 32).toLowerCase();
    const filtered = filter ? list.filter((post) => post.platform === filter) : list;
    return filtered.map(cloneSocialPost);
}

export function getSocialPost(scopeId, postId) {
    const id = asText(postId, 128);
    if (!id) return null;
    const key = normalizeScopeId(scopeId);
    const list = cachedScopes.get(key)?.socialPosts;
    if (!Array.isArray(list) || !list.length) return null;
    const found = list.find((post) => post.postId === id);
    return found ? cloneSocialPost(found) : null;
}

export function addSocialPost(scopeId, postInput = {}) {
    const post = normalizeSocialPost(postInput);
    if (!post) return null;
    const key = normalizeScopeId(scopeId);
    const bucket = getOrCreateScopeBucket(key);
    const existingIdx = bucket.socialPosts.findIndex((item) => item.postId === post.postId);
    if (existingIdx >= 0) {
        bucket.socialPosts.splice(existingIdx, 1);
    }
    bucket.socialPosts.unshift(post);
    if (bucket.socialPosts.length > MAX_SOCIAL_POSTS_PER_SCOPE) {
        bucket.socialPosts.length = MAX_SOCIAL_POSTS_PER_SCOPE;
    }
    markScopeDirty(key, 'social-posts');
    return cloneSocialPost(post);
}

export function deleteSocialPost(scopeId, postId) {
    const id = asText(postId, 128);
    if (!id) return false;
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    if (!bucket || !Array.isArray(bucket.socialPosts)) return false;
    const idx = bucket.socialPosts.findIndex((post) => post.postId === id);
    if (idx < 0) return false;
    bucket.socialPosts.splice(idx, 1);
    markScopeDirty(key, 'social-posts');
    return true;
}

export function toggleSocialPostLike(scopeId, postId, likerName, selfAliases = []) {
    const id = asText(postId, 128);
    const name = asText(likerName, 120);
    if (!id) return { liked: false, post: null };
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    const post = bucket?.socialPosts?.find((item) => item.postId === id);
    if (!post) return { liked: false, post: null };
    if (!name) return { liked: false, post: cloneSocialPost(post) };

    const aliasList = Array.isArray(selfAliases) ? selfAliases : [];
    const matchSet = new Set(
        [name, ...aliasList].map((item) => asText(item, 120)).filter(Boolean),
    );
    const hadAny = post.likes.some((existing) => matchSet.has(existing));
    if (hadAny) {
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
    const id = asText(postId, 128);
    if (!id) return null;
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    const post = bucket?.socialPosts?.find((item) => item.postId === id);
    if (!post) return null;

    const list = Array.isArray(names) ? names : [names];
    const existing = new Set(post.likes);
    let changed = false;
    for (const raw of list) {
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
    const id = asText(postId, 128);
    const cleanText = asText(text, 600);
    if (!id || !cleanText) return null;
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    const post = bucket?.socialPosts?.find((item) => item.postId === id);
    if (!post) return null;

    const comment = {
        id: createId('cmt'),
        authorName: asText(authorName, 120) || '好友',
        replyTo: asText(replyTo, 120),
        text: cleanText,
        storyTime: asText(storyTime, 64),
        createdAt: Date.now(),
    };
    post.comments.push(comment);
    if (post.comments.length > MAX_SOCIAL_POST_COMMENTS) {
        post.comments.splice(0, post.comments.length - MAX_SOCIAL_POST_COMMENTS);
    }
    markScopeDirty(key, 'social-posts');
    return cloneSocialPost(post);
}

export function updateSocialPostImage(scopeId, postId, imagePath) {
    const id = asText(postId, 128);
    if (!id) return null;
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    const post = bucket?.socialPosts?.find((item) => item.postId === id);
    if (!post) return null;

    const nextPath = asText(imagePath, 2048);
    if (post.generatedImagePath === nextPath) {
        return cloneSocialPost(post);
    }
    post.generatedImagePath = nextPath;
    markScopeDirty(key, 'social-posts');
    return cloneSocialPost(post);
}

export function clearSocialPosts(scopeId, platform = '') {
    const key = normalizeScopeId(scopeId);
    const bucket = cachedScopes.get(key);
    if (!bucket || !Array.isArray(bucket.socialPosts) || bucket.socialPosts.length === 0) return 0;

    const filter = asText(platform, 32).toLowerCase();
    if (!filter) {
        const removed = bucket.socialPosts.length;
        bucket.socialPosts = [];
        markScopeDirty(key, 'social-posts');
        return removed;
    }
    const before = bucket.socialPosts.length;
    bucket.socialPosts = bucket.socialPosts.filter((post) => post.platform !== filter);
    const removed = before - bucket.socialPosts.length;
    if (removed > 0) {
        markScopeDirty(key, 'social-posts');
    }
    return removed;
}

// ---------- Storage Telemetry & Test Verification ----------

export function getUxStorageStats(scopeId = '') {
    const rawKey = asText(scopeId, 512);
    const key = rawKey ? normalizeScopeId(rawKey) : '';
    const bucket = key ? cachedScopes.get(key) : null;
    const scopeRecordBytes = bucket && !isScopeStateEmpty(bucket)
        ? utf8ByteLength(JSON.stringify(serializeScopeBucket(bucket)))
        : 0;
    const hasPendingWrite = key
        ? Boolean(dirtyScopes.has(key) || debounceTimers.has(key) || inFlightFlushes.has(key))
        : Boolean(dirtyScopes.size > 0 || debounceTimers.size > 0 || inFlightFlushes.size > 0);

    const ctx = getHostExtensionContext();
    const rawChatUx = ctx?.extensionSettings?.[EXTENSION_SETTINGS_NAMESPACE]?.[CHAT_UX_KEY];
    const extSettingsChatUxBytes = rawChatUx && typeof rawChatUx === 'object'
        ? utf8ByteLength(JSON.stringify(rawChatUx))
        : 0;
    const legacyExtKeyPresent = Boolean(
        ctx?.extensionSettings
        && Object.hasOwn(ctx.extensionSettings, LEGACY_EXTENSION_UX_NAMESPACE)
        && ctx.extensionSettings[LEGACY_EXTENSION_UX_NAMESPACE] !== undefined,
    );

    return {
        scopeRecordBytes,
        hasPendingWrite,
        extSettingsChatUxBytes,
        legacyExtKeyPresent,
    };
}
