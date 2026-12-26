/**
 * Shared Lightweight Social Feed Engine (微信朋友圈 / LINE VOOM / WhatsApp 动态)
 * + Universal Multi-Platform UX Settings Sheet (Pacing, Social Feed, Instant Worldbook Pruning).
 *
 * - Reuses the configured QQ v2 API (`facade.intent.runAuxPrompt`) with access to
 *   `{{世界书内容}}`, `{{正文上下文}}`, and `{{故事时间}}`.
 * - Single-entry worldbook projection (`YuziQQ｜社交动态`) with instant rolling pruning by
 *   configurable `socialFeedMaxCount` (default 30) and `socialFeedMaxTurns` (default 20, 0 = off).
 */

import {
    addSocialPost,
    addSocialPostComment,
    addSocialPostLikes,
    deleteSocialPost,
    getCurrentStoryFloor,
    getGlobalUxSettings,
    listSocialPosts,
    toggleSocialPostLike,
    updateGlobalUxSettings,
    updateSocialPostImage,
} from './client-store.js';
import { getPhoneSettings } from '../../settings.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { buildImageGenButton, isPlatformImageGenEnabled } from './media-kit.js';
import { formatSocialPostForStory, insertTextIntoStoryComposer } from './show-to-story.js';

function el(tag, className = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
}

function asText(v, max = 0) {
    const s = String(v ?? '').trim();
    return max > 0 ? s.slice(0, max) : s;
}

const PLATFORM_FEED_LABELS = Object.freeze({
    wechat: '微信朋友圈',
    line: 'LINE VOOM',
    whatsapp: 'WhatsApp 动态',
});

function shortTimeLabel(storyTime = '', createdAt = 0) {
    const m = /(\d{2}-\d{2}\s+\d{2}:\d{2})/.exec(String(storyTime || ''));
    if (m) return m[1];
    const m2 = /(\d{2}:\d{2})/.exec(String(storyTime || ''));
    if (m2) return m2[1];
    if (createdAt) {
        const d = new Date(createdAt);
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mi = String(d.getMinutes()).padStart(2, '0');
        return `${mm}-${dd} ${hh}:${mi}`;
    }
    return '刚刚';
}

/**
 * Build compact single-entry worldbook content for social feed with count + story-floor pruning!
 * Automatically excludes any post older than `socialFeedMaxTurns` or beyond `socialFeedMaxCount`.
 */
export function buildSocialFeedWorldbookProjection(scopeId, currentFloor = getCurrentStoryFloor()) {
    const ux = getGlobalUxSettings();
    if (!ux.socialFeedEnabled || !ux.socialFeedSyncWorldbook) {
        return { enabled: false, count: 0, content: '' };
    }
    const maxCount = Math.max(1, Number(ux.socialFeedMaxCount) || 30);
    const maxTurns = Math.max(0, Number(ux.socialFeedMaxTurns) || 0);
    const allPosts = listSocialPosts(scopeId);
    const floorNow = Math.max(0, Math.trunc(Number(currentFloor) || 0));

    const surviving = allPosts.filter((post) => {
        if (maxTurns <= 0 || floorNow <= 0) return true;
        const postFloor = Number.isInteger(Number(post.storyFloor)) ? Number(post.storyFloor) : 0;
        if (postFloor <= 0) return true;
        if (postFloor > floorNow) return true; // rewound save tolerance
        return (floorNow - postFloor) <= maxTurns;
    }).slice(0, maxCount);

    if (!surviving.length) {
        return { enabled: false, count: 0, content: '' };
    }

    const lines = surviving.map((post) => {
        const time = shortTimeLabel(post.storyTime, post.createdAt);
        const pf = PLATFORM_FEED_LABELS[post.platform] || post.platform;
        const bodyParts = [];
        if (post.text) bodyParts.push(post.text.replace(/\s+/g, ' ').slice(0, 120));
        if (post.imageDesc) bodyParts.push(`[配图:${post.imageDesc.slice(0, 40)}]`);
        if (post.location) bodyParts.push(`@${post.location.slice(0, 30)}`);
        const meta = [];
        if (post.likes?.length) meta.push(`赞：${post.likes.slice(0, 8).join('、')}`);
        if (post.comments?.length) {
            const cStr = post.comments.slice(-5).map((c) => (
                c.replyTo
                    ? `${c.authorName}回${c.replyTo}「${c.text.slice(0, 40)}」`
                    : `${c.authorName}「${c.text.slice(0, 40)}」`
            )).join('；');
            meta.push(`评：${cStr}`);
        }
        return `[${time}][${pf}] ${post.authorName}：${bodyParts.join(' ')}${meta.length ? `（${meta.join('｜')}）` : ''}`;
    });

    return {
        enabled: true,
        count: surviving.length,
        content: [
            `【手机社交动态（近 ${surviving.length} 条）】`,
            '[规则] 仅同软件互为好友的角色可见对应动态（如微信好友看不到 LINE VOOM）；正文未描写刷手机或展示屏幕前，勿默认主角或旁人已看过这些动态。',
            ...lines,
        ].join('\n'),
    };
}

