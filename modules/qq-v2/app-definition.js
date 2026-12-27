import { KAKAOTALK_PLATFORM_ID, LINE_PLATFORM_ID, QQ_PLATFORM_ID, WECHAT_PLATFORM_ID, WHATSAPP_PLATFORM_ID } from './platforms.js';

export const QQ_APP = Object.freeze({
    id: '__qq__',
    name: 'QQ',
    route: 'qq',
    platform: QQ_PLATFORM_ID,
    isSystemApp: true,
});

export const WECHAT_APP = Object.freeze({
    id: '__wechat__',
    name: '微信',
    route: 'qq:wechat',
    platform: WECHAT_PLATFORM_ID,
    isSystemApp: true,
});

export const LINE_APP = Object.freeze({
    id: '__line__',
    name: 'LINE',
    route: 'qq:line',
    platform: LINE_PLATFORM_ID,
    isSystemApp: true,
});

export const WHATSAPP_APP = Object.freeze({
    id: '__whatsapp__',
    name: 'WhatsApp',
    route: 'qq:whatsapp',
    platform: WHATSAPP_PLATFORM_ID,
    isSystemApp: true,
});

export const KAKAOTALK_APP = Object.freeze({
    id: '__kakaotalk__',
    name: 'KakaoTalk',
    route: 'qq:kakaotalk',
    platform: KAKAOTALK_PLATFORM_ID,
    isSystemApp: true,
});

export const MESSAGING_APPS = Object.freeze([QQ_APP, WECHAT_APP, LINE_APP, WHATSAPP_APP, KAKAOTALK_APP]);
