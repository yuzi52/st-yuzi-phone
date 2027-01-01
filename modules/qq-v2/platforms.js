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

const PLATFORM_ALIAS_MAP = Object.freeze(Object.assign(Object.create(null), {
    [QQ_PLATFORM_ID]: QQ_PLATFORM_ID,
    [WECHAT_PLATFORM_ID]: WECHAT_PLATFORM_ID,
    weixin: WECHAT_PLATFORM_ID,
    wx: WECHAT_PLATFORM_ID,
    '微信': WECHAT_PLATFORM_ID,
    [LINE_PLATFORM_ID]: LINE_PLATFORM_ID,
    '连我': LINE_PLATFORM_ID,
    'ライン': LINE_PLATFORM_ID,
    [WHATSAPP_PLATFORM_ID]: WHATSAPP_PLATFORM_ID,
    wa: WHATSAPP_PLATFORM_ID,
    'whats app': WHATSAPP_PLATFORM_ID,
    '瓦萨普': WHATSAPP_PLATFORM_ID,
    'ワッツアップ': WHATSAPP_PLATFORM_ID,
    [KAKAOTALK_PLATFORM_ID]: KAKAOTALK_PLATFORM_ID,
    kakao: KAKAOTALK_PLATFORM_ID,
    kt: KAKAOTALK_PLATFORM_ID,
    '카톡': KAKAOTALK_PLATFORM_ID,
    '카카오톡': KAKAOTALK_PLATFORM_ID,
    'カカオ': KAKAOTALK_PLATFORM_ID,
    'カカオトーク': KAKAOTALK_PLATFORM_ID,
}));

export function tryParseMessagingPlatform(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    return raw ? (PLATFORM_ALIAS_MAP[raw] || '') : '';
}

export function normalizeMessagingPlatform(value) {
    return tryParseMessagingPlatform(value) || QQ_PLATFORM_ID;
}

export function getMessagingPlatformDefinition(platform) {
    return PLATFORM_BY_ID[normalizeMessagingPlatform(platform)] || PLATFORM_BY_ID[QQ_PLATFORM_ID];
}

export function resolveMessagingPlatformLabel(platform, fallbackChannelName = 'QQ') {
    const normalized = normalizeMessagingPlatform(platform);
    if (normalized !== QQ_PLATFORM_ID) {
        return PLATFORM_BY_ID[normalized]?.name || 'QQ';
    }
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
