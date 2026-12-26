import {
    KAKAOTALK_PLATFORM_ID,
    LINE_PLATFORM_ID,
    QQ_PLATFORM_ID,
    WECHAT_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
    normalizeMessagingPlatform,
} from '../platforms.js';
import { createMessageWindow } from './message-window.js';
import { createComposerAutoHeightController, normalizeComposerSubmission, shouldSubmitComposerKey } from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import {
    getConvPrefs,
    getConversationPresence,
    getGlobalUxSettings,
    getMessageReactions,
    isMessageBookmarked,
    listBookmarks,
    listCallRecords,
    listSocialPosts,
    patchConvPrefs,
    toggleMessageBookmark,
    toggleMessageReaction,
    updateGlobalUxSettings,
} from './client-store.js';
import {
    filterMessagesForPacing,
    getPresenceUiForPlatform,
    getSelfMessageReceiptState,
    isPacingTyping,
    prepareOutgoingSend,
    subscribePacingUpdates,
} from './pacing-engine.js';
import {
    consumePendingChatOpenTarget,
    subscribePendingChatOpenTarget,
} from './notification-navigation.js';
import {
    openShowToStoryMultiPicker,
    showChatMessagesToStory,
} from './show-to-story.js';
import {
    createCurrencyPicker,
    formatPlatformMoney,
} from './currency-utils.js';
import {
    formatCallDuration,
    launchVoiceVideoCall,
    openCallTranscriptModal,
    parseCallBubbleMessage,
} from './call-overlay.js';
import {
    openComposeSocialPostModal,
    refreshPlatformSocialFeed,
} from './social-feed.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { triggerManualProactiveCycle } from '../../settings-app/pages/comm-settings.js';
import {
    buildImageGenButton,
    buildScopedProfileAssetPatch,
    createPlatformImageGenController,
    createPlatformVoiceController,
    hasPlatformAvatarOverride,
    resolvePlatformAvatarAssetId,
} from './media-kit.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const AVATAR_PALETTE = ['#1DAA61', '#00A884', '#0284C7', '#7F66FF', '#FF7A59', '#E11D48', '#D97706', '#2563EB', '#0F766E'];
const GROUP_NAME_COLORS = ['#C084FC', '#2DD4BF', '#FB923C', '#38BDF8', '#F472B6', '#34D399', '#FBBF24'];
const WA_REACTIONS = Object.freeze(['👍', '❤️', '😂', '😮', '😢', '🙏']);
const WA_ABOUT_PRESETS = Object.freeze([
    '有空', '忙碌', '在开会', '在东京旅途中', '仅限紧急通话', 'Hey there! I am using WhatsApp.',
]);
const WA_WALLPAPER_PRESETS = Object.freeze([
    { id: 'doodle', label: '经典涂鸦（默认）', cls: '' },
    { id: 'blue', label: '浅海淡蓝', cls: 'is-wp-blue' },
    { id: 'rose', label: '柔雾樱粉', cls: 'is-wp-rose' },
    { id: 'midnight', label: '深蓝夜幕', cls: 'is-wp-midnight' },
]);
const BUILTIN_WA_STICKERS = Object.freeze([
    { id: 'thumbs', label: '赞', bg: '#DCFCE7', accent: '#1DAA61', text: 'NICE!' },
    { id: 'love', label: '爱心', bg: '#FFE4E6', accent: '#E11D48', text: 'LOVE' },
    { id: 'coffee', label: '喝咖啡', bg: '#FEF3C7', accent: '#B45309', text: 'COFFEE?' },
    { id: 'omw', label: '在路上', bg: '#DBEAFE', accent: '#2563EB', text: 'ON MY WAY' },
    { id: 'lol', label: '哈哈', bg: '#FCE7F3', accent: '#DB2777', text: 'HAHA!' },
    { id: 'cheers', label: '干杯', bg: '#FFEDD5', accent: '#EA580C', text: 'CHEERS' },
    { id: 'night', label: '晚安', bg: '#E0E7FF', accent: '#4F46E5', text: 'NIGHT' },
    { id: 'ok', label: '收到', bg: '#CCFBF1', accent: '#0F766E', text: 'GOT IT!' },
]);
const BUILTIN_WA_STICKER_MAP = Object.freeze(Object.fromEntries(BUILTIN_WA_STICKERS.map((s) => [s.id, s])));

const asText = (value) => String(value ?? '').trim();
const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function hashSeed(value) {
    const s = asText(value) || 'WA';
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
}

function avatarColorFor(name) {
    return AVATAR_PALETTE[hashSeed(name) % AVATAR_PALETTE.length];
}

function groupNameColorFor(name) {
    return GROUP_NAME_COLORS[hashSeed(name) % GROUP_NAME_COLORS.length];
}

function initialChar(name) {
    const t = asText(name);
    if (!t) return '?';
    return Array.from(t)[0].toUpperCase();
}

function fakePhoneFor(name) {
    const h = hashSeed(name);
    const prefixes = ['+44 7700', '+81 80', '+1 (415)', '+65 9123', '+852 9412'];
    const prefix = prefixes[h % prefixes.length];
    const mid = String(1000 + ((h >> 4) % 8999));
    const tail = String(1000 + ((h >> 12) % 8999));
    return `${prefix} ${mid} ${tail}`;
}

function parseBuiltinWaSticker(content) {
    const m = asText(content).match(/^\[WA贴图:([a-z0-9_-]+)\]$/i);
    return m ? (BUILTIN_WA_STICKER_MAP[m[1].toLowerCase()] || null) : null;
}

function buildWaStickerSvg(sticker) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 112 112');
    svg.setAttribute('aria-label', sticker.label);
    const add = (tag, attrs) => {
        const n = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        svg.append(n);
        return n;
    };
    add('rect', { x: '6', y: '8', width: '100', height: '96', rx: '28', fill: sticker.bg, stroke: sticker.accent, 'stroke-width': '3' });
    add('circle', { cx: '56', cy: '47', r: '24', fill: '#FFFFFF', stroke: sticker.accent, 'stroke-width': '2.4' });
    add('circle', { cx: '48', cy: '44', r: '3', fill: '#111B21' });
    add('circle', { cx: '64', cy: '44', r: '3', fill: '#111B21' });
    add('path', { d: 'M48 53q8 7 16 0', fill: 'none', stroke: sticker.accent, 'stroke-width': '2.8', 'stroke-linecap': 'round' });
    add('rect', { x: '14', y: '75', width: '84', height: '22', rx: '11', fill: sticker.accent });
    const txt = add('text', {
        x: '56',
        y: '90',
        'text-anchor': 'middle',
        fill: '#FFFFFF',
        'font-size': '11.5',
        'font-weight': '800',
        'font-family': '-apple-system, BlinkMacSystemFont, sans-serif',
    });
    txt.textContent = sticker.text;
    return svg;
}

function el(tag, className = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null && v !== false) node.setAttribute(k, String(v));
    }
    return node;
}

function btn(text = '', className = '', attrs = {}) {
    const node = el('button', className, { type: 'button', ...attrs });
    if (text) node.textContent = text;
    return node;
}

function svgIcon(paths, { viewBox = '0 0 24 24', strokeWidth = '1.85', fill = 'none' } = {}) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('fill', fill);
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', strokeWidth);
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const item of paths) {
        const shape = document.createElementNS(SVG_NS, item.tag || 'path');
        for (const [k, v] of Object.entries(item)) {
            if (k !== 'tag') shape.setAttribute(k, String(v));
        }
        svg.append(shape);
    }
    return svg;
}

