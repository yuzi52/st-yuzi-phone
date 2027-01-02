import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';
import {
    KAKAOTALK_PLATFORM_ID,
    LINE_PLATFORM_ID,
    MESSAGING_PLATFORMS,
    QQ_PLATFORM_ID,
    WECHAT_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
    getMessagingPlatformDefinition,
    normalizeMessagingPlatform,
    resolveMessagingPlatformLabel,
    tryParseMessagingPlatform,
} from '../qq-v2/platforms.js';

export const BODY_FRIEND_ADD_ID = 'builtin-friend-add';
export const FRIEND_ADD_PLATFORMS_PLACEHOLDER = '{{可用聊天软件}}';

const FRIEND_ADD_TAG_PATTERN = /[\[【]\s*添加好友\s*[|｜]([^[\]【】\r\n]+)[\]】]/gu;
const THINKING_BLOCK_PATTERN = /<(think|thinking|thought)(?:\s[^>]*)?>[\s\S]*?<\/\1>/giu;
const INVALID_NAME_PATTERN = /[\r\n|｜[\]【】]/u;
const MAX_FRIEND_NAME_LENGTH = 32;

const PLATFORM_ICONS = Object.freeze({
    [WECHAT_PLATFORM_ID]: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M9.5 4.5c-3.87 0-7 2.58-7 5.75 0 1.81 1.02 3.43 2.62 4.48l-.65 2.02 2.27-1.15c.86.26 1.79.4 2.76.4.35 0 .69-.02 1.02-.06a5.28 5.28 0 0 1-.27-1.69c0-3.04 2.77-5.5 6.2-5.5.17 0 .33.01.5.02C16.32 6.24 13.2 4.5 9.5 4.5Zm-2.3 4.6a.95.95 0 1 1 0-1.9.95.95 0 0 1 0 1.9Zm4.6 0a.95.95 0 1 1 0-1.9.95.95 0 0 1 0 1.9Z"/><path d="M16.45 10.25c-2.9 0-5.25 1.95-5.25 4.35s2.35 4.35 5.25 4.35c.72 0 1.4-.12 2.03-.34l1.72.88-.48-1.53c1.22-.8 1.98-2.01 1.98-3.36 0-2.4-2.35-4.35-5.25-4.35Zm-1.75 3.6a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Zm3.5 0a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z"/></svg>',
    [QQ_PLATFORM_ID]: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M12 3.5c-3.1 0-5.1 2.25-5.1 5.35 0 .68.08 1.32.22 1.92-1.1 1.25-1.92 3.05-1.78 4.48.1.95.68 1.15 1.32.68.38-.28.72-.78 1.02-1.35.42 1.15 1.22 2.15 2.32 2.75-.92.35-1.65.98-1.65 1.57 0 .65.95 1.1 2.35 1.1.78 0 1.3-.18 1.3-.18s.52.18 1.3.18c1.4 0 2.35-.45 2.35-1.1 0-.59-.73-1.22-1.65-1.57 1.1-.6 1.9-1.6 2.32-2.75.3.57.64 1.07 1.02 1.35.64.47 1.22.27 1.32-.68.14-1.43-.68-3.23-1.78-4.48.14-.6.22-1.24.22-1.92C17.1 5.75 15.1 3.5 12 3.5Z"/></svg>',
    [LINE_PLATFORM_ID]: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M12 4C6.95 4 3 7.36 3 11.5c0 3.7 3.28 6.8 7.72 7.39.3.06.71.2.81.46.09.24.06.61.03.85l-.13.79c-.04.24-.19.93.81.51 1-.42 5.4-3.18 7.37-5.44C20.99 14.55 21 13.08 21 11.5 21 7.36 17.05 4 12 4Z"/></svg>',
    [WHATSAPP_PLATFORM_ID]: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2Z"/></svg>',
    [KAKAOTALK_PLATFORM_ID]: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M12 4.5c-4.97 0-9 3.13-9 7 0 2.48 1.65 4.66 4.14 5.91l-.84 3.09c-.07.26.22.46.44.31l3.66-2.42c.52.07 1.06.11 1.6.11 4.97 0 9-3.13 9-7s-4.03-7-9-7Z"/></svg>',
});

const CHECK_ICON = '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4l3.1 3.1 6.5-6.6"/></svg>';

