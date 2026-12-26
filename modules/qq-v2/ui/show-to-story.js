/**
 * "把手机屏幕递给对面看" — Show 1 message, multiple selected messages, latest N messages,
 * or a Moments / VOOM / Status post directly to the current SillyTavern story composer.
 *
 * Guarantees:
 * - NEVER overwrites existing user draft in `#send_textarea` (appends cleanly with a newline).
 * - NEVER auto-sends; leaves user in full control to add actions/dialogue before hitting Send.
 * - Cleans Fish Audio emotion tags from voice messages and formats images/transfers/stickers via
 *   `formatQQV2MessageSemantic`.
 */

import { formatQQV2MessageSemantic } from '../domain/message-semantics.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { normalizeMessagingPlatform, resolveMessagingPlatformLabel } from '../platforms.js';
import { summarizeCallRecordById } from './client-store.js';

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

function formatSingleMessageLine(msg, { selfName = '我', conversationTitle = '', resolvePersonName = null, resolveCallSummary = null } = {}) {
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
 * 将一条朋友圈 / LINE VOOM / WhatsApp 动态整理为展示文本。
 */
export function formatSocialPostForStory({ platform = 'wechat', post = null } = {}) {
    if (!post) return '';
    const pf = normalizeMessagingPlatform(platform);
    const feedName = pf === 'line' ? 'LINE VOOM 动态' : (pf === 'whatsapp' ? 'WhatsApp 动态' : '微信朋友圈');
    const author = asText(post.authorName, 120) || '好友';
    const body = asText(post.text, 400);
    const imgDesc = asText(post.imageDesc, 200);
    const parts = [];
    if (body) parts.push(`“${body}”`);
    if (imgDesc) parts.push(`[配图：${imgDesc}]`);
    const summary = parts.join(' ') || '一条动态';
    return `（我拿出手机，把${feedName}里「${author}」刚发的内容亮给对面看：${summary}）`;
}

/**
 * 安全追加文本到酒馆正文输入框 `#send_textarea`（绝不覆盖已有草稿，绝不自动发送）。
 */
export async function insertTextIntoStoryComposer(text, { documentRef = globalThis.document } = {}) {
    const content = asText(text, 4000);
    if (!content) return { ok: false, mode: 'empty' };
    const textarea = documentRef?.querySelector?.('#send_textarea')
        || documentRef?.querySelector?.('#yuzi-preview-story-input');
    if (textarea && typeof textarea.value === 'string') {
        const existing = String(textarea.value || '');
        const nextValue = existing.trim().length > 0
            ? `${existing.replace(/\s+$/u, '')}\n${content}`
            : content;
        textarea.value = nextValue;
        try {
            const InputEventCtor = documentRef?.defaultView?.Event || globalThis.Event;
            if (typeof InputEventCtor === 'function') {
                textarea.dispatchEvent(new InputEventCtor('input', { bubbles: true }));
                textarea.dispatchEvent(new InputEventCtor('change', { bubbles: true }));
            }
        } catch { /* ignore */ }
        try {
            textarea.focus?.();
            if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(nextValue.length, nextValue.length);
            }
        } catch { /* ignore */ }
        return { ok: true, mode: 'composer', value: nextValue };
    }
    try {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(content);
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
    resolvePersonName = null,
    onToast = null,
} = {}) {
    const text = formatMessagesForStory({
        platform,
        conversationTitle: conversation?.title || conversation?.formalName || '',
        isGroup: conversation?.kind === 'group',
        messages,
        selfName,
        scopeId: conversation?.scopeId || '',
        resolvePersonName,
    });
    if (!text) {
        onToast?.('没有可展示的聊天内容');
        return { ok: false, mode: 'empty' };
    }
    const res = await insertTextIntoStoryComposer(text);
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
 * 通用轻量多选弹窗：供五端统一勾选任意多条聊天消息，一键「给正文角色看」。
 */
export function openShowToStoryMultiPicker({
    hostEl,
    platform = 'wechat',
    conversation = null,
    allMessages = [],
    initialMessageId = '',
    selfName = '我',
    resolvePersonName = null,
    onToast = null,
} = {}) {
    if (!hostEl) return null;
    const candidates = (Array.isArray(allMessages) ? allMessages : [])
        .filter((m) => m && m.deleted !== true && m.type !== 'recalled' && m.senderType !== 'system' && m.senderId !== '__system__')
        .slice(-20);
    if (!candidates.length) {
        onToast?.('当前暂无可勾选的消息');
        return null;
    }

    const selected = new Set();
    if (initialMessageId && candidates.some((m) => m.messageId === initialMessageId)) {
        selected.add(initialMessageId);
    } else {
        candidates.slice(-3).forEach((m) => selected.add(m.messageId));
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'yuzi-ux-modal-backdrop';
    backdrop.setAttribute('data-show-story-picker', '1');

    const modal = document.createElement('div');
    modal.className = 'yuzi-ux-modal';

    const head = document.createElement('div');
    head.className = 'yuzi-ux-modal-head';
    const title = document.createElement('h3');
    title.className = 'yuzi-ux-modal-title';
    title.textContent = '选择要给正文角色看的消息';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'yuzi-ux-modal-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => backdrop.remove());
    head.append(title, closeBtn);

    const listWrap = document.createElement('div');
    listWrap.className = 'yuzi-ux-story-pick-list';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.className = 'yuzi-ux-btn-primary';
    submitBtn.setAttribute('data-show-story-confirm', '1');

    const syncSubmit = () => {
        submitBtn.disabled = selected.size === 0;
        submitBtn.textContent = selected.size > 0
            ? `填入酒馆输入框（已选 ${selected.size} 条）`
            : '请至少勾选 1 条消息';
    };

    for (const msg of candidates) {
        const row = document.createElement('label');
        row.className = 'yuzi-ux-story-pick-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selected.has(msg.messageId);
        cb.addEventListener('change', () => {
            if (cb.checked) selected.add(msg.messageId);
            else selected.delete(msg.messageId);
            row.classList.toggle('is-checked', cb.checked);
            syncSubmit();
        });
        row.classList.toggle('is-checked', cb.checked);
        const txt = document.createElement('span');
        txt.className = 'yuzi-ux-story-pick-text';
        txt.textContent = formatSingleMessageLine(msg, {
            selfName,
            conversationTitle: conversation?.title || conversation?.formalName || '',
            resolvePersonName,
        });
        row.append(cb, txt);
        listWrap.append(row);
    }

    const foot = document.createElement('div');
    foot.className = 'yuzi-ux-modal-foot';
    const latest5Btn = document.createElement('button');
    latest5Btn.type = 'button';
    latest5Btn.className = 'yuzi-ux-btn-ghost';
    latest5Btn.textContent = '全选近 5 条';
    latest5Btn.addEventListener('click', () => {
        selected.clear();
        candidates.slice(-5).forEach((m) => selected.add(m.messageId));
        listWrap.querySelectorAll('input[type="checkbox"]').forEach((inp, idx) => {
            const checked = selected.has(candidates[idx].messageId);
            inp.checked = checked;
            inp.closest('.yuzi-ux-story-pick-item')?.classList.toggle('is-checked', checked);
        });
        syncSubmit();
    });
    submitBtn.addEventListener('click', async () => {
        const chosen = candidates.filter((m) => selected.has(m.messageId));
        if (!chosen.length) return;
        await showChatMessagesToStory({
            platform,
            conversation,
            messages: chosen,
            selfName,
            resolvePersonName,
            onToast,
        });
        backdrop.remove();
    });
    syncSubmit();
    foot.append(latest5Btn, submitBtn);

    modal.append(head, listWrap, foot);
    backdrop.append(modal);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    hostEl.append(backdrop);
    return backdrop;
}