const WA_ICONS = Object.freeze({
    // Bottom 5 tabs matching official iOS WhatsApp App Store screenshot
    tabUpdates: (active) => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '8.5', 'stroke-dasharray': active ? 'none' : '8 3.5', 'stroke-width': active ? '2.4' : '1.85' },
        { tag: 'circle', cx: '12', cy: '12', r: '4.2', fill: active ? 'currentColor' : 'none', stroke: active ? 'none' : 'currentColor' },
    ]),
    tabCalls: (active) => svgIcon([{
        d: 'M6.6 4.5h2.6l1.2 3.7-1.7 1.3a11.5 11.5 0 0 0 5.8 5.8l1.3-1.7 3.7 1.2v2.6a1.5 1.5 0 0 1-1.6 1.5A14.4 14.4 0 0 1 5.1 6.1 1.5 1.5 0 0 1 6.6 4.5Z',
        fill: active ? 'currentColor' : 'none',
    }]),
    tabCommunities: (active) => svgIcon([
        { tag: 'circle', cx: '12', cy: '8.2', r: '2.8', fill: active ? 'currentColor' : 'none' },
        { tag: 'circle', cx: '6.2', cy: '10.2', r: '2.1', fill: active ? 'currentColor' : 'none' },
        { tag: 'circle', cx: '17.8', cy: '10.2', r: '2.1', fill: active ? 'currentColor' : 'none' },
        { d: 'M7.5 19.2c.6-2.8 2.2-4.4 4.5-4.4s3.9 1.6 4.5 4.4' },
        { d: 'M2.8 18.8c.4-2 1.6-3.2 3.4-3.2' },
        { d: 'M21.2 18.8c-.4-2-1.6-3.2-3.4-3.2' },
    ]),
    tabChats: (active) => svgIcon(
        active
            ? [
                { d: 'M9.5 4.2C5.4 4.2 2.2 7 2.2 10.4c0 1.8.9 3.4 2.4 4.5l-.6 2.5 2.7-1.3c.9.25 1.8.38 2.8.38 4.1 0 7.3-2.8 7.3-6.2S13.6 4.2 9.5 4.2Z', fill: 'currentColor', stroke: 'none' },
                { d: 'M16.2 9.2c3.2.2 5.6 2.3 5.6 5.1 0 1.4-.7 2.7-1.9 3.6l.5 2.1-2.2-1.1c-.7.2-1.5.3-2.3.3-2.6 0-4.8-1.2-5.6-3 3.9-.2 6.8-2.9 6.8-6.4 0-.2 0-.4-.1-.6Z', fill: 'currentColor', stroke: 'none' },
            ]
            : [
                { d: 'M9.8 4.6C5.9 4.6 2.8 7.2 2.8 10.4c0 1.7.9 3.2 2.3 4.2l-.6 2.3 2.5-1.2c.9.22 1.8.35 2.8.35 3.9 0 7-2.6 7-5.8s-3.1-5.65-7-5.65Z' },
                { d: 'M16.6 10.4c2.6.5 4.6 2.3 4.6 4.6 0 1.3-.6 2.4-1.7 3.2l.4 1.8-1.9-.9c-.6.16-1.3.25-2 .25-2.1 0-3.9-.9-4.8-2.2' },
            ],
    ),
    tabSettings: (active) => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '8.5', 'stroke-width': active ? '2.2' : '1.85' },
        { tag: 'circle', cx: '12', cy: '12', r: '3', fill: active ? 'currentColor' : 'none' },
        { d: 'M12 3.8v3M12 17.2v3M3.8 12h3M17.2 12h3' },
    ]),
    moreDots: () => svgIcon([
        { tag: 'circle', cx: '6', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '12', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '18', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' },
    ]),
    cameraSolid: () => svgIcon([
        { d: 'M4 8.2h2.8l1.3-2h7.8l1.3 2H20a1.8 1.8 0 0 1 1.8 1.8v7.8A1.8 1.8 0 0 1 20 19.6H4a1.8 1.8 0 0 1-1.8-1.8V10A1.8 1.8 0 0 1 4 8.2Z', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '12', cy: '13.6', r: '3.2', fill: 'var(--yuzi-wa-bg)', stroke: 'none' },
    ]),
    camera: () => svgIcon([
        { d: 'M4 8.5h3l1.4-2h7.2l1.4 2h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5Z' },
        { tag: 'circle', cx: '12', cy: '13.5', r: '3' },
    ]),
    plus: () => svgIcon([{ d: 'M12 5v14M5 12h14' }], { strokeWidth: '2.2' }),
    search: () => svgIcon([{ tag: 'circle', cx: '10.8', cy: '10.8', r: '6.4' }, { d: 'm19 19-3.6-3.6' }]),
    back: () => svgIcon([{ d: 'M15.4 5 8.4 12l7 7' }], { strokeWidth: '2.1' }),
    chevronRight: () => svgIcon([{ d: 'm9.2 6.2 5.8 5.8-5.8 5.8' }], { strokeWidth: '1.9' }),
    phone: () => svgIcon([{ d: 'M6.6 4.5h2.6l1.2 3.7-1.7 1.3a11.5 11.5 0 0 0 5.8 5.8l1.3-1.7 3.7 1.2v2.6a1.5 1.5 0 0 1-1.6 1.5A14.4 14.4 0 0 1 5.1 6.1 1.5 1.5 0 0 1 6.6 4.5Z' }]),
    video: () => svgIcon([{ tag: 'rect', x: '3', y: '6.5', width: '13', height: '11', rx: '2.2' }, { d: 'm16 10.5 5-3v9l-5-3Z' }]),
    mic: () => svgIcon([{ tag: 'rect', x: '9', y: '3.8', width: '6', height: '10.2', rx: '3' }, { d: 'M6 11.5a6 6 0 0 0 12 0M12 17.5v3M9 20.5h6' }]),
    stickerFold: () => svgIcon([
        { d: 'M6.5 4.2h11a2.3 2.3 0 0 1 2.3 2.3v7.2l-6.1 6.1H6.5a2.3 2.3 0 0 1-2.3-2.3V6.5a2.3 2.3 0 0 1 2.3-2.3Z' },
        { d: 'M13.7 19.8v-4.2a1.8 1.8 0 0 1 1.8-1.8h4.3' },
    ]),
    sendPlane: () => svgIcon([{ d: 'M3.5 11.5 20.4 4.2a.6.6 0 0 1 .8.75L15.6 20.3a.6.6 0 0 1-1.08.08l-3.1-5.4-5.4-3.1a.6.6 0 0 1 .08-1.08Z', fill: 'currentColor', stroke: 'none' }]),
    stopSquare: () => svgIcon([{ tag: 'rect', x: '6', y: '6', width: '12', height: '12', rx: '2.4', fill: 'currentColor', stroke: 'none' }]),
    play: () => svgIcon([{ d: 'm7 5.5 11.5 6.5L7 18.5V5.5Z', fill: 'currentColor', stroke: 'none' }]),
    pause: () => svgIcon([
        { tag: 'rect', x: '6.5', y: '5.5', width: '3.6', height: '13', rx: '1', fill: 'currentColor', stroke: 'none' },
        { tag: 'rect', x: '13.9', y: '5.5', width: '3.6', height: '13', rx: '1', fill: 'currentColor', stroke: 'none' },
    ]),
    doubleCheck: () => svgIcon([
        { d: 'M1.8 7.2 5.2 10.6 11.8 3.2' },
        { d: 'M6.4 7.2 9.8 10.6 16.4 3.2' },
    ], { viewBox: '0 0 18 13', strokeWidth: '1.75' }),
    singleCheck: () => svgIcon([{ d: 'M3.5 7.2 7.2 10.6 14.2 3.2' }], { viewBox: '0 0 18 13', strokeWidth: '1.75' }),
    lock: () => svgIcon([{ tag: 'rect', x: '5', y: '10.5', width: '14', height: '9.5', rx: '2' }, { d: 'M8 10.5V7.5a4 4 0 0 1 8 0v3' }]),
    pin: () => svgIcon([{ d: 'M14.5 4.5 19.5 9.5l-2 2-2.2-.6-3.8 3.8.6 2.3-1.4 1.4-3.5-3.5L4 18l3.1-3.2-3.5-3.5 1.4-1.4 2.3.6 3.8-3.8-.6-2.2 2-2Z' }]),
    bellOff: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 0 1 9.4-3.9M17.5 10c0 3 .8 4.6 1.4 5.4M4.8 15.8h10.8M10 19a2 2 0 0 0 4 0M4 4l16 16' }]),
    spark: () => svgIcon([{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3Z' }]),
    star: (filled) => svgIcon([{ d: 'm12 3.8 2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8L12 3.8Z', fill: filled ? '#FBBF24' : 'none', stroke: filled ? '#FBBF24' : 'currentColor' }]),
    reply: () => svgIcon([{ d: 'M9 7 4 12l5 5M4 12h10.5a5 5 0 0 1 5 5v1' }]),
    copy: () => svgIcon([{ tag: 'rect', x: '8', y: '8', width: '11', height: '12', rx: '1.6' }, { d: 'M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15' }]),
    edit: () => svgIcon([{ d: 'M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4L16.5 4.5Z' }]),
    trash: () => svgIcon([{ d: 'M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12' }]),
    close: () => svgIcon([{ d: 'M6 6l12 12M18 6 6 18' }], { strokeWidth: '2.1' }),
    gallery: () => svgIcon([{ tag: 'rect', x: '3.5', y: '5.2', width: '17', height: '13.6', rx: '2.2' }, { tag: 'circle', cx: '8.4', cy: '9.6', r: '1.3' }, { d: 'm4.6 16.6 4.4-4.2 3.1 3 2.4-2.2 4.9 4.4' }]),
    location: () => svgIcon([{ d: 'M12 20.5s6.5-5.6 6.5-10.3a6.5 6.5 0 1 0-13 0c0 4.7 6.5 10.3 6.5 10.3Z' }, { tag: 'circle', cx: '12', cy: '10.2', r: '2.2' }]),
    wallet: () => svgIcon([{ tag: 'rect', x: '3.5', y: '6', width: '17', height: '12.5', rx: '2.4' }, { d: 'M15 10.2h5.5v4.2H15a2.1 2.1 0 0 1 0-4.2Z' }]),
    user: () => svgIcon([{ tag: 'circle', cx: '12', cy: '8.2', r: '3.4' }, { d: 'M5 19.6c.9-3.2 3.4-5 7-5s6.1 1.8 7 5' }]),
    wallpaper: () => svgIcon([{ tag: 'rect', x: '3.5', y: '4.5', width: '17', height: '15', rx: '2.5' }, { d: 'm5 16 4.5-4.5 3.5 3.5 2.5-2.5 3.5 3.5' }]),
    speaker: () => svgIcon([{ d: 'M11 5 6 9H3v6h3l5 4V5Z' }, { d: 'M15.5 8.5a5 5 0 0 1 0 7M18.2 6a8.5 8.5 0 0 1 0 12' }]),
    phoneOff: () => svgIcon([{ d: 'M3.5 14.5c4.8-3.6 12.2-3.6 17 0l-1.8 3.2c-.5.9-1.6 1.1-2.5.6l-2.3-1.3-.3-2.4c-1.1-.2-2.1-.2-3.2 0l-.3 2.4-2.3 1.3c-.9.5-2 .3-2.5-.6l-1.8-3.2Z', fill: 'currentColor', stroke: 'none' }]),
    tailLeft: () => svgIcon([{ d: 'M10 0v14H1.6C4.8 11.4 7.6 6.8 10 0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 10 14' }),
    tailRight: () => svgIcon([{ d: 'M0 0v14h8.4C5.2 11.4 2.4 6.8 0 0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 10 14' }),
});

function formatListTime(storyTime, currentStoryTime) {
    const raw = asText(storyTime);
    if (!raw) return '';
    const m = raw.match(/(\d{4}-\d{2}-\d{2})?\s*(\d{1,2}:\d{2})/);
    if (!m) return raw.slice(-5);
    const curDate = asText(currentStoryTime).match(/(\d{4}-\d{2}-\d{2})/)?.[1] || '';
    if (!m[1] || !curDate || m[1] === curDate) return m[2];
    return m[1].slice(5);
}

function formatBubbleTime(storyTime) {
    const raw = asText(storyTime);
    const m = raw.match(/(\d{1,2}:\d{2})/);
    return m ? m[1] : raw.slice(-5);
}

function parseMinutes(storyTime) {
    const m = asText(storyTime).match(/(\d{4}-\d{2}-\d{2})?\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const base = m[1] ? Math.floor(Date.parse(`${m[1]}T00:00:00Z`) / 60000) : 0;
    return base + Number(m[2]) * 60 + Number(m[3]);
}

function messagePreviewText(msg) {
    if (!msg) return '';
    if (parseBuiltinWaSticker(msg.content)) return '贴图';
    if (msg.type === 'voice') return '语音消息';
    if (msg.type === 'image') return '照片';
    if (msg.type === 'video') return '视频';
    if (msg.type === 'transfer') return `[收付款] ${asText(msg.transfer?.amount) || asText(msg.content)}`;
    if (msg.type === 'sticker') return '贴图';
    return parseQQVoiceText(asText(msg.content)).displayText;
}

function generateWaveformHeights(seedText, count = 26) {
    let s = hashSeed(seedText) || 1337;
    const out = [];
    for (let i = 0; i < count; i += 1) {
        s = Math.imul(s ^ (s >>> 13), 1597334677) >>> 0;
        const pct = 22 + (s % 74);
        out.push(pct);
    }
    return out;
}

export function createWhatsAppApp({
    facade,
    shell = {},
    onError = () => {},
    getSettings = getPhoneSettings,
    isVisible = () => true,
    isCurrent = () => true,
    onDeferredRender = () => {},
} = {}) {
    if (!facade?.query || !facade?.intent) throw new TypeError('WhatsApp App needs an injected Facade');

    let root = null;
    let viewport = null;
    let disposed = false;
    let renderEpoch = 0;
    let resolveReady;
    const ready = new Promise((res) => { resolveReady = res; });
    const settleReady = (v) => { resolveReady?.(v); resolveReady = null; };

    // Navigation & View State
    let activeTab = 'chats'; // 'updates' | 'calls' | 'communities' | 'chats' | 'settings'
    let activeFilter = 'all'; // 'all' | 'unread' | 'favs' | 'groups'
    let searchQuery = '';
    const pageStack = []; // { type: 'chat' | 'info' | 'starred' | 'wallpaper' | 'profile', conversationId? }
    let lastDepth = 0;
    let skipNextTransition = false;
    let transitionTimer = null;
    const underlayCache = [];

    // Local Transient UI State (persistent data lives in client-store)
    let activeScopeId = '';
    let unsubscribePacing = null;
    let unsubscribeNotifOpen = null;
    const viewedStatusIds = new Set();
    const voiceStateByMsg = new Map(); // msgId -> { playing: bool, speed: 1|1.5|2, showTranscript: bool }
    const drafts = new Map();
    const replyTargetByConv = new Map();
    let selfAbout = 'Hey there! I am using WhatsApp.';
    let openDrawer = ''; // '' | 'attach' | 'sticker'
    let toastTimer = null;
    let toastNode = null;
    let activeOverlay = null;
    let openSwipeRow = null;

    // Media & Message Cache
    const mediaUrls = new Map();
    const pages = createMessageWindow({
        query: (input) => facade.query.messages(input),
        canRead: (id) => !disposed && isCurrent() && isVisible() && topPage()?.type === 'chat' && topPage().conversationId === id,
        onDeferred: () => { if (!disposed && isCurrent() && !isVisible()) onDeferredRender(); },
    });
    const composerAutoHeight = createComposerAutoHeightController();

    const topPage = () => pageStack[pageStack.length - 1] || null;
    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;
    const report = (err) => { try { onError(err); } catch {} };

    function showToast(message) {
        if (!root || disposed) return;
        toastNode?.remove();
        clearTimeout(toastTimer);
        toastNode = el('div', 'yuzi-wa-toast');
        toastNode.textContent = message;
        root.append(toastNode);
        toastTimer = setTimeout(() => {
            toastNode?.remove();
            toastNode = null;
        }, 2000);
    }

    function closeOverlays() {
        activeOverlay?.remove();
        activeOverlay = null;
        root?.removeAttribute('data-wa-cover-open');
    }

    async function loadMediaUrl(assetId) {
        const key = asText(assetId);
        if (!key) return '';
        if (mediaUrls.has(key)) return mediaUrls.get(key).url;
        try {
            const res = await facade.query.mediaRender?.({ assetId: key });
            if (res?.ok && res.render?.url) {
                mediaUrls.set(key, { url: res.render.url, leaseId: res.render.leaseId });
                return res.render.url;
            }
        } catch {}
        return '';
    }

    function renderAvatar(entity, sizeClass = '') {
        const isGroup = entity?.kind === 'group';
        const members = isGroup ? asArray(entity?.group?.members).filter(Boolean).slice(0, 4) : [];
        if (isGroup && members.length >= 2) {
            const countCls = members.length === 2 ? ' is-two' : members.length === 3 ? ' is-three' : '';
            const box = el('span', `yuzi-wa-avatar is-mosaic${countCls}${sizeClass ? ` ${sizeClass}` : ''}`);
            members.forEach((m) => {
                const cell = el('span', 'yuzi-wa-mosaic-cell');
                const mName = asText(m.formalName) || '?';
                cell.style.background = avatarColorFor(mName);
                cell.textContent = initialChar(mName);
                const mAsset = resolvePlatformAvatarAssetId(m, WHATSAPP_PLATFORM_ID);
                if (mAsset) {
                    const paint = (url) => {
                        if (!url || disposed || !cell.isConnected) return;
                        const img = el('img', '', { alt: '' });
                        img.src = url;
                        cell.replaceChildren(img);
                    };
                    if (mediaUrls.has(mAsset)) paint(mediaUrls.get(mAsset).url);
                    else void loadMediaUrl(mAsset).then(paint);
                }
                box.append(cell);
            });
            return box;
        }
        const label = asText(entity?.title || entity?.formalName) || '?';
        const node = el('span', `yuzi-wa-avatar${sizeClass ? ` ${sizeClass}` : ''}`);
        node.style.background = avatarColorFor(label);
        node.textContent = initialChar(label);
        const directUrl = asText(entity?.avatarUrl);
        const assetId = resolvePlatformAvatarAssetId(entity, WHATSAPP_PLATFORM_ID);
        const paint = (url) => {
            if (!url || disposed || !node.isConnected) return;
            const img = el('img', '', { alt: '' });
            img.src = url;
            node.replaceChildren(img);
        };
        if (assetId) {
            if (mediaUrls.has(assetId)) paint(mediaUrls.get(assetId).url);
            else void loadMediaUrl(assetId).then(paint);
        } else if (directUrl) {
            paint(directUrl);
        }
        return node;
    }

    let runtimeOpenedConversationId = '';
    function syncRuntimeOpenedConversation(visible = isVisible()) {
        const active = visible && !disposed && topPage()?.type === 'chat'
            ? asText(topPage().conversationId)
            : '';
        if (active === runtimeOpenedConversationId) return;
        const prev = runtimeOpenedConversationId;
        runtimeOpenedConversationId = active;
        if (prev) void facade.intent.closeConversation?.({ conversationId: prev });
        if (active) void facade.intent.openConversation?.({ conversationId: active });
    }

    function pushPage(next) {
        closeOverlays();
        openDrawer = '';
        pageStack.push(next);
        void render();
    }

    function popPage() {
        if (!pageStack.length) return;
        closeOverlays();
        openDrawer = '';
        pageStack.pop();
        void render();
    }

    function openActionSheet({ title = '', items = [] }) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-wa-sheet-backdrop');
        const mainCard = el('div', 'yuzi-wa-sheet-card');
        if (title) {
            const head = el('div', 'yuzi-wa-sheet-title');
            head.textContent = title;
            mainCard.append(head);
        }
        items.forEach((item) => {
            const b = btn(item.label, `yuzi-wa-sheet-btn${item.danger ? ' is-danger' : ''}`);
            b.addEventListener('click', () => {
                closeOverlays();
                void Promise.resolve(item.onSelect?.()).catch(report);
            });
            mainCard.append(b);
        });
        const cancelCard = el('div', 'yuzi-wa-sheet-card');
        const cancelBtn = btn('取消', 'yuzi-wa-sheet-btn is-cancel');
        cancelBtn.addEventListener('click', closeOverlays);
        cancelCard.append(cancelBtn);
        backdrop.append(mainCard, cancelCard);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
        root.append(backdrop);
        activeOverlay = backdrop;
    }

    function openPromptDialog({ title, placeholder = '', initialValue = '', confirmText = '确定', danger = false, onConfirm }) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-wa-dialog-backdrop');
        const dlg = el('div', 'yuzi-wa-dialog');
        const body = el('div', 'yuzi-wa-dialog-body');
        const heading = el('h3', 'yuzi-wa-dialog-title');
        heading.textContent = title;
        body.append(heading);
        let input = null;
        if (placeholder !== null) {
            input = el('input', 'yuzi-wa-dialog-input', { type: 'text', placeholder, value: initialValue });
            body.append(input);
        }
        const actions = el('div', 'yuzi-wa-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-wa-dialog-btn');
        cancelBtn.addEventListener('click', closeOverlays);
        const okBtn = btn(confirmText, `yuzi-wa-dialog-btn ${danger ? 'is-danger' : 'is-primary'}`);
        const submit = () => {
            const val = input ? asText(input.value) : true;
            closeOverlays();
            void Promise.resolve(onConfirm?.(val)).catch(report);
        };
        okBtn.addEventListener('click', submit);
        if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        actions.append(cancelBtn, okBtn);
        dlg.append(body, actions);
        backdrop.append(dlg);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
        root.append(backdrop);
        activeOverlay = backdrop;
        input?.focus();
    }

    function openTransferDialog(conv, { title = 'WhatsApp Pay 转账', onSent } = {}) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-wa-dialog-backdrop');
        const dlg = el('div', 'yuzi-wa-dialog');
        const body = el('div', 'yuzi-wa-dialog-body');
        const heading = el('h3', 'yuzi-wa-dialog-title');
        heading.textContent = title;
        const amountInput = el('input', 'yuzi-wa-dialog-input', {
            type: 'number',
            step: '0.01',
            min: '0.01',
            placeholder: '输入金额（如 100）',
        });
        const currencyPicker = createCurrencyPicker({
            platform: 'whatsapp',
            selectClass: 'yuzi-wa-dialog-input',
            inputClass: 'yuzi-wa-dialog-input',
        });
        const noteInput = el('input', 'yuzi-wa-dialog-input', {
            type: 'text',
            placeholder: '备注（选填）',
        });
        noteInput.style.marginTop = '8px';
        body.append(heading, amountInput, currencyPicker.element, noteInput);
        const actions = el('div', 'yuzi-wa-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-wa-dialog-btn');
        cancelBtn.addEventListener('click', closeOverlays);
        const okBtn = btn('确认转账', 'yuzi-wa-dialog-btn is-primary');
        const submit = () => {
            const val = asText(amountInput.value);
            if (!val || Number(val) <= 0) { showToast('请输入有效金额'); return; }
            const currency = currencyPicker.getCurrency();
            const note = asText(noteInput.value) || 'WhatsApp Pay';
            closeOverlays();
            void Promise.resolve(facade.intent.sendTransfer?.({
                conversationId: conv.conversationId,
                amount: val,
                currency,
                note,
            })).then(() => onSent?.()).catch(report);
        };
        okBtn.addEventListener('click', submit);
        amountInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        actions.append(cancelBtn, okBtn);
        dlg.append(body, actions);
        backdrop.append(dlg);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
        root.append(backdrop);
        activeOverlay = backdrop;
        amountInput.focus();
    }

    const voiceController = createPlatformVoiceController({
        facade,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) void render(); },
        onToast: (msg) => showToast(msg),
        reportError: report,
    });

    const imageGenController = createPlatformImageGenController({
        facade,
        getSettings,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) void render(); },
        onSuccess: async () => { await render(); },
        onToast: (msg) => showToast(msg),
        reportError: report,
    });

    function openImageLightbox(src, alt = '') {
        if (!root || !src) return;
        root.querySelector('.yuzi-ux-lightbox')?.remove();
        const lb = el('div', 'yuzi-ux-lightbox');
        const img = el('img', 'yuzi-ux-lightbox-img', { src, alt });
        lb.append(img);
        lb.addEventListener('click', () => lb.remove());
        root.append(lb);
    }

    async function openMediaPicker({ title, owner, conversationId = '', fieldName, mediaKind, library, currentAssetId = '', hasOverride = false }) {
        const applyAsset = async (assetId, scope = 'shared') => {
            const profile = buildScopedProfileAssetPatch({
                fieldName,
                assetId: asText(assetId),
                platform: WHATSAPP_PLATFORM_ID,
                scope,
            });
            if (owner === 'current') {
                await facade.intent.updateCurrentProfile?.({ profile });
            } else if (owner === 'private') {
                await facade.intent.updatePrivateProfile?.({ conversationId, profile });
            } else if (owner === 'group') {
                await facade.intent.updateGroupProfile?.({ conversationId, profile });
            }
            if (fieldName === 'backgroundAssetId' && !assetId) patchConvPrefs(activeScopeId, conversationId, { waWallpaperId: '' });
            if (scope === 'clear-platform') showToast('已恢复使用共用图片');
            else if (assetId) {
                showToast(fieldName === 'backgroundAssetId'
                    ? '壁纸已更新'
                    : scope === 'platform'
                        ? '已更新（仅在 WhatsApp 生效）'
                        : '已更新（全部软件共用）');
            } else {
                showToast('已恢复默认');
            }
            await render();
        };

        const pickScopeAndApply = (assetId) => {
            if (fieldName === 'backgroundAssetId' || owner === 'group') {
                return applyAsset(assetId, 'shared');
            }
            openActionSheet({
                title: '选择图片生效范围',
                items: [
                    { label: '仅在 WhatsApp 使用', onSelect: () => applyAsset(assetId, 'platform') },
                    { label: '全部软件共用（同步到 5 个软件）', onSelect: () => applyAsset(assetId, 'shared') },
                ],
            });
            return undefined;
        };

        const openLibrary = async () => {
            const res = await facade.query.imageLibrary?.({ library });
            const assets = asArray(res?.assets);
            closeOverlays();
            const backdrop = el('div', 'yuzi-wa-dialog-backdrop');
            const dlg = el('div', 'yuzi-wa-dialog');
            const body = el('div', 'yuzi-wa-dialog-body');
            const h = el('h3', 'yuzi-wa-dialog-title');
            h.textContent = '从图片资料库选择';
            body.append(h);
            if (!assets.length) {
                const empty = el('div', 'yuzi-wa-empty');
                empty.style.padding = '20px 8px';
                empty.textContent = '图库暂无可选素材，可直接从本地相册上传';
                body.append(empty);
            } else {
                const grid = el('div', 'yuzi-wa-library-grid');
                assets.forEach((a) => {
                    const item = btn('', 'yuzi-wa-library-item');
                    void loadMediaUrl(a.assetId).then((url) => {
                        if (!url || !item.isConnected) return;
                        const img = el('img', '', { alt: '' });
                        img.src = url;
                        item.replaceChildren(img);
                    });
                    item.addEventListener('click', () => {
                        closeOverlays();
                        void pickScopeAndApply(a.assetId);
                    });
                    grid.append(item);
                });
                body.append(grid);
            }
            const actions = el('div', 'yuzi-wa-dialog-actions');
            const closeBtn = btn('关闭', 'yuzi-wa-dialog-btn');
            closeBtn.style.gridColumn = '1 / -1';
            closeBtn.addEventListener('click', closeOverlays);
            actions.append(closeBtn);
            dlg.append(body, actions);
            backdrop.append(dlg);
            backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
            root.append(backdrop);
            activeOverlay = backdrop;
        };

        const items = [
            {
                label: '从相册上传图片',
                onSelect: () => {
                    pickImageFiles(async ([selected]) => {
                        const file = selected?.file;
                        if (!file || disposed) return;
                        try {
                            const saved = await facade.intent.saveMedia?.({
                                media: {
                                    kind: mediaKind,
                                    ...(conversationId ? { conversationId } : {}),
                                    blob: file,
                                    mimeType: file.type || 'image/png',
                                },
                            });
                            if (!saved?.ok || !saved.media?.assetId) throw new Error(saved?.error?.message || '上传失败');
                            await pickScopeAndApply(saved.media.assetId);
                        } catch (err) {
                            report(err);
                        }
                    }, {
                        multiple: false,
                        maxSizeMB: 8,
                        onError: (msg) => showToast(msg || '图片读取失败'),
                    });
                },
            },
            { label: '从图片资料库选择', onSelect: openLibrary },
        ];
        if (hasOverride && fieldName !== 'backgroundAssetId') {
            items.push({ label: '恢复使用共用头像', onSelect: () => applyAsset('', 'clear-platform') });
        }
        if (asText(currentAssetId)) {
            items.push({ label: '恢复默认', danger: true, onSelect: () => applyAsset('', 'shared') });
        }
        openActionSheet({ title, items });
    }

    function openCallOverlay(conv, mode = 'voice', storyTime = '') {
        closeOverlays();
        launchVoiceVideoCall({
            hostEl: root,
            platform: WHATSAPP_PLATFORM_ID,
            scopeId: activeScopeId,
            conversation: conv,
            mode,
            avatarNode: renderAvatar(conv, 'is-profile'),
            facade,
            storyTime,
            onFinished: () => { void render(); },
        });
    }

    function openStatusStoryViewer(conv, stateData, post = null) {
        closeOverlays();
        viewedStatusIds.add(post?.postId || conv.conversationId);
        const gradients = [
            'linear-gradient(155deg, #134E5E 0%, #3E8E7E 55%, #71B280 100%)',
            'linear-gradient(155deg, #1F1C2C 0%, #5B4B8A 55%, #928DAB 100%)',
            'linear-gradient(155deg, #0F2027 0%, #2C5364 100%)',
        ];
        const overlay = el('div', 'yuzi-wa-story-overlay', { 'data-wa-story-viewer': '1' });
        overlay.style.background = gradients[hashSeed(conv.title) % gradients.length];

        const prog = el('div', 'yuzi-wa-story-progress');
        const bar = el('div', 'yuzi-wa-story-bar');
        bar.append(el('div', 'yuzi-wa-story-bar-fill'));
        prog.append(bar);

        const head = el('div', 'yuzi-wa-story-head');
        const backBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '关闭动态', 'data-wa-story-close': '1' });
        backBtn.style.color = '#FFFFFF';
        backBtn.append(WA_ICONS.back());
        backBtn.addEventListener('click', () => { closeOverlays(); void render(); });
        const meta = el('div', '');
        meta.style.cssText = 'flex:1;min-width:0;';
        const nm = el('div', '');
        nm.style.cssText = 'font-size:15px;font-weight:700;';
        nm.textContent = post?.authorName || conv.title;
        const tm = el('div', '');
        tm.style.cssText = 'font-size:12px;opacity:.8;';
        tm.textContent = `今天 ${formatBubbleTime(post?.storyTime || conv.lastMessage?.storyTime || stateData.context.storyTime)}`;
        meta.append(nm, tm);
        head.append(backBtn, renderAvatar(conv, 'is-nav'), meta);

        const body = el('div', 'yuzi-wa-story-body');
        if (post?.generatedImagePath) {
            const pImg = el('img', 'yuzi-ux-post-photo-img', { src: post.generatedImagePath, alt: post.imageDesc || '动态配图' });
            pImg.style.maxBlockSize = '260px';
            pImg.style.marginBottom = '10px';
            pImg.addEventListener('click', () => openImageLightbox(post.generatedImagePath, post.imageDesc));
            body.append(pImg);
        }
        const cap = el('div', 'yuzi-wa-story-caption');
        cap.textContent = post?.text
            ? `${post.text}${post.imageDesc && !post.generatedImagePath ? `\n🖼 ${post.imageDesc}` : ''}`
            : (asText(conv.signature) || `“${messagePreviewText(conv.lastMessage) || '美好的一天从一杯手冲咖啡开始 ☕'}”`);
        const loc = el('div', 'yuzi-wa-story-loc-tag');
        loc.textContent = `📍 ${post?.location || 'Tokyo'}`;
        body.append(cap, loc);
        if (post?.imageDesc && imageGenController.isEnabled() && typeof facade?.intent?.generateSocialPostImage === 'function') {
            const genBtn = buildImageGenButton({
                hasImage: Boolean(post.generatedImagePath),
                loading: imageGenController.isLoading(post.postId),
                label: post.generatedImagePath ? '🔄 重新生成配图' : '✨ 生成动态配图',
                attrs: { 'data-wa-status-imggen': post.postId },
                onClick: async () => {
                    genBtn.disabled = true;
                    genBtn.textContent = '⏳ 生成中…';
                    const res = await imageGenController.generateSocialPostImage({ scopeId: activeScopeId, post });
                    if (res.ok && res.path) {
                        const updated = { ...post, generatedImagePath: res.path };
                        openStatusStoryViewer(conv, stateData, updated);
                    } else if (genBtn.isConnected) {
                        genBtn.disabled = false;
                        genBtn.textContent = post.generatedImagePath ? '🔄 重新生成配图' : '✨ 生成动态配图';
                    }
                },
            });
            genBtn.style.marginTop = '10px';
            body.append(genBtn);
        }

        const replyBar = el('div', 'yuzi-wa-story-reply-bar');
        const replyInput = el('input', 'yuzi-wa-story-reply-input', { type: 'text', placeholder: `回复 ${conv.title} 的动态…` });
        const sendBtn = btn('', 'yuzi-wa-send-circle', { 'aria-label': '发送动态回复' });
        sendBtn.append(WA_ICONS.sendPlane());
        const sendStoryReply = async () => {
            const text = asText(replyInput.value);
            if (!text) return;
            closeOverlays();
            const prep = prepareOutgoingSend(activeScopeId, conv.conversationId);
            await facade.intent.sendText?.({
                conversationId: conv.conversationId,
                content: `回复你的动态：${text}`,
                ...(prep.silent ? { silent: true } : {}),
            });
            showToast('已回复动态');
            await render();
        };
        sendBtn.addEventListener('click', () => { void sendStoryReply(); });
        replyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void sendStoryReply(); });
        replyBar.append(replyInput, sendBtn);

        overlay.append(prog, head, body, replyBar);
        root.setAttribute('data-wa-cover-open', '1');
        root.append(overlay);
        activeOverlay = overlay;
    }

    function openMessageContextOverlay(conv, msg) {
        closeOverlays();
        const overlay = el('div', 'yuzi-wa-overlay', { 'data-wa-msg-overlay': '1' });

        // 6-emoji WhatsApp Reaction Bar
        const reactBar = el('div', 'yuzi-wa-react-bar');
        WA_REACTIONS.forEach((emoji) => {
            const rBtn = btn(emoji, 'yuzi-wa-react-emoji', { 'data-wa-react': emoji });
            rBtn.addEventListener('click', () => {
                toggleMessageReaction(activeScopeId, msg.messageId, emoji);
                closeOverlays();
                void render();
            });
            reactBar.append(rBtn);
        });

        const menu = el('div', 'yuzi-wa-context-menu');
        const isStarred = isMessageBookmarked(activeScopeId, msg.messageId, WHATSAPP_PLATFORM_ID);
        const actions = [
            {
                label: '回复',
                icon: WA_ICONS.reply(),
                onSelect: () => {
                    replyTargetByConv.set(conv.conversationId, msg);
                    void render();
                },
            },
            {
                label: '复制',
                icon: WA_ICONS.copy(),
                onSelect: () => {
                    try { navigator.clipboard?.writeText(messagePreviewText(msg)); } catch {}
                    showToast('已复制到剪贴板');
                },
            },
            {
                label: isStarred ? '取消星标' : '标星消息',
                icon: WA_ICONS.star(isStarred),
                onSelect: () => {
                    const res = toggleMessageBookmark(activeScopeId, {
                        platform: WHATSAPP_PLATFORM_ID,
                        conversationId: conv.conversationId,
                        conversationTitle: conv.title,
                        messageId: msg.messageId,
                        senderName: msg.senderType === 'self' ? '我' : (msg.senderName || conv.title),
                        content: messagePreviewText(msg),
                        storyTime: msg.storyTime,
                    });
                    showToast(res.saved ? '已添加星标 ⭐' : '已取消星标');
                    void render();
                },
            },
            {
                label: '给正文角色看',
                icon: WA_ICONS.spark(),
                onSelect: () => showChatMessagesToStory({
                    platform: WHATSAPP_PLATFORM_ID,
                    conversation: conv,
                    messages: [msg],
                    onToast: showToast,
                }),
            },
            {
                label: '多选给正文看',
                icon: WA_ICONS.copy(),
                onSelect: () => openShowToStoryMultiPicker({
                    hostEl: root,
                    platform: WHATSAPP_PLATFORM_ID,
                    conversation: conv,
                    allMessages: asArray(pages.get(conv.conversationId)?.items),
                    initialMessageId: msg.messageId,
                    onToast: showToast,
                }),
            },
            {
                label: '删除',
                icon: WA_ICONS.trash(),
                danger: true,
                onSelect: async () => {
                    await facade.intent.deleteMessages?.({ conversationId: conv.conversationId, messageIds: [msg.messageId] });
                    showToast('已删除消息');
                    await render();
                },
            },
        ];
        actions.forEach((act) => {
            const item = btn('', `yuzi-wa-context-item${act.danger ? ' is-danger' : ''}`);
            const lb = el('span');
            lb.textContent = act.label;
            item.append(lb, act.icon);
            item.addEventListener('click', () => {
                closeOverlays();
                void Promise.resolve(act.onSelect()).catch(report);
            });
            menu.append(item);
        });

        overlay.append(reactBar, menu);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlays(); });
        root.append(overlay);
        activeOverlay = overlay;
    }

    async function fetchWhatsAppState() {
        const [ctxRes, convRes, profRes, setRes] = await Promise.all([
            facade.query.currentContext?.(),
            facade.query.conversations?.(),
            facade.query.currentProfile?.(),
            facade.query.globalSettings?.(),
        ]);
        const context = asObject(ctxRes?.context);
        if (context.scopeId) activeScopeId = asText(context.scopeId);
        const allConvs = asArray(convRes?.conversations);
        const conversations = allConvs.filter(
            (c) => normalizeMessagingPlatform(c?.platform) === WHATSAPP_PLATFORM_ID && !c.assistantCharacterId,
        );
        const unreadTotal = conversations.reduce((sum, c) => sum + (Number(c.unreadCount) || 0), 0);
        return {
            context,
            conversations,
            unreadTotal,
            selfProfile: asObject(profRes?.profile),
            globalSettings: asObject(setRes?.settings),
        };
    }

    function openNewChatSheet(stateData) {
        openActionSheet({
            title: '新建 WhatsApp 对话',
            items: [
                {
                    label: '新建联系人私聊',
                    onSelect: () => openPromptDialog({
                        title: '新建 WhatsApp 联系人',
                        placeholder: '输入联系人姓名（如 Emma Wilson）',
                        confirmText: '创建',
                        onConfirm: async (name) => {
                            if (!name) return;
                            const res = await facade.intent.createPrivateConversation?.({ name, platform: WHATSAPP_PLATFORM_ID });
                            const conv = res?.result?.conversation || res?.conversation;
                            if (conv?.conversationId && normalizeMessagingPlatform(conv.platform) !== WHATSAPP_PLATFORM_ID) {
                                await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WHATSAPP_PLATFORM_ID });
                            }
                            showToast(`已添加 ${name}`);
                            await render();
                        },
                    }),
                },
                {
                    label: '新建 WhatsApp 群组',
                    onSelect: () => {
                        const friends = stateData.conversations.filter((c) => c.kind !== 'group' && c.personId);
                        if (friends.length < 2) {
                            showToast('至少需要 2 位 WhatsApp 好友才能建群');
                            return;
                        }
                        openPromptDialog({
                            title: '新建群组',
                            placeholder: '输入群组名称（如 Weekend Trip）',
                            confirmText: '创建',
                            onConfirm: async (groupName) => {
                                if (!groupName) return;
                                await facade.intent.createGroupConversation?.({
                                    name: groupName,
                                    memberIds: friends.slice(0, 4).map((f) => f.personId),
                                    platform: WHATSAPP_PLATFORM_ID,
                                });
                                showToast(`已创建群组“${groupName}”`);
                                await render();
                            },
                        });
                    },
                },
            ],
        });
    }

    function renderBottomTabBar(unreadTotal) {
        const bar = el('nav', 'yuzi-wa-tabbar', { 'data-phone-bottom-bar': '', 'aria-label': 'WhatsApp 导航' });
        const tabs = [
            { id: 'updates', label: '更新', icon: WA_ICONS.tabUpdates },
            { id: 'calls', label: '通话', icon: WA_ICONS.tabCalls },
            { id: 'communities', label: '社群', icon: WA_ICONS.tabCommunities },
            { id: 'chats', label: '对话', icon: WA_ICONS.tabChats, badge: unreadTotal },
            { id: 'settings', label: '设置', icon: WA_ICONS.tabSettings },
        ];
        tabs.forEach((tItem) => {
            const active = activeTab === tItem.id;
            const b = btn('', `yuzi-wa-tab-btn${active ? ' is-active' : ''}`, { 'data-wa-tab': tItem.id });
            const wrap = el('span', 'yuzi-wa-tab-icon-wrap');
            wrap.append(tItem.icon(active));
            if (tItem.badge > 0) {
                const badge = el('span', 'yuzi-wa-tab-badge');
                badge.textContent = tItem.badge > 99 ? '99+' : String(tItem.badge);
                wrap.append(badge);
            }
            const lb = el('span');
            lb.textContent = tItem.label;
            b.append(wrap, lb);
            b.addEventListener('click', () => {
                if (activeTab === tItem.id && pageStack.length === 0) return;
                closeOverlays();
                activeTab = tItem.id;
                searchQuery = '';
                pageStack.length = 0;
                void render();
            });
            bar.append(b);
        });
        return bar;
    }

    function bindRowSwipe(wrap, row, conv) {
        let startX = 0;
        let startY = 0;
        let dragging = false;
        let offset = 0;
        const reset = () => {
            row.style.transform = '';
            if (openSwipeRow === reset) openSwipeRow = null;
        };
        row.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            if (openSwipeRow && openSwipeRow !== reset) openSwipeRow();
            startX = e.clientX;
            startY = e.clientY;
            dragging = false;
            offset = 0;
        });
        row.addEventListener('pointermove', (e) => {
            if (!startX && !startY) return;
            const dx = e.clientX - startX;
            const dy = Math.abs(e.clientY - startY);
            if (!dragging) {
                if (dy > 18 && dy > Math.abs(dx)) { startX = 0; startY = 0; return; }
                if (Math.abs(dx) < 10) return;
                dragging = true;
                row.style.transition = 'none';
            }
            offset = Math.max(-148, Math.min(74, dx));
            row.style.transform = `translate3d(${offset}px, 0, 0)`;
        });
        const end = () => {
            if (!dragging) { startX = 0; startY = 0; return; }
            row.style.transition = '';
            if (offset > 36) {
                row.style.transform = 'translate3d(74px, 0, 0)';
                openSwipeRow = reset;
            } else if (offset < -42) {
                row.style.transform = 'translate3d(-148px, 0, 0)';
                openSwipeRow = reset;
            } else {
                reset();
            }
            startX = 0;
            startY = 0;
            setTimeout(() => { dragging = false; }, 40);
        };
        row.addEventListener('pointerup', end);
        row.addEventListener('pointercancel', end);
        row.addEventListener('click', () => {
            if (dragging) return;
            if (openSwipeRow) { openSwipeRow(); return; }
            row.classList.add('is-tapped');
            void facade.intent.openConversation?.({ conversationId: conv.conversationId });
            pushPage({ type: 'chat', conversationId: conv.conversationId });
        });
    }

    // ---------- TAB 4: 对话 (Chats — Default Active Tab) ----------
    function renderChatsTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar');
        const moreBtn = btn('', 'yuzi-wa-circle-icon-btn', { 'aria-label': '更多选项' });
        moreBtn.append(WA_ICONS.moreDots());
        moreBtn.addEventListener('click', () => openActionSheet({
            title: 'WhatsApp 菜单',
            items: [
                { label: '新建群组', onSelect: () => openNewChatSheet(stateData) },
                { label: '查看星标消息', onSelect: () => pushPage({ type: 'starred' }) },
                { label: '设置', onSelect: () => { activeTab = 'settings'; void render(); } },
            ],
        }));

        const right = el('div', 'yuzi-wa-top-right');
        const camBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '相机', 'data-wa-quick-camera': '1' });
        camBtn.append(WA_ICONS.cameraSolid());
        camBtn.addEventListener('click', () => {
            if (!stateData.conversations.length) {
                showToast('请先添加联系人');
                return;
            }
            openActionSheet({
                title: '快捷拍摄发图 · 选择联系人',
                items: stateData.conversations.slice(0, 10).map((c) => ({
                    label: c.title,
                    onSelect: () => openPromptDialog({
                        title: `发送照片给 ${c.title}`,
                        placeholder: '描述你拍下的画面…',
                        confirmText: '发送',
                        onConfirm: async (desc) => {
                            if (!desc) return;
                            await facade.intent.sendImage?.({ conversationId: c.conversationId, content: desc });
                            showToast(`已发送照片给 ${c.title}`);
                            pushPage({ type: 'chat', conversationId: c.conversationId });
                        },
                    }),
                })),
            });
        });
        const newBtn = btn('', 'yuzi-wa-new-chat-btn', { 'aria-label': '新建对话', 'data-wa-new-chat': '1' });
        newBtn.append(WA_ICONS.plus());
        newBtn.addEventListener('click', () => openNewChatSheet(stateData));
        right.append(camBtn, newBtn);
        topBar.append(moreBtn, right);

        const titleWrap = el('div', 'yuzi-wa-large-title-wrap');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '对话';
        titleWrap.append(h1);

        // Search Bar
        const searchWrap = el('div', 'yuzi-wa-search-wrap');
        const searchBox = el('div', 'yuzi-wa-search-box');
        searchBox.append(WA_ICONS.search());
        const searchInput = el('input', 'yuzi-wa-search-input', { type: 'search', placeholder: '搜索', value: searchQuery });
        const clearBtn = btn('清除', 'yuzi-wa-search-clear');
        clearBtn.hidden = !searchQuery;
        searchInput.addEventListener('input', () => {
            searchQuery = searchInput.value;
            clearBtn.hidden = !searchQuery;
            paintList();
        });
        clearBtn.addEventListener('click', () => {
            searchQuery = '';
            searchInput.value = '';
            clearBtn.hidden = true;
            paintList();
        });
        searchBox.append(searchInput, clearBtn);
        searchWrap.append(searchBox);

        // Filter Pills (全部 / 未读 / 收藏 / 群组)
        const unreadConvCount = stateData.conversations.filter((c) => (Number(c.unreadCount) || 0) > 0).length;
        const filterBar = el('div', 'yuzi-wa-filter-bar');
        const filters = [
            { id: 'all', label: '全部' },
            { id: 'unread', label: unreadConvCount ? `未读 ${unreadConvCount}` : '未读' },
            { id: 'favs', label: '收藏' },
            { id: 'groups', label: '群组' },
        ];
        filters.forEach((f) => {
            const p = btn(f.label, `yuzi-wa-filter-pill${activeFilter === f.id ? ' is-active' : ''}`, { 'data-wa-filter': f.id });
            p.addEventListener('click', () => {
                activeFilter = f.id;
                void render();
            });
            filterBar.append(p);
        });

        const body = el('main', 'yuzi-wa-body');

        const paintList = () => {
            body.replaceChildren();
            const q = asText(searchQuery).toLowerCase();
            let list = [...stateData.conversations];
            if (activeFilter === 'unread') list = list.filter((c) => (Number(c.unreadCount) || 0) > 0);
            else if (activeFilter === 'favs') list = list.filter((c) => getConvPrefs(activeScopeId, c.conversationId).favorite);
            else if (activeFilter === 'groups') list = list.filter((c) => c.kind === 'group');
            if (q) {
                list = list.filter((c) => asText(c.title).toLowerCase().includes(q)
                    || messagePreviewText(c.lastMessage).toLowerCase().includes(q));
            }
            list.sort((a, b) => {
                const pa = getConvPrefs(activeScopeId, a.conversationId).pinned ? 1 : 0;
                const pb = getConvPrefs(activeScopeId, b.conversationId).pinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return asText(b.lastMessage?.storyTime).localeCompare(asText(a.lastMessage?.storyTime));
            });

            if (!list.length) {
                const empty = el('div', 'yuzi-wa-empty');
                empty.textContent = q
                    ? `没有找到“${searchQuery}”相关的对话`
                    : activeFilter === 'favs'
                        ? '暂无收藏对话\n进入联系人资料页即可加入收藏'
                        : '暂无 WhatsApp 对话\n点击右上角绿色「+」新建联系人或群组';
                body.append(empty);
                return;
            }

            list.forEach((conv) => {
                const prefs = getConvPrefs(activeScopeId, conv.conversationId);
                const wrap = el('div', 'yuzi-wa-swipe-wrap');
                const leftActs = el('div', 'yuzi-wa-swipe-actions-left');
                const pinBtn = btn('', 'yuzi-wa-swipe-btn is-pin');
                pinBtn.append(WA_ICONS.pin(), document.createTextNode(prefs.pinned ? '取消置顶' : '置顶'));
                pinBtn.addEventListener('click', () => {
                    patchConvPrefs(activeScopeId, conv.conversationId, { pinned: !prefs.pinned });
                    void render();
                });
                leftActs.append(pinBtn);

                const rightActs = el('div', 'yuzi-wa-swipe-actions-right');
                const muteBtn = btn('', 'yuzi-wa-swipe-btn is-mute');
                muteBtn.append(WA_ICONS.bellOff(), document.createTextNode(prefs.muted ? '取消静音' : '静音'));
                muteBtn.addEventListener('click', () => {
                    patchConvPrefs(activeScopeId, conv.conversationId, { muted: !prefs.muted });
                    void facade.intent.syncLiveStatusWorldbook?.({});
                    void render();
                });
                const delBtn = btn('', 'yuzi-wa-swipe-btn is-delete');
                delBtn.append(WA_ICONS.trash(), document.createTextNode('删除'));
                delBtn.addEventListener('click', () => openPromptDialog({
                    title: `删除与“${conv.title}”的对话？`,
                    placeholder: null,
                    confirmText: '删除',
                    danger: true,
                    onConfirm: async () => {
                        await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                        showToast('已删除对话');
                        await render();
                    },
                }));
                rightActs.append(muteBtn, delBtn);

                const row = btn('', 'yuzi-wa-chat-row', { 'data-wa-chat': conv.conversationId });
                const av = renderAvatar(conv);
                const main = el('div', 'yuzi-wa-chat-row-body');

                const top = el('div', 'yuzi-wa-chat-row-top');
                const name = el('span', 'yuzi-wa-chat-row-name');
                name.textContent = conv.title;
                const unread = Number(conv.unreadCount) || 0;
                const time = el('span', `yuzi-wa-chat-row-time${unread > 0 ? ' is-unread' : ''}`);
                time.textContent = formatListTime(conv.lastMessage?.storyTime, stateData.context.storyTime);
                top.append(name, time);

                const bottom = el('div', 'yuzi-wa-chat-row-bottom');
                const isTyping = conv.request?.phase === 'running';
                const prev = el('span', `yuzi-wa-chat-row-preview${isTyping ? ' is-typing' : ''}`);
                if (isTyping) {
                    prev.textContent = '正在输入…';
                } else {
                    if (conv.lastMessage?.senderType === 'self') {
                        const chk = el('span', 'yuzi-wa-checks is-read');
                        chk.append(WA_ICONS.doubleCheck());
                        prev.append(chk);
                    }
                    const txt = el('span', 'yuzi-wa-chat-row-preview-text');
                    const prefix = conv.kind === 'group' && conv.lastMessage?.senderType !== 'self' && conv.lastMessage?.senderName
                        ? `${conv.lastMessage.senderName}: `
                        : '';
                    txt.textContent = `${prefix}${messagePreviewText(conv.lastMessage) || '点击开始对话'}`;
                    prev.append(txt);
                }

                const badges = el('span', 'yuzi-wa-row-badges');
                if (prefs.muted) {
                    const mi = WA_ICONS.bellOff();
                    mi.classList.add('yuzi-wa-mute-icon');
                    badges.append(mi);
                }
                if (prefs.pinned) {
                    const pi = WA_ICONS.pin();
                    pi.classList.add('yuzi-wa-pin-icon');
                    badges.append(pi);
                }
                if (unread > 0) {
                    const bdg = el('span', 'yuzi-wa-unread-badge');
                    bdg.textContent = unread > 99 ? '99+' : String(unread);
                    badges.append(bdg);
                }
                bottom.append(prev, badges);
                main.append(top, bottom);
                row.append(av, main);

                bindRowSwipe(wrap, row, conv);
                wrap.append(leftActs, rightActs, row);
                body.append(wrap);
            });

            const foot = el('div', 'yuzi-wa-e2e-footer-note');
            foot.append(WA_ICONS.lock(), document.createTextNode('你的个人消息已进行'));
            const em = el('strong');
            em.textContent = '端到端加密';
            foot.append(em);
            body.append(foot);
        };

        paintList();
        frag.append(topBar, titleWrap, searchWrap, filterBar, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 1: 更新 (Updates — Status Stories!) ----------
    function renderUpdatesTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar');
        topBar.append(el('div'), el('div'));
        const titleWrap = el('div', 'yuzi-wa-large-title-wrap');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '更新';
        titleWrap.append(h1);

        const body = el('main', 'yuzi-wa-body');
        const stTitle = el('h2', 'yuzi-wa-section-title');
        stTitle.textContent = '动态';
        body.append(stTitle);

        const selfName = asText(stateData.context.user?.name) || '我';
        const myRow = btn('', 'yuzi-wa-status-row');
        const myRing = el('span', 'yuzi-wa-status-ring is-self');
        myRing.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-status'));
        const addBadge = el('span', 'yuzi-wa-status-add-badge');
        addBadge.textContent = '+';
        myRing.append(addBadge);
        const myCopy = el('div', 'yuzi-wa-chat-row-body');
        const myNm = el('div', 'yuzi-wa-chat-row-name');
        myNm.textContent = '我的动态';
        const mySub = el('div', 'yuzi-wa-chat-row-preview');
        mySub.textContent = selfAbout;
        myCopy.append(myNm, mySub);
        myRow.append(myRing, myCopy);
        const ux = getGlobalUxSettings();
        const friends = stateData.conversations.filter((c) => c.kind !== 'group');
        if (!ux.socialFeedEnabled) {
            const off = el('div', 'yuzi-ux-feed-disabled');
            const p = el('p', '');
            p.textContent = '社交动态功能当前已关闭（0 token 消耗）';
            const en = btn('开启社交动态', 'yuzi-ux-btn is-primary');
            en.addEventListener('click', () => { updateGlobalUxSettings({ socialFeedEnabled: true }); void render(); });
            off.append(p, en);
            body.append(off);
        } else {
            myRow.addEventListener('click', () => openComposeSocialPostModal({
                hostEl: root,
                scopeId: activeScopeId,
                platform: WHATSAPP_PLATFORM_ID,
                selfName,
                friends,
                facade,
                storyTime: stateData.context.storyTime,
                onPublished: () => { showToast('动态已发布'); void render(); },
            }));
            body.append(myRow);

            const tools = el('div', 'yuzi-ux-feed-toolbar');
            tools.style.padding = '8px 16px 4px';
            const refBtn = btn('↻ 刷新好友动态', 'yuzi-ux-chip-btn', { 'data-wa-status-refresh': '1' });
            refBtn.addEventListener('click', async () => {
                refBtn.disabled = true;
                refBtn.textContent = '刷新中…';
                try {
                    await refreshPlatformSocialFeed({
                        scopeId: activeScopeId,
                        platform: WHATSAPP_PLATFORM_ID,
                        friends,
                        facade,
                        storyTime: stateData.context.storyTime,
                    });
                    await render();
                } finally {
                    refBtn.disabled = false;
                    refBtn.textContent = '↻ 刷新好友动态';
                }
            });
            tools.append(refBtn);
            body.append(tools);

            const realPosts = listSocialPosts(activeScopeId, WHATSAPP_PLATFORM_ID);
            if (realPosts.length) {
                const sub = el('div', 'yuzi-wa-section-sub');
                sub.style.marginTop = '8px';
                sub.textContent = '最近更新';
                body.append(sub);
                realPosts.forEach((post) => {
                    const matched = friends.find((f) => f.conversationId === post.conversationId) || {
                        conversationId: post.conversationId || friends[0]?.conversationId || '',
                        title: post.authorName,
                        formalName: post.authorName,
                    };
                    const row = btn('', 'yuzi-wa-status-row', { 'data-wa-status-item': post.postId });
                    const ring = el('span', `yuzi-wa-status-ring${viewedStatusIds.has(post.postId) ? ' is-viewed' : ''}`);
                    ring.append(renderAvatar(matched, 'is-status'));
                    const cp = el('div', 'yuzi-wa-chat-row-body');
                    const nm = el('div', 'yuzi-wa-chat-row-name');
                    nm.textContent = post.authorName;
                    const sb = el('div', 'yuzi-wa-chat-row-preview');
                    sb.textContent = post.text.slice(0, 36);
                    cp.append(nm, sb);
                    row.append(ring, cp);
                    row.addEventListener('click', () => openStatusStoryViewer(matched, stateData, post));
                    body.append(row);
                });
            } else if (friends.length) {
                const sub = el('div', 'yuzi-wa-section-sub');
                sub.style.marginTop = '12px';
                sub.textContent = '好友动态';
                body.append(sub);
                friends.forEach((f) => {
                    const row = btn('', 'yuzi-wa-status-row', { 'data-wa-status-item': f.conversationId });
                    const ring = el('span', `yuzi-wa-status-ring${viewedStatusIds.has(f.conversationId) ? ' is-viewed' : ''}`);
                    ring.append(renderAvatar(f, 'is-status'));
                    const cp = el('div', 'yuzi-wa-chat-row-body');
                    const nm = el('div', 'yuzi-wa-chat-row-name');
                    nm.textContent = f.title;
                    const sb = el('div', 'yuzi-wa-chat-row-preview');
                    sb.textContent = `今天 ${formatBubbleTime(f.lastMessage?.storyTime || stateData.context.storyTime)} · 点击查看动态`;
                    cp.append(nm, sb);
                    row.append(ring, cp);
                    row.addEventListener('click', () => openStatusStoryViewer(f, stateData));
                    body.append(row);
                });
            }
        }

        frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 2: 通话 (Calls) ----------
    function renderCallsTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar');
        topBar.append(el('div'), el('div'));
        const titleWrap = el('div', 'yuzi-wa-large-title-wrap');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '通话';
        titleWrap.append(h1);

        const body = el('main', 'yuzi-wa-body');
        const friends = stateData.conversations.filter((c) => c.kind !== 'group');
        const persistedCalls = listCallRecords(activeScopeId, WHATSAPP_PLATFORM_ID);
        const entries = persistedCalls.length
            ? persistedCalls.map((rec) => {
                const matched = friends.find((f) => f.conversationId === rec.conversationId) || {
                    conversationId: rec.conversationId,
                    title: rec.contactName,
                    formalName: rec.contactName,
                };
                return {
                    callId: rec.callId,
                    title: rec.contactName,
                    entity: matched,
                    mode: rec.mode,
                    time: rec.status === 'answered' ? formatCallDuration(rec.durationSec) : '未接听',
                    missed: rec.status !== 'answered',
                };
            })
            : friends.map((f, idx) => ({
                callId: '',
                title: f.title,
                entity: f,
                mode: idx % 2 === 0 ? 'video' : 'voice',
                time: formatListTime(f.lastMessage?.storyTime, stateData.context.storyTime) || '今天',
                missed: false,
            }));

        const sec = el('div', 'yuzi-wa-section-sub');
        sec.style.marginTop = '8px';
        sec.textContent = '最近通话';
        body.append(sec);

        if (!entries.length) {
            const empty = el('div', 'yuzi-wa-empty');
            empty.textContent = '暂无通话记录\n在对话顶部点击语音或视频图标即可发起加密通话';
            body.append(empty);
        } else {
            entries.forEach((entry) => {
                const row = btn('', 'yuzi-wa-call-row');
                const meta = el('div', 'yuzi-wa-call-meta');
                const nm = el('div', 'yuzi-wa-chat-row-name');
                if (entry.missed) nm.style.color = 'var(--yuzi-wa-danger)';
                nm.textContent = entry.title;
                const sb = el('div', `yuzi-wa-call-sub${entry.missed ? ' is-missed' : ''}`);
                sb.textContent = entry.missed ? '未接来电' : (entry.mode === 'video' ? '视频通话 · 呼出' : '语音通话 · 已接听');
                meta.append(nm, sb);
                const tm = el('span', 'yuzi-wa-chat-row-time');
                tm.textContent = entry.time;
                const callBtn = btn('', 'yuzi-wa-icon-btn');
                callBtn.style.color = 'var(--yuzi-wa-green)';
                callBtn.append(entry.mode === 'video' ? WA_ICONS.video() : WA_ICONS.phone());
                row.append(renderAvatar(entry.entity), meta, tm, callBtn);
                row.addEventListener('click', () => openCallOverlay(entry.entity, entry.mode));
                body.append(row);
            });
        }
        frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 3: 社群 (Communities) ----------
    function renderCommunitiesTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar');
        topBar.append(el('div'), el('div'));
        const titleWrap = el('div', 'yuzi-wa-large-title-wrap');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '社群';
        titleWrap.append(h1);

        const body = el('main', 'yuzi-wa-body');
        const newCommWrap = el('div', '');
        newCommWrap.style.padding = '8px 16px 4px';
        const newCommBtn = btn('＋ 新建群组 / 社群', 'yuzi-ux-btn is-primary', { 'data-wa-new-community': '1' });
        newCommBtn.style.width = '100%';
        newCommBtn.addEventListener('click', () => openNewChatSheet(stateData));
        newCommWrap.append(newCommBtn);
        body.append(newCommWrap);
        const groups = stateData.conversations.filter((c) => c.kind === 'group');
        const sec = el('div', 'yuzi-wa-section-sub');
        sec.style.marginTop = '8px';
        sec.textContent = `已加入的群组 (${groups.length})`;
        body.append(sec);

        if (!groups.length) {
            const empty = el('div', 'yuzi-wa-empty');
            empty.textContent = '通过社群集中管理相关群组\n在对话页点击右上角绿色「+」即可创建群组';
            body.append(empty);
        } else {
            groups.forEach((g) => {
                const row = btn('', 'yuzi-wa-chat-row');
                const main = el('div', 'yuzi-wa-chat-row-body');
                const nm = el('div', 'yuzi-wa-chat-row-name');
                nm.textContent = g.title;
                const sb = el('div', 'yuzi-wa-chat-row-preview');
                sb.textContent = `${asArray(g.group?.members).length + 1} 位成员 · ${messagePreviewText(g.lastMessage) || '点击进入群聊'}`;
                main.append(nm, sb);
                row.append(renderAvatar(g), main);
                row.addEventListener('click', () => pushPage({ type: 'chat', conversationId: g.conversationId }));
                body.append(row);
            });
        }

        frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 5: 设置 (Settings) ----------
    function renderSettingsTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar is-grouped');
        topBar.append(el('div'), el('div'));
        const titleWrap = el('div', 'yuzi-wa-large-title-wrap is-grouped');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '设置';
        titleWrap.append(h1);

        const body = el('main', 'yuzi-wa-body is-grouped');
        const selfName = asText(stateData.context.user?.name) || '我';

        // Self profile card
        const selfGroup = el('section', 'yuzi-wa-card-group');
        const selfCell = btn('', 'yuzi-wa-cell', { 'data-wa-edit-self': '1' });
        selfCell.style.padding = '12px 14px';
        const selfCopy = el('div', 'yuzi-wa-chat-row-body');
        const nm = el('div', 'yuzi-wa-chat-row-name');
        nm.style.fontSize = '18px';
        nm.textContent = selfName;
        const ab = el('div', 'yuzi-wa-chat-row-preview');
        ab.textContent = selfAbout;
        selfCopy.append(nm, ab);
        const arr = el('span', 'yuzi-wa-cell-arrow');
        arr.append(WA_ICONS.chevronRight());
        selfCell.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-settings'), selfCopy, arr);
        selfCell.addEventListener('click', () => pushPage({ type: 'profile' }));
        selfGroup.append(selfCell);
        body.append(selfGroup);

        const makeIconRow = (label, bg, icon, value, onClick) => {
            const r = btn('', 'yuzi-wa-cell');
            const ic = el('span', 'yuzi-wa-cell-icon');
            ic.style.background = bg;
            ic.append(icon);
            const lb = el('span', 'yuzi-wa-cell-label');
            lb.textContent = label;
            r.append(ic, lb);
            if (value) {
                const v = el('span', 'yuzi-wa-cell-value');
                v.textContent = value;
                r.append(v);
            }
            const a = el('span', 'yuzi-wa-cell-arrow');
            a.append(WA_ICONS.chevronRight());
            r.append(a);
            r.addEventListener('click', onClick);
            return r;
        };

        const starCount = listBookmarks(activeScopeId, WHATSAPP_PLATFORM_ID).length;
        const g1 = el('section', 'yuzi-wa-card-group');
        g1.append(
            makeIconRow('星标消息', '#F59E0B', WA_ICONS.star(false), starCount ? String(starCount) : '', () => pushPage({ type: 'starred' })),
            makeIconRow('编辑关于签名', '#1DAA61', WA_ICONS.edit(), '', () => openActionSheet({
                title: '选择“关于”状态',
                items: WA_ABOUT_PRESETS.map((preset) => ({
                    label: preset,
                    onSelect: () => { selfAbout = preset; showToast('已更新关于状态'); void render(); },
                })),
            })),
        );
        body.append(g1);

        const g2 = el('section', 'yuzi-wa-card-group');
        const commRow = makeIconRow('前往通讯与社交设置', '#00A884', WA_ICONS.spark(), '', () => openSettingsEntry('comm'));
        commRow.setAttribute('data-wa-open-comm-settings', '1');
        const proRow = makeIconRow('手动刷新主动消息', '#0284C7', WA_ICONS.bell(), '', async () => {
            await triggerManualProactiveCycle(facade, (msg) => showToast(msg));
        });
        proRow.setAttribute('data-wa-manual-proactive', '1');
        g2.append(commRow, proRow);
        body.append(g2);

        const note = el('div', 'yuzi-wa-empty');
        note.style.padding = '10px 8px';
        note.textContent = 'AI 接口、主动消息、拟真节奏、动态与世界书清理、图片表情库已统一收拢至手机「设置 → 通讯与社交」，五端共用、改一处即同步。';
        body.append(note);

        frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- CHAT ROOM (1:1 Authentic iOS WhatsApp!) ----------
    async function renderChatPage(token, page, stateData) {
        const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId)
            || (await facade.query.conversation?.({ conversationId: page.conversationId }))?.conversation;
        if (!conv) {
            pageStack.pop();
            return renderChatsTab(stateData);
        }
        const msgRes = await facade.query.messages?.({ conversationId: conv.conversationId });
        if (!isActive(token)) return document.createDocumentFragment();
        if (msgRes?.page) pages.set(conv.conversationId, msgRes.page);
        const messages = asArray(msgRes?.page?.items);
        const isGroup = conv.kind === 'group';
        const memberMap = new Map(asArray(conv.group?.members).map((m) => [m.personId, m]));

        const frag = document.createDocumentFragment();

        // Top Navigation Header
        const header = el('header', 'yuzi-wa-chat-header');
        const otherUnread = Math.max(0, stateData.unreadTotal - (Number(conv.unreadCount) || 0));
        const backBtn = btn('', 'yuzi-wa-back-btn', { 'aria-label': '返回对话列表', 'data-wa-back': '1' });
        backBtn.append(WA_ICONS.back());
        if (otherUnread > 0) {
            const cnt = el('span', 'yuzi-wa-back-count');
            cnt.textContent = String(otherUnread);
            backBtn.append(cnt);
        }
        backBtn.addEventListener('click', popPage);

        const titleBtn = btn('', 'yuzi-wa-chat-title-trigger', { 'data-wa-open-info': conv.conversationId });
        const titleCopy = el('div', 'yuzi-wa-chat-title-copy');
        const nameEl = el('span', 'yuzi-wa-chat-title-name');
        nameEl.textContent = conv.title;
        const isTyping = conv.request?.phase === 'running' || (!isGroup && isPacingTyping(activeScopeId, conv.conversationId));
        const convPresence = !isGroup ? getConversationPresence(activeScopeId, conv.conversationId) : null;
        const waPresUi = !isGroup ? getPresenceUiForPlatform(WHATSAPP_PLATFORM_ID, convPresence, { isTyping }) : null;
        const subEl = el('span', `yuzi-wa-chat-title-sub${isTyping ? ' is-typing' : ''}`);
        if (isGroup) {
            const names = asArray(conv.group?.members).map((m) => m.formalName).filter(Boolean);
            subEl.textContent = isTyping ? '有人正在输入…' : (names.length ? `${names.join('、')}、你` : '群组信息');
        } else {
            subEl.textContent = waPresUi?.headerSub || '在线';
        }
        titleCopy.append(nameEl, subEl);
        titleBtn.append(renderAvatar(conv, 'is-nav'), titleCopy);
        titleBtn.addEventListener('click', () => pushPage({ type: 'info', conversationId: conv.conversationId }));

        const actions = el('div', 'yuzi-wa-chat-header-actions');
        const vidBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '视频通话' });
        vidBtn.append(WA_ICONS.video());
        vidBtn.addEventListener('click', () => openCallOverlay(conv, 'video', stateData.context.storyTime));
        const phBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '语音通话' });
        phBtn.append(WA_ICONS.phone());
        phBtn.addEventListener('click', () => openCallOverlay(conv, 'voice', stateData.context.storyTime));
        const aiBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '触发好友回复', 'data-wa-proactive': '1' });
        aiBtn.append(WA_ICONS.spark());
        aiBtn.addEventListener('click', async () => {
            const res = await facade.intent.triggerProactive?.({ conversationId: conv.conversationId });
            if (res?.ok === false) showToast(res?.error?.message || '当前不可触发');
            else showToast('已请求对方发来消息');
        });
        actions.append(vidBtn, phBtn, aiBtn);
        header.append(backBtn, titleBtn, actions);

        // Chat Canvas + Doodle Wallpaper
        const presetId = getConvPrefs(activeScopeId, conv.conversationId).waWallpaperId || 'doodle';
        const preset = WA_WALLPAPER_PRESETS.find((p) => p.id === presetId) || WA_WALLPAPER_PRESETS[0];
        const hasCustomBg = Boolean(asText(conv.backgroundAssetId));
        const canvas = el('div', `yuzi-wa-chat-canvas${preset.cls ? ` ${preset.cls}` : ''}${hasCustomBg ? ' has-custom-bg' : ''}`);
        if (hasCustomBg) {
            const bgImg = el('img', 'yuzi-wa-chat-custom-bg', { alt: '' });
            const bgId = asText(conv.backgroundAssetId);
            const paintBg = (url) => { if (url && !disposed && bgImg.isConnected) bgImg.src = url; };
            if (mediaUrls.has(bgId)) bgImg.src = mediaUrls.get(bgId).url;
            else void loadMediaUrl(bgId).then(paintBg);
            canvas.append(bgImg);
        }

        const stream = el('section', 'yuzi-wa-message-stream', { 'data-wa-stream': conv.conversationId });

        // Authentic Yellow E2E Encryption Notice
        const e2e = el('div', 'yuzi-wa-e2e-banner');
        e2e.textContent = '🔒 消息和通话均已进行端到端加密。此对话外的任何人都无法读取或收听。';
        stream.append(e2e);

        const datePill = el('div', 'yuzi-wa-date-pill');
        datePill.textContent = '今天';
        stream.append(datePill);

        const bindLongPress = (target, msg) => {
            let timer = null;
            target.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                openMessageContextOverlay(conv, msg);
            });
            target.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                timer = setTimeout(() => { openMessageContextOverlay(conv, msg); }, 420);
            });
            const cancel = () => { clearTimeout(timer); timer = null; };
            target.addEventListener('pointerup', cancel);
            target.addEventListener('pointercancel', cancel);
            target.addEventListener('pointermove', cancel);
        };

        const visibleMessages = filterMessagesForPacing(activeScopeId, messages);
        visibleMessages.forEach((msg, index) => {
            if (msg.senderType === 'system' || msg.type === 'system') {
                const sys = el('div', 'yuzi-wa-system-pill');
                sys.textContent = asText(msg.content);
                stream.append(sys);
                return;
            }
            const own = msg.senderType === 'self';
            const prev = visibleMessages[index - 1];
            const next = visibleMessages[index + 1];
            const prevMin = parseMinutes(prev?.storyTime);
            const curMin = parseMinutes(msg.storyTime);
            const nextMin = parseMinutes(next?.storyTime);
            const sameAsPrev = Boolean(prev && prev.senderType !== 'system' && prev.senderId === msg.senderId
                && prevMin !== null && curMin !== null && Math.abs(curMin - prevMin) <= 3);
            const sameAsNext = Boolean(next && next.senderType !== 'system' && next.senderId === msg.senderId
                && nextMin !== null && curMin !== null && Math.abs(nextMin - curMin) <= 3);
            const isTail = !sameAsNext;
            const reactions = getMessageReactions(activeScopeId, msg.messageId);

            const row = el('article', [
                'yuzi-wa-msg-row',
                own ? 'is-self' : 'is-other',
                isGroup && !own ? 'is-group-incoming' : '',
                sameAsPrev ? 'is-cont' : '',
                isTail ? 'is-tail' : '',
                reactions.length ? 'has-reactions' : '',
            ].filter(Boolean).join(' '), { 'data-wa-msg': msg.messageId });

            // Group incoming avatar at BOTTOM-LEFT (1:1 private chat has NO avatar, matching real WhatsApp!)
            if (isGroup && !own) {
                const avSlot = el('div', 'yuzi-wa-msg-avatar-slot');
                if (isTail) {
                    const member = memberMap.get(msg.senderId) || { formalName: msg.senderName };
                    avSlot.append(renderAvatar(member, 'is-msg'));
                }
                row.append(avSlot);
            }

            const wrap = el('div', 'yuzi-wa-bubble-wrap');
            const builtinSticker = parseBuiltinWaSticker(msg.content);

            const makeMeta = (isOverlay = false) => {
                const meta = el('span', isOverlay ? 'yuzi-wa-sticker-meta' : 'yuzi-wa-bubble-meta');
                if (isMessageBookmarked(activeScopeId, msg.messageId, WHATSAPP_PLATFORM_ID)) {
                    const st = el('span', 'yuzi-wa-star-mini');
                    st.textContent = '★';
                    meta.append(st);
                }
                const tm = el('span');
                tm.textContent = formatBubbleTime(msg.storyTime);
                meta.append(tm);
                if (own) {
                    const receipt = isGroup
                        ? { ticks: 'double-blue' }
                        : getSelfMessageReceiptState(WHATSAPP_PLATFORM_ID, msg, convPresence, visibleMessages);
                    if (receipt.ticks === 'single-gray') {
                        const chk = el('span', 'yuzi-wa-checks yuzi-wa-ticks is-gray');
                        chk.textContent = '✓';
                        meta.append(chk);
                    } else if (receipt.ticks === 'double-gray') {
                        const chk = el('span', 'yuzi-wa-checks yuzi-wa-ticks is-gray');
                        chk.append(WA_ICONS.doubleCheck());
                        meta.append(chk);
                    } else {
                        const chk = el('span', 'yuzi-wa-checks is-read');
                        chk.append(WA_ICONS.doubleCheck());
                        meta.append(chk);
                    }
                }
                return meta;
            };

            if (builtinSticker) {
                const stWrap = el('div', 'yuzi-wa-sticker-wrap');
                const svg = buildWaStickerSvg(builtinSticker);
                svg.classList.add('yuzi-wa-sticker-svg');
                stWrap.append(svg, makeMeta(true));
                bindLongPress(stWrap, msg);
                wrap.append(stWrap);
            } else {
                const bubble = el('div', `yuzi-wa-bubble${msg.type === 'voice' ? ' yuzi-wa-voice-bubble' : msg.type === 'transfer' ? ' yuzi-wa-pay-card' : msg.type === 'image' || msg.type === 'video' ? ' yuzi-wa-media-card' : ''}`);

                if (isGroup && !own && !sameAsPrev) {
                    const senderNm = el('span', 'yuzi-wa-sender-name');
                    const label = asText(msg.senderName) || '群成员';
                    senderNm.textContent = label;
                    senderNm.style.color = groupNameColorFor(label);
                    bubble.append(senderNm);
                }

                if (msg.quote) {
                    const qBox = el('div', 'yuzi-wa-inline-quote');
                    const qAuth = el('div', 'yuzi-wa-inline-quote-author');
                    qAuth.textContent = asText(msg.quote.senderName) || '回复';
                    const qTxt = el('div', 'yuzi-wa-inline-quote-text');
                    qTxt.textContent = parseQQVoiceText(asText(msg.quote.content)).displayText;
                    qBox.append(qAuth, qTxt);
                    bubble.append(qBox);
                }

                if (msg.type === 'voice') {
                    const displayText = parseQQVoiceText(asText(msg.content)).displayText;
                    const vState = voiceStateByMsg.get(msg.messageId) || { showTranscript: false };
                    const isPlaying = voiceController.isPlaying(msg.messageId);
                    const isLoading = voiceController.isLoading(msg.messageId);
                    const vRow = el('div', `yuzi-wa-voice-row${isLoading ? ' is-voice-loading' : ''}`);

                    const playBtn = btn('', 'yuzi-wa-voice-play', { 'aria-label': isPlaying ? '暂停语音' : '播放语音', 'data-wa-voice-play': msg.messageId });
                    playBtn.append(isPlaying ? WA_ICONS.pause() : WA_ICONS.play());
                    playBtn.disabled = isLoading;
                    playBtn.addEventListener('click', () => {
                        void voiceController.togglePlay({
                            conversationId: conv.conversationId,
                            message: msg,
                            onFallbackTranscript: () => {
                                vState.showTranscript = true;
                                voiceStateByMsg.set(msg.messageId, vState);
                                void render();
                            },
                        });
                    });

                    const mid = el('div', 'yuzi-wa-voice-mid');
                    const wave = el('div', 'yuzi-wa-waveform');
                    wave.append(el('span', 'yuzi-wa-wave-dot'));
                    const heights = generateWaveformHeights(msg.messageId || displayText, 24);
                    heights.forEach((pct, idx) => {
                        const bar = el('span', `yuzi-wa-wave-bar${isPlaying && idx < 11 ? ' is-played' : ''}`);
                        bar.style.blockSize = `${pct}%`;
                        wave.append(bar);
                    });
                    const foot = el('div', 'yuzi-wa-voice-foot');
                    const secs = Math.max(2, Math.min(59, Math.ceil(displayText.length / 4)));
                    const dur = el('span');
                    dur.textContent = isLoading ? '合成中…' : `0:${String(secs).padStart(2, '0')}`;
                    const tmRight = el('span');
                    tmRight.style.cssText = 'display:inline-flex;align-items:center;gap:4px;';
                    const trBtn = btn(vState.showTranscript ? '收起' : '文', 'yuzi-ux-transcript-btn', { title: '查看语音原文' });
                    trBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        vState.showTranscript = !vState.showTranscript;
                        voiceStateByMsg.set(msg.messageId, vState);
                        void render();
                    });
                    tmRight.append(trBtn, document.createTextNode(formatBubbleTime(msg.storyTime)));
                    if (own) {
                        const chk = el('span', 'yuzi-wa-checks is-read');
                        chk.append(WA_ICONS.doubleCheck());
                        tmRight.append(chk);
                    }
                    foot.append(dur, tmRight);
                    mid.append(wave, foot);

                    const avWrap = el('div', 'yuzi-wa-voice-avatar-wrap');
                    const voiceSender = own
                        ? { formalName: asText(stateData.context.user?.name) || '我', ...stateData.selfProfile }
                        : (isGroup ? (memberMap.get(msg.senderId) || { formalName: msg.senderName }) : conv);
                    avWrap.append(renderAvatar(voiceSender, 'is-voice'));
                    const micBdg = el('span', 'yuzi-wa-voice-mic-badge');
                    micBdg.append(WA_ICONS.mic());
                    avWrap.append(micBdg);
                    vRow.append(playBtn, mid, avWrap);
                    bubble.append(vRow);

                    if (vState.showTranscript && displayText) {
                        const tr = el('div', 'yuzi-wa-voice-transcript');
                        tr.textContent = displayText;
                        bubble.append(tr);
                    }
                } else if (msg.type === 'transfer') {
                    const tr = asObject(msg.transfer);
                    const status = asText(tr.status) || 'pending';
                    const head = el('div', 'yuzi-wa-pay-head');
                    const ic = el('span', 'yuzi-wa-pay-icon');
                    ic.append(WA_ICONS.wallet());
                    const amtWrap = el('div');
                    const amt = el('div', 'yuzi-wa-pay-amount');
                    amt.textContent = formatPlatformMoney(tr.amount, tr.currency, '美元');
                    const note = el('div', 'yuzi-wa-pay-note');
                    note.textContent = asText(tr.note) || 'WhatsApp Pay';
                    amtWrap.append(amt, note);
                    head.append(ic, amtWrap);
                    bubble.append(head);

                    const stEl = el('div', 'yuzi-wa-pay-status');
                    stEl.textContent = status === 'accepted' ? '已完成收款' : status === 'rejected' ? '已退回' : '待确认收款';
                    bubble.append(stEl);

                    if (!own && status === 'pending') {
                        const actRow = el('div', 'yuzi-wa-pay-actions');
                        const acc = btn('收款', 'yuzi-wa-pay-btn is-accept', { 'data-wa-pay-accept': msg.messageId });
                        acc.addEventListener('click', async () => {
                            await facade.intent.handleIncomingTransfer?.({ conversationId: conv.conversationId, messageId: msg.messageId, action: 'accept' });
                            showToast('已确认收款');
                            await render();
                        });
                        const dec = btn('退还', 'yuzi-wa-pay-btn is-decline');
                        dec.addEventListener('click', async () => {
                            await facade.intent.handleIncomingTransfer?.({ conversationId: conv.conversationId, messageId: msg.messageId, action: 'reject' });
                            showToast('已退还转账');
                            await render();
                        });
                        actRow.append(acc, dec);
                        bubble.append(actRow);
                    }
                    bubble.append(makeMeta());
                } else if (msg.type === 'image' || msg.type === 'video') {
                    const directPath = asText(msg.generatedImagePath);
                    const mWrap = el('div', `yuzi-ux-media-wrap${directPath || msg.assetId ? ' has-image' : ''}`);
                    if (directPath) {
                        const img = el('img', '', { src: directPath, alt: asText(msg.content) || '照片' });
                        img.addEventListener('click', () => openImageLightbox(directPath, msg.content));
                        mWrap.append(img);
                    } else if (msg.assetId) {
                        const ph = el('div', 'yuzi-wa-media-box');
                        ph.append(WA_ICONS.gallery());
                        mWrap.append(ph);
                        void loadMediaUrl(msg.assetId).then((url) => {
                            if (!url || disposed || !ph.isConnected) return;
                            const img = el('img', '', { src: url, alt: asText(msg.content) || '照片' });
                            img.addEventListener('click', () => openImageLightbox(url, msg.content));
                            ph.replaceWith(img);
                        });
                    } else {
                        const box = el('div', 'yuzi-wa-media-box');
                        box.append(msg.type === 'video' ? WA_ICONS.video() : WA_ICONS.gallery());
                        const lb = el('span');
                        lb.textContent = msg.type === 'video' ? '视频消息' : '高清照片';
                        box.append(lb);
                        mWrap.append(box);
                    }
                    if (msg.type === 'image' && imageGenController.isEnabled()) {
                        mWrap.append(buildImageGenButton({
                            hasImage: Boolean(directPath),
                            loading: imageGenController.isLoading(msg.messageId),
                            attrs: { 'data-wa-imggen': msg.messageId },
                            onClick: () => {
                                void imageGenController.generateMessageImage({
                                    conversationId: conv.conversationId,
                                    messageId: msg.messageId,
                                });
                            },
                        }));
                    }
                    const cap = el('div', 'yuzi-wa-media-caption');
                    cap.textContent = asText(msg.content) || (msg.type === 'video' ? '[视频]' : '[照片]');
                    bubble.append(mWrap, cap, makeMeta());
                } else if (asText(msg.content).startsWith('[位置] ')) {
                    const locCard = el('div', 'yuzi-wa-location-card', { 'data-wa-location-card': '1' });
                    const mp = el('div', 'yuzi-wa-location-map');
                    mp.append(WA_ICONS.location());
                    const inf = el('div', 'yuzi-wa-location-info');
                    const lnm = el('div', 'yuzi-wa-location-name');
                    lnm.textContent = asText(msg.content).slice(5);
                    const lsub = el('div', 'yuzi-wa-location-sub');
                    lsub.textContent = '实时位置共享';
                    inf.append(lnm, lsub);
                    locCard.append(mp, inf);
                    bubble.append(locCard, makeMeta());
                } else if (parseCallBubbleMessage(msg.content)) {
                    const ci = parseCallBubbleMessage(msg.content);
                    const cb = btn('', `yuzi-ux-call-bubble${ci.isMissed ? ' is-missed' : ''}`, { 'data-wa-call-bubble': ci.callId || '1' });
                    cb.textContent = `${ci.mode === 'video' ? '📹' : '📞'} ${ci.label} · ${ci.detail}`;
                    cb.addEventListener('click', () => openCallTranscriptModal({
                        hostEl: root,
                        scopeId: activeScopeId,
                        callId: ci.callId,
                        fallbackLabel: `${ci.label} · ${ci.detail}`,
                    }));
                    bubble.append(cb, makeMeta());
                } else {
                    const txt = el('span', 'yuzi-wa-text-body');
                    txt.textContent = parseQQVoiceText(asText(msg.content)).displayText;
                    bubble.append(txt, el('span', 'yuzi-wa-meta-spacer'), makeMeta());
                }

                if (isTail) {
                    const tail = el('span', 'yuzi-wa-bubble-tail');
                    tail.append(own ? WA_ICONS.tailRight() : WA_ICONS.tailLeft());
                    bubble.append(tail);
                }

                bindLongPress(bubble, msg);
                wrap.append(bubble);
            }

            if (reactions.length) {
                const pill = el('span', 'yuzi-wa-reaction-pill');
                pill.textContent = reactions.join(' ');
                wrap.append(pill);
            }

            row.append(wrap);
            stream.append(row);
        });

        canvas.append(stream);

        // Reply Preview Banner (if replying)
        const replyTarget = replyTargetByConv.get(conv.conversationId) || null;
        if (replyTarget) {
            const rb = el('div', 'yuzi-wa-reply-banner');
            const rBody = el('div', 'yuzi-wa-reply-banner-body');
            const rName = el('div', 'yuzi-wa-reply-banner-name');
            rName.textContent = replyTarget.senderType === 'self' ? '你' : (asText(replyTarget.senderName) || conv.title);
            const rText = el('div', 'yuzi-wa-reply-banner-text');
            rText.textContent = messagePreviewText(replyTarget);
            rBody.append(rName, rText);
            const rClose = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '取消回复' });
            rClose.append(WA_ICONS.close());
            rClose.addEventListener('click', () => {
                replyTargetByConv.delete(conv.conversationId);
                void render();
            });
            rb.append(rBody, rClose);
            canvas.append(rb);
        }

        // Exact iOS WhatsApp Bottom Composer (+ | [ Input + Sticker ] | Camera + Mic OR Green Send Plane!)
        const composer = el('form', 'yuzi-wa-composer', { 'data-wa-composer': conv.conversationId });
        const plusBtn = btn('', 'yuzi-wa-composer-icon', { 'aria-label': '附件', 'data-wa-attach-btn': '1' });
        plusBtn.append(WA_ICONS.plus());
        plusBtn.addEventListener('click', () => {
            openDrawer = openDrawer === 'attach' ? '' : 'attach';
            void render();
        });

        const inputPill = el('div', 'yuzi-wa-input-pill');
        const input = el('textarea', 'yuzi-wa-composer-input', {
            rows: '1',
            placeholder: '发消息',
            'data-wa-input': '1',
        });
        input.value = drafts.get(conv.conversationId) || '';

        const stickerBtn = btn('', 'yuzi-wa-sticker-toggle', { 'aria-label': '贴图', 'data-wa-sticker-btn': '1' });
        stickerBtn.append(WA_ICONS.stickerFold());
        stickerBtn.addEventListener('click', () => {
            openDrawer = openDrawer === 'sticker' ? '' : 'sticker';
            void render();
        });
        inputPill.append(input, stickerBtn);

        const rightSlot = el('div', '');
        rightSlot.style.cssText = 'display:flex;align-items:center;gap:4px;flex:0 0 auto;';

        const camBtn = btn('', 'yuzi-wa-composer-icon', { 'aria-label': '发送照片' });
        camBtn.append(WA_ICONS.camera());
        camBtn.addEventListener('click', () => openPromptDialog({
            title: '发送照片描述',
            placeholder: '描述你拍下的画面…',
            confirmText: '发送',
            onConfirm: async (desc) => {
                if (!desc) return;
                await facade.intent.sendImage?.({ conversationId: conv.conversationId, content: desc });
                await render();
            },
        }));

        const micBtn = btn('', 'yuzi-wa-composer-icon', { 'aria-label': '发送语音' });
        micBtn.append(WA_ICONS.mic());
        micBtn.addEventListener('click', () => openPromptDialog({
            title: '发送语音消息',
            placeholder: '输入语音内容台词…',
            confirmText: '发送语音',
            onConfirm: async (line) => {
                if (!line) return;
                await facade.intent.sendVoice?.({ conversationId: conv.conversationId, content: line });
                await render();
            },
        }));

        const sendBtn = btn('', 'yuzi-wa-send-circle', { 'aria-label': '发送', 'data-wa-send-btn': '1' });
        sendBtn.append(WA_ICONS.sendPlane());

        const doSend = async () => {
            const text = normalizeComposerSubmission(input.value);
            if (!text) return;
            drafts.delete(conv.conversationId);
            const quoted = replyTargetByConv.get(conv.conversationId);
            replyTargetByConv.delete(conv.conversationId);
            openDrawer = '';
            input.value = '';
            const prep = !isGroup
                ? prepareOutgoingSend(activeScopeId, conv.conversationId)
                : { silent: false };
            await facade.intent.sendText?.({
                conversationId: conv.conversationId,
                content: text,
                ...(quoted ? { quoteMessageId: quoted.messageId } : {}),
                ...(prep.silent ? { silent: true } : {}),
            });
            await render();
        };
        sendBtn.addEventListener('click', () => { void doSend(); });

        const syncComposerRight = () => {
            const hasText = asText(input.value).length > 0;
            rightSlot.replaceChildren();
            if (hasText) rightSlot.append(sendBtn);
            else rightSlot.append(camBtn, micBtn);
        };

        input.addEventListener('input', () => {
            drafts.set(conv.conversationId, input.value);
            composerAutoHeight.schedule(input);
            syncComposerRight();
        });
        input.addEventListener('keydown', (e) => {
            if (shouldSubmitComposerKey(e)) {
                e.preventDefault();
                void doSend();
            }
        });
        syncComposerRight();

        composer.append(plusBtn, inputPill, rightSlot);

        frag.append(header, canvas, composer);

        // Optional Bottom Drawer (Attach Grid OR Built-in Stickers)
        if (openDrawer === 'attach') {
            const drawer = el('div', 'yuzi-wa-drawer', { 'data-wa-attach-drawer': '1' });
            const grid = el('div', 'yuzi-wa-attach-grid');
            const tools = [
                {
                    label: '照片',
                    color: '#007AFF',
                    icon: WA_ICONS.gallery(),
                    onClick: () => openPromptDialog({
                        title: '发送照片',
                        placeholder: '描述照片画面…',
                        confirmText: '发送',
                        onConfirm: async (v) => {
                            if (!v) return;
                            openDrawer = '';
                            await facade.intent.sendImage?.({ conversationId: conv.conversationId, content: v });
                            await render();
                        },
                    }),
                },
                {
                    label: '语音',
                    color: '#FF5E3A',
                    icon: WA_ICONS.mic(),
                    onClick: () => openPromptDialog({
                        title: '发送语音消息',
                        placeholder: '输入要说的话…',
                        confirmText: '发送',
                        onConfirm: async (v) => {
                            if (!v) return;
                            openDrawer = '';
                            await facade.intent.sendVoice?.({ conversationId: conv.conversationId, content: v });
                            await render();
                        },
                    }),
                },
                {
                    label: '付款',
                    color: '#1DAA61',
                    icon: WA_ICONS.wallet(),
                    onClick: () => openTransferDialog(conv, {
                        title: 'WhatsApp Pay 转账',
                        onSent: async () => { openDrawer = ''; await render(); },
                    }),
                },
                {
                    label: '位置',
                    color: '#00A884',
                    icon: WA_ICONS.location(),
                    onClick: () => openPromptDialog({
                        title: '发送位置',
                        placeholder: '输入位置名称（如：涩谷十字路口 · 东京）',
                        confirmText: '发送',
                        onConfirm: async (v) => {
                            if (!v) return;
                            openDrawer = '';
                            const prep = !isGroup ? prepareOutgoingSend(activeScopeId, conv.conversationId) : { silent: false };
                            await facade.intent.sendText?.({
                                conversationId: conv.conversationId,
                                content: `[位置] ${v}`,
                                ...(prep.silent ? { silent: true } : {}),
                            });
                            await render();
                        },
                    }),
                },
            ];
            tools.forEach((tItem) => {
                const it = btn('', 'yuzi-wa-attach-item');
                const cir = el('span', 'yuzi-wa-attach-circle');
                cir.style.background = tItem.color;
                cir.append(tItem.icon);
                const lb = el('span');
                lb.textContent = tItem.label;
                it.append(cir, lb);
                it.addEventListener('click', tItem.onClick);
                grid.append(it);
            });
            drawer.append(grid);
            frag.append(drawer);
        } else if (openDrawer === 'sticker') {
            const drawer = el('div', 'yuzi-wa-drawer', { 'data-wa-sticker-drawer': '1' });
            const grid = el('div', 'yuzi-wa-sticker-grid');
            BUILTIN_WA_STICKERS.forEach((st) => {
                const sb = btn('', 'yuzi-wa-sticker-btn', { 'aria-label': st.label, 'data-wa-send-sticker': st.id });
                sb.append(buildWaStickerSvg(st));
                sb.addEventListener('click', async () => {
                    openDrawer = '';
                    await facade.intent.sendText?.({ conversationId: conv.conversationId, content: `[WA贴图:${st.id}]` });
                    await render();
                });
                grid.append(sb);
            });
            drawer.append(grid);
            frag.append(drawer);
        }

        requestAnimationFrame(() => {
            if (stream.isConnected) stream.scrollTop = stream.scrollHeight;
            composerAutoHeight.schedule(input);
        });
        return frag;
    }

    // ---------- CONTACT / GROUP INFO PAGE ----------
    function renderInfoPage(page, stateData) {
        const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId);
        if (!conv) {
            pageStack.pop();
            return renderChatsTab(stateData);
        }
        const isGroup = conv.kind === 'group';
        const frag = document.createDocumentFragment();

        const header = el('header', 'yuzi-wa-sub-header');
        const backBtn = btn('', 'yuzi-wa-back-btn', { 'aria-label': '返回', 'data-wa-back': '1' });
        backBtn.append(WA_ICONS.back());
        backBtn.addEventListener('click', popPage);
        const hTitle = el('h1', 'yuzi-wa-sub-title');
        hTitle.textContent = isGroup ? '群组信息' : '联系人信息';
        const editBtn = btn('编辑', 'yuzi-wa-sub-right');
        editBtn.addEventListener('click', () => openPromptDialog({
            title: isGroup ? '修改群组名称' : '修改联系人备注',
            placeholder: '输入名称',
            initialValue: conv.title,
            confirmText: '保存',
            onConfirm: async (val) => {
                if (!val) return;
                if (isGroup) await facade.intent.updateGroupProfile?.({ conversationId: conv.conversationId, profile: { name: val } });
                else await facade.intent.updatePrivateProfile?.({ conversationId: conv.conversationId, profile: { remark: val } });
                showToast('已更新');
                await render();
            },
        }));
        header.append(backBtn, hTitle, editBtn);

        const body = el('main', 'yuzi-wa-body is-grouped');

        // Hero section with clickable circular avatar + phone number
        const hero = el('div', 'yuzi-wa-info-hero');
        const avBtn = btn('', 'yuzi-wa-avatar-edit-wrap', { 'aria-label': '更换头像', 'data-wa-edit-contact-avatar': conv.conversationId });
        avBtn.append(renderAvatar(conv, 'is-profile'));
        const camBdg = el('span', 'yuzi-wa-avatar-cam-badge');
        camBdg.append(WA_ICONS.camera());
        avBtn.append(camBdg);
        avBtn.addEventListener('click', () => openMediaPicker({
            title: `更换“${conv.title}”的头像`,
            owner: isGroup ? 'group' : 'private',
            conversationId: conv.conversationId,
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: resolvePlatformAvatarAssetId(conv, WHATSAPP_PLATFORM_ID),
            hasOverride: !isGroup && hasPlatformAvatarOverride(conv, WHATSAPP_PLATFORM_ID),
        }));
        const nm = el('h2', 'yuzi-wa-info-name');
        nm.textContent = conv.title;
        const convPrefs = getConvPrefs(activeScopeId, conv.conversationId);
        const ph = el('p', 'yuzi-wa-info-phone', { 'data-wa-phone-edit': conv.conversationId });
        if (isGroup) {
            ph.textContent = `群组 · ${asArray(conv.group?.members).length + 1} 位成员`;
        } else {
            const displayPhone = convPrefs.customPhone === '__hidden__'
                ? '点击设置手机号'
                : (convPrefs.customPhone || fakePhoneFor(conv.title));
            ph.textContent = `${displayPhone} ✎`;
            ph.style.cursor = 'pointer';
            ph.addEventListener('click', () => openActionSheet({
                title: '联系人手机号',
                items: [
                    {
                        label: '自定义手机号',
                        onSelect: () => openPromptDialog({
                            title: `编辑 ${conv.title} 的手机号`,
                            placeholder: '如：+81 90-1234-5678',
                            initialValue: convPrefs.customPhone && convPrefs.customPhone !== '__hidden__' ? convPrefs.customPhone : fakePhoneFor(conv.title),
                            confirmText: '保存',
                            onConfirm: (val) => {
                                patchConvPrefs(activeScopeId, conv.conversationId, { customPhone: val });
                                showToast('手机号已更新');
                                void render();
                            },
                        }),
                    },
                    {
                        label: convPrefs.customPhone === '__hidden__' ? '恢复显示手机号' : '隐藏手机号',
                        onSelect: () => {
                            patchConvPrefs(activeScopeId, conv.conversationId, {
                                customPhone: convPrefs.customPhone === '__hidden__' ? '' : '__hidden__',
                            });
                            void render();
                        },
                    },
                ],
            }));
        }
        hero.append(avBtn, nm, ph);
        body.append(hero);

        // 4 Quick Action Tiles
        const tiles = el('div', 'yuzi-wa-info-actions');
        [
            { label: '语音', icon: WA_ICONS.phone(), onClick: () => openCallOverlay(conv, 'voice', stateData.context.storyTime) },
            { label: '视频', icon: WA_ICONS.video(), onClick: () => openCallOverlay(conv, 'video', stateData.context.storyTime) },
            { label: '付款', icon: WA_ICONS.wallet(), onClick: () => openTransferDialog(conv, {
                title: `向 ${conv.title} 转账`,
                onSent: () => popPage(),
            }) },
            { label: convPrefs.favorite ? '已收藏' : '收藏', icon: WA_ICONS.star(convPrefs.favorite), onClick: () => {
                const nextFav = !convPrefs.favorite;
                patchConvPrefs(activeScopeId, conv.conversationId, { favorite: nextFav });
                showToast(nextFav ? '已加入收藏对话' : '已取消收藏');
                void render();
            } },
        ].forEach((tItem) => {
            const tile = btn('', 'yuzi-wa-info-action-tile');
            tile.append(tItem.icon, document.createTextNode(tItem.label));
            tile.addEventListener('click', tItem.onClick);
            tiles.append(tile);
        });
        body.append(tiles);

        // About card
        if (!isGroup) {
            const aboutCard = el('section', 'yuzi-wa-card-group');
            const aboutCell = el('div', 'yuzi-wa-cell');
            aboutCell.style.cssText = 'flex-direction:column;align-items:flex-start;gap:2px;';
            const abVal = el('div');
            abVal.textContent = asText(conv.signature) || 'Available';
            const abSub = el('div');
            abSub.style.cssText = 'font-size:12px;color:var(--yuzi-wa-text-secondary);';
            abSub.textContent = '关于';
            aboutCell.append(abVal, abSub);
            aboutCard.append(aboutCell);
            body.append(aboutCard);
        }

        // Wallpaper / Starred / Worldbook / Platform Migration
        const g1 = el('section', 'yuzi-wa-card-group');
        const makeRow = (label, value, onClick, danger = false) => {
            const r = btn('', 'yuzi-wa-cell');
            const lb = el('span', `yuzi-wa-cell-label${danger ? ' is-danger' : ''}`);
            lb.textContent = label;
            r.append(lb);
            if (value) {
                const v = el('span', 'yuzi-wa-cell-value');
                v.textContent = value;
                r.append(v);
            }
            if (!danger) {
                const a = el('span', 'yuzi-wa-cell-arrow');
                a.append(WA_ICONS.chevronRight());
                r.append(a);
            }
            r.addEventListener('click', onClick);
            return r;
        };

        const curWp = WA_WALLPAPER_PRESETS.find((p) => p.id === (convPrefs.waWallpaperId || 'doodle'))?.label || '经典涂鸦';
        const infoStarCount = listBookmarks(activeScopeId, WHATSAPP_PLATFORM_ID).length;
        g1.append(
            makeRow('壁纸与背景', asText(conv.backgroundAssetId) ? '自定义照片' : curWp, () => openActionSheet({
                title: '选择对话壁纸',
                items: [
                    ...WA_WALLPAPER_PRESETS.map((wp) => ({
                        label: wp.label,
                        onSelect: async () => {
                            patchConvPrefs(activeScopeId, conv.conversationId, { waWallpaperId: wp.id });
                            if (asText(conv.backgroundAssetId)) {
                                const method = isGroup ? 'updateGroupProfile' : 'updatePrivateProfile';
                                await facade.intent[method]?.({ conversationId: conv.conversationId, profile: { backgroundAssetId: '' } });
                            }
                            showToast(`已切换为「${wp.label}」`);
                            await render();
                        },
                    })),
                    {
                        label: '从相册 / 图库上传自定义壁纸',
                        onSelect: () => openMediaPicker({
                            title: '上传对话壁纸',
                            owner: isGroup ? 'group' : 'private',
                            conversationId: conv.conversationId,
                            fieldName: 'backgroundAssetId',
                            mediaKind: 'background',
                            library: 'chat-background',
                            currentAssetId: conv.backgroundAssetId,
                        }),
                    },
                ],
            })),
            makeRow('星标消息', infoStarCount ? `${infoStarCount} 条` : '无', () => pushPage({ type: 'starred' })),
            makeRow('所属通讯软件', 'WhatsApp（可迁移）', () => openActionSheet({
                title: `将“${conv.title}”迁移到其他通讯软件`,
                items: [
                    {
                        label: '迁移到 微信',
                        onSelect: async () => {
                            await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WECHAT_PLATFORM_ID });
                            pageStack.length = 0;
                            showToast('已迁移到微信');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 LINE',
                        onSelect: async () => {
                            await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: LINE_PLATFORM_ID });
                            pageStack.length = 0;
                            showToast('已迁移到 LINE');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 KakaoTalk',
                        onSelect: async () => {
                            await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: KAKAOTALK_PLATFORM_ID });
                            pageStack.length = 0;
                            showToast('已迁移到 KakaoTalk');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 QQ',
                        onSelect: async () => {
                            await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: QQ_PLATFORM_ID });
                            pageStack.length = 0;
                            showToast('已迁移到 QQ');
                            await render();
                        },
                    },
                ],
            })),
        );

        const wbRow = el('label', 'yuzi-wa-cell');
        const wbLb = el('span', 'yuzi-wa-cell-label');
        wbLb.textContent = '同步到世界书';
        const sw = el('span', 'yuzi-wa-switch');
        const inp = el('input', '', { type: 'checkbox' });
        inp.checked = conv.injection?.enabled === true;
        inp.addEventListener('change', async () => {
            await facade.intent.updateConversationWorldbookSettings?.({ conversationId: conv.conversationId, settings: { enabled: inp.checked } });
            showToast(inp.checked ? '已开启世界书同步（WhatsApp）' : '已关闭世界书同步');
        });
        sw.append(inp, el('span', 'yuzi-wa-switch-track'));
        wbRow.append(wbLb, sw);
        g1.append(wbRow);
        body.append(g1);

        const g2 = el('section', 'yuzi-wa-card-group');
        g2.append(makeRow(isGroup ? '退出并删除群组' : '删除对话', '', () => openPromptDialog({
            title: `确定删除“${conv.title}”的对话？`,
            placeholder: null,
            confirmText: '删除',
            danger: true,
            onConfirm: async () => {
                await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                pageStack.length = 0;
                showToast('已删除对话');
                await render();
            },
        }), true));
        body.append(g2);

        frag.append(header, body);
        return frag;
    }

    function renderSelfProfilePage(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-wa-sub-header');
        const backBtn = btn('', 'yuzi-wa-back-btn', { 'aria-label': '返回', 'data-wa-back': '1' });
        backBtn.append(WA_ICONS.back());
        backBtn.addEventListener('click', popPage);
        const hTitle = el('h1', 'yuzi-wa-sub-title');
        hTitle.textContent = '个人资料';
        header.append(backBtn, hTitle, el('div'));

        const body = el('main', 'yuzi-wa-body is-grouped');
        const selfName = asText(stateData.context.user?.name) || '我';
        const hero = el('div', 'yuzi-wa-info-hero');
        const avBtn = btn('', 'yuzi-wa-avatar-edit-wrap', { 'data-wa-edit-self-avatar': '1' });
        avBtn.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-profile'));
        const cam = el('span', 'yuzi-wa-avatar-cam-badge');
        cam.append(WA_ICONS.camera());
        avBtn.append(cam);
        avBtn.addEventListener('click', () => openMediaPicker({
            title: '更换我的 WhatsApp 头像',
            owner: 'current',
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: resolvePlatformAvatarAssetId(stateData.selfProfile, WHATSAPP_PLATFORM_ID),
            hasOverride: hasPlatformAvatarOverride(stateData.selfProfile, WHATSAPP_PLATFORM_ID),
        }));
        hero.append(avBtn);
        body.append(hero);

        const g = el('section', 'yuzi-wa-card-group');
        const row1 = el('div', 'yuzi-wa-cell');
        row1.innerHTML = `<span class="yuzi-wa-cell-label">姓名</span><span class="yuzi-wa-cell-value">${selfName.replace(/</g, '&lt;')}</span>`;
        const row2 = btn('', 'yuzi-wa-cell');
        const l2 = el('span', 'yuzi-wa-cell-label');
        l2.textContent = '关于';
        const v2 = el('span', 'yuzi-wa-cell-value');
        v2.textContent = selfAbout;
        const a2 = el('span', 'yuzi-wa-cell-arrow');
        a2.append(WA_ICONS.chevronRight());
        row2.append(l2, v2, a2);
        row2.addEventListener('click', () => openPromptDialog({
            title: '编辑“关于”',
            placeholder: '输入关于状态',
            initialValue: selfAbout,
            confirmText: '保存',
            onConfirm: (val) => {
                if (val) selfAbout = val;
                void render();
            },
        }));
        g.append(row1, row2);
        body.append(g);

        frag.append(header, body);
        return frag;
    }

    async function renderStarredPage() {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-wa-sub-header');
        const backBtn = btn('', 'yuzi-wa-back-btn', { 'aria-label': '返回', 'data-wa-back': '1' });
        backBtn.append(WA_ICONS.back());
        backBtn.addEventListener('click', popPage);
        const hTitle = el('h1', 'yuzi-wa-sub-title');
        hTitle.textContent = '星标消息';
        header.append(backBtn, hTitle, el('div'));

        const body = el('main', 'yuzi-wa-body is-grouped');
        const savedStars = listBookmarks(activeScopeId, WHATSAPP_PLATFORM_ID);
        if (!savedStars.length) {
            const empty = el('div', 'yuzi-wa-empty');
            empty.textContent = '暂无星标消息\n长按或右键任意消息选择「标星消息」即可收藏';
            body.append(empty);
        } else {
            const g = el('section', 'yuzi-wa-card-group');
            savedStars.forEach((item) => {
                const row = btn('', 'yuzi-wa-cell');
                const copy = el('div', 'yuzi-wa-chat-row-body');
                const top = el('div', 'yuzi-wa-chat-row-name');
                top.textContent = `★ ${item.senderName} · ${item.conversationTitle}`;
                const sub = el('div', 'yuzi-wa-chat-row-preview');
                sub.textContent = item.content;
                copy.append(top, sub);
                row.append(copy);
                if (item.conversationId) row.addEventListener('click', () => pushPage({ type: 'chat', conversationId: item.conversationId }));
                g.append(row);
            });
            body.append(g);
        }
        frag.append(header, body);
        return frag;
    }

    // ---------- Render & True iOS Parallax Scene Mounting ----------
    async function render() {
        if (disposed || !viewport || !isCurrent()) {
            settleReady(false);
            return;
        }
        if (!isVisible()) {
            onDeferredRender();
            return;
        }
        syncRuntimeOpenedConversation(true);
        const token = ++renderEpoch;
        try {
            const stateData = await fetchWhatsAppState();
            if (!isActive(token)) return;
            const themeMode = getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light';
            root.setAttribute('data-yuzi-phone-theme', themeMode);

            const current = topPage();
            let content;
            if (current?.type === 'chat') content = await renderChatPage(token, current, stateData);
            else if (current?.type === 'info') content = renderInfoPage(current, stateData);
            else if (current?.type === 'profile') content = renderSelfProfilePage(stateData);
            else if (current?.type === 'starred') content = await renderStarredPage(stateData);
            else if (activeTab === 'updates') content = renderUpdatesTab(stateData);
            else if (activeTab === 'calls') content = renderCallsTab(stateData);
            else if (activeTab === 'communities') content = renderCommunitiesTab(stateData);
            else if (activeTab === 'settings') content = renderSettingsTab(stateData);
            else content = renderChatsTab(stateData);

            if (!isActive(token)) return;

            const nextDepth = pageStack.length;
            const mode = skipNextTransition
                ? 'none'
                : nextDepth > lastDepth
                    ? 'push'
                    : nextDepth < lastDepth
                        ? 'pop'
                        : 'none';
            skipNextTransition = false;

            const prevScene = viewport.querySelector('.yuzi-wa-scene:last-of-type');
            const nextScene = el('div', 'yuzi-wa-scene');
            nextScene.append(content);

            if (nextDepth === 0) underlayCache.length = 0;
            else if (mode === 'push' && prevScene) underlayCache.push(prevScene.cloneNode(true));
            else if (mode === 'pop') {
                while (underlayCache.length > nextDepth) underlayCache.pop();
            }

            clearTimeout(transitionTimer);
            if ((mode === 'push' || mode === 'pop') && prevScene) {
                const ghost = prevScene.cloneNode(true);
                ghost.className = `yuzi-wa-scene ${mode === 'push' ? 'is-push-out' : 'is-pop-out'}`;
                nextScene.classList.add(mode === 'push' ? 'is-push-in' : 'is-pop-in');
                viewport.replaceChildren(ghost, nextScene);
                transitionTimer = setTimeout(() => {
                    ghost.remove();
                    nextScene.classList.remove('is-push-in', 'is-pop-in');
                }, mode === 'push' ? 365 : 345);
            } else {
                viewport.replaceChildren(nextScene);
            }

            lastDepth = nextDepth;
            settleReady(true);
        } catch (error) {
            settleReady(false);
            report(error);
        }
    }

    // ---------- 1:1 Finger-Tracking Interactive Left-Edge Swipe-Back ----------
    function bindInteractiveEdgeSwipeBack(vp) {
        let drag = null;
        const cleanup = () => {
            if (!drag) return;
            drag.under?.remove();
            if (drag.top) {
                drag.top.classList.remove('is-drag-top', 'is-drag-settling');
                drag.top.style.transform = '';
            }
            drag = null;
        };
        vp.addEventListener('pointerdown', (e) => {
            if (!pageStack.length || e.button !== 0 || activeOverlay) return;
            const rect = vp.getBoundingClientRect();
            if (e.clientX - rect.left <= 28 && rect.width > 0) {
                const top = vp.querySelector('.yuzi-wa-scene:last-of-type');
                if (!top) return;
                drag = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    startTime: Date.now(),
                    width: rect.width,
                    active: false,
                    dx: 0,
                    top,
                    under: null,
                };
            }
        });
        vp.addEventListener('pointermove', (e) => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const dx = Math.max(0, e.clientX - drag.startX);
            const dy = Math.abs(e.clientY - drag.startY);
            if (!drag.active) {
                if (dy > 24 && dy > dx) { cleanup(); return; }
                if (dx < 8) return;
                drag.active = true;
                clearTimeout(transitionTimer);
                const cached = underlayCache[underlayCache.length - 1];
                if (cached) {
                    drag.under = cached.cloneNode(true);
                    drag.under.className = 'yuzi-wa-scene is-drag-under';
                    vp.insertBefore(drag.under, drag.top);
                }
                drag.top.classList.add('is-drag-top');
            }
            drag.dx = dx;
            const progress = Math.min(1, dx / drag.width);
            drag.top.style.transform = `translate3d(${dx}px, 0, 0)`;
            if (drag.under) {
                drag.under.style.transform = `translate3d(${(-28 * (1 - progress)).toFixed(2)}%, 0, 0)`;
                drag.under.style.setProperty('--yuzi-wa-drag-scrim', (0.14 * (1 - progress)).toFixed(3));
            }
        });
        const finish = (e) => {
            if (!drag || (e && e.pointerId !== drag.pointerId)) return;
            const st = drag;
            drag = null;
            if (!st.active) return;
            const velocity = st.dx / Math.max(1, Date.now() - st.startTime);
            const shouldPop = st.dx >= st.width * 0.34 || (velocity > 0.45 && st.dx > 32);
            st.top.classList.add('is-drag-settling');
            st.under?.classList.add('is-drag-settling');
            if (shouldPop) {
                st.top.style.transform = 'translate3d(100%, 0, 0)';
                if (st.under) {
                    st.under.style.transform = 'translate3d(0, 0, 0)';
                    st.under.style.setProperty('--yuzi-wa-drag-scrim', '0');
                }
                transitionTimer = setTimeout(() => {
                    st.under?.remove();
                    skipNextTransition = true;
                    popPage();
                }, 225);
            } else {
                st.top.style.transform = 'translate3d(0, 0, 0)';
                if (st.under) {
                    st.under.style.transform = 'translate3d(-28%, 0, 0)';
                    st.under.style.setProperty('--yuzi-wa-drag-scrim', '0.14');
                }
                setTimeout(() => {
                    st.under?.remove();
                    st.top.classList.remove('is-drag-top', 'is-drag-settling');
                    st.top.style.transform = '';
                }, 225);
            }
        };
        vp.addEventListener('pointerup', finish);
        vp.addEventListener('pointercancel', finish);
    }

    return Object.freeze({
        whenReady: () => ready,
        mount(container) {
            if (!(container instanceof HTMLElement)) throw new TypeError('WhatsApp App mount needs an element');
            disposed = false;
            root = container;
            root.classList.add('yuzi-wa-app');
            viewport = el('div', 'yuzi-wa-viewport');
            bindInteractiveEdgeSwipeBack(viewport);
            root.replaceChildren(viewport);
            unsubscribePacing?.();
            unsubscribePacing = subscribePacingUpdates(() => {
                if (!disposed && isCurrent() && isVisible()) void render();
            });
            const openDirectChat = (cid) => {
                if (!cid || disposed) return;
                activeTab = 'chats';
                void facade.intent.openConversation?.({ conversationId: cid });
                pageStack.length = 0;
                pushPage({ type: 'chat', conversationId: cid });
            };
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = subscribePendingChatOpenTarget((target) => {
                if (disposed || target?.platform !== WHATSAPP_PLATFORM_ID || !target?.conversationId) return false;
                openDirectChat(target.conversationId);
                return true;
            });
            const pendingCid = consumePendingChatOpenTarget(WHATSAPP_PLATFORM_ID);
            if (pendingCid) {
                openDirectChat(pendingCid);
            } else {
                void render().catch((err) => { settleReady(false); report(err); });
            }
            return this;
        },
        handleChange: () => false,
        refresh: () => render(),
        resume() {
            syncRuntimeOpenedConversation(true);
        },
        suspend() {
            syncRuntimeOpenedConversation(false);
            voiceController.stop();
            renderEpoch += 1;
            pages.invalidate();
            composerAutoHeight.cancel();
            closeOverlays();
        },
        reset() {
            syncRuntimeOpenedConversation(false);
            activeTab = 'chats';
            activeFilter = 'all';
            searchQuery = '';
            pageStack.length = 0;
            underlayCache.length = 0;
            lastDepth = 0;
            openDrawer = '';
            closeOverlays();
            return render();
        },
        destroy() {
            syncRuntimeOpenedConversation(false);
            disposed = true;
            unsubscribePacing?.();
            unsubscribePacing = null;
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = null;
            settleReady(false);
            clearTimeout(transitionTimer);
            clearTimeout(toastTimer);
            voiceController.destroy();
            imageGenController.destroy();
            closeOverlays();
            composerAutoHeight.dispose();
            pages.clear();
            for (const entry of mediaUrls.values()) {
                if (entry?.leaseId) void facade.intent.releaseMediaRender?.({ leaseId: entry.leaseId });
            }
            mediaUrls.clear();
            root?.classList.remove('yuzi-wa-app');
            root?.replaceChildren();
            root = null;
            viewport = null;
            if (shell) void 0;
        },
    });
}
