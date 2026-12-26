/**
 * Scoped client-side persistence & shared state across all 5 messaging apps
 * (QQ / 微信 / LINE / WhatsApp / KakaoTalk).
 *
 * - Strictly isolated per SillyTavern chat `scopeId` so different saves never leak.
 * - Stores conversation preferences (pin / mute / favorite / theme / phone),
 *   unified bookmarks (微信收藏 / LINE Keep / WhatsApp 星标), emoji reactions,
 *   presence & realistic pacing state, social feed posts, and call transcripts.
 */

const EXTENSION_UX_NAMESPACE = 'yuzi_phone_multi_chat_ux';
const GLOBAL_STORAGE_KEY = 'yuzi-phone.multi-chat-ux.global.v1';
const SCOPE_STORAGE_PREFIX = 'yuzi-phone.multi-chat-ux.scope.v1::';

const memoryStorage = new Map();
const globalListeners = new Set();
const scopeListeners = new Map();

export const DEFAULT_GLOBAL_UX_SETTINGS = Object.freeze({
    pacingEnabled: false,
    socialFeedEnabled: true,
    socialFeedSyncWorldbook: false,
    socialFeedMaxCount: 30,
    socialFeedMaxTurns: 20,
    chatWorldbookMaxTurns: 0,
    commGuideDismissed: false,
    liveStatusWorldbookEnabled: false,
    liveStatusQuietTurns: 3,
    liveChatWindowMinutes: 10,
    dndMuted: false,
    notificationSoundEnabled: false,
});

export const LINE_THEME_PRESETS = Object.freeze([
    { id: 'sky', label: '经典 LINE 天蓝', accent: '#06C755', canvasBg: '#8CABD9', selfBubble: '#98E165', otherBubble: '#FFFFFF', dark: false },
    { id: 'sakura', label: '东京樱花粉', accent: '#E85A8F', canvasBg: '#F6DCE6', selfBubble: '#FFD4E5', otherBubble: '#FFFFFF', dark: false },
    { id: 'clean', label: '极简纯白', accent: '#06C755', canvasBg: '#F2F3F5', selfBubble: '#C8F4A6', otherBubble: '#FFFFFF', dark: false },
    { id: 'night', label: '极夜深海', accent: '#06C755', canvasBg: '#131A24', selfBubble: '#1F6F3D', otherBubble: '#222B37', dark: true },
]);

function getHostExtensionContext() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.() || globalThis.window?.getContext?.() || null;
        if (ctx && ctx.extensionSettings && typeof ctx.extensionSettings === 'object') return ctx;
    } catch { /* ignore */ }
    return null;
}

function getHostBucket(create = false) {
    const ctx = getHostExtensionContext();
    if (!ctx) return null;
    let bucket = ctx.extensionSettings[EXTENSION_UX_NAMESPACE];
    if ((!bucket || typeof bucket !== 'object') && create) {
        bucket = { entries: {} };
        ctx.extensionSettings[EXTENSION_UX_NAMESPACE] = bucket;
    }
    if (bucket && (!bucket.entries || typeof bucket.entries !== 'object') && create) {
        bucket.entries = {};
    }
    return bucket && typeof bucket === 'object' ? { ctx, entries: bucket.entries || null } : null;
}

function safeGetRaw(key) {
    try {
        const host = getHostBucket(false);
        if (host?.entries && Object.hasOwn(host.entries, key) && typeof host.entries[key] === 'string') {
            return host.entries[key];
        }
    } catch { /* ignore */ }
    return memoryStorage.has(key) ? memoryStorage.get(key) : null;
}

function safeSetRaw(key, value) {
    memoryStorage.set(key, value);
    try {
        const host = getHostBucket(true);
        if (host?.entries) {
            host.entries[key] = value;
            host.ctx.saveSettingsDebounced?.();
        }
    } catch { /* ignore */ }
}

