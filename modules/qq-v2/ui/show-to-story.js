/**
 * "把手机屏幕递给对面看" — Show 1 message or multiple selected messages directly to
 * the current SillyTavern story composer.
 *
 * Guarantees:
 * - Reuses mainline `createContentPresetInlineInteractions().appendToComposer` channel.
 * - NEVER overwrites existing user draft in `#send_textarea` (or `#yuzi-preview-story-input`).
 * - NEVER auto-sends; leaves user in full control to add actions/dialogue before hitting Send.
 * - Cleans Fish Audio emotion tags from voice messages and formats images/transfers/stickers/calls
 *   via `formatQQV2MessageSemantic` + `summarizeCallRecordById` from `ux-state-store.js`.
 */

import { formatQQV2MessageSemantic } from '../domain/message-semantics.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { normalizeMessagingPlatform, resolveMessagingPlatformLabel } from '../platforms.js';
import { summarizeCallRecordById } from '../storage/ux-state-store.js';
import { createContentPresetInlineInteractions } from '../../content-presets/inline-interactions.js';
import { showSettingsSheet } from '../../settings-app/ui/settings-layer.js';
import { writeToClipboard } from '../../utils/clipboard.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';

const SELF_ID = '__self__';

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function extractHHMM(storyTime) {
    const m = /(\d{2}:\d{2})/.exec(asText(storyTime, 64));
    return m ? m[1] : '';
}

function senderLabelForMessage(msg, { selfName = '我', conversationTitle = '', resolvePersonName = null } = {}) {
    if (msg?.senderType === 'system' || msg?.senderId === '__system__') return '系统';
    if (msg?.senderType === 'self' || msg?.senderId === SELF_ID) return asText(selfName, 64) || '我';
    return asText(msg?.senderName, 120)
        || (typeof resolvePersonName === 'function' ? asText(resolvePersonName(msg?.senderId), 120) : '')
        || asText(conversationTitle, 120)
        || '对方';
}

function formatSingleMessageLine(msg, {
    selfName = '我',
    conversationTitle = '',
    resolvePersonName = null,
    resolveCallSummary = null,
} = {}) {
    const cleaned = msg?.type === 'voice'
        ? { ...msg, content: parseQQVoiceText(msg.content).displayText }
        : msg;
    const semantic = formatQQV2MessageSemantic(cleaned, {
        selfName: asText(selfName, 64) || '我',
        resolvePersonName,
        resolveCallSummary,
    });
    const who = senderLabelForMessage(msg, { selfName, conversationTitle, resolvePersonName });
    const hhmm = extractHHMM(msg?.storyTime);
    return `${hhmm ? `[${hhmm}] ` : ''}${who}：${semantic}`;
}

/**
 * 将 1 条或多条聊天消息整理为自然的“展示手机屏幕”动作文本。
 */
export function formatMessagesForStory({
    platform = 'wechat',
    conversationTitle = '',
    isGroup = false,
    messages = [],
    selfName = '我',
    scopeId = '',
    resolvePersonName = null,
    resolveCallSummary = null,
} = {}) {
    const list = (Array.isArray(messages) ? messages : [])
        .filter((m) => m && m.deleted !== true && m.type !== 'recalled')
        .slice()
        .sort((a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0));
    if (!list.length) return '';
    const pfLabel = resolveMessagingPlatformLabel(normalizeMessagingPlatform(platform));
    const title = asText(conversationTitle, 120) || '对方';
    const targetDesc = isGroup ? `${pfLabel}群聊「${title}」` : `${pfLabel}里与「${title}」的聊天界面`;
    const callSummaryFn = typeof resolveCallSummary === 'function'
        ? resolveCallSummary
        : (scopeId ? (callId) => summarizeCallRecordById(scopeId, callId) : null);

    if (list.length === 1) {
        const line = formatSingleMessageLine(list[0], {
            selfName,
            conversationTitle: title,
            resolvePersonName,
            resolveCallSummary: callSummaryFn,
        });
        return `（我拿出手机，把${targetDesc}递到对方面前，屏幕上显示着：“${line}”）`;
    }
    const lines = list.map((m) => `- ${formatSingleMessageLine(m, {
        selfName,
        conversationTitle: title,
        resolvePersonName,
        resolveCallSummary: callSummaryFn,
    })}`);
    return `（我拿出手机，把${targetDesc}递到对方面前，屏幕上显示着：\n${lines.join('\n')}）`;
}

