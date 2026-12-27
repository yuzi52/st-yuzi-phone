export const QQ_PLATFORM_ID = 'qq';
export const WECHAT_PLATFORM_ID = 'wechat';
export const LINE_PLATFORM_ID = 'line';
export const WHATSAPP_PLATFORM_ID = 'whatsapp';
export const KAKAOTALK_PLATFORM_ID = 'kakaotalk';

export const MESSAGING_PLATFORMS = Object.freeze([
    Object.freeze({
        id: QQ_PLATFORM_ID,
        appId: '__qq__',
        name: 'QQ',
        route: 'qq',
        defaultChannelName: 'QQ',
        isSystemApp: true,
    }),
    Object.freeze({
        id: WECHAT_PLATFORM_ID,
        appId: '__wechat__',
        name: '微信',
        route: 'qq:wechat',
        defaultChannelName: '微信',
        isSystemApp: true,
    }),
    Object.freeze({
        id: LINE_PLATFORM_ID,
        appId: '__line__',
        name: 'LINE',
        route: 'qq:line',
        defaultChannelName: 'LINE',
        isSystemApp: true,
    }),
    Object.freeze({
        id: WHATSAPP_PLATFORM_ID,
        appId: '__whatsapp__',
        name: 'WhatsApp',
        route: 'qq:whatsapp',
        defaultChannelName: 'WhatsApp',
        isSystemApp: true,
    }),
    Object.freeze({
        id: KAKAOTALK_PLATFORM_ID,
        appId: '__kakaotalk__',
        name: 'KakaoTalk',
        route: 'qq:kakaotalk',
        defaultChannelName: 'KakaoTalk',
        isSystemApp: true,
    }),
]);

const PLATFORM_BY_ID = Object.freeze(Object.fromEntries(
    MESSAGING_PLATFORMS.map((platform) => [platform.id, platform]),
));

export function normalizeMessagingPlatform(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (raw === WECHAT_PLATFORM_ID || raw === 'weixin' || raw === 'wx' || raw === '微信') {
        return WECHAT_PLATFORM_ID;
    }
    if (raw === LINE_PLATFORM_ID || raw === '连我' || raw === 'ライン') {
        return LINE_PLATFORM_ID;
    }
    if (raw === WHATSAPP_PLATFORM_ID || raw === 'wa' || raw === 'whats app' || raw === '瓦萨普' || raw === 'ワッツアップ') {
        return WHATSAPP_PLATFORM_ID;
    }
    if (raw === KAKAOTALK_PLATFORM_ID || raw === 'kakao' || raw === 'kt' || raw === '카톡' || raw === '카카오톡' || raw === 'カカオ' || raw === 'カカオトーク') {
        return KAKAOTALK_PLATFORM_ID;
    }
    return QQ_PLATFORM_ID;
}

export function tryParseMessagingPlatform(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return '';
    if (raw === WECHAT_PLATFORM_ID || raw === 'weixin' || raw === 'wx' || raw === '微信') {
        return WECHAT_PLATFORM_ID;
    }
    if (raw === LINE_PLATFORM_ID || raw === '连我' || raw === 'ライン') {
        return LINE_PLATFORM_ID;
    }
    if (raw === WHATSAPP_PLATFORM_ID || raw === 'wa' || raw === 'whats app' || raw === '瓦萨普' || raw === 'ワッツアップ') {
        return WHATSAPP_PLATFORM_ID;
    }
    if (raw === KAKAOTALK_PLATFORM_ID || raw === 'kakao' || raw === 'kt' || raw === '카톡' || raw === '카카오톡' || raw === 'カカオ' || raw === 'カカオトーク') {
        return KAKAOTALK_PLATFORM_ID;
    }
    if (raw === QQ_PLATFORM_ID) {
        return QQ_PLATFORM_ID;
    }
    return '';
}

export function getMessagingPlatformDefinition(platform) {
    return PLATFORM_BY_ID[normalizeMessagingPlatform(platform)] || PLATFORM_BY_ID[QQ_PLATFORM_ID];
}

export function resolveMessagingPlatformLabel(platform, fallbackChannelName = 'QQ') {
    const normalized = normalizeMessagingPlatform(platform);
    if (normalized === WECHAT_PLATFORM_ID) return '微信';
    if (normalized === LINE_PLATFORM_ID) return 'LINE';
    if (normalized === WHATSAPP_PLATFORM_ID) return 'WhatsApp';
    if (normalized === KAKAOTALK_PLATFORM_ID) return 'KakaoTalk';
    return String(fallbackChannelName ?? '').trim() || 'QQ';
}

export function resolveMessagingPlatformFromRoute(route) {
    const text = String(route ?? '').trim().toLowerCase();
    if (text === 'qq:wechat' || text.startsWith('qq:wechat:')) {
        return WECHAT_PLATFORM_ID;
    }
    if (text === 'qq:line' || text.startsWith('qq:line:')) {
        return LINE_PLATFORM_ID;
    }
    if (text === 'qq:whatsapp' || text.startsWith('qq:whatsapp:')) {
        return WHATSAPP_PLATFORM_ID;
    }
    if (text === 'qq:kakaotalk' || text.startsWith('qq:kakaotalk:')) {
        return KAKAOTALK_PLATFORM_ID;
    }
    return QQ_PLATFORM_ID;
}