function safeRemoveRaw(key) {
    memoryStorage.delete(key);
    try {
        const host = getHostBucket(false);
        if (host?.entries && Object.hasOwn(host.entries, key)) {
            delete host.entries[key];
            host.ctx.saveSettingsDebounced?.();
        }
    } catch { /* ignore */ }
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

function createId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeGlobalSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
        pacingEnabled: s.pacingEnabled === true,
        socialFeedEnabled: s.socialFeedEnabled !== false,
        socialFeedSyncWorldbook: s.socialFeedSyncWorldbook === true,
        socialFeedMaxCount: clampInt(s.socialFeedMaxCount, DEFAULT_GLOBAL_UX_SETTINGS.socialFeedMaxCount, 1, 200),
        socialFeedMaxTurns: clampInt(s.socialFeedMaxTurns, DEFAULT_GLOBAL_UX_SETTINGS.socialFeedMaxTurns, 0, 5000),
        chatWorldbookMaxTurns: clampInt(s.chatWorldbookMaxTurns, DEFAULT_GLOBAL_UX_SETTINGS.chatWorldbookMaxTurns, 0, 5000),
        commGuideDismissed: s.commGuideDismissed === true,
        liveStatusWorldbookEnabled: s.liveStatusWorldbookEnabled === true,
        liveStatusQuietTurns: clampInt(s.liveStatusQuietTurns, DEFAULT_GLOBAL_UX_SETTINGS.liveStatusQuietTurns, 1, 20),
        liveChatWindowMinutes: clampInt(s.liveChatWindowMinutes, DEFAULT_GLOBAL_UX_SETTINGS.liveChatWindowMinutes, 0, 60),
        dndMuted: s.dndMuted === true,
        notificationSoundEnabled: s.notificationSoundEnabled === true,
    };
}

function createEmptyScopeBucket() {
    return {
        version: 1,
        lineThemeId: 'sky',
        convPrefs: {},
        convActivity: {},
        bookmarks: [],
        reactions: {},
        presence: {},
        messageFloors: {},
        socialPosts: [],
        callRecords: [],
    };
}

function normalizeScopeBucket(raw) {
    const base = createEmptyScopeBucket();
    if (!raw || typeof raw !== 'object') return base;
    return {
        version: 1,
        lineThemeId: LINE_THEME_PRESETS.some((t) => t.id === raw.lineThemeId) ? raw.lineThemeId : 'sky',
        convPrefs: raw.convPrefs && typeof raw.convPrefs === 'object' && !Array.isArray(raw.convPrefs) ? raw.convPrefs : {},
        convActivity: raw.convActivity && typeof raw.convActivity === 'object' && !Array.isArray(raw.convActivity) ? raw.convActivity : {},
        bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : [],
        reactions: raw.reactions && typeof raw.reactions === 'object' && !Array.isArray(raw.reactions) ? raw.reactions : {},
        presence: raw.presence && typeof raw.presence === 'object' && !Array.isArray(raw.presence) ? raw.presence : {},
        messageFloors: raw.messageFloors && typeof raw.messageFloors === 'object' && !Array.isArray(raw.messageFloors) ? raw.messageFloors : {},
        socialPosts: Array.isArray(raw.socialPosts) ? raw.socialPosts : [],
        callRecords: Array.isArray(raw.callRecords) ? raw.callRecords : [],
    };
}

let cachedGlobal = null;
const cachedScopes = new Map();

function readScopeBucket(scopeId) {
    const key = normalizeScopeId(scopeId);
    if (cachedScopes.has(key)) return cachedScopes.get(key);
    let parsed = null;
    const raw = safeGetRaw(`${SCOPE_STORAGE_PREFIX}${key}`);
    if (raw) {
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
    }
    const bucket = normalizeScopeBucket(parsed);
    cachedScopes.set(key, bucket);
    return bucket;
}