/**
 * 将一条朋友圈 / LINE VOOM / WhatsApp 动态整理为可插入酒馆正文输入框的自然展示文本。
 */
export function formatSocialPostForStory({ platform = 'wechat', post = null } = {}) {
    if (!post || typeof post !== 'object') return '';
    const pf = normalizeMessagingPlatform(platform || post.platform);
    const feedLabel = pf === 'line'
        ? 'LINE VOOM'
        : pf === 'whatsapp'
            ? 'WhatsApp 动态'
            : '微信朋友圈';
    const author = asText(post.authorName, 120) || (post.isSelf ? '我' : '好友');
    const body = asText(post.text, 500);
    const imgDesc = asText(post.imageDesc, 200);
    const location = asText(post.location, 80);

    const contentParts = [];
    if (body) contentParts.push(`“${body}”`);
    if (imgDesc) contentParts.push(`[配图：${imgDesc}]`);
    if (location) contentParts.push(`@${location}`);
    const summary = contentParts.join(' ') || '一条动态';

    const likes = (Array.isArray(post.likes) ? post.likes : [])
        .map((name) => asText(name, 64))
        .filter(Boolean);
    const comments = (Array.isArray(post.comments) ? post.comments : [])
        .filter((c) => c && asText(c.text, 200))
        .slice(-4);

    const detailLines = [];
    if (likes.length) {
        const shown = likes.slice(0, 8).join('、');
        detailLines.push(`- 点赞(${likes.length})：${shown}${likes.length > 8 ? ' 等' : ''}`);
    }
    for (const c of comments) {
        const who = asText(c.authorName, 64) || '好友';
        const replyTo = asText(c.replyTo, 64);
        const text = asText(c.text, 160);
        detailLines.push(replyTo ? `- 评论｜${who}回复${replyTo}：${text}` : `- 评论｜${who}：${text}`);
    }

    if (!detailLines.length) {
        return `（我拿出手机，把${feedLabel}里「${author}」的动态递给对面看：${summary}）`;
    }
    return `（我拿出手机，把${feedLabel}里「${author}」的动态递给对面看：${summary}\n${detailLines.join('\n')}）`;
}

/**
 * 安全追加文本到酒馆正文输入框 `#send_textarea`（沙盒回退 `#yuzi-preview-story-input`）。
 * 复用主线 `createContentPresetInlineInteractions().appendToComposer`，绝不覆盖已有草稿，绝不自动发送。
 * 两框都不存在时回退剪贴板。
 */
export async function insertTextIntoStoryComposer(text, { documentRef = globalThis.document } = {}) {
    const content = asText(text, 4000);
    if (!content) return { ok: false, mode: 'empty' };

    const findComposer = () => (
        documentRef?.querySelector?.('#send_textarea')
        || documentRef?.querySelector?.('#yuzi-preview-story-input')
        || null
    );
    const composer = findComposer();
    if (composer && typeof composer.value === 'string') {
        const existing = String(composer.value || '');
        const payload = existing.trim().length > 0 && !existing.endsWith('\n')
            ? `\n${content}`
            : content;
        const EventCtor = documentRef?.defaultView?.Event || globalThis.Event;
        const interactions = createContentPresetInlineInteractions({
            document: documentRef,
            findComposer: () => composer,
            createEvent: typeof EventCtor === 'function'
                ? (type, init) => new EventCtor(type, init)
                : (type, init) => ({ type, bubbles: Boolean(init?.bubbles) }),
        });
        const res = interactions.appendToComposer(payload);
        if (res?.ok) {
            return { ok: true, mode: 'composer', value: res.value };
        }
    }

    try {
        const copied = await writeToClipboard(content);
        if (copied !== false) {
            return { ok: true, mode: 'clipboard', value: content };
        }
    } catch { /* ignore */ }
    return { ok: false, mode: 'unavailable', value: content };
}