/**
 * Push current pruned social feed projection immediately to worldbook via facade.
 * Called on post create/comment/like, on story turn advance, AND immediately when settings change!
 */
export async function syncSocialFeedWorldbookNow(scopeId, facade, currentFloor = getCurrentStoryFloor()) {
    const projection = buildSocialFeedWorldbookProjection(scopeId, currentFloor);
    if (typeof facade?.intent?.syncSocialFeedWorldbook === 'function') {
        try {
            await facade.intent.syncSocialFeedWorldbook({
                enabled: projection.enabled,
                content: projection.content,
                count: projection.count,
            });
        } catch { /* non-fatal in preview mode */ }
    }
    return projection;
}

/**
 * Generate 1-2 fresh friend posts on the given platform using the existing QQ v2 API + worldbook/story context.
 */
export async function refreshPlatformSocialFeed({
    scopeId,
    platform = 'wechat',
    friends = [],
    facade,
    storyTime = '',
} = {}) {
    const ux = getGlobalUxSettings();
    if (!ux.socialFeedEnabled) return { ok: false, reason: 'disabled', posts: [] };
    const candidates = friends.filter((f) => f && f.kind !== 'group').slice(0, 12);
    if (!candidates.length) return { ok: false, reason: 'no-friends', posts: [] };
    const pfLabel = PLATFORM_FEED_LABELS[platform] || '社交动态';
    const created = [];

    if (typeof facade?.intent?.runAuxPrompt === 'function') {
        try {
            const roster = candidates.map((f) => f.formalName || f.title).join('、');
            const prompt = [
                `请结合当前世界书设定、最近正文剧情与故事时间（${storyTime || '当前'}），从以下「${pfLabel}」好友中挑选 1~2 位，各自发一条极其真实的日常动态：`,
                `候选好友：${roster}`,
                '每条动态占一行，严格使用格式：',
                'POST|好友姓名|动态正文(20~80字口语，贴合人设与近期事件)|可选配图简述(没有留空)|可选定位(没有留空)',
                '不要输出多余解释或序号。',
            ].join('\n');
            const res = await facade.intent.runAuxPrompt({
                conversationId: candidates[0].conversationId,
                purpose: 'social-feed-refresh',
                userPrompt: prompt,
            });
            const raw = asText(res?.text || res?.content);
            if (raw) {
                for (const line of raw.split(/\r?\n/)) {
                    const m = /^POST\|([^|]+)\|([^|]+)(?:\|([^|]*))?(?:\|([^|]*))?$/u.exec(line.trim());
                    if (!m) continue;
                    const authorName = asText(m[1], 80);
                    const matched = candidates.find((c) => (c.formalName || c.title) === authorName) || candidates[0];
                    const post = addSocialPost(scopeId, {
                        platform,
                        conversationId: matched.conversationId,
                        authorId: matched.personId || matched.conversationId,
                        authorName: matched.formalName || matched.title || authorName,
                        authorAvatarAssetId: matched.avatarAssetId || '',
                        isSelf: false,
                        text: asText(m[2], 600),
                        imageDesc: asText(m[3], 200),
                        location: asText(m[4], 80),
                        storyTime,
                        storyFloor: getCurrentStoryFloor(),
                    });
                    if (post) created.push(post);
                }
            }
        } catch { /* fall through to fallback */ }
    }

    if (!created.length) {
        // Preview / offline smart fallback grounded in actual friend conversations
        const sampleTemplates = {
            wechat: [
                { text: '刚忙完手头的事出来透口气，晚风意外地很舒服。', img: '傍晚街角咖啡店落地窗外的霓虹倒影', loc: '东京 · 银座' },
                { text: '本来只想随便逛逛，结果又买了一杯冰拿铁，今天效率还可以。', img: '木桌上的冰拿铁与笔记本', loc: '表参道' },
            ],
            line: [
                { text: '今日の空、すごくきれいだった ✨ 晚点去吃拉面吧！', img: '涉谷黄昏天空与电车高架', loc: '渋谷駅' },
                { text: '刚刚路过甜品店没忍住，限定抹茶芭菲太绝了 🍵', img: '抹茶芭菲特写', loc: '新宿' },
            ],
            whatsapp: [
                { text: 'Late evening coffee run before wrapping up tonight.', img: 'Night street neon & iced americano', loc: 'Tokyo' },
                { text: 'Weekend plans loading… any recommendations?', img: 'City skyline at dusk', loc: 'Roppongi' },
            ],
        };
        const pool = sampleTemplates[platform] || sampleTemplates.wechat;
        const pick = candidates[Math.floor(Math.random() * candidates.length)];
        const tpl = pool[Math.floor(Math.random() * pool.length)];
        const post = addSocialPost(scopeId, {
            platform,
            conversationId: pick.conversationId,
            authorId: pick.personId || pick.conversationId,
            authorName: pick.formalName || pick.title,
            authorAvatarAssetId: pick.avatarAssetId || '',
            isSelf: false,
            text: tpl.text,
            imageDesc: tpl.img,
            location: tpl.loc,
            storyTime,
            storyFloor: getCurrentStoryFloor(),
        });
        if (post) created.push(post);
    }

    await syncSocialFeedWorldbookNow(scopeId, facade);
    return { ok: true, posts: created };
}

