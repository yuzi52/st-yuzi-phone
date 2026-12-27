/**
 * Centralized prompt builders, strict candidate-whitelisted response parsers,
 * Worldbook projection formatter, and same-app chat-awareness builder for
 * B4 Social Feed (WeChat Moments / LINE VOOM / WhatsApp Status).
 */

import {
    LINE_PLATFORM_ID,
    normalizeMessagingPlatform,
    resolveMessagingPlatformLabel,
    WECHAT_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
} from '../platforms.js';
import {
    getGlobalUxSettings,
    listSocialPosts,
} from '../storage/ux-state-store.js';

export const SOCIAL_FEED_SUPPORTED_PLATFORMS = Object.freeze([
    WECHAT_PLATFORM_ID,
    LINE_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
]);

const MAX_CHAT_FEED_CONTEXT_CHARS = 700;
const MAX_REFRESH_PARSED_POSTS = 4;
const DEFAULT_WORLDBOOK_SOCIAL_POSTS = 30;
const PLACEHOLDER_EMPTY_RE = /^(?:无|没有|暂无|留空|空|none|null|n\/a|-|—+)$/i;

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function compactLine(value, maxLength = 0) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!maxLength || text.length <= maxLength) return text;
    return `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

function normalizeNameKey(value) {
    return asText(value, 120).toLocaleLowerCase('zh-CN');
}

function stripWrappingQuotes(value) {
    let text = asText(value);
    const pairs = [
        ['"', '"'],
        ["'", "'"],
        ['“', '”'],
        ['‘', '’'],
        ['「', '」'],
        ['『', '』'],
        ['【', '】'],
    ];
    let changed = true;
    while (changed && text.length >= 2) {
        changed = false;
        for (const [open, close] of pairs) {
            if (text.startsWith(open) && text.endsWith(close)) {
                text = text.slice(open.length, text.length - close.length).trim();
                changed = true;
            }
        }
    }
    return text;
}

function cleanOptionalField(value, maxLength) {
    const text = asText(value, maxLength);
    if (!text || PLACEHOLDER_EMPTY_RE.test(text)) return '';
    return text;
}

function resolveSocialFeedDisplayLabel(platform) {
    const normalized = normalizeMessagingPlatform(platform);
    if (normalized === WECHAT_PLATFORM_ID) return '微信朋友圈';
    if (normalized === LINE_PLATFORM_ID) return 'LINE VOOM';
    if (normalized === WHATSAPP_PLATFORM_ID) return 'WhatsApp动态';
    return resolveMessagingPlatformLabel(normalized);
}

function resolveCandidatePrimaryName(candidate) {
    if (typeof candidate === 'string') return asText(candidate, 120);
    if (!candidate || typeof candidate !== 'object') return '';
    return asText(candidate.formalName, 120)
        || asText(candidate.name, 120)
        || asText(candidate.title, 120);
}

function buildCandidateWhitelist(candidates = []) {
    const map = new Map();
    if (!Array.isArray(candidates)) return map;
    for (const raw of candidates) {
        const canonicalName = resolveCandidatePrimaryName(raw);
        if (!canonicalName) continue;
        const entry = typeof raw === 'object' && raw !== null
            ? {
                authorName: canonicalName,
                conversationId: asText(raw.conversationId, 256),
                authorId: asText(raw.personId || raw.authorId, 256),
                authorAvatarAssetId: asText(raw.avatarAssetId || raw.authorAvatarAssetId, 256),
            }
            : {
                authorName: canonicalName,
                conversationId: '',
                authorId: '',
                authorAvatarAssetId: '',
            };
        const aliases = typeof raw === 'object' && raw !== null
            ? [raw.formalName, raw.title, raw.name]
            : [raw];
        for (const alias of aliases) {
            const key = normalizeNameKey(alias);
            if (key && !map.has(key)) {
                map.set(key, entry);
            }
        }
    }
    return map;
}

function matchCandidateWhitelist(rawAuthor, whitelist) {
    if (!whitelist || whitelist.size === 0) return null;
    const directKey = normalizeNameKey(rawAuthor);
    if (directKey && whitelist.has(directKey)) {
        return whitelist.get(directKey);
    }
    const strippedKey = normalizeNameKey(stripWrappingQuotes(rawAuthor));
    if (strippedKey && whitelist.has(strippedKey)) {
        return whitelist.get(strippedKey);
    }
    return null;
}

function cleanResponseLines(rawText) {
    const raw = String(rawText ?? '').replace(/```[\s\S]*?```/g, (block) => (
        block.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '')
    ));
    return raw
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/^[-*•]\s+/, '').replace(/^\d+[.)、]\s+/, '').trim())
        .filter(Boolean);
}

// ---------- 1. Refresh Social Feed Prompt & Parser ----------

export function buildSocialFeedRefreshPrompt({
    platformLabel = '微信朋友圈',
    candidates = [],
    recentPosts = [],
    storyTime = '',
} = {}) {
    const safeLabel = asText(platformLabel, 64) || '微信朋友圈';
    const candidateLines = (Array.isArray(candidates) ? candidates : [])
        .map((item) => {
            const name = resolveCandidatePrimaryName(item);
            if (!name) return '';
            const snippet = typeof item === 'object' && item !== null
                ? compactLine(item.recentChatSnippet, 120)
                : '';
            return snippet ? `- ${name}（近期私聊：${snippet}）` : `- ${name}`;
        })
        .filter(Boolean);

    const recentLines = (Array.isArray(recentPosts) ? recentPosts : [])
        .slice(0, 6)
        .map((post) => {
            const author = asText(post?.authorName, 80) || '好友';
            const body = compactLine(post?.text || post?.imageDesc, 80);
            return body ? `- ${author}：${body}` : '';
        })
        .filter(Boolean);

    const sections = [
        `请为「${safeLabel}」刷新生成 1~2 条好友刚发布的社交动态。`,
        storyTime ? `当前故事时间：${asText(storyTime, 64)}` : '',
        candidateLines.length
            ? `候选好友（仅限以下在本软件互为好友的人）：\n${candidateLines.join('\n')}`
            : '候选好友：无',
        recentLines.length
            ? `本平台最近已发过的动态（请避免重复相同话题或句式）：\n${recentLines.join('\n')}`
            : '',
        [
            '严格规则：',
            '1. 只能从上述候选好友名单中挑选 1~2 人发动态，绝不可编造名单之外的人物。',
            '2. 严格贴合当前故事世界观设定（古代/奇幻/现代等）与角色性格、近期经历，勿出现违背世界观的现代词或 OOC。',
            '3. 每条动态严格按以下单行格式输出，不要输出任何额外解释、序号或代码块：',
            'POST|好友姓名|动态正文(20~80字口语，贴合人设与近期事件，正文勿含竖线)|可选配图简述(没有留空)|可选定位(没有留空)',
        ].join('\n'),
    ].filter(Boolean);

    return sections.join('\n\n');
}

export function parseSocialFeedRefreshResponse(rawText = '', candidates = []) {
    const whitelist = buildCandidateWhitelist(candidates);
    if (whitelist.size === 0) return [];
    const lines = cleanResponseLines(rawText);
    const results = [];
    const seen = new Set();

    for (const line of lines) {
        const match = /^POST\s*[|｜]\s*([^|｜]+?)\s*[|｜]\s*(.+)$/i.exec(line);
        if (!match) continue;
        const matchedCandidate = matchCandidateWhitelist(match[1], whitelist);
        // Strict whitelist: drop hallucinated authors instead of falling back to candidates[0].
        if (!matchedCandidate) continue;

        const rest = match[2];
        const parts = rest.split(/[|｜]/);
        let text = '';
        let imageDesc = '';
        let location = '';

        if (parts.length >= 3) {
            location = cleanOptionalField(parts[parts.length - 1], 120);
            imageDesc = cleanOptionalField(parts[parts.length - 2], 400);
            text = asText(parts.slice(0, -2).join('|'), 2000);
        } else if (parts.length === 2) {
            text = asText(parts[0], 2000);
            imageDesc = cleanOptionalField(parts[1], 400);
        } else {
            text = asText(rest, 2000);
        }

        if (!text && !imageDesc) continue;
        const dedupeKey = `${normalizeNameKey(matchedCandidate.authorName)}\0${text}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        results.push({
            authorName: matchedCandidate.authorName,
            conversationId: matchedCandidate.conversationId,
            authorId: matchedCandidate.authorId,
            authorAvatarAssetId: matchedCandidate.authorAvatarAssetId,
            text,
            imageDesc,
            location,
        });
        if (results.length >= MAX_REFRESH_PARSED_POSTS) break;
    }

    return results;
}

