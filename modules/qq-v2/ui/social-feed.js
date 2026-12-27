/**
 * Hardened B4 Social Feed UI Engine (微信朋友圈 / LINE VOOM / WhatsApp 动态).
 *
 * Guarantees:
 * - Strict same-platform active private friend whitelist (`filterActiveSocialFriends`).
 * - ZERO hardcoded fake fallback posts, likes, or comment replies.
 * - Module-level concurrency lock (`generatingPostIds`) for AI post image generation.
 * - Real contact & self avatars via `createPlatformMediaCache` with crisp initial fallback.
 * - Mainline overlays (`mountPlatformTemporaryOverlay`), viewer (`openPlatformMediaViewer`),
 *   and confirmation (`showConfirmDialog`) with light & dark ST theme support.
 */

import {
    addSocialPost,
    addSocialPostComment,
    addSocialPostLikes,
    deleteSocialPost,
    getCurrentStoryFloor,
    getGlobalUxSettings,
    getSocialPost,
    listSocialPosts,
    toggleSocialPostLike,
    updateGlobalUxSettings,
    updateSocialPostImage,
} from './client-store.js';
import {
    LINE_PLATFORM_ID,
    normalizeMessagingPlatform,
    WECHAT_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
} from '../platforms.js';
import {
    buildSocialFeedCommentReplyPrompt,
    buildSocialFeedReactPrompt,
    buildSocialFeedRefreshPrompt,
    parseSocialFeedCommentReplyResponse,
    parseSocialFeedReactResponse,
    parseSocialFeedRefreshResponse,
} from '../prompt/social-feed-prompt.js';
import {
    mountPlatformTemporaryOverlay,
    openPlatformMediaViewer,
} from './platform-chat-core.js';
import {
    buildImageGenButton,
    isPlatformImageGenEnabled,
    resolvePlatformAvatarAssetId,
} from './media-kit.js';
import { showSocialPostToStory } from './show-to-story.js';
import { getPhoneSettings } from '../../settings.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';

// Module-level concurrency lock so re-renders never reset in-flight image generation state.
const generatingPostIds = new Set();

let closeActiveComposeModal = null;

const PLATFORM_FEED_LABELS = Object.freeze({
    [WECHAT_PLATFORM_ID]: '微信朋友圈',
    [LINE_PLATFORM_ID]: 'LINE VOOM',
    [WHATSAPP_PLATFORM_ID]: 'WhatsApp 动态',
});

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function el(tag, className = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null && v !== false) node.setAttribute(k, String(v));
    }
    return node;
}

function resolvePlatformFeedLabel(platform) {
    const pf = normalizeMessagingPlatform(platform);
    return PLATFORM_FEED_LABELS[pf] || '社交动态';
}

function shortTimeLabel(storyTime = '', createdAt = 0) {
    const raw = asText(storyTime, 64);
    const mdHm = /(\d{2}-\d{2}\s+\d{2}:\d{2})/.exec(raw);
    if (mdHm) return mdHm[1];
    const hm = /(\d{2}:\d{2})/.exec(raw);
    if (hm) return hm[1];
    if (createdAt) {
        const d = new Date(createdAt);
        if (!Number.isNaN(d.getTime())) {
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            const hh = String(d.getHours()).padStart(2, '0');
            const mi = String(d.getMinutes()).padStart(2, '0');
            return `${mm}-${dd} ${hh}:${mi}`;
        }
    }
    return '刚刚';
}

function extractFacadeError(res, fallbackMessage) {
    const err = res?.error;
    if (typeof err === 'string' && err.trim()) return err.trim();
    if (err && typeof err === 'object' && asText(err.message)) return asText(err.message);
    if (asText(res?.message)) return asText(res.message);
    return fallbackMessage;
}

function extractPromptResponseText(res) {
    return asText(res?.result?.text ?? res?.text ?? res?.content ?? '');
}

function findMatchedFriend(item, activeFriends) {
    if (!item || !Array.isArray(activeFriends) || !activeFriends.length) return null;
    const cid = asText(item.conversationId, 256);
    if (cid) {
        const byCid = activeFriends.find((f) => asText(f?.conversationId, 256) === cid);
        if (byCid) return byCid;
    }
    const authorId = asText(item.authorId || item.personId, 256);
    if (authorId) {
        const byPid = activeFriends.find((f) => asText(f?.personId, 256) === authorId);
        if (byPid) return byPid;
    }
    const nameKey = asText(item.authorName, 120).toLocaleLowerCase('zh-CN');
    if (nameKey) {
        return activeFriends.find((f) => {
            const candidates = [f?.formalName, f?.title, f?.name, f?.remark];
            return candidates.some((n) => asText(n, 120).toLocaleLowerCase('zh-CN') === nameKey);
        }) || null;
    }
    return null;
}