/**
 * Trigger authentic friend likes & comments when the user publishes a post!
 */
export async function reactToUserSocialPost({
    scopeId,
    post,
    friends = [],
    facade,
    storyTime = '',
} = {}) {
    const candidates = friends.filter((f) => f && f.kind !== 'group').slice(0, 10);
    if (!post || !candidates.length) return;
    const pfLabel = PLATFORM_FEED_LABELS[post.platform] || '社交动态';

    let handled = false;
    const allowedByKey = new Map();
    candidates.forEach((f) => {
        const formal = asText(f.formalName, 80);
        const title = asText(f.title, 80);
        const canonical = formal || title;
        if (!canonical) return;
        if (formal) allowedByKey.set(formal.toLowerCase(), canonical);
        if (title) allowedByKey.set(title.toLowerCase(), canonical);
    });
    const resolveAllowedFriend = (rawName) => {
        const key = asText(rawName, 80).toLowerCase();
        return key ? (allowedByKey.get(key) || '') : '';
    };

    if (typeof facade?.intent?.runAuxPrompt === 'function') {
        try {
            const roster = candidates.map((f) => f.formalName || f.title).join('、');
            const prompt = [
                `用户刚在「${pfLabel}」发了一条动态：`,
                `内容：${post.text}${post.imageDesc ? ` [配图:${post.imageDesc}]` : ''}${post.location ? ` @${post.location}` : ''}`,
                `可互动好友（仅限以下在本软件互为好友的人）：${roster}`,
                '请按各位好友的人设、与用户关系，决定谁点赞、谁留言（0~3 条自然口语评论）；严禁使用名单外的人物：',
                '点赞行：LIKE|好友1、好友2',
                '评论行：COMMENT|好友姓名|简短口语评论',
                '不要输出多余解释。',
            ].join('\n');
            const res = await facade.intent.runAuxPrompt({
                conversationId: candidates[0].conversationId,
                purpose: 'social-feed-react',
                userPrompt: prompt,
            });
            const raw = asText(res?.text || res?.content);
            if (raw) {
                for (const line of raw.split(/\r?\n/)) {
                    const tLine = line.trim();
                    if (tLine.startsWith('LIKE|')) {
                        const names = tLine.slice(5)
                            .split(/[、,，|]/)
                            .map((s) => resolveAllowedFriend(s))
                            .filter(Boolean);
                        if (names.length) {
                            addSocialPostLikes(scopeId, post.postId, names);
                            handled = true;
                        }
                    } else if (tLine.startsWith('COMMENT|')) {
                        const parts = tLine.slice(8).split('|');
                        const authorName = resolveAllowedFriend(parts[0]);
                        const commentBody = parts.slice(1).join('|').trim();
                        if (parts.length >= 2 && authorName && commentBody) {
                            addSocialPostComment(scopeId, post.postId, {
                                authorName,
                                text: commentBody,
                                storyTime,
                            });
                            handled = true;
                        }
                    }
                }
            }
        } catch { /* fallback below */ }
    }

    if (!handled) {
        const first = candidates[0];
        const likers = candidates.slice(0, 2).map((c) => c.formalName || c.title);
        addSocialPostLikes(scopeId, post.postId, likers);
        addSocialPostComment(scopeId, post.postId, {
            authorName: first.formalName || first.title,
            text: post.location ? `居然去了${post.location}？下次带我一起呀` : '看到啦，今天状态不错嘛～',
            storyTime,
        });
    }
    await syncSocialFeedWorldbookNow(scopeId, facade);
}