// ---------- 2. Post Reaction (Likes & Comments) Prompt & Parser ----------

export function buildSocialFeedReactPrompt({
    platformLabel = '微信朋友圈',
    post = {},
    candidates = [],
    storyTime = '',
} = {}) {
    const safeLabel = asText(platformLabel, 64) || '微信朋友圈';
    const candidateNames = (Array.isArray(candidates) ? candidates : [])
        .map((item) => resolveCandidatePrimaryName(item))
        .filter(Boolean);

    const postParts = [
        `发布者：${asText(post?.authorName, 120) || '我'}`,
        asText(post?.text, 1000) ? `正文：${asText(post.text, 1000)}` : '',
        asText(post?.imageDesc, 400) ? `配图内容：${asText(post.imageDesc, 400)}` : '',
        asText(post?.location, 120) ? `定位：${asText(post.location, 120)}` : '',
    ].filter(Boolean);

    const sections = [
        `主角刚在「${safeLabel}」发了一条新动态，请判断哪些同软件好友会自然看到并点赞或评论。`,
        storyTime ? `当前故事时间：${asText(storyTime, 64)}` : '',
        `动态内容：\n${postParts.join('\n')}`,
        `仅限以下在本软件互为好友的人：${candidateNames.length ? candidateNames.join('、') : '无'}`,
        [
            '严格规则：',
            '1. 只能从上述名单中选择符合人物性格、当前关系与世界观的好友互动，绝不可编造名单之外的人物。',
            '2. 如果此刻大家都在忙、关系疏远或不适合互动，直接单独输出一行：NONE',
            '3. 否则严格按以下格式输出（可只有 LIKE 或只有 COMMENT，不要多余解释）：',
            'LIKE|好友1、好友2',
            'COMMENT|好友姓名|简短口语评论',
        ].join('\n'),
    ].filter(Boolean);

    return sections.join('\n\n');
}