function bindFeedAvatar(avatarEl, {
    mediaCache = null,
    assetId = '',
    directUrl = '',
    displayName = '',
} = {}) {
    if (!avatarEl) return;
    const initial = Array.from(asText(displayName) || '友')[0] || '友';
    avatarEl.textContent = initial;
    avatarEl.style.overflow = 'hidden';

    const cleanAssetId = asText(assetId, 256);
    const cleanUrl = asText(directUrl, 2048);
    if (!mediaCache || (!cleanAssetId && !cleanUrl)) return;

    if (typeof mediaCache.bindAvatar === 'function') {
        mediaCache.bindAvatar(avatarEl, cleanAssetId, displayName);
        return;
    }
    if (typeof mediaCache.bindMediaImage === 'function') {
        mediaCache.bindMediaImage(avatarEl, {
            assetId: cleanAssetId,
            directUrl: cleanUrl,
            imgClass: 'yuzi-ux-post-avatar-img',
            alt: displayName || '头像',
            onLoaded: (img) => {
                if (!img) return;
                img.style.width = '100%';
                img.style.height = '100%';
                img.style.objectFit = 'cover';
                img.style.display = 'block';
            },
        });
    }
}

function resolveThemeMode(hostEl, getSettings = getPhoneSettings) {
    const attr = hostEl?.getAttribute?.('data-yuzi-phone-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    try {
        return getSettings?.()?.phoneThemeMode === 'dark' ? 'dark' : 'light';
    } catch {
        return 'light';
    }
}

/**
 * Strict same-platform active private friend filter.
 */
export function filterActiveSocialFriends(friends, platform) {
    const targetPlatform = normalizeMessagingPlatform(platform);
    return (Array.isArray(friends) ? friends : []).filter((c) => (
        Boolean(c)
        && c.kind === 'private'
        && !c.assistantCharacterId
        && c.status === 'active'
        && normalizeMessagingPlatform(c.platform) === targetPlatform
    ));
}

/**
 * Push current pruned social feed projection to worldbook via facade.
 */
export async function syncSocialFeedWorldbookNow(scopeId, facade, options = {}) {
    const forceCleanup = Boolean(options && typeof options === 'object' ? options.forceCleanup : false);
    if (typeof facade?.intent?.syncSocialFeedWorldbook === 'function') {
        try {
            return await facade.intent.syncSocialFeedWorldbook({
                ...(asText(scopeId, 512) ? { scopeId: asText(scopeId, 512) } : {}),
                forceCleanup,
            });
        } catch {
            return { ok: false };
        }
    }
    return { ok: false, skipped: true };
}

/**
 * Refresh 1-2 fresh friend posts for the given platform using real AI prompt execution.
 * ZERO hardcoded fake fallbacks: returns clear `{ ok: false, error/message }` on any failure.
 */
export async function refreshPlatformSocialFeed({
    scopeId,
    platform = WECHAT_PLATFORM_ID,
    friends = [],
    facade,
    storyTime = '',
} = {}) {
    const ux = getGlobalUxSettings();
    if (!ux.socialFeedEnabled) {
        return { ok: false, reason: 'disabled', message: '请先开启社交动态功能' };
    }
    const pf = normalizeMessagingPlatform(platform);
    const activeFriends = filterActiveSocialFriends(friends, pf).slice(0, 12);
    if (!activeFriends.length) {
        return { ok: false, reason: 'no-friends', message: '当前软件还没有活跃私聊好友，请先添加好友' };
    }
    if (typeof facade?.intent?.runSocialFeedPrompt !== 'function') {
        return { ok: false, error: '当前环境未连接社交动态生成接口' };
    }

    const recentPosts = listSocialPosts(scopeId, pf).slice(0, 6);
    const userPrompt = buildSocialFeedRefreshPrompt({
        platformLabel: resolvePlatformFeedLabel(pf),
        candidates: activeFriends,
        recentPosts,
        storyTime,
    });

    let res;
    try {
        res = await facade.intent.runSocialFeedPrompt({
            platform: pf,
            candidateConversationIds: activeFriends.map((f) => asText(f.conversationId, 256)).filter(Boolean),
            userPrompt,
            purpose: 'social-feed-refresh',
        });
    } catch (err) {
        return { ok: false, error: asText(err?.message) || '刷新失败' };
    }

    if (!res?.ok) {
        return { ok: false, error: extractFacadeError(res, '刷新失败') };
    }

    const rawText = extractPromptResponseText(res);
    const parsedItems = parseSocialFeedRefreshResponse(rawText, activeFriends);
    if (!Array.isArray(parsedItems) || !parsedItems.length) {
        return { ok: false, error: 'AI 未返回符合格式的动态，请重试' };
    }

    const created = [];
    const storyFloor = getCurrentStoryFloor();
    for (const item of parsedItems) {
        const matched = findMatchedFriend(item, activeFriends);
        if (!matched) continue;
        const avatarAssetId = resolvePlatformAvatarAssetId(matched, pf)
            || asText(item.authorAvatarAssetId, 256);
        const post = addSocialPost(scopeId, {
            platform: pf,
            conversationId: asText(matched.conversationId, 256),
            authorId: asText(matched.personId || matched.conversationId, 256),
            authorName: asText(matched.formalName || matched.title || item.authorName, 120),
            authorAvatarAssetId: avatarAssetId,
            isSelf: false,
            text: asText(item.text, 2000),
            imageDesc: asText(item.imageDesc, 400),
            location: asText(item.location, 120),
            storyTime,
            storyFloor,
        });
        if (post) created.push(post);
    }

    if (!created.length) {
        return { ok: false, error: 'AI 未返回符合格式的动态，请重试' };
    }

    await syncSocialFeedWorldbookNow(scopeId, facade);
    return { ok: true, posts: created };
}

