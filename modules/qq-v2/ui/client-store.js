/**
 * Thin compatibility layer over `../storage/ux-state-store.js`.
 *
 * - All persistent UX state (global UX switches, per-scope convPrefs, convActivity,
 *   presence/deferred queue, callRecords, LINE theme preset, bookmarks/Keep/starred,
 *   message reactions, socialPosts) is directly re-exported from `ux-state-store.js`
 *   and persisted lazily in IndexedDB `ux_scopes`.
 * - Ephemeral message floors live strictly in a per-scope in-memory Map — ZERO bytes
 *   are ever written to `extensionSettings` or `yuzi_phone_multi_chat_ux`.
 */

import {
    DEFAULT_GLOBAL_UX_SETTINGS,
    addKeepMemo,
    addSocialPost,
    addSocialPostComment,
    addSocialPostLikes,
    attachUxStateStore,
    clearSocialPosts,
    deleteSocialPost,
    deleteUxScopeState,
    flushUxState,
    getCallRecord,
    getConvPrefs,
    getConversationActivity,
    getConversationPresence,
    getCurrentStoryFloor,
    getGlobalUxSettings,
    getLineThemeId,
    getMessageReactions,
    getSocialPost,
    getUxStorageStats,
    hydrateUxScope,
    isMessageBookmarked,
    isScopeStateEmpty,
    listBookmarks,
    listCallRecords,
    listConversationActivities,
    listDeferredConversations,
    listSocialPosts,
    patchConvPrefs,
    patchConversationActivity,
    patchConversationPresence,
    removeBookmarkById,
    resetUxStateForTest as resetUxStateStoreForTest,
    saveCallRecord,
    setLineThemeId,
    subscribeGlobalUxSettings,
    subscribeScopeUxState,
    summarizeCallRecordById,
    toggleMessageBookmark,
    toggleMessageReaction,
    toggleSocialPostLike,
    updateGlobalUxSettings,
    updateSocialPostImage,
} from '../storage/ux-state-store.js';

export {
    DEFAULT_GLOBAL_UX_SETTINGS,
    addKeepMemo,
    addSocialPost,
    addSocialPostComment,
    addSocialPostLikes,
    attachUxStateStore,
    clearSocialPosts,
    deleteSocialPost,
    deleteUxScopeState,
    flushUxState,
    getCallRecord,
    getCallRecord as getCallRecordById,
    getConvPrefs,
    getConversationActivity,
    getConversationPresence,
    getCurrentStoryFloor,
    getGlobalUxSettings,
    getLineThemeId,
    getMessageReactions,
    getSocialPost,
    getUxStorageStats,
    hydrateUxScope,
    isMessageBookmarked,
    isScopeStateEmpty,
    listBookmarks,
    listCallRecords,
    listConversationActivities,
    listDeferredConversations,
    listSocialPosts,
    patchConvPrefs,
    patchConversationActivity,
    patchConversationPresence,
    removeBookmarkById,
    saveCallRecord,
    saveCallRecord as addCallRecord,
    setLineThemeId,
    subscribeGlobalUxSettings,
    subscribeScopeUxState,
    summarizeCallRecordById,
    toggleMessageBookmark,
    toggleMessageReaction,
    toggleSocialPostLike,
    updateGlobalUxSettings,
    updateSocialPostImage,
};

export const LINE_THEME_PRESETS = Object.freeze([
    { id: 'sky', label: '经典 LINE 天蓝', accent: '#06C755', canvasBg: '#8CABD9', selfBubble: '#98E165', otherBubble: '#FFFFFF', dark: false },
    { id: 'sakura', label: '东京樱花粉', accent: '#E85A8F', canvasBg: '#F6DCE6', selfBubble: '#FFD4E5', otherBubble: '#FFFFFF', dark: false },
    { id: 'clean', label: '极简纯白', accent: '#06C755', canvasBg: '#F2F3F5', selfBubble: '#C8F4A6', otherBubble: '#FFFFFF', dark: false },
    { id: 'night', label: '极夜深海', accent: '#06C755', canvasBg: '#131A24', selfBubble: '#1F6F3D', otherBubble: '#222B37', dark: true },
]);

const memoryMessageFloors = new Map();

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function normalizeScopeId(scopeId) {
    return asText(scopeId, 512) || '__default_scope__';
}

function getMessageFloorBucket(scopeId, create = false) {
    const key = normalizeScopeId(scopeId);
    let bucket = memoryMessageFloors.get(key);
    if (!bucket && create) {
        bucket = {};
        memoryMessageFloors.set(key, bucket);
    }
    return bucket || null;
}

export function deleteScopeUxState(scopeId) {
    memoryMessageFloors.delete(normalizeScopeId(scopeId));
    return deleteUxScopeState(scopeId);
}

export function resetUxStateForTest() {
    memoryMessageFloors.clear();
    return resetUxStateStoreForTest();
}

// ---------- Ephemeral In-Memory Message Floors ----------

export function recordMessageFloor(scopeId, messageId, floor = getCurrentStoryFloor()) {
    const mid = asText(messageId, 256);
    if (!mid) return;
    const bucket = getMessageFloorBucket(scopeId, true);
    const normalizedFloor = Math.max(0, Math.trunc(Number(floor) || 0));
    if (bucket[mid] === normalizedFloor) return;
    bucket[mid] = normalizedFloor;
    const keys = Object.keys(bucket);
    if (keys.length > 4000) {
        keys.slice(0, keys.length - 3500).forEach((k) => { delete bucket[k]; });
    }
}

export function getMessageFloor(scopeId, messageId) {
    const mid = asText(messageId, 256);
    if (!mid) return null;
    const bucket = getMessageFloorBucket(scopeId, false);
    if (!bucket || !Object.hasOwn(bucket, mid)) return null;
    return Number(bucket[mid]);
}

// ---------- Call Record Helper Built on Core Store ----------

export function findLatestCallForConversation(scopeId, conversationId, platform = '') {
    const cid = asText(conversationId, 256);
    if (!cid) return null;
    const pf = asText(platform, 32);
    const records = listCallRecords(scopeId, cid);
    const found = records.find((c) => c.conversationId === cid && (!pf || c.platform === pf));
    return found ? { ...found, transcript: found.transcript.map((l) => ({ ...l })) } : null;
}