export function parseSocialFeedReactResponse(rawText = '', candidates = []) {
    const whitelist = buildCandidateWhitelist(candidates);
    const lines = cleanResponseLines(rawText);
    const likes = [];
    const seenLikes = new Set();
    const comments = [];
    let explicitNone = false;

    for (const line of lines) {
        if (/^NONE[\s。.!！]*$/i.test(line)) {
            explicitNone = true;
            continue;
        }

        const likeMatch = /^LIKE\s*[|｜]\s*(.+)$/i.exec(line);
        if (likeMatch && whitelist.size > 0) {
            const rawTokens = likeMatch[1]
                .split(/[、,，;；/／|｜]+/)
                .map((token) => token.trim())
                .filter(Boolean);
            for (const token of rawTokens) {
                const direct = matchCandidateWhitelist(token, whitelist);
                if (direct) {
                    const key = normalizeNameKey(direct.authorName);
                    if (!seenLikes.has(key)) {
                        seenLikes.add(key);
                        likes.push(direct.authorName);
                    }
                    continue;
                }
                // If space-separated without Chinese commas, only accept if every token is a valid candidate.
                const subTokens = token.split(/\s+/).filter(Boolean);
                if (subTokens.length > 1) {
                    const matchedSubs = subTokens.map((sub) => matchCandidateWhitelist(sub, whitelist));
                    if (matchedSubs.every(Boolean)) {
                        for (const item of matchedSubs) {
                            const key = normalizeNameKey(item.authorName);
                            if (!seenLikes.has(key)) {
                                seenLikes.add(key);
                                likes.push(item.authorName);
                            }
                        }
                    }
                }
            }
            continue;
        }

        const commentMatch = /^COMMENT\s*[|｜]\s*([^|｜]+?)\s*[|｜]\s*(.+)$/i.exec(line);
        if (commentMatch && whitelist.size > 0) {
            const matchedCandidate = matchCandidateWhitelist(commentMatch[1], whitelist);
            if (!matchedCandidate) continue;
            const commentText = stripWrappingQuotes(commentMatch[2]).slice(0, 600);
            if (!commentText) continue;
            comments.push({
                authorName: matchedCandidate.authorName,
                text: commentText,
            });
        }
    }

    return {
        ok: likes.length > 0 || comments.length > 0 || explicitNone,
        likes,
        comments,
        explicitNone,
    };
}

// ---------- 3. Comment Reply Prompt & Parser ----------