/**
 * Ask active same-platform friends whether to like/comment on the user's newly published post.
 * ZERO fake likes or comments on error, empty output, or explicit NONE.
 */
export async function reactToUserSocialPost({
    scopeId,
    post,
    friends = [],
    facade,
    storyTime = '',
} = {}) {
    if (!post?.postId) {
        return { ok: false, error: '缺少动态信息' };
    }
    const pf = normalizeMessagingPlatform(post.platform);
    const activeFriends = filterActiveSocialFriends(friends, pf).slice(0, 10);
    if (!activeFriends.length) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: true, skipped: true, likes: [], comments: [] };
    }
    if (typeof facade?.intent?.runSocialFeedPrompt !== 'function') {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: '当前环境未连接社交动态互动接口' };
    }

    const userPrompt = buildSocialFeedReactPrompt({
        platformLabel: resolvePlatformFeedLabel(pf),
        post,
        candidates: activeFriends,
        storyTime,
    });

    let res;
    try {
        res = await facade.intent.runSocialFeedPrompt({
            platform: pf,
            candidateConversationIds: activeFriends.map((f) => asText(f.conversationId, 256)).filter(Boolean),
            userPrompt,
            purpose: 'social-feed-react',
        });
    } catch (err) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: asText(err?.message) || '好友互动请求失败' };
    }

    if (!res?.ok) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: extractFacadeError(res, '好友互动请求失败') };
    }

    const rawText = extractPromptResponseText(res);
    const parsed = parseSocialFeedReactResponse(rawText, activeFriends);
    const likes = Array.isArray(parsed?.likes) ? parsed.likes.filter(Boolean) : [];
    const comments = Array.isArray(parsed?.comments)
        ? parsed.comments.filter((c) => c && asText(c.authorName) && asText(c.text))
        : [];

    if (!parsed || parsed.explicitNone || (!likes.length && !comments.length)) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: true, explicitNone: Boolean(parsed?.explicitNone), likes: [], comments: [] };
    }

    if (likes.length) {
        addSocialPostLikes(scopeId, post.postId, likes);
    }
    for (const cmt of comments) {
        addSocialPostComment(scopeId, post.postId, {
            authorName: cmt.authorName,
            text: cmt.text,
            storyTime,
        });
    }

    await syncSocialFeedWorldbookNow(scopeId, facade);
    return { ok: true, likes, comments };
}

/**
 * Request an in-character author reply when the user comments on a friend's post.
 * Skips own posts and NEVER fabricates a placeholder reply on error/empty output.
 */
export async function replyToUserComment({
    scopeId,
    post,
    userCommentText,
    userName = '我',
    facade,
    storyTime = '',
} = {}) {
    if (!post?.postId || post.isSelf) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: true, skipped: true };
    }
    const conversationId = asText(post.conversationId, 256);
    if (!conversationId) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: '无法定位动态作者会话' };
    }
    if (typeof facade?.intent?.runSocialFeedPrompt !== 'function') {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: '当前环境未连接社交动态评论回复接口' };
    }

    const pf = normalizeMessagingPlatform(post.platform);
    const latestPost = getSocialPost(scopeId, post.postId) || post;
    const userPrompt = buildSocialFeedCommentReplyPrompt({
        platformLabel: resolvePlatformFeedLabel(pf),
        post: latestPost,
        userName: asText(userName, 80) || '我',
        userCommentText: asText(userCommentText, 600),
        recentComments: Array.isArray(latestPost.comments) ? latestPost.comments : [],
    });

    let res;
    try {
        res = await facade.intent.runSocialFeedPrompt({
            platform: pf,
            candidateConversationIds: [conversationId],
            userPrompt,
            purpose: 'social-feed-comment-reply',
        });
    } catch (err) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: asText(err?.message) || '评论回复失败' };
    }

    if (!res?.ok) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: extractFacadeError(res, '评论回复失败') };
    }

    const rawText = extractPromptResponseText(res);
    const replyText = asText(parseSocialFeedCommentReplyResponse(rawText), 600);
    if (!replyText) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return { ok: false, error: '对方暂时没有回复评论' };
    }

    addSocialPostComment(scopeId, post.postId, {
        authorName: post.authorName,
        replyTo: asText(userName, 80) || '我',
        text: replyText,
        storyTime,
    });
    await syncSocialFeedWorldbookNow(scopeId, facade);
    return { ok: true, replyText };
}

