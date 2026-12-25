import { QQ_PLATFORM_ID, WECHAT_PLATFORM_ID } from './platforms.js';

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

export const MESSAGING_APPS = Object.freeze([QQ_APP, WECHAT_APP]);