/**
 * Trigger an author reply when the user comments on a friend's post!
 */
export async function replyToUserComment({
    scopeId,
    post,
    userCommentText,
    userName = '我',
    facade,
    storyTime = '',
} = {}) {
    if (!post || post.isSelf) {
        await syncSocialFeedWorldbookNow(scopeId, facade);
        return;
    }
    let replyText = '';
    if (typeof facade?.intent?.runAuxPrompt === 'function' && post.conversationId) {
        try {
            const prompt = [
                `你是「${post.authorName}」，你刚在动态里发了：「${post.text}」。`,
                `用户（${userName}）在下面评论：「${userCommentText}」。`,
                '请以你的人设回复一句简短自然的评论（10~40字口语，不要引号和动作描写）。',
            ].join('\n');
            const res = await facade.intent.runAuxPrompt({
                conversationId: post.conversationId,
                purpose: 'social-feed-comment-reply',
                userPrompt: prompt,
            });
            replyText = asText(res?.text || res?.content, 160).replace(/^["「]|["」]$/g, '');
        } catch { /* fallback */ }
    }
    if (!replyText) {
        replyText = '哈哈被你发现了，有空一起呀～';
    }
    addSocialPostComment(scopeId, post.postId, {
        authorName: post.authorName,
        replyTo: userName,
        text: replyText,
        storyTime,
    });
    await syncSocialFeedWorldbookNow(scopeId, facade);
}

/**
 * Open a clean composer dialog to publish a new post on WeChat Moments / LINE VOOM / WhatsApp Status.
 */
export function openComposeSocialPostModal({
    hostEl,
    scopeId,
    platform = 'wechat',
    selfName = '我',
    friends = [],
    facade,
    storyTime = '',
    onPublished = () => {},
} = {}) {
    if (!hostEl) return;
    hostEl.querySelector('.yuzi-ux-modal-backdrop')?.remove();
    const pfLabel = PLATFORM_FEED_LABELS[platform] || '动态';

    const backdrop = el('div', 'yuzi-ux-modal-backdrop', { 'data-ux-compose-post': '1' });
    const card = el('div', 'yuzi-ux-modal-card');
    const head = el('div', 'yuzi-ux-modal-head');
    const title = el('h3', 'yuzi-ux-modal-title');
    title.textContent = `发布 ${pfLabel}`;
    const closeBtn = el('button', 'yuzi-ux-modal-close', { type: 'button' });
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => backdrop.remove());
    head.append(title, closeBtn);

    const form = el('form', 'yuzi-ux-form');
    const textArea = el('textarea', 'yuzi-ux-textarea', {
        rows: '3',
        placeholder: '这一刻的想法…',
        'data-ux-post-text': '1',
    });
    const imgInput = el('input', 'yuzi-ux-input', {
        type: 'text',
        placeholder: '配图画面描述（可选，例如：银座夜景咖啡厅）',
    });
    const locInput = el('input', 'yuzi-ux-input', {
        type: 'text',
        placeholder: '所在位置（可选，例如：东京都 · 银座）',
    });
    const footer = el('div', 'yuzi-ux-modal-actions');
    const cancelBtn = el('button', 'yuzi-ux-btn', { type: 'button' });
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => backdrop.remove());
    const submitBtn = el('button', 'yuzi-ux-btn is-primary', { type: 'submit', 'data-ux-post-submit': '1' });
    submitBtn.textContent = '发表';
    footer.append(cancelBtn, submitBtn);

    form.append(textArea, imgInput, locInput, footer);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = asText(textArea.value, 1000);
        const imageDesc = asText(imgInput.value, 240);
        if (!text && !imageDesc) return;
        submitBtn.disabled = true;
        submitBtn.textContent = '发表中…';
        const post = addSocialPost(scopeId, {
            platform,
            authorName: selfName,
            isSelf: true,
            text,
            imageDesc,
            location: asText(locInput.value, 80),
            storyTime,
            storyFloor: getCurrentStoryFloor(),
        });
        backdrop.remove();
        onPublished(post);
        if (post) {
            await reactToUserSocialPost({ scopeId, post, friends, facade, storyTime });
            onPublished(post);
        }
    });

    card.append(head, form);
    backdrop.append(card);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    hostEl.append(backdrop);
    setTimeout(() => textArea.focus(), 60);
}