/**
 * Open the mainline-layered composer modal to publish a new post on WeChat / LINE / WhatsApp.
 */
export function openComposeSocialPostModal({
    hostEl = null,
    scopeId,
    platform = WECHAT_PLATFORM_ID,
    selfName = '我',
    selfProfile = null,
    friends = [],
    facade,
    storyTime = '',
    getSettings = getPhoneSettings,
    onToast = null,
    onPublished = () => {},
} = {}) {
    if (!hostEl && typeof document === 'undefined') return null;
    closeActiveComposeModal?.();

    const pf = normalizeMessagingPlatform(platform);
    const pfLabel = resolvePlatformFeedLabel(pf);
    const effectiveSelfName = asText(selfName, 80) || asText(selfProfile?.formalName || selfProfile?.name, 80) || '我';
    const activeFriends = filterActiveSocialFriends(friends, pf);

    let closeOverlay = () => {};
    let submitting = false;

    const backdrop = el('div', 'yuzi-ux-modal-backdrop', {
        'data-ux-compose-post': pf,
        'data-yuzi-phone-theme': resolveThemeMode(hostEl, getSettings),
    });
    const card = el('div', 'yuzi-ux-modal-card', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': `发布 ${pfLabel}`,
    });

    const head = el('div', 'yuzi-ux-modal-head');
    const title = el('h3', 'yuzi-ux-modal-title');
    title.textContent = `发布 ${pfLabel}`;
    const closeBtn = el('button', 'yuzi-ux-modal-close', { type: 'button', 'aria-label': '关闭' });
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
        if (!submitting) closeOverlay();
    });
    head.append(title, closeBtn);

    const form = el('form', 'yuzi-ux-form');
    const textArea = el('textarea', 'yuzi-ux-textarea', {
        rows: '3',
        placeholder: '写下这一刻的想法…',
        'data-ux-post-text': '1',
    });
    const imgInput = el('input', 'yuzi-ux-input', {
        type: 'text',
        placeholder: '配图描述（可选，例如：窗外下着小雨的咖啡杯）',
        'data-ux-post-image-desc': '1',
    });
    const locInput = el('input', 'yuzi-ux-input', {
        type: 'text',
        placeholder: '定位（可选）',
        'data-ux-post-location': '1',
    });
    const statusNote = el('div', 'yuzi-ux-modal-sub', { 'data-ux-compose-status': '1' });
    statusNote.hidden = true;

    const footer = el('div', 'yuzi-ux-modal-actions');
    const cancelBtn = el('button', 'yuzi-ux-btn', { type: 'button', 'data-ux-post-cancel': '1' });
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => {
        if (!submitting) closeOverlay();
    });
    const submitBtn = el('button', 'yuzi-ux-btn is-primary', { type: 'submit', 'data-ux-post-submit': '1' });
    submitBtn.textContent = '发表';
    footer.append(cancelBtn, submitBtn);

    form.append(textArea, imgInput, locInput, statusNote, footer);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (submitting) return;
        const text = asText(textArea.value, 2000);
        const imageDesc = asText(imgInput.value, 400);
        const location = asText(locInput.value, 120);
        if (!text && !imageDesc) {
            onToast?.('请输入动态内容或配图描述', true);
            textArea.focus();
            return;
        }

        submitting = true;
        textArea.disabled = true;
        imgInput.disabled = true;
        locInput.disabled = true;
        cancelBtn.disabled = true;
        closeBtn.disabled = true;
        submitBtn.disabled = true;
        submitBtn.textContent = activeFriends.length ? '等待好友互动…' : '发表中…';
        statusNote.hidden = false;
        statusNote.textContent = activeFriends.length
            ? '已发表，正在等待同软件好友查看并互动…'
            : '正在保存动态…';

        const selfAvatarAssetId = selfProfile
            ? resolvePlatformAvatarAssetId(selfProfile, pf)
            : '';

        const post = addSocialPost(scopeId, {
            platform: pf,
            authorId: '__self__',
            authorName: effectiveSelfName,
            authorAvatarAssetId: selfAvatarAssetId,
            isSelf: true,
            text,
            imageDesc,
            location,
            storyTime,
            storyFloor: getCurrentStoryFloor(),
        });

        try {
            if (post && activeFriends.length) {
                const reactRes = await reactToUserSocialPost({
                    scopeId,
                    post,
                    friends: activeFriends,
                    facade,
                    storyTime,
                });
                if (!reactRes?.ok && reactRes?.error) {
                    onToast?.(`动态已发布（好友互动失败：${reactRes.error}）`, true);
                } else {
                    onToast?.('动态已发布', false);
                }
            } else {
                await syncSocialFeedWorldbookNow(scopeId, facade);
                onToast?.('动态已发布', false);
            }
        } catch (err) {
            onToast?.(`动态已发布（${asText(err?.message) || '互动请求异常'}）`, true);
        } finally {
            submitting = false;
            closeOverlay();
            onPublished(post);
        }
    });

    card.append(head, form);
    backdrop.append(card);
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop && !submitting) closeOverlay();
    });

    closeOverlay = mountPlatformTemporaryOverlay(backdrop, {
        fallbackHost: hostEl,
        closeOnEscape: true,
        onClose: () => {
            if (closeActiveComposeModal === closeOverlay) {
                closeActiveComposeModal = null;
            }
        },
    });
    closeActiveComposeModal = closeOverlay;

    setTimeout(() => {
        if (textArea.isConnected && !textArea.disabled) textArea.focus();
    }, 40);

    return closeOverlay;
}