/**
 * 一键将 1 条或多条消息带入酒馆正文输入框，并给出清晰反馈。
 */
export async function showChatMessagesToStory({
    platform = 'wechat',
    conversation = null,
    messages = [],
    selfName = '我',
    scopeId = '',
    resolvePersonName = null,
    onToast = null,
    documentRef = globalThis.document,
} = {}) {
    const resolvedScopeId = asText(scopeId, 512) || asText(conversation?.scopeId, 512);
    const text = formatMessagesForStory({
        platform,
        conversationTitle: conversation?.title || conversation?.formalName || '',
        isGroup: conversation?.kind === 'group',
        messages,
        selfName,
        scopeId: resolvedScopeId,
        resolvePersonName,
    });
    if (!text) {
        onToast?.('没有可展示的聊天内容');
        return { ok: false, mode: 'empty' };
    }
    const res = await insertTextIntoStoryComposer(text, { documentRef });
    if (res.ok && res.mode === 'composer') {
        onToast?.('已填入酒馆输入框，可补充台词后发送');
    } else if (res.ok && res.mode === 'clipboard') {
        onToast?.('未检测到酒馆输入框，已复制到剪贴板');
    } else {
        onToast?.('当前环境未找到正文输入框');
    }
    return res;
}

/**
 * 一键将 1 条社交动态带入酒馆正文输入框，供微信朋友圈 / LINE VOOM / WhatsApp 动态共用。
 */
export async function showSocialPostToStory({
    platform = 'wechat',
    post = null,
    onToast = null,
    documentRef = globalThis.document,
} = {}) {
    const snippet = formatSocialPostForStory({ platform, post });
    if (!snippet) {
        onToast?.('没有可展示的动态内容');
        return { ok: false, mode: 'empty' };
    }
    const res = await insertTextIntoStoryComposer(snippet, { documentRef });
    if (res.ok && res.mode === 'composer') {
        onToast?.('已填入酒馆输入框，可补充台词后发送', false);
    } else if (res.ok && res.mode === 'clipboard') {
        onToast?.('未检测到酒馆输入框，已复制到剪贴板', false);
    } else {
        onToast?.('当前环境未找到正文输入框', true);
    }
    return res;
}

/**
 * 通用多选底部面板：复用主线 `showSettingsSheet` + `.phone-ios-group` / `.phone-ios-row`，
 * 供五端统一勾选任意多条聊天消息，一键「给正文角色看」。
 */
