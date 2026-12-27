import {
    KAKAOTALK_PLATFORM_ID,
    LINE_PLATFORM_ID,
    QQ_PLATFORM_ID,
    WECHAT_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
    normalizeMessagingPlatform,
} from '../platforms.js';
import { createComposerAutoHeightController, shouldSubmitComposerKey } from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings, subscribePhoneSettingsUpdates } from '../../settings.js';
import { bindPhoneScrollGuards } from '../../phone-core/scroll-guards.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { showSettingsSheet } from '../../settings-app/ui/settings-layer.js';
import { escapeHtml } from '../../utils/dom-escape.js';
import {
    getConvPrefs,
    getConversationPresence,
    listCallRecords,
    patchConvPrefs,
} from '../storage/ux-state-store.js';
import {
    deleteSocialPost,
    getGlobalUxSettings,
    getMessageReactions,
    isMessageBookmarked,
    listBookmarks,
    listSocialPosts,
    toggleMessageBookmark,
    toggleMessageReaction,
    toggleSocialPostLike,
    updateGlobalUxSettings,
    updateSocialPostImage,
} from './client-store.js';
import {
    getPresenceUiForPlatform,
    getSelfMessageReceiptState,
    isPacingTyping,
} from './pacing-engine.js';
import {
    consumePendingChatOpenTarget,
    subscribePendingChatOpenTarget,
} from './notification-navigation.js';
import {
    createCurrencyPicker,
    formatPlatformMoney,
} from './currency-utils.js';
import {
    formatCallDuration,
    openCallTranscriptModal,
    parseCallBubbleMessage,
} from './call-overlay.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import {
    buildImageGenButton,
    buildScopedProfileAssetPatch,
    createPlatformImageGenController,
    createPlatformVoiceController,
    hasPlatformAvatarOverride,
    resolvePlatformAvatarAssetId,
} from './media-kit.js';
import {
    addOrMigratePrivateContact,
    bindBubbleLongPress,
    captureScrollAnchor,
    copyTextToClipboard,
    createPlatformMediaCache,
    createPlatformSessionController,
    mountPlatformTemporaryOverlay,
    openPlatformCall,
    openPlatformContactVoicePicker,
    openPlatformEditMessageSheet,
    openPlatformGroupManageSheet,
    openPlatformMediaLibraryPicker,
    openPlatformMediaViewer,
    openPlatformStickerSheet,
    openPlatformWorldbookSheet,
    restoreScrollAnchor,
} from './platform-chat-core.js';
import {
    openShowToStoryMultiPicker,
    showChatMessagesToStory,
    showSocialPostToStory,
} from './show-to-story.js';
import {
    filterActiveSocialFriends,
    openComposeSocialPostModal,
    refreshPlatformSocialFeed,
    syncSocialFeedWorldbookNow,
} from './social-feed.js';

const generatingStatusPostIds = new Set();