const FRIEND_ADD_STYLE = `
:host { display: block; width: 100%; max-width: 100%; }
* { box-sizing: border-box; }
.wrap { display: flex; justify-content: center; width: 100%; }
.pill {
    --accent: #0099E5;
    --badge-bg: linear-gradient(135deg, #2BC4FF, #0099E5);
    --badge-fg: #ffffff;
    --check-color: #38BDF8;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    padding: 6px 13px 6px 8px;
    border-radius: 999px;
    font: 400 13px/1.35 "PingFang SC","Microsoft YaHei",-apple-system,BlinkMacSystemFont,sans-serif;
    background: #25272f;
    border: 1px solid color-mix(in srgb, var(--accent) 34%, #383b46);
    color: #eef0f5;
    box-shadow: 0 3px 12px -4px rgba(0, 0, 0, 0.45);
    text-align: left;
    text-indent: 0;
    text-shadow: none;
}
.pill[data-platform="wechat"] {
    --accent: #07C160;
    --badge-bg: linear-gradient(135deg, #09CA65, #07C160);
    --badge-fg: #ffffff;
    --check-color: #4ADE80;
}
.pill[data-platform="line"] {
    --accent: #06C755;
    --badge-bg: linear-gradient(135deg, #08D65E, #06C755);
    --badge-fg: #ffffff;
    --check-color: #4ADE80;
}
.pill[data-platform="whatsapp"] {
    --accent: #25D366;
    --badge-bg: linear-gradient(135deg, #44E878, #25D366);
    --badge-fg: #ffffff;
    --check-color: #4ADE80;
}
.pill[data-platform="kakaotalk"] {
    --accent: #FEE500;
    --badge-bg: linear-gradient(135deg, #FFEB00, #FEE500);
    --badge-fg: #3C1E1E;
    --check-color: #FACC15;
}
.badge {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--badge-bg);
    color: var(--badge-fg);
}
.text {
    min-width: 0;
    overflow-wrap: anywhere;
}
.muted {
    color: #9da2b0;
    font-size: 12.5px;
}
.name {
    color: #eef0f5;
    font-weight: 600;
}
.check {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--check-color);
}
`.trim();

export function getVisibleMessagingPlatforms(phoneSettings) {
    const hidden = phoneSettings?.hiddenTableApps;
    const visible = MESSAGING_PLATFORMS.filter(platform => hidden?.[platform.appId] !== true);
    return visible.length ? visible : [getMessagingPlatformDefinition(QQ_PLATFORM_ID)];
}

export function formatVisibleMessagingPlatforms(phoneSettings) {
    return getVisibleMessagingPlatforms(phoneSettings).map(platform => platform.name).join('、');
}

export function resolveFriendAddPrompt(promptText, availablePlatforms) {
    const text = String(promptText ?? '');
    if (!text.includes(FRIEND_ADD_PLATFORMS_PLACEHOLDER)) return text;
    const fallback = getMessagingPlatformDefinition(QQ_PLATFORM_ID).name;
    const resolved = (Array.isArray(availablePlatforms)
        ? availablePlatforms.map(item => String(typeof item === 'string' ? item : item?.name ?? '').trim()).filter(Boolean).join('、')
        : String(availablePlatforms ?? '')).trim() || fallback;
    return text.replaceAll(FRIEND_ADD_PLATFORMS_PLACEHOLDER, resolved);
}

export function stripThinkingBlocks(text) {
    const source = String(text ?? '');
    return source.includes('<') ? source.replace(THINKING_BLOCK_PATTERN, '') : source;
}

function isValidFriendName(name) {
    return Boolean(name) && !INVALID_NAME_PATTERN.test(name) && Array.from(name).length <= MAX_FRIEND_NAME_LENGTH;
}

/** Positions refer to visible text, never to HTML. Invalid or unknown platforms stay untouched. */
export function parseBodyFriendAdds(text, options = {}) {
    const sourceText = String(text ?? '');
    if (!sourceText.includes('添加好友')) return [];
    const defaultPlatform = tryParseMessagingPlatform(options?.defaultPlatform) || QQ_PLATFORM_ID;
    const result = [];
    for (const match of sourceText.matchAll(FRIEND_ADD_TAG_PATTERN)) {
        const parts = match[1].split(/[|｜]/u).map(part => part.trim());
        let platform = '';
        let name = '';
        if (parts.length === 1) {
            platform = defaultPlatform;
            name = parts[0];
        } else if (parts.length === 2) {
            platform = tryParseMessagingPlatform(parts[0]);
            name = parts[1];
        } else {
            continue;
        }
        if (!platform || !isValidFriendName(name)) continue;
        result.push({
            start: match.index,
            end: match.index + match[0].length,
            raw: match[0],
            platform,
            platformLabel: resolveMessagingPlatformLabel(platform),
            name,
        });
    }
    return result;
}