export function openShowToStoryMultiPicker({
    platform = 'wechat',
    conversation = null,
    allMessages = [],
    initialMessageId = '',
    selfName = '我',
    scopeId = '',
    resolvePersonName = null,
    runtime = null,
    onToast = null,
    container = null,
    hostEl = null,
} = {}) {
    const candidates = (Array.isArray(allMessages) ? allMessages : [])
        .filter((m) => (
            m
            && m.deleted !== true
            && m.type !== 'recalled'
            && m.senderType !== 'system'
            && m.senderId !== '__system__'
        ))
        .slice(-20);
    if (!candidates.length) {
        onToast?.('当前暂无可勾选的消息');
        return null;
    }

    const resolvedScopeId = asText(scopeId, 512) || asText(conversation?.scopeId, 512);
    const conversationTitle = conversation?.title || conversation?.formalName || '';
    const resolveCallSummary = resolvedScopeId
        ? (callId) => summarizeCallRecordById(resolvedScopeId, callId)
        : null;

    const selected = new Set();
    if (initialMessageId && candidates.some((m) => m.messageId === initialMessageId)) {
        selected.add(initialMessageId);
    } else {
        candidates.slice(-3).forEach((m) => selected.add(m.messageId));
    }

    const rowsHtml = candidates.map((msg, idx) => {
        const checked = selected.has(msg.messageId);
        const line = formatSingleMessageLine(msg, {
            selfName,
            conversationTitle,
            resolvePersonName,
            resolveCallSummary,
        });
        return `
            <label class="phone-ios-row is-tappable" data-story-pick-index="${idx}" data-story-pick-id="${escapeHtmlAttr(msg.messageId)}">
                <input type="checkbox" class="yuzi-ux-checkbox" data-story-pick-cb="${idx}"${checked ? ' checked' : ''} />
                <span class="phone-ios-row-label">${escapeHtml(line)}</span>
            </label>
        `;
    }).join('');

    const bodyHtml = `
        <div class="phone-ios-group">
            <div class="phone-ios-row">
                <span class="phone-ios-row-label" data-story-pick-summary="1">已选 ${selected.size} 条消息</span>
                <div class="phone-ios-row-actions">
                    <button type="button" class="phone-ios-mini-btn" data-story-pick-latest5="1">全选最近 5 条</button>
                    <button type="button" class="phone-ios-mini-btn" data-story-pick-clear="1">清空</button>
                </div>
            </div>
        </div>
        <h3 class="phone-ios-group-header">最近消息（最多显示 20 条）</h3>
        <div class="phone-ios-group is-scrollable" data-story-pick-list="1">
            ${rowsHtml}
        </div>
        <div class="phone-ios-group">
            <button type="button" class="phone-ios-row is-action" data-show-story-confirm="1">
                填入酒馆输入框（已选 ${selected.size} 条）
            </button>
        </div>
    `;

    const sheet = showSettingsSheet({
        title: '选择要给正文角色看的消息',
        subtitle: '将追加至酒馆草稿，不会覆盖原内容或自动发送',
        doneText: '关闭',
        className: 'phone-settings-page yuzi-ux-story-sheet',
        bodyHtml,
        container: container || hostEl || null,
        runtime,
    });
    if (!sheet) {
        onToast?.('当前界面无法打开选择面板');
        return null;
    }

    const summaryEl = sheet.overlay.querySelector('[data-story-pick-summary="1"]');
    const submitBtn = sheet.overlay.querySelector('[data-show-story-confirm="1"]');
    const latest5Btn = sheet.overlay.querySelector('[data-story-pick-latest5="1"]');
    const clearBtn = sheet.overlay.querySelector('[data-story-pick-clear="1"]');
    const checkboxes = [...sheet.overlay.querySelectorAll('[data-story-pick-cb]')];

    const syncUi = () => {
        if (summaryEl) summaryEl.textContent = `已选 ${selected.size} 条消息`;
        if (submitBtn) {
            submitBtn.disabled = selected.size === 0;
            submitBtn.textContent = selected.size > 0
                ? `填入酒馆输入框（已选 ${selected.size} 条）`
                : '请至少勾选 1 条消息';
        }
        checkboxes.forEach((cb) => {
            const idx = Number(cb.getAttribute('data-story-pick-cb'));
            const msg = candidates[idx];
            cb.checked = Boolean(msg && selected.has(msg.messageId));
        });
    };

    checkboxes.forEach((cb) => {
        sheet.bind(cb, 'change', () => {
            const idx = Number(cb.getAttribute('data-story-pick-cb'));
            const msg = candidates[idx];
            if (!msg) return;
            if (cb.checked) selected.add(msg.messageId);
            else selected.delete(msg.messageId);
            syncUi();
        });
    });

    sheet.bind(latest5Btn, 'click', () => {
        selected.clear();
        candidates.slice(-5).forEach((m) => selected.add(m.messageId));
        syncUi();
    });

    sheet.bind(clearBtn, 'click', () => {
        selected.clear();
        syncUi();
    });

    sheet.bind(submitBtn, 'click', async () => {
        const chosen = candidates.filter((m) => selected.has(m.messageId));
        if (!chosen.length) return;
        submitBtn.disabled = true;
        try {
            await showChatMessagesToStory({
                platform,
                conversation,
                messages: chosen,
                selfName,
                scopeId: resolvedScopeId,
                resolvePersonName,
                onToast,
            });
            sheet.close();
        } catch {
            syncUi();
        }
    });

    syncUi();
    return sheet;
}