const SVG_NS = 'http://www.w3.org/2000/svg';
const SELF_ID = '__self__';
const EDITABLE_MESSAGE_TYPES = new Set(['text', 'voice', 'image', 'video', 'sticker', 'transfer']);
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
    bell: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 0 1 11 0c0 3.2.9 4.8 1.5 5.6H5c.6-.8 1.5-2.4 1.5-5.6Z' }, { d: 'M10 19a2 2 0 0 0 4 0' }]),
    bellOff: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 0 1 9.4-3.9M17.5 10c0 3 .8 4.6 1.4 5.4M4.8 15.8h10.8M10 19a2 2 0 0 0 4 0M4 4l16 16' }]),
    spark: () => svgIcon([{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3Z' }]),
    star: (filled) => svgIcon([{ d: 'm12 3.8 2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8L12 3.8Z', fill: filled ? '#FBBF24' : 'none', stroke: filled ? '#FBBF24' : 'currentColor' }]),
    reply: () => svgIcon([{ d: 'M9 7 4 12l5 5M4 12h10.5a5 5 0 0 1 5 5v1' }]),
    undo: () => svgIcon([{ d: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11' }]),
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

function extractDateLabel(storyTime, currentStoryTime) {
    const date = asText(storyTime).match(/(\d{4}-\d{2}-\d{2})/)?.[1] || '';
    const curDate = asText(currentStoryTime).match(/(\d{4}-\d{2}-\d{2})/)?.[1] || '';
    if (!date || (curDate && date === curDate)) return '今天';
    return date;
}

function parseMinutes(storyTime) {
    const m = asText(storyTime).match(/(\d{4}-\d{2}-\d{2})?\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const base = m[1] ? Math.floor(Date.parse(`${m[1]}T00:00:00Z`) / 60000) : 0;
    return base + Number(m[2]) * 60 + Number(m[3]);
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
    let refreshScheduled = false;
    let resolveReady;
    const ready = new Promise((res) => { resolveReady = res; });
    const settleReady = (v) => { resolveReady?.(v); resolveReady = null; };

    // Navigation & View State ('updates' | 'calls' | 'chats' | 'settings'; 'communities' is pure inert decor)
    let activeTab = 'chats';
    let activeFilter = 'all'; // 'all' | 'unread' | 'favs' | 'groups'
    let searchQuery = '';
    const pageStack = []; // { type: 'chat' | 'info' | 'starred' | 'profile', conversationId? }
    let lastDepth = 0;
    let lastSceneKey = '';
    const sceneScrollTops = new Map();
    let skipNextTransition = false;
    let transitionTimer = null;
    const underlayCache = [];

    // Local Transient UI State
    let activeScopeId = '';
    let unsubscribeNotifOpen = null;
    let unsubscribeSettings = null;
    let activeCallHandle = null;
    let forceScrollBottomConvId = '';
    const streamCleanups = [];
    const viewedStatusIds = new Set();
    const voiceStateByMsg = new Map(); // msgId -> { showTranscript: bool }
    const drafts = new Map();
    const replyTargetByConv = new Map();
    let selfAbout = 'Hey there! I am using WhatsApp.';
    let openDrawer = ''; // '' | 'attach' | 'sticker'
    let toastTimer = null;
    let toastNode = null;
    const activeLayerEntries = new Set();
    let openSwipeRow = null;

    // Shared Platform Render Lease Cache (media + custom stickers)
    const mediaCache = createPlatformMediaCache(facade);
    const composerAutoHeight = createComposerAutoHeightController();

    const topPage = () => pageStack[pageStack.length - 1] || null;
    const currentSceneKey = () => {
        const top = topPage();
        return top ? `${pageStack.length}:${top.type}:${top.conversationId || ''}` : `tab:${activeTab}`;
    };
    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;
    const report = (err) => { try { onError(err); } catch { /* ignore */ } };

    function cleanupStreamListeners() {
        while (streamCleanups.length) {
            const fn = streamCleanups.pop();
            try { fn?.(); } catch { /* ignore */ }
        }
    }

    function scheduleRender() {
        if (disposed || !viewport || !isCurrent()) return;
        if (!isVisible()) {
            onDeferredRender();
            return;
        }
        if (refreshScheduled) return;
        refreshScheduled = true;
        Promise.resolve().then(() => {
            refreshScheduled = false;
            if (!disposed && viewport && isCurrent() && isVisible()) {
                void render();
            }
        });
    }

    // Unified Shared Platform Session Controller
    const session = createPlatformSessionController({
        facade,
        platform: WHATSAPP_PLATFORM_ID,
        onRefresh: (event) => {
            if (disposed) return;
            if (event?.source === 'facade' && asText(event?.reason) === 'conversation-opened') return;
            scheduleRender();
        },
    });

    function messagePreviewText(msg) {
        if (!msg) return '';
        if (msg.type === 'recalled') return '撤回了一条消息';
        if (msg.type === 'voice') return '[语音]';
        if (msg.type === 'image') return '[图片]';
        if (msg.type === 'video') return '[视频]';
        if (msg.type === 'sticker') return '[表情]';
        if (msg.type === 'transfer') {
            const note = asText(msg.transfer?.note);
            const amt = asText(msg.transfer?.amount);
            return `[转账] ${note || amt || ''}`.trim();
        }
        const callInfo = parseCallBubbleMessage(msg.content);
        if (callInfo) return `[${callInfo.label} · ${callInfo.detail}]`;
        return parseQQVoiceText(session.stripCallIdSuffix(msg.content)).displayText;
    }

    function messageCopyText(msg) {
        if (!msg) return '';
        if (msg.type === 'voice') {
            return parseQQVoiceText(msg.content).displayText || asText(msg.content);
        }
        if (msg.type === 'transfer') {
            const tf = asObject(msg.transfer);
            const amount = [asText(tf.amount), asText(tf.currency)].filter(Boolean).join(' ');
            const note = asText(tf.note);
            return [amount ? `转账 ${amount}` : '转账', note].filter(Boolean).join(' · ');
        }
        return parseQQVoiceText(session.stripCallIdSuffix(msg.content)).displayText;
    }

    function formatConvListPreview(conv) {
        return session.formatCleanPreview(conv, activeScopeId);
    }

    function resolveThemeMode() {
        return getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light';
    }

    function syncThemeAttribute() {
        if (disposed || !root) return;
        const themeMode = resolveThemeMode();
        root.setAttribute('data-yuzi-phone-theme', themeMode);
        for (const entry of [...activeLayerEntries]) {
            if (!entry.syncTheme) continue;
            if (entry.element && !entry.element.isConnected) {
                activeLayerEntries.delete(entry);
                continue;
            }
            entry.element?.setAttribute('data-yuzi-phone-theme', themeMode);
        }
    }

    function createScrollBody(grouped = false) {
        const body = el('main', grouped ? 'yuzi-wa-body is-grouped phone-app-body' : 'yuzi-wa-body phone-app-body');
        body.style.padding = grouped ? '8px 16px 28px' : '0';
        body.style.color = 'var(--yuzi-wa-text)';
        return body;
    }

    function hasActiveOverlay() {
        for (const entry of [...activeLayerEntries]) {
            if (entry.element && !entry.element.isConnected) {
                activeLayerEntries.delete(entry);
                continue;
            }
            if (entry.blocksGestures) return true;
        }
        return false;
    }

    function trackOverlay(dispose, element = null, { syncTheme = true, blocksGestures = true } = {}) {
        if (typeof dispose !== 'function') {
            return { release: () => {}, untrack: () => {} };
        }
        let released = false;
        const entry = {
            element,
            syncTheme: Boolean(syncTheme && element),
            blocksGestures: Boolean(blocksGestures),
            release() {
                if (released) return;
                released = true;
                activeLayerEntries.delete(entry);
                dispose();
            },
        };
        activeLayerEntries.add(entry);
        return {
            release: () => entry.release(),
            untrack: () => {
                released = true;
                activeLayerEntries.delete(entry);
            },
        };
    }

    function mountWaOverlay(element, { statusBarTone = '', closeOnEscape = true, onClose = null } = {}) {
        if (!element) return () => {};
        element.setAttribute('data-yuzi-phone-theme', resolveThemeMode());
        let handle = { release: () => {}, untrack: () => {} };
        const dispose = mountPlatformTemporaryOverlay(element, {
            layerClass: 'yuzi-wa-layer',
            fallbackHost: root,
            statusBarTone,
            closeOnEscape,
            onClose: () => {
                handle.untrack();
                onClose?.();
            },
        });
        handle = trackOverlay(dispose, element, { syncTheme: true, blocksGestures: true });
        return handle.release;
    }

    function showToast(text, isError = false) {
        if (disposed || !text) return;
        if (typeof shell?.showToast === 'function') {
            shell.showToast(String(text), Boolean(isError));
            return;
        }
        if (!root) return;
        toastNode?.remove();
        clearTimeout(toastTimer);
        toastNode = el('div', 'yuzi-wa-toast');
        toastNode.textContent = String(text);
        root.append(toastNode);
        toastTimer = setTimeout(() => {
            toastNode?.remove();
            toastNode = null;
        }, 2000);
    }

    function closeOverlays() {
        for (const entry of [...activeLayerEntries]) {
            try { entry.release(); } catch { /* ignore */ }
        }
        activeLayerEntries.clear();
        root?.querySelectorAll('.yuzi-ux-modal-backdrop').forEach((n) => n.remove());
    }

    function disposeActiveCall() {
        if (activeCallHandle) {
            try { activeCallHandle.dispose?.(); } catch { /* ignore */ }
            activeCallHandle = null;
        }
        root?.querySelectorAll('.yuzi-ux-call-overlay').forEach((n) => n.remove());
    }

    function renderAvatar(entity, sizeClass = '') {
        const isGroup = entity?.kind === 'group';
        const ownAvatarAssetId = resolvePlatformAvatarAssetId(entity, WHATSAPP_PLATFORM_ID);
        const members = isGroup ? asArray(entity?.group?.members).filter(Boolean).slice(0, 4) : [];
        if (isGroup && !ownAvatarAssetId && members.length >= 2) {
            const countCls = members.length === 2 ? ' is-two' : members.length === 3 ? ' is-three' : '';
            const box = el('span', `yuzi-wa-avatar is-mosaic${countCls}${sizeClass ? ` ${sizeClass}` : ''}`);
            members.forEach((m) => {
                const cell = el('span', 'yuzi-wa-mosaic-cell');
                const mName = asText(m.formalName) || '?';
                cell.style.background = avatarColorFor(mName);
                cell.textContent = initialChar(mName);
                mediaCache.bindMediaImage(cell, {
                    assetId: resolvePlatformAvatarAssetId(m, WHATSAPP_PLATFORM_ID),
                    directUrl: asText(m?.avatarUrl),
                    alt: '',
                });
                box.append(cell);
            });
            return box;
        }
        const label = asText(entity?.title || entity?.formalName) || '?';
        const node = el('span', `yuzi-wa-avatar${sizeClass ? ` ${sizeClass}` : ''}`);
        node.style.background = avatarColorFor(label);
        node.textContent = initialChar(label);
        mediaCache.bindMediaImage(node, {
            assetId: ownAvatarAssetId,
            directUrl: asText(entity?.avatarUrl),
            alt: '',
        });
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
        if (next?.type === 'chat' && next.conversationId) {
            forceScrollBottomConvId = next.conversationId;
        }
        pageStack.push(next);
        void render();
    }

    function popPage() {
        if (!pageStack.length) return;
        closeOverlays();
        openDrawer = '';
        const popped = pageStack.pop();
        if (popped?.type === 'chat' && popped.conversationId && pageStack.length === 0) {
            session.resetMessages(popped.conversationId);
        }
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
        mountWaOverlay(backdrop, { closeOnEscape: true });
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
        mountWaOverlay(backdrop, { closeOnEscape: true });
        input?.focus();
    }

    function openTransferDialog(conv, { title = 'WhatsApp Pay 转账', onSent } = {}) {
        closeOverlays();
        const isGroup = conv?.kind === 'group';
        const groupMembers = isGroup
            ? asArray(conv?.group?.members).filter((m) => asText(m?.personId) && m.personId !== SELF_ID)
            : [];
        if (isGroup && !groupMembers.length) {
            showToast('当前群组暂无可选收款成员');
            return;
        }

        const backdrop = el('div', 'yuzi-wa-dialog-backdrop');
        const dlg = el('div', 'yuzi-wa-dialog');
        const body = el('div', 'yuzi-wa-dialog-body');
        const heading = el('h3', 'yuzi-wa-dialog-title');
        heading.textContent = title;
        body.append(heading);

        let recipientSelect = null;
        if (isGroup) {
            recipientSelect = el('select', 'yuzi-wa-dialog-input', {
                'aria-label': '选择群内收款人',
                'data-wa-transfer-recipient': '1',
            });
            groupMembers.forEach((member) => {
                const opt = el('option', '', { value: member.personId });
                opt.textContent = `收款人：${asText(member.formalName) || member.personId}`;
                recipientSelect.append(opt);
            });
            body.append(recipientSelect);
        }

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
        body.append(amountInput, currencyPicker.element, noteInput);

        const actions = el('div', 'yuzi-wa-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-wa-dialog-btn');
        cancelBtn.addEventListener('click', closeOverlays);
        const okBtn = btn('确认转账', 'yuzi-wa-dialog-btn is-primary');
        const submit = async () => {
            const val = asText(amountInput.value);
            if (!val || Number(val) <= 0) {
                showToast('请输入有效金额');
                return;
            }
            const recipientId = isGroup ? asText(recipientSelect?.value) : '';
            if (isGroup && !recipientId) {
                showToast('请选择群内收款人');
                return;
            }
            const currency = currencyPicker.getCurrency();
            const note = asText(noteInput.value) || 'WhatsApp Pay';
            okBtn.disabled = true;
            try {
                const res = await session.sendTransfer(conv.conversationId, {
                    amount: val,
                    currency,
                    note,
                    recipientId,
                    isGroup,
                });
                if (!res?.ok) {
                    showToast(res?.error?.message || '转账发送失败', true);
                    okBtn.disabled = false;
                    return;
                }
                closeOverlays();
                forceScrollBottomConvId = conv.conversationId;
                await onSent?.();
            } catch (err) {
                okBtn.disabled = false;
                report(err);
            }
        };
        okBtn.addEventListener('click', () => { void submit(); });
        amountInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void submit(); });
        actions.append(cancelBtn, okBtn);
        dlg.append(body, actions);
        backdrop.append(dlg);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
        mountWaOverlay(backdrop, { closeOnEscape: true });
        amountInput.focus();
    }

    const voiceController = createPlatformVoiceController({
        facade,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) scheduleRender(); },
        onToast: showToast,
        reportError: report,
    });

    const imageGenController = createPlatformImageGenController({
        facade,
        getSettings,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) scheduleRender(); },
        onSuccess: async () => { await render(); },
        onToast: showToast,
        reportError: report,
    });

    function openMessageContextOverlay(conv, msg, visibleMessages = [], stateData = {}) {
        if (!msg?.messageId) return;
        closeOverlays();
        const selfName = asText(stateData?.context?.user?.name) || '我';
        const memberMap = new Map(asArray(conv?.group?.members).map((m) => [m.personId, m]));
        const resolvePersonName = (pid) => {
            if (!pid) return '';
            if (pid === SELF_ID) return selfName;
            return asText(memberMap.get(pid)?.formalName) || (conv.personId === pid ? asText(conv.title) : '');
        };
        const msgType = asText(msg?.type) || 'text';
        const isSystem = msg.senderType === 'system' || msg.senderId === '__system__' || msgType === 'system';
        const isRecalled = msgType === 'recalled';
        const isSelf = msg.senderType === 'self' || msg.senderId === SELF_ID;
        const isEditable = !isSystem && !isRecalled && EDITABLE_MESSAGE_TYPES.has(msgType);
        const isStarred = isMessageBookmarked(activeScopeId, msg.messageId, WHATSAPP_PLATFORM_ID);

        const overlay = el('div', 'yuzi-wa-overlay', { 'data-wa-msg-overlay': '1' });

        // 6-emoji WhatsApp Floating Reaction Bar
        if (!isSystem && !isRecalled) {
            const reactBar = el('div', 'yuzi-wa-react-bar');
            const existingReacts = new Set(getMessageReactions(activeScopeId, msg.messageId));
            WA_REACTIONS.forEach((emoji) => {
                const rBtn = btn(emoji, 'yuzi-wa-react-emoji', { 'data-wa-react': emoji, 'aria-label': `回应 ${emoji}` });
                if (existingReacts.has(emoji)) {
                    rBtn.style.background = 'var(--yuzi-wa-pill-active-bg)';
                }
                rBtn.addEventListener('click', () => {
                    toggleMessageReaction(activeScopeId, msg.messageId, emoji);
                    closeOverlays();
                    void render();
                });
                reactBar.append(rBtn);
            });
            overlay.append(reactBar);
        }

        const menu = el('div', 'yuzi-wa-context-menu');
        const actions = [];

        if (!isSystem && !isRecalled) {
            actions.push({
                label: '回复',
                icon: WA_ICONS.reply(),
                onSelect: () => {
                    replyTargetByConv.set(conv.conversationId, msg);
                    void render();
                },
            });
        }

        if (!isRecalled) {
            actions.push({
                label: '复制',
                icon: WA_ICONS.copy(),
                onSelect: async () => {
                    const text = messageCopyText(msg);
                    if (!text) {
                        showToast('该消息无可复制文字');
                        return;
                    }
                    const ok = await copyTextToClipboard(text);
                    showToast(ok ? '已复制到剪贴板' : '复制失败', !ok);
                },
            });
        }

        if (isEditable) {
            actions.push({
                label: msgType === 'transfer' ? '编辑转账备注' : '编辑',
                icon: WA_ICONS.edit ? WA_ICONS.edit() : WA_ICONS.copy(),
                onSelect: () => {
                    openPlatformEditMessageSheet({
                        facade,
                        conversation: conv,
                        message: msg,
                        container: root,
                        onUpdated: () => { void render(); },
                        onToast: showToast,
                    });
                },
            });
        }

        if (isSelf && !isSystem && !isRecalled) {
            actions.push({
                label: '撤回',
                icon: WA_ICONS.undo ? WA_ICONS.undo() : WA_ICONS.reply(),
                onSelect: async () => {
                    const res = await session.recallMessage(conv.conversationId, msg.messageId);
                    if (!res?.ok) {
                        showToast(res?.error?.message || '撤回失败', true);
                        return;
                    }
                    showToast('已撤回消息');
                    await render();
                },
            });
        }

        if (!isSystem && !isRecalled) {
            actions.push(
                {
                    label: isStarred ? '取消星标' : '标星消息',
                    icon: WA_ICONS.star(isStarred),
                    onSelect: () => {
                        const res = toggleMessageBookmark(activeScopeId, {
                            platform: WHATSAPP_PLATFORM_ID,
                            conversationId: conv.conversationId,
                            conversationTitle: conv.title,
                            messageId: msg.messageId,
                            senderName: isSelf ? selfName : (msg.senderName || conv.title),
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
                        selfName,
                        scopeId: activeScopeId,
                        resolvePersonName,
                        onToast: showToast,
                    }),
                },
            );
            if (asArray(visibleMessages).length > 0) {
                actions.push({
                    label: '多选给正文看',
                    icon: WA_ICONS.copy(),
                    onSelect: () => openShowToStoryMultiPicker({
                        platform: WHATSAPP_PLATFORM_ID,
                        conversation: conv,
                        allMessages: asArray(visibleMessages),
                        initialMessageId: msg.messageId,
                        selfName,
                        scopeId: activeScopeId,
                        resolvePersonName,
                        container: root,
                        onToast: showToast,
                    }),
                });
            }
        }

        actions.push({
            label: '删除',
            icon: WA_ICONS.trash(),
            danger: true,
            onSelect: () => openPromptDialog({
                title: '确定删除这条消息吗？',
                placeholder: null,
                confirmText: '删除',
                danger: true,
                onConfirm: async () => {
                    const res = await session.deleteMessages(conv.conversationId, [msg.messageId]);
                    if (!res?.ok) {
                        showToast(res?.error?.message || '删除消息失败', true);
                        return;
                    }
                    showToast('已删除消息');
                    await render();
                },
            }),
        });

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

        overlay.append(menu);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlays(); });
        mountWaOverlay(overlay, { closeOnEscape: true });
    }

    async function openMediaPicker({ title, owner, conversationId = '', fieldName, mediaKind, library, currentAssetId = '', hasOverride = false }) {
        const applyAsset = async (assetId, scope = 'shared') => {
            const profile = buildScopedProfileAssetPatch({
                fieldName,
                assetId: asText(assetId),
                platform: WHATSAPP_PLATFORM_ID,
                scope,
            });
            let res = null;
            if (owner === 'current') {
                res = await facade.intent.updateCurrentProfile?.({ profile });
            } else if (owner === 'private') {
                res = await facade.intent.updatePrivateProfile?.({ conversationId, profile });
            } else if (owner === 'group') {
                res = await facade.intent.updateGroupProfile?.({ conversationId, profile });
            }
            if (res?.ok === false) {
                showToast(res?.error?.message || '更新失败', true);
                return;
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
            closeOverlays();
            const closePicker = await openPlatformMediaLibraryPicker({
                facade,
                mediaCache,
                library,
                title: '从图片资料选择',
                layerClass: 'yuzi-wa-layer',
                dialogClass: 'yuzi-wa-dialog',
                gridClass: 'yuzi-wa-library-grid',
                itemClass: 'yuzi-wa-library-item',
                cancelClass: 'yuzi-wa-dialog-btn',
                selectedAssetId: asText(currentAssetId),
                fallbackHost: root,
                onSelect: (assetId) => pickScopeAndApply(assetId),
                onToast: showToast,
            });
            if (typeof closePicker === 'function') {
                if (disposed) {
                    closePicker();
                    return;
                }
                const pickerEl = typeof document !== 'undefined'
                    ? document.querySelector('[data-pf-media-library-picker="1"]')
                    : null;
                pickerEl?.setAttribute('data-yuzi-phone-theme', resolveThemeMode());
                trackOverlay(closePicker, pickerEl, { syncTheme: true, blocksGestures: true });
            }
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
                        onError: (msg) => showToast(msg || '图片读取失败', true),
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

    function startCall(conv, mode = 'voice', storyTime = '', selfName = '我') {
        closeOverlays();
        disposeActiveCall();
        activeCallHandle = openPlatformCall({
            facade,
            scopeId: activeScopeId,
            platform: WHATSAPP_PLATFORM_ID,
            conversation: conv,
            hostEl: root,
            mode,
            selfName,
            storyTime,
            renderAvatar: (c) => renderAvatar(c, 'is-profile'),
            onFinished: () => {
                activeCallHandle = null;
                void render();
            },
            onToast: showToast,
        });
    }

    function openStickerSheetForConv(conv) {
        const isGroup = conv?.kind === 'group';
        void openPlatformStickerSheet({
            facade,
            conversationId: conv.conversationId,
            container: root,
            onSendSticker: async (sticker) => {
                openDrawer = '';
                const res = await session.sendSticker(conv.conversationId, sticker.stickerId, {
                    description: sticker.description || '[表情]',
                    isGroup,
                });
                if (!res?.ok) {
                    showToast(res?.error?.message || '发送表情失败', true);
                    return;
                }
                forceScrollBottomConvId = conv.conversationId;
                await render();
            },
            onChanged: () => {
                mediaCache.invalidateStickers();
                void render();
            },
            onToast: showToast,
        });
    }

    function openCreateGroupSheet(stateData) {
        const friends = asArray(stateData.allFriends).filter((f) => (
            normalizeMessagingPlatform(f?.platform) === WHATSAPP_PLATFORM_ID
            && f?.kind === 'private'
            && !f?.assistantCharacterId
            && asText(f?.personId)
        ));
        if (friends.length < 2) {
            showToast('至少需要 2 位 WhatsApp 好友才能建群');
            return;
        }
        const selected = new Set();

        const friendRowsHtml = friends.map((friend, idx) => {
            const label = asText(friend.title || friend.formalName) || friend.personId;
            const sub = friend.remark && friend.formalName && friend.remark !== friend.formalName
                ? friend.formalName
                : '';
            return `
                <label class="phone-ios-row is-tappable" data-wa-grp-pick-idx="${idx}">
                    <input type="checkbox" class="yuzi-ux-checkbox" data-wa-grp-cb="${idx}" />
                    <span class="phone-ios-row-label">
                        <span>${escapeHtml(label)}</span>
                        ${sub ? `<span class="phone-ios-row-sub">${escapeHtml(sub)}</span>` : ''}
                    </span>
                </label>
            `;
        }).join('');

        const bodyHtml = `
            <h3 class="phone-ios-group-header">群组名称</h3>
            <div class="phone-ios-group">
                <label class="phone-ios-row is-block">
                    <input type="text" class="phone-ios-field" data-wa-new-group-name="1" maxlength="120" placeholder="输入群组名称（如 Weekend Trip）" />
                </label>
            </div>
            <h3 class="phone-ios-group-header">选择群成员（WhatsApp 同平台好友）</h3>
            <div class="phone-ios-group">
                <div class="phone-ios-row">
                    <span class="phone-ios-row-label" data-wa-grp-count="1">已选 0 位好友（至少勾选 2 位）</span>
                    <div class="phone-ios-row-actions">
                        <button type="button" class="phone-ios-mini-btn" data-wa-grp-select-all="1">全选</button>
                        <button type="button" class="phone-ios-mini-btn" data-wa-grp-clear="1">清空</button>
                    </div>
                </div>
            </div>
            <div class="phone-ios-group is-scrollable">
                ${friendRowsHtml}
            </div>
            <div class="phone-ios-group">
                <button type="button" class="phone-ios-row is-action" data-wa-new-group-submit="1" disabled>创建群组</button>
            </div>
        `;

        let sheetHandle = { untrack: () => {} };
        const sheet = showSettingsSheet({
            title: '新建 WhatsApp 群组',
            subtitle: '可自由勾选任意 2 位及以上 WhatsApp 好友',
            doneText: '取消',
            className: 'phone-settings-page',
            bodyHtml,
            container: root,
            onClose: () => { sheetHandle.untrack(); },
        });
        if (!sheet) return;
        sheetHandle = trackOverlay(() => sheet.close(), sheet.overlay, { syncTheme: false, blocksGestures: true });

        const nameInput = sheet.overlay.querySelector('[data-wa-new-group-name="1"]');
        const countEl = sheet.overlay.querySelector('[data-wa-grp-count="1"]');
        const submitBtn = sheet.overlay.querySelector('[data-wa-new-group-submit="1"]');
        const selectAllBtn = sheet.overlay.querySelector('[data-wa-grp-select-all="1"]');
        const clearBtn = sheet.overlay.querySelector('[data-wa-grp-clear="1"]');
        const checkboxes = [...sheet.overlay.querySelectorAll('[data-wa-grp-cb]')];
        let creating = false;

        const syncUi = () => {
            const count = selected.size;
            const hasName = asText(nameInput?.value).length > 0;
            if (countEl) {
                countEl.textContent = count >= 2
                    ? `已选 ${count} 位好友`
                    : `已选 ${count} 位好友（至少勾选 2 位）`;
            }
            if (submitBtn) {
                submitBtn.disabled = creating || !hasName || count < 2;
                submitBtn.textContent = creating ? '创建中…' : `创建群组（${count} 人）`;
            }
            checkboxes.forEach((cb) => {
                const idx = Number(cb.getAttribute('data-wa-grp-cb'));
                const f = friends[idx];
                cb.checked = Boolean(f && selected.has(f.personId));
            });
        };

        checkboxes.forEach((cb) => {
            sheet.bind(cb, 'change', () => {
                const idx = Number(cb.getAttribute('data-wa-grp-cb'));
                const f = friends[idx];
                if (!f?.personId) return;
                if (cb.checked) selected.add(f.personId);
                else selected.delete(f.personId);
                syncUi();
            });
        });

        sheet.bind(nameInput, 'input', syncUi);
        sheet.bind(selectAllBtn, 'click', () => {
            friends.forEach((f) => selected.add(f.personId));
            syncUi();
        });
        sheet.bind(clearBtn, 'click', () => {
            selected.clear();
            syncUi();
        });

        sheet.bind(submitBtn, 'click', async () => {
            if (creating) return;
            const groupName = asText(nameInput?.value);
            if (!groupName) { showToast('请输入群组名称'); return; }
            if (selected.size < 2) { showToast('请至少勾选 2 位好友'); return; }
            creating = true;
            syncUi();
            try {
                const res = await facade.intent.createGroupConversation?.({
                    name: groupName,
                    memberIds: [...selected],
                    platform: WHATSAPP_PLATFORM_ID,
                });
                if (!res?.ok) {
                    showToast(res?.error?.message || '建群失败', true);
                    creating = false;
                    syncUi();
                    return;
                }
                sheet.close();
                showToast(`已创建群组“${groupName}”`);
                const createdCid = asText(res?.result?.conversation?.conversationId);
                if (createdCid) {
                    pushPage({ type: 'chat', conversationId: createdCid });
                } else {
                    await render();
                }
            } catch (err) {
                creating = false;
                syncUi();
                report(err);
            }
        });

        syncUi();
        setTimeout(() => nameInput?.focus?.(), 60);
    }

    async function fetchWhatsAppState() {
        const state = await session.loadState();
        let context = asObject(state.context);
        if (!context.scopeId && typeof facade.query.currentContext === 'function') {
            const ctxRes = await facade.query.currentContext();
            context = asObject(ctxRes?.context);
        }
        const scopeId = asText(state.scopeId || context.scopeId);
        if (scopeId) activeScopeId = scopeId;
        const conversations = asArray(state.conversations).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === WHATSAPP_PLATFORM_ID && !c?.assistantCharacterId,
        );
        const allFriends = asArray(state.allFriends).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === WHATSAPP_PLATFORM_ID && !c?.assistantCharacterId && asText(c?.personId),
        );
        const unreadTotal = conversations.reduce((sum, c) => sum + Math.max(0, Math.trunc(Number(c?.unreadCount) || 0)), 0);
        return {
            scopeId: activeScopeId,
            context,
            conversations,
            allFriends,
            unreadTotal,
            selfProfile: asObject(state.currentProfile),
            globalSettings: asObject(state.globalSettings),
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
                            const res = await addOrMigratePrivateContact({
                                facade,
                                name,
                                targetPlatform: WHATSAPP_PLATFORM_ID,
                                container: root,
                                onToast: showToast,
                            });
                            if (res?.cancelled) return;
                            if (!res?.ok) {
                                showToast(res?.error?.message || '添加失败', true);
                                return;
                            }
                            showToast(res.migrated ? `已将“${name}”迁移到WhatsApp` : `已添加“${name}”`);
                            await render();
                        },
                    }),
                },
                {
                    label: '新建 WhatsApp 群组',
                    onSelect: () => openCreateGroupSheet(stateData),
                },
            ],
        });
    }

    function renderBottomTabBar(unreadTotal) {
        const bar = el('nav', 'yuzi-wa-tabbar', { 'data-phone-bottom-bar': '', 'aria-label': 'WhatsApp 导航' });
        const tabs = [
            { id: 'updates', label: '动态', icon: WA_ICONS.tabUpdates, inert: false },
            { id: 'calls', label: '通话', icon: WA_ICONS.tabCalls, inert: false },
            { id: 'communities', label: '社群', icon: WA_ICONS.tabCommunities, inert: true },
            { id: 'chats', label: '对话', icon: WA_ICONS.tabChats, badge: unreadTotal, inert: false },
            { id: 'settings', label: '设置', icon: WA_ICONS.tabSettings, inert: false },
        ];
        tabs.forEach((tItem) => {
            const active = !tItem.inert && activeTab === tItem.id;
            const cls = `yuzi-wa-tab-btn${active ? ' is-active' : ''}${tItem.inert ? ' is-inert-decor' : ''}`;
            const attrs = { 'data-wa-tab': tItem.id };
            if (tItem.inert) attrs['aria-disabled'] = 'true';
            const b = btn('', cls, attrs);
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
            if (!tItem.inert) {
                b.addEventListener('click', () => {
                    if (activeTab === tItem.id && pageStack.length === 0) return;
                    closeOverlays();
                    activeTab = tItem.id;
                    searchQuery = '';
                    pageStack.length = 0;
                    void render();
                });
            }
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
            // Never attach sticky .is-tapped class so scene underlay/back-swipe stays 100% clean.
            row.style.transform = '';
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
                { label: '新建对话 / 群组', onSelect: () => openNewChatSheet(stateData) },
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
                title: '快捷拍摄发图 · 选择对话',
                items: stateData.conversations.slice(0, 10).map((c) => ({
                    label: c.title,
                    onSelect: () => openPromptDialog({
                        title: `发送照片给 ${c.title}`,
                        placeholder: '描述你拍下的画面…',
                        confirmText: '发送',
                        onConfirm: async (desc) => {
                            if (!desc) return;
                            const res = await session.sendImage(c.conversationId, desc, { isGroup: c.kind === 'group' });
                            if (!res?.ok) {
                                showToast(res?.error?.message || '发送照片失败', true);
                                return;
                            }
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

        const body = createScrollBody(false);

        const paintList = () => {
            body.replaceChildren();
            const q = asText(searchQuery).toLowerCase();
            let list = [...stateData.conversations];
            if (activeFilter === 'unread') list = list.filter((c) => (Number(c.unreadCount) || 0) > 0);
            else if (activeFilter === 'favs') list = list.filter((c) => getConvPrefs(activeScopeId, c.conversationId).favorite);
            else if (activeFilter === 'groups') list = list.filter((c) => c.kind === 'group');
            if (q) {
                list = list.filter((c) => asText(c.title).toLowerCase().includes(q)
                    || formatConvListPreview(c).toLowerCase().includes(q));
            }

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
                    showToast(!prefs.muted ? '已开启消息免打扰' : '已关闭消息免打扰');
                    void render();
                });
                const delBtn = btn('', 'yuzi-wa-swipe-btn is-delete');
                delBtn.append(WA_ICONS.trash(), document.createTextNode('删除'));
                delBtn.addEventListener('click', () => openPromptDialog({
                    title: conv.kind === 'group' ? `清空“${conv.title}”的群聊记录？` : `删除与“${conv.title}”的对话？`,
                    placeholder: null,
                    confirmText: conv.kind === 'group' ? '清空' : '删除',
                    danger: true,
                    onConfirm: async () => {
                        const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                        if (res?.ok === false) {
                            showToast(res?.error?.message || '删除失败', true);
                            return;
                        }
                        showToast(conv.kind === 'group' ? '已清空群聊记录' : '已删除对话');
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
                const isGroup = conv.kind === 'group';
                const isTyping = conv.request?.phase === 'running'
                    || (!isGroup && isPacingTyping(activeScopeId, conv.conversationId));
                const prev = el('span', `yuzi-wa-chat-row-preview${isTyping ? ' is-typing' : ''}`);
                if (isTyping) {
                    prev.textContent = '正在输入…';
                } else {
                    const cleanText = formatConvListPreview(conv);
                    if (conv.lastMessage?.senderType === 'self' && conv.lastMessage?.type !== 'recalled' && cleanText) {
                        const convPres = !isGroup ? getConversationPresence(activeScopeId, conv.conversationId) : null;
                        const receipt = isGroup
                            ? { ticks: 'double-blue' }
                            : getSelfMessageReceiptState(WHATSAPP_PLATFORM_ID, conv.lastMessage, convPres, []);
                        if (receipt.ticks === 'single-gray') {
                            const chk = el('span', 'yuzi-wa-checks yuzi-wa-ticks is-gray');
                            chk.append(WA_ICONS.singleCheck());
                            prev.append(chk);
                        } else if (receipt.ticks === 'double-gray') {
                            const chk = el('span', 'yuzi-wa-checks yuzi-wa-ticks is-gray');
                            chk.append(WA_ICONS.doubleCheck());
                            prev.append(chk);
                        } else {
                            const chk = el('span', 'yuzi-wa-checks is-read');
                            chk.append(WA_ICONS.doubleCheck());
                            prev.append(chk);
                        }
                    }
                    const txt = el('span', 'yuzi-wa-chat-row-preview-text');
                    txt.textContent = cleanText || '点击开始对话';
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

    // ---------- TAB 1: 动态 (Updates / Status Stories) ----------
    function openStatusStoryViewer({ post, stateData } = {}) {
        if (!post?.postId) return;
        closeOverlays();
        viewedStatusIds.add(post.postId);

        let currentPost = {
            ...post,
            likes: Array.isArray(post.likes) ? [...post.likes] : [],
            comments: Array.isArray(post.comments) ? [...post.comments] : [],
        };
        const selfName = asText(stateData?.context?.user?.name) || '我';
        const selfProfileObj = {
            formalName: selfName,
            ...asObject(stateData?.selfProfile),
            avatarUrl: stateData?.context?.user?.avatar,
        };
        const authorEntity = currentPost.isSelf
            ? selfProfileObj
            : (asArray(stateData?.conversations).find((c) => c.conversationId === currentPost.conversationId)
                || asArray(stateData?.allFriends).find((f) => f.conversationId === currentPost.conversationId)
                || {
                    conversationId: currentPost.conversationId || '',
                    title: currentPost.authorName,
                    formalName: currentPost.authorName,
                    avatarAssetId: currentPost.authorAvatarAssetId || '',
                });

        const gradients = [
            'linear-gradient(155deg, #134E5E 0%, #3E8E7E 55%, #71B280 100%)',
            'linear-gradient(155deg, #1F1C2C 0%, #5B4B8A 55%, #928DAB 100%)',
            'linear-gradient(155deg, #0F2027 0%, #2C5364 100%)',
            'linear-gradient(155deg, #1E3A5F 0%, #3A6073 100%)',
        ];
        const overlay = el('div', 'yuzi-wa-story-overlay', {
            'data-wa-story-viewer': currentPost.postId,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': `${currentPost.authorName || '动态'} 的动态`,
        });
        overlay.style.background = gradients[hashSeed(currentPost.authorName || currentPost.postId) % gradients.length];

        let closeViewer = () => {};

        const prog = el('div', 'yuzi-wa-story-progress');
        const bar = el('div', 'yuzi-wa-story-bar');
        bar.append(el('div', 'yuzi-wa-story-bar-fill'));
        prog.append(bar);

        const head = el('div', 'yuzi-wa-story-head');
        const meta = el('div', '');
        meta.style.cssText = 'flex:1;min-width:0;';
        const nm = el('div', '');
        nm.style.cssText = 'font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        nm.textContent = currentPost.isSelf ? `${currentPost.authorName || selfName}（我）` : (currentPost.authorName || '好友');
        const tm = el('div', '');
        tm.style.cssText = 'font-size:12px;opacity:.82;';
        tm.textContent = formatListTime(currentPost.storyTime, stateData?.context?.storyTime) || '刚刚';
        meta.append(nm, tm);

        const closeBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '关闭动态', 'data-wa-story-close': '1' });
        closeBtn.style.color = '#FFFFFF';
        closeBtn.append(WA_ICONS.close());
        closeBtn.addEventListener('click', () => {
            closeViewer();
            void render();
        });
        head.append(renderAvatar(authorEntity, 'is-nav'), meta, closeBtn);

        const body = el('div', 'yuzi-wa-story-body');
        if (asText(currentPost.generatedImagePath)) {
            const pImg = el('img', 'yuzi-ux-post-photo-img', {
                src: currentPost.generatedImagePath,
                alt: asText(currentPost.imageDesc) || '动态配图',
            });
            pImg.style.maxBlockSize = '260px';
            pImg.style.maxInlineSize = '100%';
            pImg.addEventListener('click', () => {
                const closeMedia = openPlatformMediaViewer({
                    url: currentPost.generatedImagePath,
                    title: asText(currentPost.imageDesc) || asText(currentPost.text) || '动态配图',
                    kind: 'image',
                    container: root,
                    fallbackHost: root,
                    onToast: showToast,
                });
                if (typeof closeMedia === 'function') {
                    trackOverlay(closeMedia, null, { syncTheme: false, blocksGestures: true });
                }
            });
            body.append(pImg);
            if (asText(currentPost.text)) {
                const cap = el('div', 'yuzi-wa-story-caption');
                cap.style.fontSize = '16px';
                cap.textContent = currentPost.text;
                body.append(cap);
            }
        } else {
            const cap = el('div', 'yuzi-wa-story-caption');
            if (asText(currentPost.text)) {
                const txtLine = el('div', '');
                txtLine.textContent = asText(currentPost.text);
                cap.append(txtLine);
            }
            if (asText(currentPost.imageDesc)) {
                const descRow = el('div', 'yuzi-wa-story-desc-row');
                const descIco = el('span', 'yuzi-wa-story-desc-ico', { 'aria-hidden': 'true' });
                descIco.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-6 6-3-3-4 4"/></svg>';
                const descTxt = el('span', '');
                descTxt.textContent = asText(currentPost.imageDesc);
                descRow.append(descIco, descTxt);
                cap.append(descRow);
            }
            if (!cap.childNodes.length) {
                cap.textContent = '（无文字动态）';
            }
            body.append(cap);
        }

        if (asText(currentPost.location)) {
            const loc = el('div', 'yuzi-wa-story-loc-tag');
            loc.textContent = `📍 ${asText(currentPost.location)}`;
            body.append(loc);
        }

        if (
            asText(currentPost.imageDesc)
            && imageGenController.isEnabled()
            && typeof facade?.intent?.generateSocialPostImage === 'function'
        ) {
            const postId = currentPost.postId;
            const genBtn = buildImageGenButton({
                hasImage: Boolean(asText(currentPost.generatedImagePath)),
                loading: generatingStatusPostIds.has(postId),
                label: asText(currentPost.generatedImagePath) ? '🔄 重新生成配图' : '✨ 生成动态配图',
                attrs: { 'data-wa-status-imggen': postId },
                onClick: async () => {
                    if (generatingStatusPostIds.has(postId)) return;
                    generatingStatusPostIds.add(postId);
                    genBtn.disabled = true;
                    genBtn.classList.add('is-loading');
                    genBtn.textContent = '⏳ 生成中…';
                    try {
                        const res = await facade.intent.generateSocialPostImage({
                            postId,
                            authorName: currentPost.authorName,
                            isSelf: currentPost.isSelf === true,
                            description: currentPost.imageDesc,
                        });
                        const path = asText(res?.result?.path || res?.path);
                        if (!res?.ok || !path) {
                            showToast(res?.error?.message || '动态配图生成失败', true);
                            return;
                        }
                        const latestPost = listSocialPosts(activeScopeId, WHATSAPP_PLATFORM_ID)
                            .find((p) => p.postId === postId);
                        if (asText(latestPost?.generatedImagePath) !== path) {
                            updateSocialPostImage(activeScopeId, postId, path);
                        }
                        currentPost = { ...currentPost, generatedImagePath: path };
                        showToast('动态配图生成完成');
                        openStatusStoryViewer({ post: currentPost, stateData });
                        scheduleRender();
                    } catch (err) {
                        showToast(err?.message || '动态配图生成失败', true);
                    } finally {
                        generatingStatusPostIds.delete(postId);
                        if (genBtn.isConnected) {
                            genBtn.disabled = false;
                            genBtn.classList.remove('is-loading');
                            genBtn.textContent = asText(currentPost.generatedImagePath) ? '🔄 重新生成配图' : '✨ 生成动态配图';
                        }
                    }
                },
            });
            body.append(genBtn);
        }

        // Action strip: Like / Show to Story / Delete (self)
        const actionStrip = el('div', 'yuzi-wa-story-actions');

        const makeStoryActBtn = (label, attrs = {}, danger = false) => (
            btn(label, `yuzi-wa-story-act-btn${danger ? ' is-danger' : ''}`, attrs)
        );

        const likeBtn = makeStoryActBtn('', { 'data-wa-story-like': currentPost.postId });
        const syncLikeBtn = () => {
            const likes = asArray(currentPost.likes);
            const liked = likes.includes(selfName) || likes.includes('我');
            likeBtn.textContent = liked
                ? `♥ 已赞${likes.length ? ` (${likes.length})` : ''}`
                : `♡ 赞${likes.length ? ` (${likes.length})` : ''}`;
        };
        syncLikeBtn();
        likeBtn.addEventListener('click', async () => {
            likeBtn.disabled = true;
            try {
                const toggled = toggleSocialPostLike(activeScopeId, currentPost.postId, selfName, ['我']);
                if (toggled?.post && Array.isArray(toggled.post.likes)) {
                    currentPost = { ...currentPost, likes: [...toggled.post.likes] };
                } else {
                    const refreshed = listSocialPosts(activeScopeId, WHATSAPP_PLATFORM_ID)
                        .find((p) => p.postId === currentPost.postId);
                    if (refreshed) currentPost = refreshed;
                }
                syncLikeBtn();
                await syncSocialFeedWorldbookNow(activeScopeId, facade);
                scheduleRender();
            } finally {
                if (likeBtn.isConnected) likeBtn.disabled = false;
            }
        });

        const showStoryBtn = makeStoryActBtn('👁 给正文看', { 'data-wa-story-show': currentPost.postId });
        showStoryBtn.addEventListener('click', () => {
            void showSocialPostToStory({ platform: WHATSAPP_PLATFORM_ID, post: currentPost, onToast: showToast });
        });

        actionStrip.append(likeBtn, showStoryBtn);
        if (currentPost.isSelf) {
            const delBtn = makeStoryActBtn('删除', { 'data-wa-story-delete': currentPost.postId }, true);
            delBtn.addEventListener('click', async () => {
                deleteSocialPost(activeScopeId, currentPost.postId);
                await syncSocialFeedWorldbookNow(activeScopeId, facade);
                closeViewer();
                showToast('已删除动态');
                await render();
            });
            actionStrip.append(delBtn);
        }

        overlay.append(prog, head, body, actionStrip);

        if (!currentPost.isSelf && asText(currentPost.conversationId)) {
            const replyBar = el('div', 'yuzi-wa-story-reply-bar');
            const replyInput = el('input', 'yuzi-wa-story-reply-input', {
                type: 'text',
                placeholder: `回复 ${currentPost.authorName || '对方'} 的动态…`,
                'data-wa-story-reply-input': '1',
            });
            const sendBtn = btn('', 'yuzi-wa-send-circle', {
                'aria-label': '发送动态回复',
                'data-wa-story-reply-send': '1',
            });
            sendBtn.append(WA_ICONS.sendPlane());
            let sending = false;
            const sendStoryReply = async () => {
                if (sending) return;
                const replyText = asText(replyInput.value);
                if (!replyText) return;
                sending = true;
                sendBtn.disabled = true;
                replyInput.disabled = true;
                try {
                    const snippet = asText(currentPost.text).slice(0, 28)
                        || asText(currentPost.imageDesc).slice(0, 28)
                        || '动态';
                    const res = await session.sendText(
                        currentPost.conversationId,
                        `回复你的动态「${snippet}」：${replyText}`,
                        { isGroup: false },
                    );
                    if (!res?.ok) {
                        showToast(res?.error?.message || '回复动态失败', true);
                        sending = false;
                        if (sendBtn.isConnected) sendBtn.disabled = false;
                        if (replyInput.isConnected) replyInput.disabled = false;
                        return;
                    }
                    closeViewer();
                    showToast('已回复动态');
                    await render();
                } catch (err) {
                    sending = false;
                    if (sendBtn.isConnected) sendBtn.disabled = false;
                    if (replyInput.isConnected) replyInput.disabled = false;
                    report(err);
                }
            };
            sendBtn.addEventListener('click', () => { void sendStoryReply(); });
            replyInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    void sendStoryReply();
                }
            });
            replyBar.append(replyInput, sendBtn);
            overlay.append(replyBar);
        }

        closeViewer = mountWaOverlay(overlay, { statusBarTone: 'light', closeOnEscape: true });
    }

    function renderUpdatesTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar');
        topBar.append(el('div'), el('div'));
        const titleWrap = el('div', 'yuzi-wa-large-title-wrap');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '动态';
        titleWrap.append(h1);

        const body = createScrollBody(false);
        const ux = getGlobalUxSettings();
        const selfName = asText(stateData.context.user?.name) || '我';
        const selfProfileObj = {
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        };
        const activeFriends = filterActiveSocialFriends(stateData.conversations, WHATSAPP_PLATFORM_ID);

        if (!ux.socialFeedEnabled) {
            const off = el('div', 'yuzi-ux-feed-disabled', { 'data-wa-feed-disabled': '1' });
            const p = el('p', '');
            p.textContent = '社交动态默认关闭（0 token 消耗），开启后可刷好友动态或发布你的 WhatsApp 动态。';
            const en = btn('开启社交动态', 'yuzi-ux-btn is-primary', { 'data-ux-enable-feed': '1' });
            en.addEventListener('click', async () => {
                en.disabled = true;
                updateGlobalUxSettings({ socialFeedEnabled: true });
                await syncSocialFeedWorldbookNow(activeScopeId, facade);
                await render();
            });
            off.append(p, en);
            body.append(off);
            frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
            return frag;
        }

        // 「我的动态」 row (real self avatar via mediaCache, green ring, + badge)
        const myRow = btn('', 'yuzi-wa-status-row', { 'data-wa-my-status': '1' });
        const myRing = el('span', 'yuzi-wa-status-ring');
        myRing.append(renderAvatar(selfProfileObj, 'is-status'));
        const addBadge = el('span', 'yuzi-wa-status-add-badge');
        addBadge.textContent = '+';
        myRing.append(addBadge);
        const myCopy = el('div', 'yuzi-wa-chat-row-body');
        const myNm = el('div', 'yuzi-wa-chat-row-name');
        myNm.textContent = '我的动态';
        const mySub = el('div', 'yuzi-wa-chat-row-preview');
        mySub.textContent = '点击发布新的 WhatsApp 动态';
        myCopy.append(myNm, mySub);
        myRow.append(myRing, myCopy);
        myRow.addEventListener('click', () => openComposeSocialPostModal({
            hostEl: root,
            scopeId: activeScopeId,
            platform: WHATSAPP_PLATFORM_ID,
            selfName,
            selfProfile: selfProfileObj,
            friends: activeFriends,
            facade,
            storyTime: stateData.context.storyTime,
            onToast: showToast,
            onPublished: () => { void render(); },
        }));
        body.append(myRow);

        const tools = el('div', 'yuzi-ux-feed-toolbar');
        tools.style.padding = '8px 16px 6px';
        const refBtn = btn('↻ 刷新好友动态', 'yuzi-ux-chip-btn', { 'data-wa-status-refresh': '1' });
        refBtn.addEventListener('click', async () => {
            if (refBtn.disabled) return;
            refBtn.disabled = true;
            refBtn.textContent = '刷新中…';
            try {
                const res = await refreshPlatformSocialFeed({
                    scopeId: activeScopeId,
                    platform: WHATSAPP_PLATFORM_ID,
                    friends: activeFriends,
                    facade,
                    storyTime: stateData.context.storyTime,
                });
                if (!res?.ok) {
                    showToast(res?.error || res?.message || '刷新失败', true);
                } else {
                    const count = asArray(res.posts).length;
                    showToast(count > 0 ? `已刷新 ${count} 条好友动态` : '刷新完成');
                }
                await render();
            } catch (err) {
                report(err);
            } finally {
                if (refBtn.isConnected) {
                    refBtn.disabled = false;
                    refBtn.textContent = '↻ 刷新好友动态';
                }
            }
        });
        const cfgBtn = btn('⚙ 同步设置', 'yuzi-ux-chip-btn', { 'data-wa-status-settings': '1' });
        cfgBtn.addEventListener('click', () => openSettingsEntry('comm_worldbook', { returnOnBack: true }));
        tools.append(refBtn, cfgBtn);
        body.append(tools);

        const realPosts = listSocialPosts(activeScopeId, WHATSAPP_PLATFORM_ID);
        if (realPosts.length) {
            const sub = el('div', 'yuzi-wa-section-sub');
            sub.style.marginTop = '8px';
            sub.textContent = '最近更新';
            body.append(sub);

            realPosts.forEach((post) => {
                const matched = post.isSelf
                    ? selfProfileObj
                    : (stateData.conversations.find((c) => c.conversationId === post.conversationId)
                        || stateData.allFriends.find((f) => f.conversationId === post.conversationId)
                        || {
                            conversationId: post.conversationId || '',
                            title: post.authorName,
                            formalName: post.authorName,
                            avatarAssetId: post.authorAvatarAssetId || '',
                        });
                const row = btn('', 'yuzi-wa-status-row', { 'data-wa-status-item': post.postId });
                const ring = el('span', `yuzi-wa-status-ring${viewedStatusIds.has(post.postId) ? ' is-viewed' : ''}`);
                ring.append(renderAvatar(matched, 'is-status'));
                const cp = el('div', 'yuzi-wa-chat-row-body');
                const nm = el('div', 'yuzi-wa-chat-row-name');
                nm.textContent = post.isSelf ? `${post.authorName || selfName}（我）` : post.authorName;
                const sb = el('div', 'yuzi-wa-chat-row-preview');
                const timeStr = formatListTime(post.storyTime, stateData.context.storyTime);
                const snippet = asText(post.text).slice(0, 36)
                    || (asText(post.imageDesc) ? `[配图] ${asText(post.imageDesc).slice(0, 28)}` : '点击查看动态');
                sb.textContent = timeStr ? `${timeStr} · ${snippet}` : snippet;
                cp.append(nm, sb);
                row.append(ring, cp);
                row.addEventListener('click', () => openStatusStoryViewer({ post, stateData }));
                body.append(row);
            });
        } else {
            const empty = el('div', 'yuzi-wa-empty', { 'data-wa-status-empty': '1' });
            empty.textContent = '暂无好友动态，点上方「刷新好友动态」或发布你的动态';
            body.append(empty);
        }

        frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 2: 通话 (Calls — Real listCallRecords or Empty State) ----------
    function renderCallsTab(stateData) {
        const frag = document.createDocumentFragment();
        const topBar = el('div', 'yuzi-wa-top-bar');
        topBar.append(el('div'), el('div'));
        const titleWrap = el('div', 'yuzi-wa-large-title-wrap');
        const h1 = el('h1', 'yuzi-wa-large-title');
        h1.textContent = '通话';
        titleWrap.append(h1);

        const body = createScrollBody(false);
        const selfName = asText(stateData.context.user?.name) || '我';
        const friends = stateData.conversations.filter((c) => c.kind !== 'group');
        const persistedCalls = listCallRecords(activeScopeId, WHATSAPP_PLATFORM_ID);

        const sec = el('div', 'yuzi-wa-section-sub');
        sec.style.marginTop = '8px';
        sec.textContent = '最近通话';
        body.append(sec);

        if (!persistedCalls.length) {
            const empty = el('div', 'yuzi-wa-empty');
            empty.textContent = '暂无通话记录\n在私聊对话顶部点击语音或视频图标即可发起加密通话';
            body.append(empty);
        } else {
            persistedCalls.forEach((rec) => {
                const matched = friends.find((f) => f.conversationId === rec.conversationId) || null;
                const entity = matched || {
                    conversationId: rec.conversationId,
                    title: rec.contactName,
                    formalName: rec.contactName,
                };
                const missed = rec.status !== 'answered';
                const row = el('div', 'yuzi-wa-call-row');
                row.style.cursor = 'pointer';

                const meta = el('div', 'yuzi-wa-call-meta');
                const nm = el('div', 'yuzi-wa-chat-row-name');
                if (missed) nm.style.color = 'var(--yuzi-wa-danger)';
                nm.textContent = rec.contactName || entity.title;
                const sb = el('div', `yuzi-wa-call-sub${missed ? ' is-missed' : ''}`);
                sb.textContent = missed
                    ? `${rec.mode === 'video' ? '视频通话' : '语音通话'} · 未接听`
                    : `${rec.mode === 'video' ? '视频通话' : '语音通话'} · ${formatCallDuration(rec.durationSec)}`;
                meta.append(nm, sb);

                const tm = el('span', 'yuzi-wa-chat-row-time');
                tm.textContent = formatListTime(rec.storyTime, stateData.context.storyTime) || (missed ? '未接' : formatCallDuration(rec.durationSec));

                const redialBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': rec.mode === 'video' ? '重拨视频通话' : '重拨语音通话' });
                redialBtn.style.color = 'var(--yuzi-wa-green)';
                redialBtn.append(rec.mode === 'video' ? WA_ICONS.video() : WA_ICONS.phone());
                redialBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!matched) {
                        showToast('该联系人对话已不存在');
                        return;
                    }
                    startCall(matched, rec.mode, stateData.context.storyTime, selfName);
                });

                row.append(renderAvatar(entity), meta, tm, redialBtn);
                row.addEventListener('click', () => openCallTranscriptModal({
                    hostEl: root,
                    scopeId: activeScopeId,
                    callId: rec.callId,
                    fallbackLabel: `${rec.mode === 'video' ? '视频通话' : '语音通话'} · ${rec.contactName || ''}`,
                }));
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

        const body = createScrollBody(true);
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
                items: [
                    ...WA_ABOUT_PRESETS.map((preset) => ({
                        label: preset,
                        onSelect: () => { selfAbout = preset; showToast('已更新关于状态'); void render(); },
                    })),
                    {
                        label: '自定义签名…',
                        onSelect: () => openPromptDialog({
                            title: '编辑“关于”',
                            placeholder: '输入关于状态',
                            initialValue: selfAbout,
                            confirmText: '保存',
                            onConfirm: (val) => {
                                if (val) {
                                    selfAbout = val;
                                    showToast('已更新关于状态');
                                    void render();
                                }
                            },
                        }),
                    },
                ],
            })),
        );
        body.append(g1);

        const g2 = el('section', 'yuzi-wa-card-group');
        const commRow = makeIconRow('前往 QQ、微信设置', '#00A884', WA_ICONS.spark(), '', () => openSettingsEntry('comm'));
        commRow.setAttribute('data-wa-open-comm-settings', '1');
        g2.append(commRow);
        body.append(g2);

        const note = el('div', 'yuzi-wa-empty');
        note.style.padding = '10px 8px';
        note.textContent = 'AI 接口、主动消息、拟真节奏、世界书、音色与图片表情库已统一收拢至手机「设置 → 通讯与社交」，五端共用、改一处即同步。';
        body.append(note);

        frag.append(topBar, titleWrap, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- CHAT ROOM (1:1 Authentic iOS WhatsApp!) ----------
    async function renderChatPage(token, page, stateData) {
        let conv = stateData.conversations.find((c) => c.conversationId === page.conversationId) || null;
        if (!conv) {
            const fetched = (await facade.query.conversation?.({ conversationId: page.conversationId }))?.conversation;
            if (fetched && !fetched.assistantCharacterId && normalizeMessagingPlatform(fetched.platform) === WHATSAPP_PLATFORM_ID) {
                conv = fetched;
            }
        }
        if (!conv) {
            pageStack.pop();
            return renderChatsTab(stateData);
        }

        const canSend = conv.canSend !== false && !conv.readOnly && !conv.muted;
        const [, stickerRes] = await Promise.all([
            session.loadMessages(conv.conversationId),
            openDrawer === 'sticker' && canSend
                ? Promise.resolve(facade.query.stickers?.()).catch(() => null)
                : Promise.resolve(null),
        ]);
        if (!isActive(token)) return document.createDocumentFragment();
        const customStickers = stickerRes?.ok ? asArray(stickerRes.stickers) : [];

        const isGroup = conv.kind === 'group';
        const selfName = asText(stateData.context.user?.name) || '我';
        const memberMap = new Map(asArray(conv.group?.members).map((m) => [m.personId, m]));
        const convPresence = !isGroup ? getConversationPresence(activeScopeId, conv.conversationId) : null;
        const isRunning = conv.request?.phase === 'running' || conv.request?.phase === 'queued';
        const isTyping = isRunning || (!isGroup && isPacingTyping(activeScopeId, conv.conversationId));
        const waPresUi = !isGroup ? getPresenceUiForPlatform(WHATSAPP_PLATFORM_ID, convPresence, { isTyping }) : null;

        const frag = document.createDocumentFragment();

        // Top Navigation Header (Zero manual proactive trigger button!)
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
        if (!isGroup) {
            const vidBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '视频通话', 'data-wa-call-video': '1' });
            vidBtn.append(WA_ICONS.video());
            vidBtn.addEventListener('click', () => startCall(conv, 'video', stateData.context.storyTime, selfName));
            const phBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '语音通话', 'data-wa-call-voice': '1' });
            phBtn.append(WA_ICONS.phone());
            phBtn.addEventListener('click', () => startCall(conv, 'voice', stateData.context.storyTime, selfName));
            actions.append(vidBtn, phBtn);
        } else {
            const grpBtn = btn('', 'yuzi-wa-icon-btn', { 'aria-label': '群聊管理', 'data-wa-group-manage': '1' });
            grpBtn.append(WA_ICONS.moreDots());
            grpBtn.addEventListener('click', () => openPlatformGroupManageSheet({
                facade,
                conversation: conv,
                samePlatformFriends: stateData.allFriends,
                container: root,
                onUpdated: () => { void render(); },
                onLeft: () => { pageStack.length = 0; void render(); },
                onToast: showToast,
            }));
            actions.append(grpBtn);
        }
        header.append(backBtn, titleBtn, actions);

        // Chat Canvas + 4 Preset Doodle Wallpapers / Custom Background
        const presetId = getConvPrefs(activeScopeId, conv.conversationId).waWallpaperId || 'doodle';
        const preset = WA_WALLPAPER_PRESETS.find((p) => p.id === presetId) || WA_WALLPAPER_PRESETS[0];
        const hasCustomBg = Boolean(asText(conv.backgroundAssetId));
        const canvas = el('div', `yuzi-wa-chat-canvas${preset.cls ? ` ${preset.cls}` : ''}${hasCustomBg ? ' has-custom-bg' : ''}`);
        if (hasCustomBg) {
            const bgImg = el('img', 'yuzi-wa-chat-custom-bg', { alt: '' });
            mediaCache.bindBackgroundImage(bgImg, asText(conv.backgroundAssetId));
            canvas.append(bgImg);
        }

        const stream = el('section', 'yuzi-wa-message-stream phone-app-body', { 'data-wa-stream': conv.conversationId });
        stream.style.background = 'transparent';
        stream.style.color = 'var(--yuzi-wa-text)';
        stream.style.padding = '10px 12px 14px';
        const bubbleCleanups = [];
        const clearBubbleCleanups = () => {
            while (bubbleCleanups.length) {
                const fn = bubbleCleanups.pop();
                try { fn?.(); } catch { /* ignore */ }
            }
        };
        streamCleanups.push(clearBubbleCleanups);

        const makeReceiptNode = (msg, visibleMessages) => {
            const receipt = isGroup
                ? { ticks: 'double-blue' }
                : getSelfMessageReceiptState(WHATSAPP_PLATFORM_ID, msg, convPresence, visibleMessages);
            if (receipt.ticks === 'single-gray') {
                const chk = el('span', 'yuzi-wa-checks yuzi-wa-ticks is-gray');
                chk.append(WA_ICONS.singleCheck());
                return chk;
            }
            if (receipt.ticks === 'double-gray') {
                const chk = el('span', 'yuzi-wa-checks yuzi-wa-ticks is-gray');
                chk.append(WA_ICONS.doubleCheck());
                return chk;
            }
            const chk = el('span', 'yuzi-wa-checks is-read');
            chk.append(WA_ICONS.doubleCheck());
            return chk;
        };

        const paintStream = () => {
            clearBubbleCleanups();
            stream.replaceChildren();

            const msgPage = session.getPage(conv.conversationId);
            const visibleMessages = session.getVisibleMessages(conv.conversationId);

            // True Upward History Pagination Trigger
            if (msgPage?.hasMore) {
                const loadOlderBtn = btn('加载更早消息', 'yuzi-pf-load-older', { 'data-wa-load-older': '1' });
                loadOlderBtn.addEventListener('click', async () => {
                    if (loadOlderBtn.disabled) return;
                    loadOlderBtn.disabled = true;
                    loadOlderBtn.classList.add('is-loading');
                    loadOlderBtn.textContent = '加载中…';
                    const prevScrollHeight = Number(stream.scrollHeight) || 0;
                    const prevScrollTop = Number(stream.scrollTop) || 0;
                    try {
                        await session.loadMessages(conv.conversationId, { prepend: true });
                        if (disposed || !stream.isConnected) return;
                        paintStream();
                        const delta = (Number(stream.scrollHeight) || 0) - prevScrollHeight;
                        if (delta > 0) stream.scrollTop = prevScrollTop + delta;
                    } catch (err) {
                        report(err);
                        if (loadOlderBtn.isConnected) {
                            loadOlderBtn.disabled = false;
                            loadOlderBtn.classList.remove('is-loading');
                            loadOlderBtn.textContent = '加载更早消息';
                        }
                    }
                });
                stream.append(loadOlderBtn);
            }

            // Authentic Yellow E2E Encryption Notice
            const e2e = el('div', 'yuzi-wa-e2e-banner');
            e2e.textContent = '🔒 消息和通话均已进行端到端加密。此对话外的任何人都无法读取或收听。';
            stream.append(e2e);

            if (!visibleMessages.length) {
                const datePill = el('div', 'yuzi-wa-date-pill');
                datePill.textContent = '今天';
                stream.append(datePill);
                return;
            }

            let lastDateLabel = '';
            visibleMessages.forEach((msg, index) => {
                const dateLabel = extractDateLabel(msg.storyTime, stateData.context.storyTime);
                if (dateLabel !== lastDateLabel) {
                    lastDateLabel = dateLabel;
                    const datePill = el('div', 'yuzi-wa-date-pill');
                    datePill.textContent = dateLabel;
                    stream.append(datePill);
                }

                if (msg.senderType === 'system' || msg.type === 'system') {
                    const sys = el('div', 'yuzi-wa-system-pill');
                    sys.textContent = asText(msg.content);
                    stream.append(sys);
                    return;
                }

                const own = msg.senderType === 'self' || msg.senderId === SELF_ID;
                if (msg.type === 'recalled') {
                    const rec = el('div', 'yuzi-wa-system-pill');
                    rec.textContent = own ? '你撤回了一条消息' : `${asText(msg.senderName) || conv.title} 撤回了一条消息`;
                    stream.append(rec);
                    return;
                }

                const prev = visibleMessages[index - 1];
                const next = visibleMessages[index + 1];
                const prevMin = parseMinutes(prev?.storyTime);
                const curMin = parseMinutes(msg.storyTime);
                const nextMin = parseMinutes(next?.storyTime);
                const sameAsPrev = Boolean(
                    prev
                    && prev.senderType !== 'system'
                    && prev.type !== 'system'
                    && prev.type !== 'recalled'
                    && prev.senderId === msg.senderId
                    && prevMin !== null
                    && curMin !== null
                    && Math.abs(curMin - prevMin) <= 3,
                );
                const sameAsNext = Boolean(
                    next
                    && next.senderType !== 'system'
                    && next.type !== 'system'
                    && next.type !== 'recalled'
                    && next.senderId === msg.senderId
                    && nextMin !== null
                    && curMin !== null
                    && Math.abs(nextMin - curMin) <= 3,
                );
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
                    if (own) meta.append(makeReceiptNode(msg, visibleMessages));
                    return meta;
                };

                const attachLongPress = (target) => {
                    const unbind = bindBubbleLongPress(target, () => {
                        openMessageContextOverlay(conv, msg, visibleMessages, stateData);
                    }, { delayMs: 420 });
                    bubbleCleanups.push(unbind);
                };

                if (msg.type === 'sticker') {
                    const stWrap = el('div', 'yuzi-wa-sticker-wrap', { 'data-wa-custom-sticker': msg.stickerId || '1' });
                    const stBody = el('div');
                    const placeholder = el('div', 'yuzi-wa-bubble');
                    placeholder.textContent = asText(msg.content) || '[表情]';
                    stBody.append(placeholder);
                    if (msg.stickerId) {
                        mediaCache.bindStickerImage(stBody, {
                            stickerId: msg.stickerId,
                            imgClass: 'yuzi-wa-sticker-img',
                            alt: asText(msg.content) || '表情',
                        });
                    }
                    stWrap.append(stBody, makeMeta(true));
                    attachLongPress(stWrap);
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
                        qTxt.textContent = parseQQVoiceText(session.stripCallIdSuffix(msg.quote.content)).displayText;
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
                        playBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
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
                        if (own) tmRight.append(makeReceiptNode(msg, visibleMessages));
                        foot.append(dur, tmRight);
                        mid.append(wave, foot);

                        const avWrap = el('div', 'yuzi-wa-voice-avatar-wrap');
                        const voiceSender = own
                            ? { formalName: selfName, ...stateData.selfProfile }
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
                        const recipientId = asText(tr.recipientId);
                        const recipientName = isGroup && recipientId
                            ? (recipientId === SELF_ID ? selfName : (asText(memberMap.get(recipientId)?.formalName) || recipientId))
                            : '';
                        const baseNote = asText(tr.note) || 'WhatsApp Pay';
                        note.textContent = recipientName ? `致 ${recipientName} · ${baseNote}` : baseNote;
                        amtWrap.append(amt, note);
                        head.append(ic, amtWrap);
                        bubble.append(head);

                        const stEl = el('div', 'yuzi-wa-pay-status');
                        stEl.textContent = status === 'accepted'
                            ? '已完成收款'
                            : (status === 'returned' || status === 'rejected')
                                ? '已退还'
                                : '待确认收款';
                        bubble.append(stEl);

                        const canRespond = !own
                            && status === 'pending'
                            && (!isGroup || !recipientId || recipientId === SELF_ID);
                        if (canRespond) {
                            const actRow = el('div', 'yuzi-wa-pay-actions');
                            const acc = btn('收款', 'yuzi-wa-pay-btn is-accept', { 'data-wa-pay-accept': msg.messageId });
                            acc.addEventListener('click', async (e) => {
                                e.stopPropagation();
                                acc.disabled = true;
                                const res = await session.handleTransfer(conv.conversationId, msg.messageId, 'accept');
                                if (!res?.ok) {
                                    acc.disabled = false;
                                    showToast(res?.error?.message || '收款处理失败', true);
                                    return;
                                }
                                showToast('已确认收款');
                                await render();
                            });
                            const dec = btn('退还', 'yuzi-wa-pay-btn is-decline', { 'data-wa-pay-return': msg.messageId });
                            dec.addEventListener('click', async (e) => {
                                e.stopPropagation();
                                dec.disabled = true;
                                const res = await session.handleTransfer(conv.conversationId, msg.messageId, 'return');
                                if (!res?.ok) {
                                    dec.disabled = false;
                                    showToast(res?.error?.message || '退还转账失败', true);
                                    return;
                                }
                                showToast('已退还转账');
                                await render();
                            });
                            actRow.append(acc, dec);
                            bubble.append(actRow);
                        }
                        bubble.append(makeMeta());
                    } else if (msg.type === 'image' || msg.type === 'video') {
                        const directPath = asText(msg.generatedImagePath);
                        let resolvedUrl = directPath;
                        const openViewer = () => {
                            const closeViewer = openPlatformMediaViewer({
                                type: msg.type === 'video' ? 'video' : 'image',
                                message: msg,
                                url: resolvedUrl,
                                imageGenController: msg.type === 'image' ? imageGenController : null,
                                conversationId: conv.conversationId,
                                container: root,
                                fallbackHost: root,
                                onRegenerated: () => { void render(); },
                                onToast: showToast,
                            });
                            if (typeof closeViewer === 'function') {
                                trackOverlay(closeViewer, null, { syncTheme: false, blocksGestures: false });
                            }
                        };

                        const mWrap = el('div', `yuzi-ux-media-wrap${directPath || msg.assetId ? ' has-image' : ''}`);
                        if (msg.type === 'image' && (directPath || msg.assetId)) {
                            const mediaSlot = el('div');
                            mediaSlot.style.cursor = 'pointer';
                            const ph = el('div', 'yuzi-wa-media-box');
                            ph.append(WA_ICONS.gallery());
                            mediaSlot.append(ph);
                            mediaSlot.addEventListener('click', (e) => { e.stopPropagation(); openViewer(); });
                            mediaCache.bindMediaImage(mediaSlot, {
                                assetId: directPath ? '' : asText(msg.assetId),
                                directUrl: directPath,
                                alt: asText(msg.content) || '照片',
                                onLoaded: (_img, url) => { resolvedUrl = url; },
                            });
                            mWrap.append(mediaSlot);
                        } else {
                            const box = el('div', 'yuzi-wa-media-box', {
                                'data-wa-media-open': msg.type,
                            });
                            box.style.cursor = 'pointer';
                            box.append(msg.type === 'video' ? WA_ICONS.video() : WA_ICONS.gallery());
                            const lb = el('span');
                            lb.textContent = msg.type === 'video' ? '视频消息 · 点击查看' : '高清照片 · 点击查看';
                            box.append(lb);
                            box.addEventListener('click', (e) => { e.stopPropagation(); openViewer(); });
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
                        cb.addEventListener('click', (e) => {
                            e.stopPropagation();
                            openCallTranscriptModal({
                                hostEl: root,
                                scopeId: activeScopeId,
                                callId: ci.callId,
                                fallbackLabel: `${ci.label} · ${ci.detail}`,
                            });
                        });
                        bubble.append(cb, makeMeta());
                    } else {
                        const txt = el('span', 'yuzi-wa-text-body');
                        txt.textContent = parseQQVoiceText(session.stripCallIdSuffix(msg.content)).displayText;
                        bubble.append(txt, el('span', 'yuzi-wa-meta-spacer'), makeMeta());
                    }

                    if (isTail) {
                        const tail = el('span', 'yuzi-wa-bubble-tail');
                        tail.append(own ? WA_ICONS.tailRight() : WA_ICONS.tailLeft());
                        bubble.append(tail);
                    }

                    attachLongPress(bubble);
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
        };

        paintStream();

        const unbindScroll = session.bindInfiniteScrollTop(stream, conv.conversationId, () => {
            if (!disposed && stream.isConnected) paintStream();
        });
        streamCleanups.push(unbindScroll);

        canvas.append(stream);

        // Offline Deferred Bar (B2)
        if (!isGroup && convPresence?.deferred) {
            const defBar = el('div', 'yuzi-pf-deferred-bar', { 'data-wa-deferred-bar': '1' });
            const defTxt = el('span', 'yuzi-pf-deferred-text');
            const reasonText = asText(convPresence.deferred.statusText) || '离线';
            defTxt.textContent = `对方当前${reasonText}，消息已暂存未读`;
            defTxt.title = defTxt.textContent;
            const wakeBtn = btn('立即请求回复', 'yuzi-pf-deferred-wake', { 'data-wa-deferred-wake': '1' });
            wakeBtn.addEventListener('click', async () => {
                wakeBtn.disabled = true;
                try {
                    const res = await session.retryRequest(conv.conversationId);
                    if (res?.ok === false) {
                        showToast(res?.error?.message || '请求回复失败', true);
                    }
                    await render();
                } catch (err) {
                    wakeBtn.disabled = false;
                    report(err);
                }
            });
            defBar.append(defTxt, wakeBtn);
            canvas.append(defBar);
        }

        // Reply Preview Banner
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

        // Exact iOS WhatsApp Bottom Composer (+ | [ Input + Sticker ] | Camera + Mic OR Green Send / Batch / Stop)
        const composer = el('form', 'yuzi-wa-composer', { 'data-wa-composer': conv.conversationId });
        const plusBtn = btn('', 'yuzi-wa-composer-icon', { 'aria-label': '附件', 'data-wa-attach-btn': '1' });
        plusBtn.append(WA_ICONS.plus());
        plusBtn.disabled = !canSend;
        plusBtn.addEventListener('click', () => {
            if (!canSend) return;
            openDrawer = openDrawer === 'attach' ? '' : 'attach';
            void render();
        });

        const inputPill = el('div', 'yuzi-wa-input-pill');
        const input = el('textarea', 'yuzi-wa-composer-input', {
            rows: '1',
            placeholder: !canSend
                ? (conv.muted ? '你已被禁言' : '当前群聊已结束，仅可查看历史消息')
                : (session.isBatchSendMode() ? '回车暂存消息，点右侧发送请求回复' : '发消息'),
            'data-wa-input': '1',
        });
        input.disabled = !canSend;
        input.value = drafts.get(conv.conversationId) || '';

        const stickerBtn = btn('', 'yuzi-wa-sticker-toggle', { 'aria-label': '表情包', 'data-wa-sticker-btn': '1' });
        stickerBtn.append(WA_ICONS.stickerFold());
        stickerBtn.disabled = !canSend;
        stickerBtn.addEventListener('click', () => {
            if (!canSend) return;
            openDrawer = openDrawer === 'sticker' ? '' : 'sticker';
            void render();
        });
        inputPill.append(input, stickerBtn);

        const rightSlot = el('div', '');
        rightSlot.style.cssText = 'display:flex;align-items:center;gap:4px;flex:0 0 auto;';

        const camBtn = btn('', 'yuzi-wa-composer-icon', { 'aria-label': '发送照片' });
        camBtn.append(WA_ICONS.camera());
        camBtn.disabled = !canSend;
        camBtn.addEventListener('click', () => {
            if (!canSend) return;
            openPromptDialog({
                title: '发送照片描述',
                placeholder: '描述你拍下的画面…',
                confirmText: '发送',
                onConfirm: async (desc) => {
                    if (!desc) return;
                    const res = await session.sendImage(conv.conversationId, desc, { isGroup });
                    if (!res?.ok) { showToast(res?.error?.message || '发送照片失败', true); return; }
                    forceScrollBottomConvId = conv.conversationId;
                    await render();
                },
            });
        });

        const micBtn = btn('', 'yuzi-wa-composer-icon', { 'aria-label': '发送语音' });
        micBtn.append(WA_ICONS.mic());
        micBtn.disabled = !canSend;
        micBtn.addEventListener('click', () => {
            if (!canSend) return;
            openPromptDialog({
                title: '发送语音消息',
                placeholder: '输入语音内容台词…',
                confirmText: '发送语音',
                onConfirm: async (line) => {
                    if (!line) return;
                    const res = await session.sendVoice(conv.conversationId, line, { isGroup });
                    if (!res?.ok) { showToast(res?.error?.message || '发送语音失败', true); return; }
                    forceScrollBottomConvId = conv.conversationId;
                    await render();
                },
            });
        });

        const sendBtn = btn('', 'yuzi-wa-send-circle', { 'aria-label': '发送', 'data-wa-send-btn': '1' });
        sendBtn.append(WA_ICONS.sendPlane());
        sendBtn.disabled = !canSend;

        const stopBtn = btn('', 'yuzi-wa-send-circle is-stop', { 'aria-label': '停止生成', 'data-wa-stop-btn': '1' });
        stopBtn.append(WA_ICONS.stopSquare());
        stopBtn.addEventListener('click', async () => {
            stopBtn.disabled = true;
            const res = await session.stopGeneration(conv.conversationId);
            if (res?.ok === false) showToast(res?.error?.message || '停止生成失败', true);
            await render();
        });

        const batchMode = session.isBatchSendMode();
        const submitBatch = batchMode
            ? session.createBatchSubmitter(conv.conversationId, {
                getQuoteMessageId: () => replyTargetByConv.get(conv.conversationId)?.messageId || '',
                getSendOptions: () => ({ isGroup }),
                onDraftSaved: () => {
                    drafts.delete(conv.conversationId);
                    replyTargetByConv.delete(conv.conversationId);
                    input.value = '';
                },
            })
            : null;

        const batchSendBtn = btn('', 'yuzi-pf-batch-send-btn', { 'aria-label': '发送并请求回复', 'data-wa-batch-send': '1' });
        batchSendBtn.append(WA_ICONS.sendPlane(), document.createTextNode('发送'));
        batchSendBtn.disabled = !canSend;
        batchSendBtn.addEventListener('click', async () => {
            if (!canSend || !submitBatch) return;
            batchSendBtn.disabled = true;
            try {
                const rawDraft = input.value;
                const res = await submitBatch(rawDraft);
                if (res?.ok === false && !['draft-failed', 'stale', 'busy'].includes(res?.status)) {
                    showToast(res?.error?.message || '请求回复失败', true);
                }
                openDrawer = '';
                forceScrollBottomConvId = conv.conversationId;
                await render();
            } catch (err) {
                report(err);
            } finally {
                if (batchSendBtn.isConnected) batchSendBtn.disabled = !canSend;
            }
        });

        const doSend = async () => {
            if (!canSend) return;
            const rawText = input.value;
            if (!asText(rawText)) return;
            const quoted = replyTargetByConv.get(conv.conversationId);
            drafts.delete(conv.conversationId);
            replyTargetByConv.delete(conv.conversationId);
            openDrawer = '';
            input.value = '';
            const res = await session.sendText(conv.conversationId, rawText, {
                quoteMessageId: quoted?.messageId || '',
                isGroup,
            });
            if (!res?.ok) {
                drafts.set(conv.conversationId, rawText);
                if (quoted) replyTargetByConv.set(conv.conversationId, quoted);
                showToast(res?.error?.message || '消息发送失败', true);
                await render();
                return;
            }
            forceScrollBottomConvId = conv.conversationId;
            await render();
        };
        sendBtn.addEventListener('click', () => { void doSend(); });

        const syncComposerRight = () => {
            const hasText = asText(input.value).length > 0;
            rightSlot.replaceChildren();
            if (isRunning) {
                rightSlot.append(stopBtn);
            } else if (batchMode) {
                rightSlot.append(batchSendBtn);
            } else if (hasText) {
                rightSlot.append(sendBtn);
            } else {
                rightSlot.append(camBtn, micBtn);
            }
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

        const hasOpenDrawer = canSend && (openDrawer === 'attach' || openDrawer === 'sticker');
        const composerWrap = el('div', 'yuzi-wa-composer-wrap', { 'data-phone-bottom-bar': '' });
        composerWrap.style.cssText = `flex:0 0 auto;display:flex;flex-direction:column;background:${hasOpenDrawer ? 'var(--yuzi-wa-surface)' : 'var(--yuzi-wa-composer-bg)'};`;
        composerWrap.append(composer);

        // Optional Bottom Drawer (Attach Grid OR User Custom Stickers)
        if (openDrawer === 'attach' && canSend) {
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
                            const res = await session.sendImage(conv.conversationId, v, { isGroup });
                            if (!res?.ok) { showToast(res?.error?.message || '发送照片失败', true); return; }
                            forceScrollBottomConvId = conv.conversationId;
                            await render();
                        },
                    }),
                },
                {
                    label: '视频',
                    color: '#AF52DE',
                    icon: WA_ICONS.video(),
                    onClick: () => openPromptDialog({
                        title: '发送视频消息',
                        placeholder: '描述视频画面内容…',
                        confirmText: '发送',
                        onConfirm: async (v) => {
                            if (!v) return;
                            openDrawer = '';
                            const res = await session.sendVideo(conv.conversationId, v, { isGroup });
                            if (!res?.ok) { showToast(res?.error?.message || '发送视频失败', true); return; }
                            forceScrollBottomConvId = conv.conversationId;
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
                            const res = await session.sendVoice(conv.conversationId, v, { isGroup });
                            if (!res?.ok) { showToast(res?.error?.message || '发送语音失败', true); return; }
                            forceScrollBottomConvId = conv.conversationId;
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
                            const res = await session.sendText(conv.conversationId, `[位置] ${v}`, { isGroup });
                            if (!res?.ok) { showToast(res?.error?.message || '发送位置失败', true); return; }
                            forceScrollBottomConvId = conv.conversationId;
                            await render();
                        },
                    }),
                },
                {
                    label: '表情包',
                    color: '#F59E0B',
                    icon: WA_ICONS.stickerFold(),
                    onClick: () => {
                        openDrawer = '';
                        openStickerSheetForConv(conv);
                    },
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
            composerWrap.append(drawer);
        } else if (openDrawer === 'sticker' && canSend) {
            const drawer = el('div', 'yuzi-wa-drawer', { 'data-wa-sticker-drawer': '1' });

            const drawerHead = el('div', '');
            drawerHead.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;padding:0 2px;';
            const headTitle = el('span', '');
            headTitle.style.cssText = 'font-size:13px;font-weight:600;color:var(--yuzi-wa-text-secondary);';
            headTitle.textContent = '表情包';
            const headManageBtn = btn('上传 / 管理', '', { 'data-wa-sticker-manage-btn': '1' });
            headManageBtn.style.cssText = 'font-size:13px;font-weight:600;color:var(--yuzi-wa-green);';
            headManageBtn.addEventListener('click', () => {
                openDrawer = '';
                openStickerSheetForConv(conv);
            });
            drawerHead.append(headTitle, headManageBtn);

            // Unified Custom Stickers Grid (user's real stickers only)
            const customGrid = el('div', 'yuzi-pf-sticker-grid', { 'data-wa-custom-sticker-grid': '1' });
            const manageTile = btn('', 'yuzi-pf-sticker-cell yuzi-pf-sticker-add', { 'data-wa-open-sticker-sheet': '1' });
            manageTile.append(WA_ICONS.plus(), document.createTextNode('上传 / 管理'));
            manageTile.addEventListener('click', () => {
                openDrawer = '';
                openStickerSheetForConv(conv);
            });
            customGrid.append(manageTile);

            if (!customStickers.length) {
                const emptyTip = el('div', 'yuzi-pf-sticker-empty');
                emptyTip.textContent = '暂无自定义表情，点击「上传 / 管理」添加';
                customGrid.append(emptyTip);
            } else {
                customStickers.forEach((stk) => {
                    const label = asText(stk.description) || '表情';
                    const cell = btn('', 'yuzi-pf-sticker-cell', {
                        title: label,
                        'data-wa-send-custom-sticker': stk.stickerId,
                    });
                    const lb = el('span', 'yuzi-pf-sticker-label');
                    lb.textContent = label;
                    cell.append(lb);
                    mediaCache.bindStickerImage(cell, {
                        stickerId: stk.stickerId,
                        imgClass: 'yuzi-pf-sticker-img',
                        alt: label,
                    });
                    cell.addEventListener('click', async () => {
                        openDrawer = '';
                        const sent = await session.sendSticker(conv.conversationId, stk.stickerId, {
                            description: stk.description || '[表情]',
                            isGroup,
                        });
                        if (!sent?.ok) { showToast(sent?.error?.message || '发送表情失败', true); return; }
                        forceScrollBottomConvId = conv.conversationId;
                        await render();
                    });
                    customGrid.append(cell);
                });
            }

            drawer.append(drawerHead, customGrid);
            composerWrap.append(drawer);
        }

        frag.append(header, canvas, composerWrap);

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
        const selfName = asText(stateData.context.user?.name) || '我';
        const frag = document.createDocumentFragment();

        const openGroupManage = () => openPlatformGroupManageSheet({
            facade,
            conversation: conv,
            samePlatformFriends: stateData.allFriends,
            container: root,
            onUpdated: () => { void render(); },
            onLeft: () => { pageStack.length = 0; void render(); },
            onToast: showToast,
        });

        const header = el('header', 'yuzi-wa-sub-header');
        const backBtn = btn('', 'yuzi-wa-back-btn', { 'aria-label': '返回', 'data-wa-back': '1' });
        backBtn.append(WA_ICONS.back());
        backBtn.addEventListener('click', popPage);
        const hTitle = el('h1', 'yuzi-wa-sub-title');
        hTitle.textContent = isGroup ? '群组信息' : '联系人信息';
        const editBtn = btn(isGroup ? '管理' : '编辑', 'yuzi-wa-sub-right', { 'data-wa-info-edit': '1' });
        editBtn.addEventListener('click', () => {
            if (isGroup) {
                openGroupManage();
                return;
            }
            openPromptDialog({
                title: '修改联系人备注',
                placeholder: '输入名称',
                initialValue: conv.title,
                confirmText: '保存',
                onConfirm: async (val) => {
                    if (!val) return;
                    const res = await facade.intent.updatePrivateProfile?.({
                        conversationId: conv.conversationId,
                        profile: { remark: val },
                    });
                    if (res?.ok === false) {
                        showToast(res?.error?.message || '修改失败', true);
                        return;
                    }
                    showToast('已更新备注');
                    await render();
                },
            });
        });
        header.append(backBtn, hTitle, editBtn);

        const body = createScrollBody(true);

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
        const memberCount = isGroup
            ? asArray(conv.group?.memberIds).length + (conv.group?.selfExited ? 0 : 1)
            : 0;
        if (isGroup) {
            ph.textContent = `群组 · ${memberCount} 位成员`;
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
        const quickActions = isGroup
            ? [
                { label: '群管理', icon: WA_ICONS.user(), onClick: openGroupManage },
                {
                    label: '群转账',
                    icon: WA_ICONS.wallet(),
                    onClick: () => openTransferDialog(conv, {
                        title: `在“${conv.title}”发起群转账`,
                        onSent: () => popPage(),
                    }),
                },
                {
                    label: convPrefs.muted ? '已静音' : '免打扰',
                    icon: convPrefs.muted ? WA_ICONS.bellOff() : WA_ICONS.bell(),
                    onClick: () => {
                        const nextMuted = !convPrefs.muted;
                        patchConvPrefs(activeScopeId, conv.conversationId, { muted: nextMuted });
                        void facade.intent.syncLiveStatusWorldbook?.({});
                        showToast(nextMuted ? '已开启消息免打扰' : '已关闭消息免打扰');
                        void render();
                    },
                },
                {
                    label: convPrefs.favorite ? '已收藏' : '收藏',
                    icon: WA_ICONS.star(convPrefs.favorite),
                    onClick: () => {
                        const nextFav = !convPrefs.favorite;
                        patchConvPrefs(activeScopeId, conv.conversationId, { favorite: nextFav });
                        showToast(nextFav ? '已加入收藏对话' : '已取消收藏');
                        void render();
                    },
                },
            ]
            : [
                { label: '语音', icon: WA_ICONS.phone(), onClick: () => startCall(conv, 'voice', stateData.context.storyTime, selfName) },
                { label: '视频', icon: WA_ICONS.video(), onClick: () => startCall(conv, 'video', stateData.context.storyTime, selfName) },
                {
                    label: '付款',
                    icon: WA_ICONS.wallet(),
                    onClick: () => openTransferDialog(conv, {
                        title: `向 ${conv.title} 转账`,
                        onSent: () => popPage(),
                    }),
                },
                {
                    label: convPrefs.favorite ? '已收藏' : '收藏',
                    icon: WA_ICONS.star(convPrefs.favorite),
                    onClick: () => {
                        const nextFav = !convPrefs.favorite;
                        patchConvPrefs(activeScopeId, conv.conversationId, { favorite: nextFav });
                        showToast(nextFav ? '已加入收藏对话' : '已取消收藏');
                        void render();
                    },
                },
            ];
        quickActions.forEach((tItem) => {
            const tile = btn('', 'yuzi-wa-info-action-tile');
            tile.append(tItem.icon, document.createTextNode(tItem.label));
            tile.addEventListener('click', tItem.onClick);
            tiles.append(tile);
        });
        body.append(tiles);

        // About card (Private only)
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

        const makeRow = (label, value, onClick, { danger = false, attrs = {} } = {}) => {
            const r = btn('', 'yuzi-wa-cell', attrs);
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

        const makeSwitchRow = (label, checked, onChange, attrs = {}) => {
            const row = el('label', 'yuzi-wa-cell', attrs);
            const lb = el('span', 'yuzi-wa-cell-label');
            lb.textContent = label;
            const sw = el('span', 'yuzi-wa-switch');
            const inp = el('input', '', { type: 'checkbox' });
            inp.checked = Boolean(checked);
            inp.addEventListener('change', () => onChange(inp.checked));
            sw.append(inp, el('span', 'yuzi-wa-switch-track'));
            row.append(lb, sw);
            return row;
        };

        // Group 1: Voice / Group Management / Mute / Pin / Wallpaper / Starred / Worldbook / Platform Migration
        const g1 = el('section', 'yuzi-wa-card-group');

        if (!isGroup && asText(conv.personId)) {
            const voiceLabel = asText(conv.voice?.name) || (asText(conv.voiceId) ? '已绑定音色' : '未配置');
            g1.append(makeRow('联系人音色（Fish Audio）', voiceLabel, () => {
                void openPlatformContactVoicePicker({
                    facade,
                    personId: conv.personId,
                    currentVoiceId: conv.voiceId || '',
                    currentVoice: conv.voice || null,
                    onUpdated: () => { void render(); },
                    onToast: showToast,
                });
            }, { attrs: { 'data-wa-contact-voice': '1' } }));
        }

        if (isGroup) {
            g1.append(makeRow('群聊管理（改名/成员/禁言/退群）', `${memberCount} 人`, openGroupManage, {
                attrs: { 'data-wa-info-group-manage': '1' },
            }));
        }

        g1.append(
            makeSwitchRow('消息免打扰', convPrefs.muted, (muted) => {
                patchConvPrefs(activeScopeId, conv.conversationId, { muted });
                void facade.intent.syncLiveStatusWorldbook?.({});
                showToast(muted ? '已开启消息免打扰' : '已关闭消息免打扰');
                void render();
            }, { 'data-wa-toggle-mute': '1' }),
            makeSwitchRow('置顶聊天', convPrefs.pinned, (pinned) => {
                patchConvPrefs(activeScopeId, conv.conversationId, { pinned });
                showToast(pinned ? '已置顶聊天' : '已取消置顶');
                void render();
            }, { 'data-wa-toggle-pin': '1' }),
        );

        const curWp = WA_WALLPAPER_PRESETS.find((p) => p.id === (convPrefs.waWallpaperId || 'doodle'))?.label || '经典涂鸦';
        const infoStarCount = listBookmarks(activeScopeId, WHATSAPP_PLATFORM_ID).length;
        const globalWbEnabled = stateData.globalSettings?.worldbook?.enabled === true;
        const wbLabel = !globalWbEnabled ? '全局未开' : (conv.injection?.enabled ? '已开启' : '已关闭');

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
            makeRow('单会话世界书配置', wbLabel, () => openPlatformWorldbookSheet({
                facade,
                conversation: conv,
                globalWorldbookEnabled: globalWbEnabled,
                container: root,
                onUpdated: () => { void render(); },
                onToast: showToast,
            }), { attrs: { 'data-wa-worldbook-config': '1' } }),
            makeRow('所属通讯软件', 'WhatsApp（可迁移）', () => openActionSheet({
                title: `将“${conv.title}”迁移到其他通讯软件`,
                items: [
                    {
                        label: '迁移到 微信',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WECHAT_PLATFORM_ID });
                            if (res?.ok === false) { showToast(res?.error?.message || '迁移失败', true); return; }
                            pageStack.length = 0;
                            showToast('已迁移到微信');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 LINE',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: LINE_PLATFORM_ID });
                            if (res?.ok === false) { showToast(res?.error?.message || '迁移失败', true); return; }
                            pageStack.length = 0;
                            showToast('已迁移到 LINE');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 KakaoTalk',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: KAKAOTALK_PLATFORM_ID });
                            if (res?.ok === false) { showToast(res?.error?.message || '迁移失败', true); return; }
                            pageStack.length = 0;
                            showToast('已迁移到 KakaoTalk');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 QQ',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: QQ_PLATFORM_ID });
                            if (res?.ok === false) { showToast(res?.error?.message || '迁移失败', true); return; }
                            pageStack.length = 0;
                            showToast('已迁移到 QQ');
                            await render();
                        },
                    },
                ],
            })),
        );
        body.append(g1);

        const g2 = el('section', 'yuzi-wa-card-group');
        g2.append(makeRow(isGroup ? '清空群聊记录' : '清空并删除对话', '', () => openPromptDialog({
            title: isGroup ? `确定清空“${conv.title}”的全部群聊记录？` : `确定删除“${conv.title}”的对话？`,
            placeholder: null,
            confirmText: isGroup ? '清空' : '删除',
            danger: true,
            onConfirm: async () => {
                const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                if (res?.ok === false) {
                    showToast(res?.error?.message || '操作失败', true);
                    return;
                }
                pageStack.length = 0;
                showToast(isGroup ? '已清空群聊记录' : '已删除对话');
                await render();
            },
        }), { danger: true }));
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

        const body = createScrollBody(true);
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
        const l1 = el('span', 'yuzi-wa-cell-label');
        l1.textContent = '姓名';
        const v1 = el('span', 'yuzi-wa-cell-value');
        v1.textContent = selfName;
        row1.append(l1, v1);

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

        const body = createScrollBody(true);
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
                if (item.conversationId) {
                    row.addEventListener('click', () => pushPage({ type: 'chat', conversationId: item.conversationId }));
                }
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
            syncThemeAttribute();

            const current = topPage();
            const existingStream = viewport.querySelector('[data-wa-stream]');
            const existingStreamCid = existingStream?.getAttribute('data-wa-stream') || '';
            const sameChatStream = current?.type === 'chat' && existingStreamCid === current.conversationId;
            const prevScrollTop = sameChatStream ? Number(existingStream.scrollTop) || 0 : 0;
            const wasNearBottom = !sameChatStream
                || (existingStream.scrollHeight - existingStream.scrollTop - existingStream.clientHeight) <= 72;

            // Preserve active composer/search input focus across live refreshes
            const activeEl = document.activeElement;
            const focusedComposer = sameChatStream && activeEl?.matches?.('[data-wa-input="1"]');
            const focusedSearch = !current && activeTab === 'chats' && activeEl?.matches?.('.yuzi-wa-search-input');
            const selectionStart = (focusedComposer || focusedSearch) ? activeEl.selectionStart : null;
            const selectionEnd = (focusedComposer || focusedSearch) ? activeEl.selectionEnd : null;

            cleanupStreamListeners();

            let content;
            if (current?.type === 'chat') content = await renderChatPage(token, current, stateData);
            else if (current?.type === 'info') content = renderInfoPage(current, stateData);
            else if (current?.type === 'profile') content = renderSelfProfilePage(stateData);
            else if (current?.type === 'starred') content = await renderStarredPage();
            else if (activeTab === 'updates') content = renderUpdatesTab(stateData);
            else if (activeTab === 'calls') content = renderCallsTab(stateData);
            else if (activeTab === 'settings') content = renderSettingsTab(stateData);
            else content = renderChatsTab(stateData);

            if (!isActive(token)) return;

            const nextDepth = pageStack.length;
            const nextKey = currentSceneKey();
            const mode = skipNextTransition
                ? 'none'
                : nextDepth > lastDepth
                    ? 'push'
                    : nextDepth < lastDepth
                        ? 'pop'
                        : 'none';
            skipNextTransition = false;

            const prevScene = viewport.querySelector('.yuzi-wa-scene:last-of-type');
            let sameSceneBodyAnchor = null;
            if (prevScene && lastSceneKey) {
                const prevBody = prevScene.querySelector('.yuzi-wa-body');
                if (prevBody) {
                    sceneScrollTops.set(lastSceneKey, prevBody.scrollTop);
                    if (mode === 'none' && nextKey === lastSceneKey) {
                        sameSceneBodyAnchor = captureScrollAnchor(prevBody);
                    }
                }
            }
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
            if (typeof Element !== 'undefined') {
                bindPhoneScrollGuards(nextScene);
            }

            lastDepth = nextDepth;

            // Scroll & focus restoration for chat stream / non-chat body / search
            if (current?.type === 'chat') {
                const nextStream = nextScene.querySelector('[data-wa-stream]');
                const nextInput = nextScene.querySelector('[data-wa-input="1"]');
                const shouldScrollBottom = forceScrollBottomConvId === current.conversationId || wasNearBottom;
                if (forceScrollBottomConvId === current.conversationId) forceScrollBottomConvId = '';
                requestAnimationFrame(() => {
                    if (nextStream?.isConnected) {
                        nextStream.scrollTop = shouldScrollBottom ? nextStream.scrollHeight : prevScrollTop;
                    }
                    if (nextInput?.isConnected) {
                        composerAutoHeight.schedule(nextInput);
                        if (focusedComposer && !hasActiveOverlay() && !nextInput.disabled) {
                            nextInput.focus({ preventScroll: true });
                            if (typeof selectionStart === 'number' && typeof selectionEnd === 'number') {
                                try { nextInput.setSelectionRange(selectionStart, selectionEnd); } catch { /* ignore */ }
                            }
                        }
                    }
                });
            } else {
                const nextBody = nextScene.querySelector('.yuzi-wa-body');
                if (nextBody) {
                    if (mode === 'none' && nextKey === lastSceneKey && sameSceneBodyAnchor) {
                        restoreScrollAnchor(nextBody, sameSceneBodyAnchor);
                    } else if ((mode === 'pop' || nextKey === lastSceneKey) && sceneScrollTops.has(nextKey)) {
                        nextBody.scrollTop = sceneScrollTops.get(nextKey);
                    }
                }
                if (focusedSearch && !hasActiveOverlay()) {
                    const nextSearch = nextScene.querySelector('.yuzi-wa-search-input');
                    if (nextSearch) {
                        nextSearch.focus({ preventScroll: true });
                        if (typeof selectionStart === 'number' && typeof selectionEnd === 'number') {
                            try { nextSearch.setSelectionRange(selectionStart, selectionEnd); } catch { /* ignore */ }
                        }
                    }
                }
            }
            lastSceneKey = nextKey;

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
            if (!pageStack.length || e.button !== 0 || hasActiveOverlay()) return;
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
            syncThemeAttribute();
            viewport = el('div', 'yuzi-wa-viewport');
            bindInteractiveEdgeSwipeBack(viewport);
            root.replaceChildren(viewport);

            unsubscribeSettings?.();
            unsubscribeSettings = subscribePhoneSettingsUpdates((detail) => {
                if (disposed || !root) return;
                if (!detail?.key || detail.key === 'phoneThemeMode') {
                    syncThemeAttribute();
                }
            });
            window.removeEventListener('yuzi-phone-resize-start', closeOverlays);
            window.addEventListener('yuzi-phone-resize-start', closeOverlays);

            const openDirectChat = (cid) => {
                if (!cid || disposed) return;
                activeTab = 'chats';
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
            cleanupStreamListeners();
            composerAutoHeight.cancel();
            closeOverlays();
        },
        reset() {
            syncRuntimeOpenedConversation(false);
            disposeActiveCall();
            session.resetMessages();
            activeTab = 'chats';
            activeFilter = 'all';
            searchQuery = '';
            pageStack.length = 0;
            underlayCache.length = 0;
            lastDepth = 0;
            openDrawer = '';
            cleanupStreamListeners();
            closeOverlays();
            return render();
        },
        destroy() {
            syncRuntimeOpenedConversation(false);
            disposed = true;
            disposeActiveCall();
            session.dispose();
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = null;
            unsubscribeSettings?.();
            unsubscribeSettings = null;
            window.removeEventListener('yuzi-phone-resize-start', closeOverlays);
            cleanupStreamListeners();
            settleReady(false);
            clearTimeout(transitionTimer);
            clearTimeout(toastTimer);
            toastNode?.remove();
            toastNode = null;
            voiceController.destroy();
            imageGenController.destroy();
            closeOverlays();
            composerAutoHeight.dispose();
            mediaCache.dispose();
            root?.classList.remove('yuzi-wa-app');
            root?.removeAttribute('data-yuzi-phone-theme');
            root?.replaceChildren();
            root = null;
            viewport = null;
        },
    });
}