export function buildSocialFeedCommentReplyPrompt({
    platformLabel = '微信朋友圈',
    post = {},
    userName = '我',
    userCommentText = '',
    recentComments = [],
} = {}) {
    const safeLabel = asText(platformLabel, 64) || '微信朋友圈';
    const postAuthor = asText(post?.authorName, 120) || '好友';
    const safeUserName = asText(userName, 120) || '我';
    const commentsSource = Array.isArray(recentComments) && recentComments.length
        ? recentComments
        : (Array.isArray(post?.comments) ? post.comments : []);
    const commentLines = commentsSource
        .slice(-6)
        .map((c) => {
            const who = asText(c?.authorName, 80) || '好友';
            const replyPart = asText(c?.replyTo, 80) ? ` 回复 ${asText(c.replyTo, 80)}` : '';
            const body = compactLine(c?.text, 160);
            return body ? `- ${who}${replyPart}：${body}` : '';
        })
        .filter(Boolean);

    const postParts = [
        asText(post?.text, 1000) ? `动态正文：${asText(post.text, 1000)}` : '',
        asText(post?.imageDesc, 400) ? `配图：${asText(post.imageDesc, 400)}` : '',
        asText(post?.location, 120) ? `定位：${asText(post.location, 120)}` : '',
    ].filter(Boolean);

    const sections = [
        `请完全代入「${postAuthor}」，在「${safeLabel}」回复「${safeUserName}」在你这条动态下的新评论。`,
        postParts.length ? postParts.join('\n') : '',
        commentLines.length ? `已有评论：\n${commentLines.join('\n')}` : '',
        `「${safeUserName}」刚刚评论：${asText(userCommentText, 600)}`,
        '请直接输出 1 句自然口语回复（5~60字，贴合人设与世界观；不要带引号、不要写姓名冒号前缀、不要加动作旁白）。',
    ].filter(Boolean);

    return sections.join('\n\n');
}

export function parseSocialFeedCommentReplyResponse(rawText = '') {
    const lines = cleanResponseLines(rawText);
    if (!lines.length) return '';
    let joined = lines.join(' ').trim();
    if (/^(?:NONE|无)[\s。.!！]*$/i.test(joined)) return '';

    // Strip common model prefixes like "REPLY|", "COMMENT|Name|", "回复：", or "姓名："
    joined = joined
        .replace(/^(?:REPLY|COMMENT)\s*[|｜]\s*(?:[^|｜]{1,32}[|｜]\s*)?/i, '')
        .replace(/^(?:回复\s*[^:：]{0,24}[:：]\s*)/, '')
        .replace(/^[^\s:：]{1,20}[:：]\s*/, '')
        .trim();

    const cleaned = stripWrappingQuotes(joined).slice(0, 600).trim();
    if (!cleaned || /^(?:NONE|无)[\s。.!！]*$/i.test(cleaned)) return '';
    return cleaned;
}

// ---------- 4. Worldbook Projection Formatter ----------

function formatPostMeta(post, { maxLikes = 8, maxComments = 3, maxCommentChars = 40 } = {}) {
    const parts = [];
    if (Array.isArray(post.likes) && post.likes.length > 0) {
        const shown = post.likes.slice(0, maxLikes).join('、');
        const extra = post.likes.length > maxLikes ? `等${post.likes.length}人` : '';
        parts.push(`赞：${shown}${extra}`);
    }
    if (Array.isArray(post.comments) && post.comments.length > 0) {
        const shownComments = post.comments
            .slice(-maxComments)
            .map((c) => {
                const who = asText(c?.authorName, 60) || '好友';
                const to = asText(c?.replyTo, 60) ? `回复${asText(c.replyTo, 60)}` : '';
                const text = compactLine(c?.text, maxCommentChars);
                return text ? `${who}${to}:${text}` : '';
            })
            .filter(Boolean);
        if (shownComments.length > 0) {
            parts.push(`评：${shownComments.join('；')}`);
        }
    }
    return parts.length ? `（${parts.join('｜')}）` : '';
}

