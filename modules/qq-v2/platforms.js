export const QQ_PLATFORM_ID = 'qq';
export const WECHAT_PLATFORM_ID = 'wechat';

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
]);

const PLATFORM_BY_ID = Object.freeze(Object.fromEntries(
    MESSAGING_PLATFORMS.map((platform) => [platform.id, platform]),
));

export function normalizeMessagingPlatform(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (raw === WECHAT_PLATFORM_ID || raw === 'weixin' || raw === 'wx' || raw === '微信') {
        return WECHAT_PLATFORM_ID;
    }
    return QQ_PLATFORM_ID;
}

export function tryParseMessagingPlatform(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return '';
    if (raw === WECHAT_PLATFORM_ID || raw === 'weixin' || raw === 'wx' || raw === '微信') {
        return WECHAT_PLATFORM_ID;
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
    return String(fallbackChannelName ?? '').trim() || 'QQ';
}

export function resolveMessagingPlatformFromRoute(route) {
    const text = String(route ?? '').trim().toLowerCase();
    if (text === 'qq:wechat' || text.startsWith('qq:wechat:')) {
        return WECHAT_PLATFORM_ID;
    }
    return QQ_PLATFORM_ID;
}