export function createFriendAddView(match) {
    const platform = normalizeMessagingPlatform(match?.platform);
    const platformLabel = String(match?.platformLabel ?? '').trim() || resolveMessagingPlatformLabel(platform);
    const name = String(match?.name ?? '').trim();
    const icon = PLATFORM_ICONS[platform] || PLATFORM_ICONS[QQ_PLATFORM_ID];

    const node = document.createElement('span');
    node.className = 'yuzi-body-module-view';
    node.setAttribute('data-yuzi-body-module', BODY_FRIEND_ADD_ID);

    const root = typeof node.attachShadow === 'function' ? node.attachShadow({ mode: 'open' }) : node;
    const style = document.createElement('style');
    style.textContent = FRIEND_ADD_STYLE;

    const wrap = document.createElement('span');
    wrap.className = 'wrap';
    wrap.innerHTML = `<span class="pill" data-platform="${escapeHtmlAttr(platform)}" role="note" aria-label="${escapeHtmlAttr(`${platformLabel} · 已添加 ${name} 为好友`)}"><span class="badge" aria-hidden="true">${icon}</span><span class="text"><span class="muted">${escapeHtml(platformLabel)} · 已添加</span> <span class="name">${escapeHtml(name)}</span> <span class="muted">为好友</span></span><span class="check" aria-hidden="true">${CHECK_ICON}</span></span>`;
    root.append(style, wrap);

    return {
        node,
        updateStyle() {},
        dispose() {},
    };
}

export function resolveReceivedChatMessage(chat, messageId) {
    if (!Array.isArray(chat) || !chat.length) return null;
    if (messageId !== undefined && messageId !== null && messageId !== '') {
        const numeric = Number(messageId);
        if (Number.isInteger(numeric) && numeric >= 0 && numeric < chat.length && chat[numeric]) {
            return { floorIndex: numeric, message: chat[numeric] };
        }
    }
    const fallbackIndex = chat.length - 1;
    const message = chat[fallbackIndex];
    return message ? { floorIndex: fallbackIndex, message } : null;
}

export function isEligibleAiProseMessage(message) {
    return Boolean(message && typeof message === 'object')
        && !message.is_user
        && !message.is_system
        && !message.is_hidden
        && message.is_successful !== false
        && message.isSuccessful !== false;
}

export async function applyBodyFriendAdds({ matches, facade, allowedPlatforms = null, isCurrent = () => true }) {
    if (!Array.isArray(matches) || !matches.length || !facade?.query?.conversations || !facade?.intent?.createPrivateConversation) {
        return { ok: false, added: 0, restored: 0, skipped: 0 };
    }
    const allowedSet = allowedPlatforms
        ? new Set([...allowedPlatforms].map(item => normalizeMessagingPlatform(typeof item === 'string' ? item : item?.id)))
        : null;
    const uniqueByName = [];
    const seenNames = new Set();
    for (const item of matches) {
        const name = String(item?.name ?? '').trim();
        const platform = normalizeMessagingPlatform(item?.platform);
        if (!name || seenNames.has(name) || (allowedSet && !allowedSet.has(platform))) continue;
        seenNames.add(name);
        uniqueByName.push({ name, platform });
    }
    if (!uniqueByName.length || !isCurrent()) {
        return { ok: true, added: 0, restored: 0, skipped: 0 };
    }

    const listed = await facade.query.conversations({ kind: 'private' });
    if (!isCurrent()) return { ok: false, added: 0, restored: 0, skipped: 0 };
    if (!listed?.ok || !Array.isArray(listed.conversations)) {
        return { ok: false, added: 0, restored: 0, skipped: 0 };
    }

    const existingByName = new Map();
    for (const conv of listed.conversations) {
        if (!conv || conv.kind !== 'private' || conv.assistantCharacterId) continue;
        const formalName = String(conv.formalName || conv.person?.formalName || '').trim();
        if (formalName && !existingByName.has(formalName)) {
            existingByName.set(formalName, conv);
        }
    }

    let added = 0;
    let restored = 0;
    let skipped = 0;
    for (const item of uniqueByName) {
        if (!isCurrent()) return { ok: false, added, restored, skipped };
        const existing = existingByName.get(item.name);
        if (existing && existing.status !== 'readonly') {
            skipped += 1;
            continue;
        }
        const result = await facade.intent.createPrivateConversation({
            name: item.name,
            platform: item.platform,
        });
        if (result?.ok) {
            if (existing?.status === 'readonly' || result.result?.restored) restored += 1;
            else added += 1;
        } else {
            console.warn('[玉子手机] 正文静默添加好友失败', item.name, result?.error || result?.reason || result);
        }
    }
    return { ok: true, added, restored, skipped };
}
