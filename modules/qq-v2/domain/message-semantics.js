const SELF_ID = '__self__';

export function isEligibleStoryReply(message) {
    return message?.role === 'assistant'
        && message.isSystem !== true && message.is_system !== true
        && message.isHidden !== true && message.is_hidden !== true
        && message.isSuccessful !== false && message.is_successful !== false;
}

export function isPendingUserMessage(message, conversation) {
    return (message?.senderId === SELF_ID || message?.senderType === 'self')
        && Number(message.sequence) > (Number(conversation?.lastHandledUserSequence) || 0);
}

const TRANSFER_STATUS_LABELS = Object.freeze({
    pending: '待收款',
    accepted: '已收款',
    rejected: '已拒收',
    returned: '已退还',
});

const TRANSFER_CURRENCY_LABELS = Object.freeze({
    CNY: '人民币',
    RMB: '人民币',
    JPY: '日元',
    USD: '美元',
    KRW: '韩元',
    EUR: '欧元',
    GBP: '英镑',
    TWD: '新台币',
    HKD: '港币',
});

function normalizeSemanticCurrency(raw) {
    const text = trimmedText(raw);
    if (!text) return '';
    return TRANSFER_CURRENCY_LABELS[text.toUpperCase()] || text;
}

function asText(value) {
    return String(value ?? '');
}

function trimmedText(value) {
    return asText(value).trim();
}

function durationSuffix(message) {
    const voicedMs = Number(message?.voice?.durationMs);
    if (Number.isFinite(voicedMs) && voicedMs > 0) return `（${Math.max(1, Math.round(voicedMs / 1000))}秒）`;
    const duration = Number(message?.media?.duration ?? message?.duration);
    return Number.isFinite(duration) && duration > 0 ? `（${duration}秒）` : '';
}

function recipientName(message, options) {
    const recipientId = trimmedText(message?.transfer?.recipientId);
    if (recipientId === SELF_ID) return trimmedText(options.selfName) || '用户';
    if (recipientId && typeof options.resolvePersonName === 'function') {
        const resolved = trimmedText(options.resolvePersonName(recipientId));
        if (resolved) return resolved;
    }
    return '对方';
}

export function qqV2MessageType(message) {
    return trimmedText(message?.type) || 'text';
}

const BUILTIN_STICKER_LABELS = Object.freeze({
    ok: 'OK',
    omw: '在路上了',
    hi: '打招呼',
    hello: '你好',
    heart: '比心',
    love: '喜欢',
    thanks: '谢谢',
    thankyou: '谢谢',
    sorry: '抱歉',
    sleep: '晚安',
    goodnight: '晚安',
    laugh: '大笑',
    cry: '委屈哭哭',
    angry: '生气',
    cheer: '加油',
    coffee: '喝咖啡',
    'peach-joy': '开心',
    'peach-shy': '害羞',
    'peach-hug': '抱抱',
    'peach-cry': '哭哭',
    'peach-angry': '生气',
    'peach-ok': '好的',
    'peach-heart': '比心',
    'peach-sleep': '晚安',
});

export function formatStructuredTextSemantic(rawContent, options = {}) {
    const content = asText(rawContent);
    const trimmed = content.trim();
    if (!trimmed.startsWith('[')) return content;

    // 1. Voice / Video Call bubble -> strip internal `| id:call_xxx` and optionally attach concise summary
    const callMatch = /^\[(语音通话|视频通话)\s*[·|]\s*([^\]|]+)(?:\s*\|\s*id:([a-zA-Z0-9_-]+))?\]$/u.exec(trimmed);
    if (callMatch) {
        const modeLabel = callMatch[1];
        const detail = trimmedText(callMatch[2]);
        const callId = trimmedText(callMatch[3]);
        const summary = callId && typeof options.resolveCallSummary === 'function'
            ? trimmedText(options.resolveCallSummary(callId))
            : '';
        if (summary) return `${modeLabel}（${detail}，通话要点：${summary}）`;
        return `${modeLabel}（${detail}）`;
    }

    // 2. Location card -> `[位置] 银座咖啡馆` or `[位置|名称|地址]`
    const locSpaceMatch = /^\[位置\]\s+(.+)$/u.exec(trimmed);
    if (locSpaceMatch) {
        return `[位置：${trimmedText(locSpaceMatch[1])}]`;
    }
    const locMatch = /^\[位置\|([^|\]]+)(?:\|([^\]]*))?\]$/u.exec(trimmed);
    if (locMatch) {
        const name = trimmedText(locMatch[1]);
        const addr = trimmedText(locMatch[2]);
        return addr ? `[位置：${name}（${addr}）]` : `[位置：${name}]`;
    }

    // 3. KakaoTalk Gift card -> `[礼物] ☕|商品名|祝福语` or `[礼物|商品名|祝福语]`
    const giftSpaceMatch = /^\[礼物\]\s*(?:[^|\n]+\|)?([^|\n]+)(?:\|(.+))?$/u.exec(trimmed);
    if (giftSpaceMatch) {
        const item = trimmedText(giftSpaceMatch[1]);
        const note = trimmedText(giftSpaceMatch[2]);
        return note ? `[礼物券：${item} - ${note}]` : `[礼物券：${item}]`;
    }
    const giftMatch = /^\[礼物\|([^|\]]+)(?:\|([^\]]*))?\]$/u.exec(trimmed);
    if (giftMatch) {
        const item = trimmedText(giftMatch[1]);
        const note = trimmedText(giftMatch[2]);
        return note ? `[礼物券：${item} - ${note}]` : `[礼物券：${item}]`;
    }

    // 4. Built-in LINE / WhatsApp / KakaoTalk sticker codes
    const stickerMatch = /^\[(LINE贴图|WA贴图|KT表情):([^\]]+)\]$/u.exec(trimmed);
    if (stickerMatch) {
        const code = trimmedText(stickerMatch[2]).toLowerCase();
        const label = BUILTIN_STICKER_LABELS[code] || trimmedText(stickerMatch[2]);
        return `[表情：${label}]`;
    }

    return content;
}

/** Turn a persisted QQ message into one canonical, human-readable semantic line. */
export function formatQQV2MessageSemantic(message, options = {}) {
    const content = asText(message?.content ?? message?.text ?? message?.body);
    switch (qqV2MessageType(message)) {
    case 'voice':
        return `语音${durationSuffix(message)}：${content}`;
    case 'image':
        return `图片：${content}`;
    case 'video':
        return `视频${durationSuffix(message)}：${content}`;
    case 'sticker':
        return `表情：${content}`;
    case 'transfer': {
        const transfer = message?.transfer || {};
        const amount = trimmedText(transfer.amount);
        const currency = normalizeSemanticCurrency(transfer.currency);
        const value = [amount, currency].filter(Boolean).join(' ');
        const status = TRANSFER_STATUS_LABELS[trimmedText(transfer.status)] || '待处理';
        const note = trimmedText(transfer.note);
        return [
            '转账',
            `金额：${value || '未填写'}`,
            `收款人：${recipientName(message, options)}`,
            `状态：${status}`,
            ...(note ? [`备注：${note}`] : []),
        ].join('，');
    }
    default:
        return formatStructuredTextSemantic(content, options);
    }
}