/**
 * Render an authentic WeChat Moments (朋友圈) or LINE VOOM feed list container.
 */
export function buildSocialFeedStreamNode({
    hostEl,
    scopeId,
    platform = 'wechat',
    selfName = '我',
    friends = [],
    facade,
    storyTime = '',
    getSettings = getPhoneSettings,
    onPreviewImage = null,
    onToast = null,
    onMutated = () => {},
    onOpenSettings = () => openSettingsEntry('comm_worldbook'),
} = {}) {
    const ux = getGlobalUxSettings();
    const wrap = el('div', `yuzi-ux-feed-wrap is-${platform}`, { 'data-ux-feed': platform });
    const imageGenEnabled = isPlatformImageGenEnabled(getSettings);
    const generatingPostIds = new Set();

    const openFeedLightbox = (src, alt = '') => {
        if (typeof onPreviewImage === 'function') {
            onPreviewImage(src, alt);
            return;
        }
        if (!hostEl || !src) return;
        hostEl.querySelector('.yuzi-ux-lightbox')?.remove();
        const lb = el('div', 'yuzi-ux-lightbox');
        const img = el('img', 'yuzi-ux-lightbox-img', { src, alt });
        lb.append(img);
        lb.addEventListener('click', () => lb.remove());
        hostEl.append(lb);
    };

    if (!ux.socialFeedEnabled) {
        const disabledBox = el('div', 'yuzi-ux-feed-disabled');
        const msg = el('p', '');
        msg.textContent = '社交动态功能当前已关闭（0 token 消耗）';
        const openBtn = el('button', 'yuzi-ux-btn is-primary', { type: 'button', 'data-ux-enable-feed': '1' });
        openBtn.textContent = '开启社交动态';
        openBtn.addEventListener('click', () => {
            updateGlobalUxSettings({ socialFeedEnabled: true });
            onMutated();
        });
        disabledBox.append(msg, openBtn);
        wrap.append(disabledBox);
        return wrap;
    }

    const toolbar = el('div', 'yuzi-ux-feed-toolbar');
    const refreshBtn = el('button', 'yuzi-ux-chip-btn', { type: 'button', 'data-ux-feed-refresh': platform });
    refreshBtn.textContent = '↻ 刷新好友动态';
    refreshBtn.addEventListener('click', async () => {
        refreshBtn.disabled = true;
        refreshBtn.textContent = '刷新中…';
        try {
            await refreshPlatformSocialFeed({ scopeId, platform, friends, facade, storyTime });
            onMutated();
        } finally {
            refreshBtn.disabled = false;
            refreshBtn.textContent = '↻ 刷新好友动态';
        }
    });
    const composeBtn = el('button', 'yuzi-ux-chip-btn is-accent', { type: 'button', 'data-ux-feed-compose': platform });
    composeBtn.textContent = '＋ 发动态';
    composeBtn.addEventListener('click', () => {
        openComposeSocialPostModal({
            hostEl, scopeId, platform, selfName, friends, facade, storyTime, onPublished: onMutated,
        });
    });
    const cfgBtn = el('button', 'yuzi-ux-chip-btn', { type: 'button', 'data-ux-feed-settings': '1' });
    cfgBtn.textContent = '⚙ 同步设置';
    cfgBtn.addEventListener('click', () => onOpenSettings());
    toolbar.append(refreshBtn, composeBtn, cfgBtn);
    wrap.append(toolbar);

    const posts = listSocialPosts(scopeId, platform);
    if (!posts.length) {
        const empty = el('div', 'yuzi-ux-empty-tip');
        empty.textContent = '暂无动态 · 点上方「刷新好友动态」或「发动态」开始体验';
        wrap.append(empty);
        return wrap;
    }

    posts.forEach((post) => {
        const card = el('article', `yuzi-ux-post-card is-${platform}`, { 'data-ux-post-id': post.postId });
        const av = el('div', 'yuzi-ux-post-avatar');
        av.textContent = (post.authorName || '友').slice(0, 1);

        const body = el('div', 'yuzi-ux-post-body');
        const head = el('div', 'yuzi-ux-post-head');
        const name = el('span', 'yuzi-ux-post-author');
        name.textContent = post.authorName;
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
            const photoWrap = el('div', `yuzi-ux-post-photo-wrap${post.generatedImagePath ? ' has-image' : ''}`);
            if (post.generatedImagePath) {
                const img = el('img', 'yuzi-ux-post-photo-img', {
                    src: post.generatedImagePath,
                    alt: post.imageDesc || '动态配图',
                    loading: 'lazy',
                });
                img.addEventListener('click', () => openFeedLightbox(post.generatedImagePath, post.imageDesc));
                photoWrap.append(img);
            } else {
                const imgCard = el('div', 'yuzi-ux-post-photo-card');
                imgCard.textContent = `🖼 ${post.imageDesc}`;
                photoWrap.append(imgCard);
            }
            if (imageGenEnabled && post.imageDesc && typeof facade?.intent?.generateSocialPostImage === 'function') {
                const genBtn = buildImageGenButton({
                    hasImage: Boolean(post.generatedImagePath),
                    loading: generatingPostIds.has(post.postId),
                    label: post.generatedImagePath ? '🔄 重生成' : '✨ 生成配图',
                    attrs: { 'data-ux-post-imggen': post.postId },
                    onClick: async () => {
                        if (generatingPostIds.has(post.postId)) return;
                        generatingPostIds.add(post.postId);
                        genBtn.disabled = true;
                        genBtn.classList.add('is-loading');
                        genBtn.textContent = '⏳ 生成中…';
                        try {
                            const res = await facade.intent.generateSocialPostImage({
                                postId: post.postId,
                                authorName: post.authorName,
                                isSelf: post.isSelf === true,
                                description: post.imageDesc,
                            });
                            if (!res?.ok || !res?.result?.path) {
                                onToast?.(res?.error?.message || '动态配图生成失败', true);
                                return;
                            }
                            updateSocialPostImage(scopeId, post.postId, res.result.path);
                            onToast?.('动态配图生成完成', false);
                            onMutated();
                        } catch (err) {
                            onToast?.(err?.message || '动态配图生成失败', true);
                        } finally {
                            generatingPostIds.delete(post.postId);
                            if (genBtn.isConnected) {
                                genBtn.disabled = false;
                                genBtn.classList.remove('is-loading');
                                genBtn.textContent = post.generatedImagePath ? '🔄 重生成' : '✨ 生成配图';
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

        const actions = el('div', 'yuzi-ux-post-actions');
        const likedBySelf = post.likes.includes(selfName) || post.likes.includes('我');
        const likeBtn = el('button', `yuzi-ux-post-act${likedBySelf ? ' is-liked' : ''}`, {
            type: 'button',
            'data-ux-post-like': post.postId,
        });
        likeBtn.textContent = likedBySelf ? `♥ 已赞 (${post.likes.length})` : `♡ 赞${post.likes.length ? ` (${post.likes.length})` : ''}`;
        likeBtn.addEventListener('click', async () => {
            toggleSocialPostLike(scopeId, post.postId, selfName);
            await syncSocialFeedWorldbookNow(scopeId, facade);
            onMutated();
        });

        const cmtBtn = el('button', 'yuzi-ux-post-act', { type: 'button', 'data-ux-post-cmt-btn': post.postId });
        cmtBtn.textContent = `💬 评论${post.comments.length ? ` (${post.comments.length})` : ''}`;

        const showBtn = el('button', 'yuzi-ux-post-act', { type: 'button', 'data-ux-post-show-story': post.postId });
        showBtn.textContent = '👁 给正文看';
        showBtn.addEventListener('click', async () => {
            const text = formatSocialPostForStory({ platform, post });
            const res = await insertTextIntoStoryComposer(text);
            if (res.ok) {
                showBtn.textContent = '✓ 已填入';
                setTimeout(() => { if (showBtn.isConnected) showBtn.textContent = '👁 给正文看'; }, 1600);
            }
        });

        actions.append(likeBtn, cmtBtn, showBtn);
        if (post.isSelf) {
            const delBtn = el('button', 'yuzi-ux-post-act is-danger', { type: 'button' });
            delBtn.textContent = '删除';
            delBtn.addEventListener('click', async () => {
                deleteSocialPost(scopeId, post.postId);
                await syncSocialFeedWorldbookNow(scopeId, facade);
                onMutated();
            });
            actions.append(delBtn);
        }
        body.append(actions);

        // Inline comment box (hidden until toggled)
        const cmtForm = el('form', 'yuzi-ux-post-cmt-form');
        cmtForm.hidden = true;
        const cmtInput = el('input', 'yuzi-ux-input', {
            type: 'text',
            placeholder: `评论 ${post.authorName}…`,
        });
        const cmtSend = el('button', 'yuzi-ux-btn is-primary', { type: 'submit' });
        cmtSend.textContent = '发';
        cmtForm.append(cmtInput, cmtSend);
        cmtBtn.addEventListener('click', () => {
            cmtForm.hidden = !cmtForm.hidden;
            if (!cmtForm.hidden) cmtInput.focus();
        });
        cmtForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const txt = asText(cmtInput.value, 300);
            if (!txt) return;
            cmtInput.value = '';
            cmtForm.hidden = true;
            addSocialPostComment(scopeId, post.postId, { authorName: selfName, text: txt, storyTime });
            onMutated();
            await replyToUserComment({ scopeId, post, userCommentText: txt, userName: selfName, facade, storyTime });
            onMutated();
        });

        if (post.likes.length || post.comments.length) {
            const socialBox = el('div', 'yuzi-ux-post-social-box');
            if (post.likes.length) {
                const lRow = el('div', 'yuzi-ux-post-likes-line');
                lRow.textContent = `♥ ${post.likes.join('，')}`;
                socialBox.append(lRow);
            }
            post.comments.forEach((c) => {
                const cRow = el('div', 'yuzi-ux-post-cmt-line');
                const who = el('span', 'yuzi-ux-post-cmt-who');
                who.textContent = c.replyTo ? `${c.authorName} 回复 ${c.replyTo}：` : `${c.authorName}：`;
                cRow.append(who, document.createTextNode(c.text));
                socialBox.append(cRow);
            });
            body.append(socialBox);
        }
        body.append(cmtForm);

        card.append(av, body);
        wrap.append(card);
    });

    return wrap;
}

/**
 * Open the unified Multi-Platform UX Settings Modal (accessible from all 5 apps!).
 * Changing pruning limits (`socialFeedMaxCount`, `socialFeedMaxTurns`, `chatWorldbookMaxTurns`)
 * IMMEDIATELY re-projects & prunes worldbook entries on save!
 */
export function openUniversalUxSettingsModal({
    hostEl,
    scopeId,
    facade,
    onSaved = () => {},
} = {}) {
    if (!hostEl) return;
    hostEl.querySelector('.yuzi-ux-modal-backdrop')?.remove();
    const ux = getGlobalUxSettings();

    const backdrop = el('div', 'yuzi-ux-modal-backdrop', { 'data-ux-settings-modal': '1' });
    const card = el('div', 'yuzi-ux-modal-card');
    const head = el('div', 'yuzi-ux-modal-head');
    const title = el('h3', 'yuzi-ux-modal-title');
    title.textContent = '通讯拟真节奏 · 动态 · 清理设置';
    const closeBtn = el('button', 'yuzi-ux-modal-close', { type: 'button' });
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => backdrop.remove());
    head.append(title, closeBtn);

    const form = el('form', 'yuzi-ux-form');

    const makeToggle = (label, hint, checked, key) => {
        const row = el('label', 'yuzi-ux-setting-row');
        const info = el('div', 'yuzi-ux-setting-info');
        const lb = el('div', 'yuzi-ux-setting-label');
        lb.textContent = label;
        const sub = el('div', 'yuzi-ux-setting-hint');
        sub.textContent = hint;
        info.append(lb, sub);
        const inp = el('input', 'yuzi-ux-checkbox', { type: 'checkbox', 'data-ux-key': key });
        inp.checked = checked;
        row.append(info, inp);
        return { row, inp };
    };

    const makeNumber = (label, hint, value, key, min = 0, max = 5000) => {
        const row = el('label', 'yuzi-ux-setting-row');
        const info = el('div', 'yuzi-ux-setting-info');
        const lb = el('div', 'yuzi-ux-setting-label');
        lb.textContent = label;
        const sub = el('div', 'yuzi-ux-setting-hint');
        sub.textContent = hint;
        info.append(lb, sub);
        const inp = el('input', 'yuzi-ux-num-input', {
            type: 'number',
            min: String(min),
            max: String(max),
            value: String(value),
            'data-ux-key': key,
        });
        row.append(info, inp);
        return { row, inp };
    };

    const tPacing = makeToggle(
        '拟真回复节奏',
        'AI 结合人设与时间决定秒回/慢回/逐条打字/离线延后补回，离线时连发或戳一戳不吵醒',
        ux.pacingEnabled,
        'pacingEnabled',
    );
    const tFeed = makeToggle(
        '开启社交动态（朋友圈 / VOOM / 动态）',
        '关闭时动态页停用，0 token 消耗',
        ux.socialFeedEnabled,
        'socialFeedEnabled',
    );
    const tFeedWb = makeToggle(
        '动态同步写入世界书',
        '单条目极简投影，让正文和五端聊天 AI 都能感知近期动态与评论',
        ux.socialFeedSyncWorldbook,
        'socialFeedSyncWorldbook',
    );
    const nFeedCount = makeNumber(
        '动态最多保留条数',
        '默认 30 条，调整后立刻重新清理世界书',
        ux.socialFeedMaxCount,
        'socialFeedMaxCount',
        1,
        200,
    );
    const nFeedTurns = makeNumber(
        '动态超多少轮正文自动移出世界书',
        '默认 20 轮（填 0 表示不按轮数清理），修改后立刻生效',
        ux.socialFeedMaxTurns,
        'socialFeedMaxTurns',
        0,
        5000,
    );
    const nChatTurns = makeNumber(
        '聊天记录超多少轮正文自动移出世界书',
        '0 为不限（原规则）；设如 30/50 轮后，超时会话立刻从世界书移出，手机记录不删',
        ux.chatWorldbookMaxTurns,
        'chatWorldbookMaxTurns',
        0,
        5000,
    );

    const footer = el('div', 'yuzi-ux-modal-actions');
    const cancelBtn = el('button', 'yuzi-ux-btn', { type: 'button' });
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => backdrop.remove());
    const saveBtn = el('button', 'yuzi-ux-btn is-primary', { type: 'submit', 'data-ux-settings-save': '1' });
    saveBtn.textContent = '保存并立即生效';
    footer.append(cancelBtn, saveBtn);

    form.append(
        tPacing.row,
        tFeed.row,
        tFeedWb.row,
        nFeedCount.row,
        nFeedTurns.row,
        nChatTurns.row,
        footer,
    );

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        const next = updateGlobalUxSettings({
            pacingEnabled: tPacing.inp.checked,
            socialFeedEnabled: tFeed.inp.checked,
            socialFeedSyncWorldbook: tFeedWb.inp.checked,
            socialFeedMaxCount: Number(nFeedCount.inp.value),
            socialFeedMaxTurns: Number(nFeedTurns.inp.value),
            chatWorldbookMaxTurns: Number(nChatTurns.inp.value),
        });
        // IMMEDIATELY re-project & prune BOTH chat worldbook and social feed worldbook!
        try {
            await facade?.intent?.updateGlobalSettings?.({
                worldbook: { maxStoryTurns: next.chatWorldbookMaxTurns },
            });
        } catch { /* ignore if preview stub doesn't track worldbook */ }
        await syncSocialFeedWorldbookNow(scopeId, facade);
        backdrop.remove();
        onSaved(next);
    });

    card.append(head, form);
    backdrop.append(card);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    hostEl.append(backdrop);
}