/**
 * Render the WeChat Moments (朋友圈) or LINE VOOM social feed stream.
 */
export function buildSocialFeedStreamNode({
    hostEl = null,
    scopeId,
    platform = WECHAT_PLATFORM_ID,
    selfProfile = null,
    selfName = '',
    friends = [],
    facade,
    storyTime = '',
    mediaCache = null,
    getSettings = getPhoneSettings,
    onPreviewImage = null,
    onToast = null,
    onMutated = () => {},
    onOpenSettings = () => openSettingsEntry('comm_worldbook', { returnOnBack: true }),
} = {}) {
    const pf = normalizeMessagingPlatform(platform);
    const ux = getGlobalUxSettings();
    const wrap = el('div', `yuzi-ux-feed-wrap is-${pf}`, { 'data-ux-feed': pf });
    const effectiveSelfName = asText(selfName, 80)
        || asText(selfProfile?.formalName || selfProfile?.name, 80)
        || '我';
    const activeFriends = filterActiveSocialFriends(friends, pf);
    const imageGenEnabled = isPlatformImageGenEnabled(getSettings);

    const openImagePreview = (src, caption = '') => {
        const cleanSrc = asText(src, 4096);
        if (!cleanSrc) return;
        if (typeof onPreviewImage === 'function') {
            onPreviewImage(cleanSrc, caption);
            return;
        }
        openPlatformMediaViewer({
            url: cleanSrc,
            title: asText(caption, 400) || '动态配图',
            kind: 'image',
            container: hostEl,
            fallbackHost: hostEl,
            onToast,
        });
    };

    if (!ux.socialFeedEnabled) {
        const disabledBox = el('div', 'yuzi-ux-feed-disabled', { 'data-ux-feed-disabled': pf });
        const msg = el('p', '');
        msg.textContent = '社交动态默认关闭（0 token 消耗），开启后可刷好友动态、发布动态并按需同步至世界书。';
        const openBtn = el('button', 'yuzi-ux-btn is-primary', {
            type: 'button',
            'data-ux-enable-feed': '1',
        });
        openBtn.textContent = '开启社交动态';
        openBtn.addEventListener('click', async () => {
            openBtn.disabled = true;
            updateGlobalUxSettings({ socialFeedEnabled: true });
            await syncSocialFeedWorldbookNow(scopeId, facade);
            onMutated?.();
        });
        disabledBox.append(msg, openBtn);
        wrap.append(disabledBox);
        return wrap;
    }

    const toolbar = el('div', 'yuzi-ux-feed-toolbar');
    const refreshBtn = el('button', 'yuzi-ux-chip-btn', {
        type: 'button',
        'data-ux-feed-refresh': pf,
    });
    refreshBtn.textContent = '↻ 刷新好友动态';
    refreshBtn.addEventListener('click', async () => {
        if (refreshBtn.disabled) return;
        refreshBtn.disabled = true;
        refreshBtn.textContent = '刷新中…';
        try {
            const res = await refreshPlatformSocialFeed({
                scopeId,
                platform: pf,
                friends: activeFriends,
                facade,
                storyTime,
            });
            if (!res?.ok) {
                onToast?.(res?.error || res?.message || '刷新失败', true);
            } else {
                const count = Array.isArray(res.posts) ? res.posts.length : 0;
                onToast?.(count > 0 ? `已刷新 ${count} 条好友动态` : '刷新完成', false);
                onMutated?.();
            }
        } catch (err) {
            onToast?.(asText(err?.message) || '刷新失败', true);
        } finally {
            if (refreshBtn.isConnected) {
                refreshBtn.disabled = false;
                refreshBtn.textContent = '↻ 刷新好友动态';
            }
        }
    });

    const composeBtn = el('button', 'yuzi-ux-chip-btn is-accent', {
        type: 'button',
        'data-ux-feed-compose': pf,
    });
    composeBtn.textContent = '＋ 发动态';
    composeBtn.addEventListener('click', () => {
        openComposeSocialPostModal({
            hostEl,
            scopeId,
            platform: pf,
            selfName: effectiveSelfName,
            selfProfile,
            friends: activeFriends,
            facade,
            storyTime,
            getSettings,
            onToast,
            onPublished: () => onMutated?.(),
        });
    });

    const cfgBtn = el('button', 'yuzi-ux-chip-btn', {
        type: 'button',
        'data-ux-feed-settings': '1',
    });
    cfgBtn.textContent = '⚙ 同步设置';
    cfgBtn.addEventListener('click', () => onOpenSettings?.());

    toolbar.append(refreshBtn, composeBtn, cfgBtn);
    wrap.append(toolbar);

    const posts = listSocialPosts(scopeId, pf);
    if (!posts.length) {
        const empty = el('div', 'yuzi-ux-empty-tip', { 'data-ux-feed-empty': pf });
        empty.textContent = '暂无动态 · 点上方「刷新好友动态」或「发动态」开始体验';
        wrap.append(empty);
        return wrap;
    }

    const allCandidateFriends = Array.isArray(friends) ? friends : [];

    posts.forEach((post) => {
        const card = el('article', `yuzi-ux-post-card is-${pf}`, { 'data-ux-post-id': post.postId });
        const markActiveCard = () => {
            wrap.querySelectorAll('[data-ux-active-card="1"]').forEach((node) => {
                if (node !== card) node.removeAttribute('data-ux-active-card');
            });
            card.setAttribute('data-ux-active-card', '1');
        };
        card.addEventListener('pointerdown', markActiveCard, { passive: true });
        card.addEventListener('click', markActiveCard, { capture: true });
        const av = el('div', 'yuzi-ux-post-avatar');

        const matchedFriend = post.isSelf ? null : findMatchedFriend(post, allCandidateFriends);
        const avatarEntity = post.isSelf ? selfProfile : matchedFriend;
        const avatarAssetId = avatarEntity
            ? (resolvePlatformAvatarAssetId(avatarEntity, pf) || asText(post.authorAvatarAssetId, 256))
            : asText(post.authorAvatarAssetId, 256);
        const avatarDirectUrl = asText(avatarEntity?.avatarUrl, 2048);

        bindFeedAvatar(av, {
            mediaCache,
            assetId: avatarAssetId,
            directUrl: avatarDirectUrl,
            displayName: post.authorName || effectiveSelfName,
        });

        const body = el('div', 'yuzi-ux-post-body');
        const head = el('div', 'yuzi-ux-post-head');
        const name = el('span', 'yuzi-ux-post-author');
        name.textContent = post.authorName || (post.isSelf ? effectiveSelfName : '好友');
        const tm = el('span', 'yuzi-ux-post-time');
        tm.textContent = shortTimeLabel(post.storyTime, post.createdAt);
        head.append(name, tm);
        body.append(head);

        if (post.text) {
            const txt = el('div', 'yuzi-ux-post-text');
            txt.textContent = post.text;
            body.append(txt);
        }

        if (post.imageDesc || post.generatedImagePath) {
            const hasImage = Boolean(asText(post.generatedImagePath));
            const photoWrap = el('div', `yuzi-ux-post-photo-wrap${hasImage ? ' has-image' : ''}`);
            if (hasImage) {
                const img = el('img', 'yuzi-ux-post-photo-img', {
                    src: post.generatedImagePath,
                    alt: post.imageDesc || '动态配图',
                    decoding: 'async',
                });
                img.addEventListener('click', () => openImagePreview(post.generatedImagePath, post.imageDesc || post.text));
                photoWrap.append(img);
            } else {
                const imgCard = el('div', 'yuzi-ux-post-photo-card');
                const photoIco = el('span', 'yuzi-ux-post-photo-ico', { 'aria-hidden': 'true' });
                photoIco.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-6 6-3-3-4 4"/></svg>';
                const photoDesc = el('span', 'yuzi-ux-post-photo-desc');
                photoDesc.textContent = post.imageDesc;
                imgCard.append(photoIco, photoDesc);
                photoWrap.append(imgCard);
            }

            if (
                imageGenEnabled
                && post.imageDesc
                && typeof facade?.intent?.generateSocialPostImage === 'function'
            ) {
                const postId = post.postId;
                const genBtn = buildImageGenButton({
                    hasImage,
                    loading: generatingPostIds.has(postId),
                    label: hasImage ? '🔄 重生成' : '✨ 生成配图',
                    attrs: { 'data-ux-post-imggen': postId },
                    onClick: async () => {
                        if (generatingPostIds.has(postId)) return;
                        generatingPostIds.add(postId);
                        genBtn.disabled = true;
                        genBtn.classList.add('is-loading');
                        genBtn.textContent = '⏳ 生成中…';
                        try {
                            const res = await facade.intent.generateSocialPostImage({
                                postId,
                                authorName: post.authorName,
                                isSelf: post.isSelf === true,
                                description: post.imageDesc,
                            });
                            const path = asText(res?.result?.path || res?.path, 2048);
                            if (!res?.ok || !path) {
                                onToast?.(extractFacadeError(res, '动态配图生成失败'), true);
                                return;
                            }
                            const latestPost = getSocialPost(scopeId, postId);
                            if (asText(latestPost?.generatedImagePath, 2048) !== path) {
                                updateSocialPostImage(scopeId, postId, path);
                            }
                            onToast?.('动态配图生成完成', false);
                            onMutated?.();
                        } catch (err) {
                            onToast?.(asText(err?.message) || '动态配图生成失败', true);
                        } finally {
                            generatingPostIds.delete(postId);
                            if (genBtn.isConnected) {
                                genBtn.disabled = false;
                                genBtn.classList.remove('is-loading');
                                genBtn.textContent = hasImage ? '🔄 重生成' : '✨ 生成配图';
                            }
                        }
                    },
                });
                photoWrap.append(genBtn);
            }
            body.append(photoWrap);
        }

        if (post.location) {
            const loc = el('div', 'yuzi-ux-post-loc');
            loc.textContent = `📍 ${post.location}`;
            body.append(loc);
        }

        const likes = Array.isArray(post.likes) ? post.likes : [];
        const comments = Array.isArray(post.comments) ? post.comments : [];
        const likedBySelf = likes.includes(effectiveSelfName) || likes.includes('我');

        const actions = el('div', 'yuzi-ux-post-actions');
        const likeBtn = el('button', `yuzi-ux-post-act${likedBySelf ? ' is-liked' : ''}`, {
            type: 'button',
            'data-ux-post-like': post.postId,
        });
        likeBtn.textContent = likedBySelf
            ? `♥ 已赞 (${likes.length})`
            : `♡ 赞${likes.length ? ` (${likes.length})` : ''}`;
        likeBtn.addEventListener('click', async () => {
            likeBtn.disabled = true;
            try {
                toggleSocialPostLike(scopeId, post.postId, effectiveSelfName, ['我']);
                await syncSocialFeedWorldbookNow(scopeId, facade);
                onMutated?.();
            } finally {
                if (likeBtn.isConnected) likeBtn.disabled = false;
            }
        });

        const cmtBtn = el('button', 'yuzi-ux-post-act', {
            type: 'button',
            'data-ux-post-cmt-btn': post.postId,
        });
        cmtBtn.textContent = `💬 评论${comments.length ? ` (${comments.length})` : ''}`;

        const showBtn = el('button', 'yuzi-ux-post-act', {
            type: 'button',
            'data-ux-post-show-story': post.postId,
        });
        showBtn.textContent = '👁 给正文看';
        showBtn.addEventListener('click', async () => {
            const res = await showSocialPostToStory({ platform: pf, post, onToast });
            if (res.ok && showBtn.isConnected) {
                showBtn.textContent = '✓ 已填入';
                setTimeout(() => {
                    if (showBtn.isConnected) showBtn.textContent = '👁 给正文看';
                }, 1600);
            }
        });

        actions.append(likeBtn, cmtBtn, showBtn);

        if (post.isSelf) {
            const delBtn = el('button', 'yuzi-ux-post-act is-danger', {
                type: 'button',
                'data-ux-post-delete': post.postId,
            });
            delBtn.textContent = '删除';
            const performDelete = async () => {
                deleteSocialPost(scopeId, post.postId);
                await syncSocialFeedWorldbookNow(scopeId, facade);
                onToast?.('已删除动态', false);
                onMutated?.();
            };
            delBtn.addEventListener('click', () => {
                if (hostEl && typeof HTMLElement !== 'undefined' && hostEl instanceof HTMLElement) {
                    showConfirmDialog(
                        hostEl,
                        '删除动态',
                        '确定删除这条动态吗？删除后将同步移出世界书。',
                        () => { void performDelete(); },
                        '删除',
                        '取消',
                    );
                } else {
                    void performDelete();
                }
            });
            actions.append(delBtn);
        }
        body.append(actions);

        let socialBox = null;
        const ensureSocialBox = () => {
            if (!socialBox) {
                socialBox = el('div', 'yuzi-ux-post-social-box');
                body.insertBefore(socialBox, cmtForm);
            }
            return socialBox;
        };

        const cmtForm = el('form', 'yuzi-ux-post-cmt-form', { 'data-ux-post-cmt-form': post.postId });
        cmtForm.hidden = true;
        const cmtInput = el('input', 'yuzi-ux-input', {
            type: 'text',
            placeholder: `评论 ${post.authorName || '动态'}…`,
            'data-ux-post-cmt-input': post.postId,
        });
        const cmtSend = el('button', 'yuzi-ux-btn is-primary', { type: 'submit' });
        cmtSend.textContent = '发';
        cmtForm.append(cmtInput, cmtSend);

        const replyLoadingNote = el('div', 'yuzi-ux-post-time', { 'data-ux-post-reply-loading': post.postId });
        replyLoadingNote.hidden = true;

        cmtBtn.addEventListener('click', () => {
            cmtForm.hidden = !cmtForm.hidden;
            if (!cmtForm.hidden) cmtInput.focus();
        });

        let commenting = false;
        cmtForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (commenting) return;
            const txt = asText(cmtInput.value, 600);
            if (!txt) return;
            commenting = true;
            cmtInput.value = '';
            cmtInput.disabled = true;
            cmtSend.disabled = true;
            cmtSend.textContent = '…';

            addSocialPostComment(scopeId, post.postId, {
                authorName: effectiveSelfName,
                text: txt,
                storyTime,
            });

            // Optimistically render user's comment while keeping inline loading state visible
            const box = ensureSocialBox();
            const optimisticRow = el('div', 'yuzi-ux-post-cmt-line');
            const optimisticWho = el('span', 'yuzi-ux-post-cmt-who');
            optimisticWho.textContent = `${effectiveSelfName}：`;
            optimisticRow.append(optimisticWho, document.createTextNode(txt));
            box.append(optimisticRow);

            if (post.isSelf) {
                await syncSocialFeedWorldbookNow(scopeId, facade);
                commenting = false;
                cmtForm.hidden = true;
                onMutated?.();
                return;
            }

            replyLoadingNote.textContent = `等待 ${post.authorName || '对方'} 回复…`;
            replyLoadingNote.hidden = false;
            try {
                const replyRes = await replyToUserComment({
                    scopeId,
                    post,
                    userCommentText: txt,
                    userName: effectiveSelfName,
                    facade,
                    storyTime,
                });
                if (!replyRes?.ok && replyRes?.error) {
                    onToast?.(replyRes.error, true);
                }
            } catch (err) {
                onToast?.(asText(err?.message) || '评论回复失败', true);
            } finally {
                commenting = false;
                if (replyLoadingNote.isConnected) replyLoadingNote.hidden = true;
                if (cmtInput.isConnected) cmtInput.disabled = false;
                if (cmtSend.isConnected) {
                    cmtSend.disabled = false;
                    cmtSend.textContent = '发';
                }
                if (cmtForm.isConnected) cmtForm.hidden = true;
                onMutated?.();
            }
        });

        if (likes.length || comments.length) {
            socialBox = el('div', 'yuzi-ux-post-social-box');
            if (likes.length) {
                const lRow = el('div', 'yuzi-ux-post-likes-line');
                lRow.textContent = `♥ ${likes.join('，')}`;
                socialBox.append(lRow);
            }
            comments.forEach((c) => {
                const cRow = el('div', 'yuzi-ux-post-cmt-line');
                const who = el('span', 'yuzi-ux-post-cmt-who');
                who.textContent = c.replyTo ? `${c.authorName} 回复 ${c.replyTo}：` : `${c.authorName}：`;
                cRow.append(who, document.createTextNode(c.text));
                socialBox.append(cRow);
            });
            body.append(socialBox);
        }

        body.append(cmtForm, replyLoadingNote);
        card.append(av, body);
        wrap.append(card);
    });

    return wrap;
}