export function buildSocialFeedWorldbookProjection(scopeId) {
    const ux = getGlobalUxSettings();
    if (ux.socialFeedEnabled !== true || ux.socialFeedSyncWorldbook !== true) {
        return { enabled: false, count: 0, content: '' };
    }

    const allPosts = listSocialPosts(scopeId);
    if (!allPosts.length) {
        return { enabled: false, count: 0, content: '' };
    }

    const maxCount = Math.max(1, Math.min(200, Math.trunc(Number(ux.socialFeedMaxCount) || DEFAULT_WORLDBOOK_SOCIAL_POSTS)));
    const visiblePosts = allPosts.slice(0, maxCount);

    if (!visiblePosts.length) {
        return { enabled: false, count: 0, content: '' };
    }

    const lines = [
        '<yuzi>',
        `【手机社交动态（近 ${visiblePosts.length} 条）】`,
        '[规则] 仅同软件互为好友的角色可见对应动态（如微信好友看不到 LINE VOOM）；正文未描写刷手机或展示屏幕前，勿默认主角或旁人已看过这些动态。',
    ];

    for (const post of visiblePosts) {
        const timePart = post.storyTime ? `[${compactLine(post.storyTime, 32)}]` : '';
        const platformLabel = resolveSocialFeedDisplayLabel(post.platform);
        const author = asText(post.authorName, 80) || (post.isSelf ? '我' : '好友');
        const body = compactLine(post.text, 140);
        const imagePart = post.imageDesc
            ? ` [配图:${compactLine(post.imageDesc, 60)}]`
            : (post.generatedImagePath ? ' [配图]' : '');
        const locPart = post.location ? ` @${compactLine(post.location, 30)}` : '';
        const metaPart = formatPostMeta(post, { maxLikes: 8, maxComments: 3, maxCommentChars: 40 });
        lines.push(`- ${timePart}[${platformLabel}] ${author}：${body}${imagePart}${locPart}${metaPart}`);
    }

    lines.push('</yuzi>');
    return {
        enabled: true,
        count: visiblePosts.length,
        content: lines.join('\n'),
    };
}

// ---------- 5. Same-App Chat Awareness Context Builder ----------

export function buildChatPromptSocialFeedContext({
    scopeId,
    platform,
    participantNames = [],
    maxPosts = 4,
} = {}) {
    const ux = getGlobalUxSettings();
    if (ux.socialFeedEnabled !== true) return '';

    const normalizedPlatform = normalizeMessagingPlatform(platform);
    if (!SOCIAL_FEED_SUPPORTED_PLATFORMS.includes(normalizedPlatform)) return '';

    const posts = listSocialPosts(scopeId, normalizedPlatform);
    if (!posts.length) return '';

    const limit = Math.max(1, Math.min(8, Math.trunc(Number(maxPosts) || 4)));

    const participantSet = new Set(
        (Array.isArray(participantNames) ? participantNames : [])
            .map((name) => normalizeNameKey(name))
            .filter(Boolean),
    );

    const relevant = posts
        .filter((post) => {
            if (post.isSelf === true) return true;
            if (participantSet.has(normalizeNameKey(post.authorName))) return true;
            if (Array.isArray(post.likes) && post.likes.some((n) => participantSet.has(normalizeNameKey(n)))) {
                return true;
            }
            if (Array.isArray(post.comments) && post.comments.some((c) => (
                participantSet.has(normalizeNameKey(c?.authorName))
                || (c?.replyTo && participantSet.has(normalizeNameKey(c.replyTo)))
            ))) {
                return true;
            }
            return false;
        })
        .slice(0, limit);

    if (!relevant.length) return '';

    const platformLabel = resolveMessagingPlatformLabel(normalizedPlatform);
    const header = `【本软件（${platformLabel}）近期动态参考】`;
    const lines = [header];
    let totalLen = header.length;

    for (const post of relevant) {
        const timePart = post.storyTime ? `[${compactLine(post.storyTime, 24)}] ` : '';
        const author = asText(post.authorName, 60) || (post.isSelf ? '我' : '好友');
        const body = compactLine(post.text, 90);
        const imagePart = post.imageDesc
            ? ` [配图:${compactLine(post.imageDesc, 40)}]`
            : (post.generatedImagePath ? ' [配图]' : '');
        const locPart = post.location ? ` @${compactLine(post.location, 24)}` : '';
        const metaPart = formatPostMeta(post, { maxLikes: 6, maxComments: 3, maxCommentChars: 36 });
        let line = `- ${timePart}${author}：${body}${imagePart}${locPart}${metaPart}`;

        const projectedLen = totalLen + 1 + line.length;
        if (projectedLen > MAX_CHAT_FEED_CONTEXT_CHARS) {
            if (lines.length === 1) {
                const budget = Math.max(40, MAX_CHAT_FEED_CONTEXT_CHARS - totalLen - 1);
                line = compactLine(line, budget);
                lines.push(line);
            }
            break;
        }
        lines.push(line);
        totalLen = projectedLen;
    }

    return lines.length > 1 ? lines.join('\n') : '';
}