function writeScopeBucket(scopeId, bucket, reason = 'update') {
    const key = normalizeScopeId(scopeId);
    cachedScopes.set(key, bucket);
    safeSetRaw(`${SCOPE_STORAGE_PREFIX}${key}`, JSON.stringify(bucket));
    const listeners = scopeListeners.get(key);
    if (listeners) {
        for (const fn of [...listeners]) {
            try { fn({ scopeId: key, reason }); } catch { /* isolate UI listener errors */ }
        }
    }
}

export function getGlobalUxSettings() {
    if (!cachedGlobal) {
        let parsed = null;
        const raw = safeGetRaw(GLOBAL_STORAGE_KEY);
        if (raw) {
            try { parsed = JSON.parse(raw); } catch { parsed = null; }
        }
        cachedGlobal = normalizeGlobalSettings(parsed);
    }
    return { ...cachedGlobal };
}

export function updateGlobalUxSettings(patch = {}) {
    const prev = getGlobalUxSettings();
    const next = normalizeGlobalSettings({ ...prev, ...(patch && typeof patch === 'object' ? patch : {}) });
    cachedGlobal = next;
    safeSetRaw(GLOBAL_STORAGE_KEY, JSON.stringify(next));
    for (const fn of [...globalListeners]) {
        try { fn({ prev, next }); } catch { /* ignore */ }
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

export function deleteScopeUxState(scopeId) {
    const key = normalizeScopeId(scopeId);
    cachedScopes.delete(key);
    safeRemoveRaw(`${SCOPE_STORAGE_PREFIX}${key}`);
}

// ---------- Story Floor Bridge ----------

export function getCurrentStoryFloor() {
    try {
        if (typeof globalThis.__YUZI_PREVIEW_STORY_FLOOR__ === 'number'
            && Number.isFinite(globalThis.__YUZI_PREVIEW_STORY_FLOOR__)) {
            return Math.max(0, Math.trunc(globalThis.__YUZI_PREVIEW_STORY_FLOOR__));
        }
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (Array.isArray(ctx?.chat)) {
            // Strictly count visible Story AI reply turns (excluding user, system, and hidden entries)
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

// ---------- Conversation Live Activity (for Anti-Hijack Worldbook Status & Active-Chat Guard) ----------

function nullableNonNegInt(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

export function getConversationActivity(scopeId, conversationId) {
    const cid = asText(conversationId, 256);
    const raw = cid ? readScopeBucket(scopeId).convActivity?.[cid] : null;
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

export function patchConversationActivity(scopeId, conversationId, patch = {}) {
    const cid = asText(conversationId, 256);
    if (!cid) return getConversationActivity(scopeId, '');
    const bucket = readScopeBucket(scopeId);
    if (!bucket.convActivity || typeof bucket.convActivity !== 'object') bucket.convActivity = {};
    const cur = getConversationActivity(scopeId, cid);
    const next = {
        ...cur,
        ...(Object.hasOwn(patch, 'arrivedFloor') ? { arrivedFloor: nullableNonNegInt(patch.arrivedFloor) } : {}),
        ...(Object.hasOwn(patch, 'arrivedStoryTime') ? { arrivedStoryTime: asText(patch.arrivedStoryTime, 64) } : {}),
        ...(Object.hasOwn(patch, 'readUnrepliedFloor') ? { readUnrepliedFloor: nullableNonNegInt(patch.readUnrepliedFloor) } : {}),
        ...(Object.hasOwn(patch, 'readUnrepliedMentionedSelf') ? { readUnrepliedMentionedSelf: patch.readUnrepliedMentionedSelf === true } : {}),
        ...(Object.hasOwn(patch, 'deferredFloor') ? { deferredFloor: nullableNonNegInt(patch.deferredFloor) } : {}),
        ...(Object.hasOwn(patch, 'lastOnlineReplyAt') ? { lastOnlineReplyAt: Number(patch.lastOnlineReplyAt) || 0 } : {}),
        ...(Object.hasOwn(patch, 'lastOnlineReplyFloor') ? { lastOnlineReplyFloor: nullableNonNegInt(patch.lastOnlineReplyFloor) } : {}),
    };
    bucket.convActivity[cid] = next;
    writeScopeBucket(scopeId, bucket, 'conv-activity');
    return next;
}

export function listConversationActivities(scopeId) {
    const raw = readScopeBucket(scopeId).convActivity || {};
    const out = {};
    for (const cid of Object.keys(raw)) {
        out[cid] = getConversationActivity(scopeId, cid);
    }
    return out;
}

export function recordMessageFloor(scopeId, messageId, floor = getCurrentStoryFloor()) {
    const mid = asText(messageId, 256);
    if (!mid) return;
    const bucket = readScopeBucket(scopeId);
    const normalizedFloor = Math.max(0, Math.trunc(Number(floor) || 0));
    if (bucket.messageFloors[mid] === normalizedFloor) return;
    bucket.messageFloors[mid] = normalizedFloor;
    // Keep map bounded to latest 4000 messageIds to avoid extensionSettings bloat
    const keys = Object.keys(bucket.messageFloors);
    if (keys.length > 4000) {
        keys.slice(0, keys.length - 3500).forEach((k) => { delete bucket.messageFloors[k]; });
    }
    writeScopeBucket(scopeId, bucket, 'message-floor');
}

export function getMessageFloor(scopeId, messageId) {
    const mid = asText(messageId, 256);
    if (!mid) return null;
    const bucket = readScopeBucket(scopeId);
    return Object.hasOwn(bucket.messageFloors, mid) ? Number(bucket.messageFloors[mid]) : null;
}

// ---------- Conversation Preferences & Themes ----------

export function getLineThemeId(scopeId) {
    return readScopeBucket(scopeId).lineThemeId || 'sky';
}

export function setLineThemeId(scopeId, themeId) {
    const valid = LINE_THEME_PRESETS.some((t) => t.id === themeId) ? themeId : 'sky';
    const bucket = readScopeBucket(scopeId);
    bucket.lineThemeId = valid;
    writeScopeBucket(scopeId, bucket, 'line-theme');
    return valid;
}

export function getConvPrefs(scopeId, conversationId) {
    const cid = asText(conversationId, 256);
    const raw = cid ? readScopeBucket(scopeId).convPrefs[cid] : null;
    return {
        pinned: raw?.pinned === true,
        muted: raw?.muted === true,
        favorite: raw?.favorite === true,
        waWallpaperId: asText(raw?.waWallpaperId, 64),
        ktBgId: asText(raw?.ktBgId, 64),
        customPhone: raw?.customPhone === undefined ? '' : String(raw.customPhone).slice(0, 64),
        unreadOverride: typeof raw?.unreadOverride === 'boolean' ? raw.unreadOverride : null,
    };
}

export function patchConvPrefs(scopeId, conversationId, patch = {}) {
    const cid = asText(conversationId, 256);
    if (!cid) return getConvPrefs(scopeId, '');
    const bucket = readScopeBucket(scopeId);
    const current = getConvPrefs(scopeId, cid);
    const next = {
        ...current,
        ...(Object.hasOwn(patch, 'pinned') ? { pinned: patch.pinned === true } : {}),
        ...(Object.hasOwn(patch, 'muted') ? { muted: patch.muted === true } : {}),
        ...(Object.hasOwn(patch, 'favorite') ? { favorite: patch.favorite === true } : {}),
        ...(Object.hasOwn(patch, 'waWallpaperId') ? { waWallpaperId: asText(patch.waWallpaperId, 64) } : {}),
        ...(Object.hasOwn(patch, 'ktBgId') ? { ktBgId: asText(patch.ktBgId, 64) } : {}),
        ...(Object.hasOwn(patch, 'customPhone') ? { customPhone: String(patch.customPhone ?? '').slice(0, 64) } : {}),
        ...(Object.hasOwn(patch, 'unreadOverride') ? {
            unreadOverride: typeof patch.unreadOverride === 'boolean' ? patch.unreadOverride : null,
        } : {}),
    };
    bucket.convPrefs[cid] = next;
    writeScopeBucket(scopeId, bucket, 'conv-prefs');
    return next;
}

// ---------- Unified Bookmarks (微信收藏 / LINE Keep / WhatsApp 星标) ----------

export function listBookmarks(scopeId, platform = '') {
    const list = readScopeBucket(scopeId).bookmarks;
    const filter = asText(platform, 32);
    return (filter ? list.filter((item) => item.platform === filter) : list).map((item) => ({ ...item }));
}

export function isMessageBookmarked(scopeId, messageId, platform = '') {
    const mid = asText(messageId, 256);
    if (!mid) return false;
    const filter = asText(platform, 32);
    return readScopeBucket(scopeId).bookmarks.some(
        (item) => item.messageId === mid && (!filter || item.platform === filter),
    );
}

export function toggleMessageBookmark(scopeId, entry = {}) {
    const mid = asText(entry.messageId, 256);
    const platform = asText(entry.platform, 32) || 'wechat';
    if (!mid) return { saved: false, item: null };
    const bucket = readScopeBucket(scopeId);
    const idx = bucket.bookmarks.findIndex((item) => item.messageId === mid && item.platform === platform);
    if (idx >= 0) {
        const [removed] = bucket.bookmarks.splice(idx, 1);
        writeScopeBucket(scopeId, bucket, 'bookmark');
        return { saved: false, item: removed };
    }
    const item = {
        id: createId('bm'),
        platform,
        conversationId: asText(entry.conversationId, 256),
        conversationTitle: asText(entry.conversationTitle, 120) || '聊天记录',
        messageId: mid,
        senderName: asText(entry.senderName, 120) || '好友',
        content: asText(entry.content, 2000),
        storyTime: asText(entry.storyTime, 64),
        isMemo: false,
        createdAt: Date.now(),
    };
    bucket.bookmarks.unshift(item);
    if (bucket.bookmarks.length > 300) bucket.bookmarks.length = 300;
    writeScopeBucket(scopeId, bucket, 'bookmark');
    return { saved: true, item };
}

export function addKeepMemo(scopeId, content, platform = 'line') {
    const text = asText(content, 2000);
    if (!text) return null;
    const bucket = readScopeBucket(scopeId);
    const item = {
        id: createId('memo'),
        platform: asText(platform, 32) || 'line',
        conversationId: '',
        conversationTitle: platform === 'line' ? 'Keep 随手记' : '个人笔记',
        messageId: '',
        senderName: '我',
        content: text,
        storyTime: '',
        isMemo: true,
        createdAt: Date.now(),
    };
    bucket.bookmarks.unshift(item);
    if (bucket.bookmarks.length > 300) bucket.bookmarks.length = 300;
    writeScopeBucket(scopeId, bucket, 'bookmark');
    return item;
}

export function removeBookmarkById(scopeId, bookmarkId) {
    const id = asText(bookmarkId, 128);
    if (!id) return false;
    const bucket = readScopeBucket(scopeId);
    const idx = bucket.bookmarks.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    bucket.bookmarks.splice(idx, 1);
    writeScopeBucket(scopeId, bucket, 'bookmark');
    return true;
}

// ---------- Persisted Message Emoji Reactions ----------

export function getMessageReactions(scopeId, messageId) {
    const mid = asText(messageId, 256);
    if (!mid) return [];
    const list = readScopeBucket(scopeId).reactions[mid];
    return Array.isArray(list) ? [...list] : [];
}

export function toggleMessageReaction(scopeId, messageId, emoji) {
    const mid = asText(messageId, 256);
    const em = asText(emoji, 16);
    if (!mid || !em) return [];
    const bucket = readScopeBucket(scopeId);
    const cur = Array.isArray(bucket.reactions[mid]) ? [...bucket.reactions[mid]] : [];
    const idx = cur.indexOf(em);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(em);
    if (cur.length) bucket.reactions[mid] = cur;
    else delete bucket.reactions[mid];
    writeScopeBucket(scopeId, bucket, 'reaction');
    return cur;
}

// ---------- Presence, Read Receipts & Deferred Reply State ----------

export function getConversationPresence(scopeId, conversationId) {
    const cid = asText(conversationId, 256);
    const raw = cid ? readScopeBucket(scopeId).presence[cid] : null;
    return {
        status: ['online', 'busy', 'away', 'offline', 'typing'].includes(raw?.status) ? raw.status : 'online',
        statusText: asText(raw?.statusText, 64),
        lastSeenTime: asText(raw?.lastSeenTime, 64),
        readUpToSeq: Math.max(0, Math.trunc(Number(raw?.readUpToSeq) || 0)),
        deliveredUpToSeq: Math.max(0, Math.trunc(Number(raw?.deliveredUpToSeq) || 0)),
        deferred: raw?.deferred && typeof raw.deferred === 'object' ? {
            statusText: asText(raw.deferred.statusText, 64) || '忙碌中',
            reason: asText(raw.deferred.reason, 200),
            createdAtFloor: Math.max(0, Math.trunc(Number(raw.deferred.createdAtFloor) || 0)),
            unlockAtFloor: Math.max(0, Math.trunc(Number(raw.deferred.unlockAtFloor) || 0)),
            createdAtMs: Number(raw.deferred.createdAtMs) || Date.now(),
        } : null,
        updatedAt: Number(raw?.updatedAt) || 0,
    };
}

export function patchConversationPresence(scopeId, conversationId, patch = {}) {
    const cid = asText(conversationId, 256);
    if (!cid) return getConversationPresence(scopeId, '');
    const bucket = readScopeBucket(scopeId);
    const current = getConversationPresence(scopeId, cid);
    const next = {
        ...current,
        ...(Object.hasOwn(patch, 'status') && ['online', 'busy', 'away', 'offline', 'typing'].includes(patch.status)
            ? { status: patch.status } : {}),
        ...(Object.hasOwn(patch, 'statusText') ? { statusText: asText(patch.statusText, 64) } : {}),
        ...(Object.hasOwn(patch, 'lastSeenTime') ? { lastSeenTime: asText(patch.lastSeenTime, 64) } : {}),
        ...(Object.hasOwn(patch, 'readUpToSeq') ? { readUpToSeq: Math.max(0, Math.trunc(Number(patch.readUpToSeq) || 0)) } : {}),
        ...(Object.hasOwn(patch, 'deliveredUpToSeq') ? { deliveredUpToSeq: Math.max(0, Math.trunc(Number(patch.deliveredUpToSeq) || 0)) } : {}),
        ...(Object.hasOwn(patch, 'deferred') ? { deferred: patch.deferred } : {}),
        updatedAt: Date.now(),
    };
    bucket.presence[cid] = next;
    writeScopeBucket(scopeId, bucket, 'presence');
    return next;
}

export function listDeferredConversations(scopeId) {
    const bucket = readScopeBucket(scopeId);
    const out = [];
    for (const [conversationId, raw] of Object.entries(bucket.presence || {})) {
        if (raw?.deferred) {
            out.push({ conversationId, presence: getConversationPresence(scopeId, conversationId) });
        }
    }
    return out;
}

// ---------- Social Feed Posts (微信朋友圈 / LINE VOOM / WhatsApp 动态) ----------

export function listSocialPosts(scopeId, platform = '') {
    const posts = readScopeBucket(scopeId).socialPosts;
    const filter = asText(platform, 32);
    return (filter ? posts.filter((p) => p.platform === filter) : posts)
        .map((p) => ({
            ...p,
            likes: Array.isArray(p.likes) ? [...p.likes] : [],
            comments: Array.isArray(p.comments) ? p.comments.map((c) => ({ ...c })) : [],
        }));
}

export function addSocialPost(scopeId, input = {}) {
    const text = asText(input.text, 2000);
    const imageDesc = asText(input.imageDesc, 400);
    if (!text && !imageDesc) return null;
    const bucket = readScopeBucket(scopeId);
    const post = {
        postId: asText(input.postId, 128) || createId('post'),
        platform: asText(input.platform, 32) || 'wechat',
        conversationId: asText(input.conversationId, 256),
        authorId: asText(input.authorId, 256) || (input.isSelf ? '__self__' : ''),
        authorName: asText(input.authorName, 120) || '我',
        authorAvatarAssetId: asText(input.authorAvatarAssetId, 256),
        isSelf: input.isSelf === true,
        text,
        imageDesc,
        generatedImagePath: asText(input.generatedImagePath, 2048),
        location: asText(input.location, 120),
        storyTime: asText(input.storyTime, 64),
        storyFloor: Number.isInteger(Number(input.storyFloor)) ? Number(input.storyFloor) : getCurrentStoryFloor(),
        createdAt: Number(input.createdAt) || Date.now(),
        likes: Array.isArray(input.likes) ? [...new Set(input.likes.map((x) => asText(x, 120)).filter(Boolean))] : [],
        comments: Array.isArray(input.comments) ? input.comments.map((c) => ({
            id: asText(c.id, 128) || createId('cmt'),
            authorName: asText(c.authorName, 120) || '好友',
            replyTo: asText(c.replyTo, 120),
            text: asText(c.text, 600),
            storyTime: asText(c.storyTime, 64),
            createdAt: Number(c.createdAt) || Date.now(),
        })).filter((c) => c.text) : [],
    };
    bucket.socialPosts.unshift(post);
    if (bucket.socialPosts.length > 200) bucket.socialPosts.length = 200;
    writeScopeBucket(scopeId, bucket, 'social-feed');
    return post;
}

export function toggleSocialPostLike(scopeId, postId, likerName = '我') {
    const pid = asText(postId, 128);
    const name = asText(likerName, 120) || '我';
    const bucket = readScopeBucket(scopeId);
    const post = bucket.socialPosts.find((p) => p.postId === pid);
    if (!post) return null;
    if (!Array.isArray(post.likes)) post.likes = [];
    const idx = post.likes.indexOf(name);
    let liked = false;
    if (idx >= 0) post.likes.splice(idx, 1);
    else {
        post.likes.push(name);
        liked = true;
    }
    writeScopeBucket(scopeId, bucket, 'social-feed');
    return { post: { ...post }, liked };
}

export function addSocialPostLikes(scopeId, postId, names = []) {
    const pid = asText(postId, 128);
    const bucket = readScopeBucket(scopeId);
    const post = bucket.socialPosts.find((p) => p.postId === pid);
    if (!post) return null;
    if (!Array.isArray(post.likes)) post.likes = [];
    for (const raw of names) {
        const name = asText(raw, 120);
        if (name && !post.likes.includes(name)) post.likes.push(name);
    }
    writeScopeBucket(scopeId, bucket, 'social-feed');
    return { ...post };
}

export function addSocialPostComment(scopeId, postId, comment = {}) {
    const pid = asText(postId, 128);
    const text = asText(comment.text, 600);
    if (!pid || !text) return null;
    const bucket = readScopeBucket(scopeId);
    const post = bucket.socialPosts.find((p) => p.postId === pid);
    if (!post) return null;
    if (!Array.isArray(post.comments)) post.comments = [];
    const entry = {
        id: createId('cmt'),
        authorName: asText(comment.authorName, 120) || '我',
        replyTo: asText(comment.replyTo, 120),
        text,
        storyTime: asText(comment.storyTime, 64),
        createdAt: Date.now(),
    };
    post.comments.push(entry);
    writeScopeBucket(scopeId, bucket, 'social-feed');
    return entry;
}

export function updateSocialPostImage(scopeId, postId, generatedImagePath) {
    const pid = asText(postId, 128);
    if (!pid) return null;
    const bucket = readScopeBucket(scopeId);
    const post = bucket.socialPosts.find((p) => p.postId === pid);
    if (!post) return null;
    post.generatedImagePath = asText(generatedImagePath, 2048);
    writeScopeBucket(scopeId, bucket, 'social-feed');
    return { ...post };
}

export function deleteSocialPost(scopeId, postId) {
    const pid = asText(postId, 128);
    const bucket = readScopeBucket(scopeId);
    const idx = bucket.socialPosts.findIndex((p) => p.postId === pid);
    if (idx < 0) return false;
    bucket.socialPosts.splice(idx, 1);
    writeScopeBucket(scopeId, bucket, 'social-feed');
    return true;
}

// ---------- Call Records & Transcripts (四端音视频通话) ----------

export function listCallRecords(scopeId, platform = '') {
    const list = readScopeBucket(scopeId).callRecords;
    const filter = asText(platform, 32);
    return (filter ? list.filter((c) => c.platform === filter) : list).map((c) => ({
        ...c,
        transcript: Array.isArray(c.transcript) ? c.transcript.map((line) => ({ ...line })) : [],
    }));
}

export function addCallRecord(scopeId, input = {}) {
    const bucket = readScopeBucket(scopeId);
    const record = {
        callId: asText(input.callId, 128) || createId('call'),
        platform: asText(input.platform, 32) || 'wechat',
        conversationId: asText(input.conversationId, 256),
        contactName: asText(input.contactName, 120) || '联系人',
        mode: input.mode === 'video' ? 'video' : 'voice',
        direction: input.direction === 'incoming' ? 'incoming' : 'outgoing',
        status: ['answered', 'missed', 'rejected'].includes(input.status) ? input.status : 'answered',
        durationSec: Math.max(0, Math.trunc(Number(input.durationSec) || 0)),
        storyTime: asText(input.storyTime, 64),
        storyFloor: nullableNonNegInt(input.storyFloor) ?? getCurrentStoryFloor(),
        createdAt: Number(input.createdAt) || Date.now(),
        transcript: Array.isArray(input.transcript) ? input.transcript.map((l) => ({
            sender: asText(l.sender, 120),
            isSelf: l.isSelf === true,
            text: asText(l.text, 1000),
            time: asText(l.time, 32),
        })).filter((l) => l.text) : [],
    };
    bucket.callRecords.unshift(record);
    if (bucket.callRecords.length > 200) bucket.callRecords.length = 200;
    writeScopeBucket(scopeId, bucket, 'call-record');
    return record;
}

export function getCallRecordById(scopeId, callId) {
    const id = asText(callId, 128);
    if (!id) return null;
    const found = readScopeBucket(scopeId).callRecords.find((c) => c.callId === id);
    return found ? { ...found, transcript: found.transcript.map((l) => ({ ...l })) } : null;
}

export function summarizeCallRecordById(scopeId, callId, { maxLines = 2, maxCharsPerLine = 32 } = {}) {
    const rec = getCallRecordById(scopeId, callId);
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

export function findLatestCallForConversation(scopeId, conversationId, platform = '') {
    const cid = asText(conversationId, 256);
    const pf = asText(platform, 32);
    const found = readScopeBucket(scopeId).callRecords.find(
        (c) => c.conversationId === cid && (!pf || c.platform === pf),
    );
    return found ? { ...found, transcript: found.transcript.map((l) => ({ ...l })) } : null;
}
