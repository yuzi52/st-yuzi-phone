import {
    KAKAOTALK_PLATFORM_ID,
    LINE_PLATFORM_ID,
    QQ_PLATFORM_ID,
    WECHAT_PLATFORM_ID,
    WHATSAPP_PLATFORM_ID,
    normalizeMessagingPlatform,
} from '../platforms.js';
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
    stripCallIdSuffix,
} from './platform-chat-core.js';
import {
    createComposerAutoHeightController,
    normalizeComposerSubmission,
    shouldSubmitComposerKey,
} from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings, subscribePhoneSettingsUpdates } from '../../settings.js';
import { bindPhoneScrollGuards } from '../../phone-core/scroll-guards.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import {
    LINE_THEME_PRESETS,
    addKeepMemo,
    getConvPrefs,
    getConversationPresence,
    getGlobalUxSettings,
    getLineThemeId,
    getMessageReactions,
    isMessageBookmarked,
    listBookmarks,
    patchConvPrefs,
    removeBookmarkById,
    setLineThemeId,
    toggleMessageBookmark,
    toggleMessageReaction,
} from './client-store.js';
import {
    getSelfMessageReceiptState,
    isPacingTyping,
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
    openCallTranscriptModal,
    parseCallBubbleMessage,
} from './call-overlay.js';
import { buildSocialFeedStreamNode } from './social-feed.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import {
    buildImageGenButton,
    buildScopedProfileAssetPatch,
    createPlatformImageGenController,
    createPlatformVoiceController,
    hasPlatformAvatarOverride,
    hasPlatformCoverOverride,
    resolvePlatformAvatarAssetId,
    resolvePlatformCoverAssetId,
} from './media-kit.js';
import {
    createCurrencyPicker,
    formatPlatformMoney,
    summarizeTransfersByCurrency,
} from './currency-utils.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const AVATAR_PALETTE = ['#06C755', '#4E8DF5', '#FF7A59', '#9B6BFF', '#20B2AA', '#F59E0B', '#EC4899', '#64748B'];
const COVER_GRADIENTS = [
    'linear-gradient(155deg, #2D5A88 0%, #5B89B8 50%, #9EC1E6 100%)',
    'linear-gradient(155deg, #355C7D 0%, #6C5B7B 50%, #C06C84 100%)',
    'linear-gradient(155deg, #134E5E 0%, #4CA1AF 55%, #71B280 100%)',
    'linear-gradient(155deg, #373B44 0%, #4286F4 100%)',
    'linear-gradient(155deg, #614385 0%, #516395 100%)',
];
const LINE_REACTIONS = Object.freeze(['👍', '❤️', '😆', '😮', '😢', '😡']);
const LINE_STATUS_PRESETS = Object.freeze([
    '工作加油中', '在东京散步', '想吃拉面', '听歌放空', '今天好困', '努力营业中',
]);

const asText = (value) => String(value ?? '').trim();
const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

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

const LN_ICONS = Object.freeze({
    tabHome: (active) => svgIcon(
        active
            ? [{ d: 'M3.5 10.6 12 3.8l8.5 6.8V20a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a1 1 0 0 0-1-1h-3a1 1 0 0 0-1 1v5.5H5A1.5 1.5 0 0 1 3.5 20v-9.4Z', fill: 'currentColor', stroke: 'none' }]
            : [{ d: 'M4 10.5 12 4l8 6.5V19.5a1.5 1.5 0 0 1-1.5 1.5h-4.2v-5.2a.8.8 0 0 0-.8-.8h-3a.8.8 0 0 0-.8.8V21H5.5A1.5 1.5 0 0 1 4 19.5v-9Z' }],
    ),
    tabChats: (active) => svgIcon(
        active
            ? [{ d: 'M12 3.8c-5 0-9 3.25-9 7.25 0 2.3 1.35 4.35 3.45 5.65l-.75 3.1 3.2-1.6c1 .28 2.02.45 3.1.45 5 0 9-3.25 9-7.6S17 3.8 12 3.8Z', fill: 'currentColor', stroke: 'none' }]
            : [{ d: 'M12 4.2c-4.7 0-8.5 3-8.5 6.8 0 2.15 1.25 4.1 3.25 5.3l-.7 2.85 3-1.5c.95.28 1.95.42 2.95.42 4.7 0 8.5-3.05 8.5-7.07S16.7 4.2 12 4.2Z' }],
    ),
    tabVoom: (active) => svgIcon(
        active
            ? [
                { tag: 'rect', x: '4', y: '4', width: '16', height: '16', rx: '4', fill: 'currentColor', stroke: 'none' },
                { d: 'm10 8.8 5.5 3.2-5.5 3.2V8.8Z', fill: 'var(--yuzi-ln-tabbar-bg)', stroke: 'none' },
            ]
            : [
                { tag: 'rect', x: '4.2', y: '4.2', width: '15.6', height: '15.6', rx: '3.6' },
                { d: 'm10.2 9 4.8 3-4.8 3V9Z', fill: 'currentColor', stroke: 'none' },
            ],
    ),
    tabWallet: (active) => svgIcon(
        active
            ? [
                { tag: 'rect', x: '3.5', y: '5.5', width: '17', height: '13', rx: '3', fill: 'currentColor', stroke: 'none' },
                { tag: 'circle', cx: '16.2', cy: '12', r: '1.6', fill: 'var(--yuzi-ln-tabbar-bg)', stroke: 'none' },
            ]
            : [
                { tag: 'rect', x: '3.8', y: '5.8', width: '16.4', height: '12.4', rx: '2.6' },
                { d: 'M14.5 9.8h5.7v4.4h-5.7a2.2 2.2 0 0 1 0-4.4Z' },
            ],
    ),
    back: () => svgIcon([{ d: 'M15.2 5 8.2 12l7 7' }], { strokeWidth: '2.1' }),
    chevronRight: () => svgIcon([{ d: 'm9.2 6.2 5.8 5.8-5.8 5.8' }], { strokeWidth: '1.8' }),
    chevronDown: () => svgIcon([{ d: 'm6.5 9.2 5.5 5.6 5.5-5.6' }], { strokeWidth: '1.8' }),
    search: () => svgIcon([{ tag: 'circle', cx: '10.8', cy: '10.8', r: '6.5' }, { d: 'm19 19-3.6-3.6' }]),
    phone: () => svgIcon([{ d: 'M6.6 4.5h2.6l1.2 3.7-1.7 1.3a11.5 11.5 0 0 0 5.8 5.8l1.3-1.7 3.7 1.2v2.6a1.5 1.5 0 0 1-1.6 1.5A14.4 14.4 0 0 1 5.1 6.1 1.5 1.5 0 0 1 6.6 4.5Z' }]),
    video: () => svgIcon([{ tag: 'rect', x: '3', y: '6.5', width: '13', height: '11', rx: '2.2' }, { d: 'm16 10.5 5-3v9l-5-3Z' }]),
    hamburger: () => svgIcon([{ d: 'M4.5 7h15M4.5 12h15M4.5 17h15' }], { strokeWidth: '1.9' }),
    bell: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 1 1 11 0c0 4.5 1.7 5.8 1.7 5.8H4.8S6.5 14.5 6.5 10Z' }, { d: 'M10 19a2 2 0 0 0 4 0' }]),
    bellOff: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 0 1 9.4-3.9M17.5 10c0 3 .8 4.6 1.4 5.4M4.8 15.8h10.8M10 19a2 2 0 0 0 4 0M4 4l16 16' }]),
    addUser: () => svgIcon([{ tag: 'circle', cx: '9.5', cy: '8', r: '3.2' }, { d: 'M3.5 19.5c.7-3 3-4.8 6-4.8s5.3 1.8 6 4.8' }, { d: 'M18.5 8v5M16 10.5h5' }]),
    users: () => svgIcon([
        { tag: 'circle', cx: '9', cy: '8.2', r: '3' },
        { d: 'M3.5 19c.6-2.9 2.7-4.5 5.5-4.5s4.9 1.6 5.5 4.5' },
        { tag: 'circle', cx: '16.5', cy: '9.2', r: '2.3' },
        { d: 'M15.8 14.8c2 .3 3.7 1.6 4.4 4.2' },
    ]),
    newChat: () => svgIcon([{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5Z' }, { d: 'M12 8.4v5.2M9.4 11h5.2' }]),
    moreDots: () => svgIcon([
        { tag: 'circle', cx: '6', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '12', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '18', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' },
    ]),
    gear: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '3.1' }, { d: 'M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5' }]),
    plus: () => svgIcon([{ d: 'M12 5v14M5 12h14' }], { strokeWidth: '2' }),
    camera: () => svgIcon([{ d: 'M4 8.5h3l1.4-2h7.2l1.4 2h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5Z' }, { tag: 'circle', cx: '12', cy: '13.5', r: '3' }]),
    gallery: () => svgIcon([{ tag: 'rect', x: '3.5', y: '5.2', width: '17', height: '13.6', rx: '2.2' }, { tag: 'circle', cx: '8.4', cy: '9.6', r: '1.3' }, { d: 'm4.6 16.6 4.4-4.2 3.1 3 2.4-2.2 4.9 4.4' }]),
    smiley: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.8' }, { tag: 'circle', cx: '9.2', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '14.8', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { d: 'M8.5 14.3a3.9 3.9 0 0 0 7 0' }]),
    mic: () => svgIcon([{ tag: 'rect', x: '9', y: '4', width: '6', height: '10', rx: '3' }, { d: 'M6 11.5a6 6 0 0 0 12 0M12 17.5v3M9 20.5h6' }]),
    sendPlane: () => svgIcon([{ d: 'M3.5 11.5 20.4 4.2a.6.6 0 0 1 .8.75L15.6 20.3a.6.6 0 0 1-1.08.08l-3.1-5.4-5.4-3.1a.6.6 0 0 1 .08-1.08Z', fill: 'currentColor', stroke: 'none' }]),
    stopSquare: () => svgIcon([{ tag: 'rect', x: '6', y: '6', width: '12', height: '12', rx: '2.4', fill: 'currentColor', stroke: 'none' }]),
    play: () => svgIcon([{ d: 'm8 6 10 6-10 6V6Z', fill: 'currentColor', stroke: 'none' }]),
    close: () => svgIcon([{ d: 'M6 6l12 12M18 6 6 18' }], { strokeWidth: '2' }),
    star: (filled) => svgIcon([{ d: 'm12 3.8 2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8L12 3.8Z', fill: filled ? '#FBBF24' : 'none', stroke: filled ? '#FBBF24' : 'currentColor' }]),
    pin: () => svgIcon([{ d: 'M14.5 4.5 19.5 9.5l-2 2-2.2-.6-3.8 3.8.6 2.3-1.4 1.4-3.5-3.5L4 18l3.1-3.2-3.5-3.5 1.4-1.4 2.3.6 3.8-3.8-.6-2.2 2-2Z' }]),
    location: () => svgIcon([{ d: 'M12 20.5s6.5-5.6 6.5-10.3a6.5 6.5 0 1 0-13 0c0 4.7 6.5 10.3 6.5 10.3Z' }, { tag: 'circle', cx: '12', cy: '10.2', r: '2.2' }]),
    transfer: () => svgIcon([{ d: 'M7 9.5h10l-2.6-2.6M17 14.5H7l2.6 2.6' }], { strokeWidth: '2' }),
    keep: () => svgIcon([{ d: 'M6.5 4.5h11a1.5 1.5 0 0 1 1.5 1.5v14l-7-4-7 4V6a1.5 1.5 0 0 1 1.5-1.5Z' }]),
    spark: () => svgIcon([{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3Z' }]),
    reply: () => svgIcon([{ d: 'M9 7 4 12l5 5M4 12h10.5a5 5 0 0 1 5 5v1' }]),
    copy: () => svgIcon([{ tag: 'rect', x: '8', y: '8', width: '11', height: '12', rx: '1.6' }, { d: 'M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15' }]),
    edit: () => svgIcon([{ d: 'M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4L16.5 4.5Z' }]),
    undo: () => svgIcon([{ d: 'M9 7 4 12l5 5M4 12h10a5 5 0 0 1 0 10h-2' }]),
    select: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.5' }, { d: 'm8.5 12 2.4 2.4L15.6 9.6' }]),
    trash: () => svgIcon([{ d: 'M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12' }]),
    refresh: () => svgIcon([{ d: 'M20 12a8 8 0 1 1-2.3-5.6L20 8.5M20 4v4.5h-4.5' }]),
    check: () => svgIcon([{ d: 'm5 12.5 4.5 4.5L19 7.5' }], { strokeWidth: '2.1' }),
});

function colorForName(name) {
    const s = asText(name) || 'L';
    let h = 0;
    for (let i = 0; i < s.length; i += 1) h = ((h << 5) - h) + s.charCodeAt(i);
    return AVATAR_PALETTE[Math.abs(h) % AVATAR_PALETTE.length];
}

function coverForName(name) {
    const s = asText(name) || 'L';
    let h = 0;
    for (let i = 0; i < s.length; i += 1) h = ((h << 5) - h) + s.charCodeAt(i);
    return COVER_GRADIENTS[Math.abs(h) % COVER_GRADIENTS.length];
}

function initialChar(name) {
    return Array.from(asText(name) || 'L')[0];
}

function lineIdFor(name, id = '') {
    const seed = asText(id) || asText(name) || 'line';
    let h = 5381;
    for (let i = 0; i < seed.length; i += 1) h = ((h << 5) + h) ^ seed.charCodeAt(i);
    return `line_${(h >>> 0).toString(36).slice(0, 7)}`;
}

function parseStoryTime(value) {
    const text = asText(value);
    if (!text) return null;
    const m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2}))?/);
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0));
}

function storyDayKey(value) {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
}

function formatClock(value) {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function formatDateBadge(value, currentStoryTime = '') {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return asText(value);
    const d = new Date(ts);
    const cur = parseStoryTime(currentStoryTime);
    if (Number.isFinite(cur)) {
        const curDay = Math.floor(cur / 86400000);
        const msgDay = Math.floor(ts / 86400000);
        if (curDay === msgDay) return '今天';
        if (curDay - msgDay === 1) return '昨天';
    }
    const wk = ['日', '一', '二', '三', '四', '五', '六'][d.getUTCDay()];
    return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 (${wk})`;
}

function formatListTime(value, currentStoryTime = '') {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return '';
    const cur = parseStoryTime(currentStoryTime);
    if (Number.isFinite(cur)) {
        const curDay = Math.floor(cur / 86400000);
        const msgDay = Math.floor(ts / 86400000);
        if (curDay === msgDay) return formatClock(value);
        if (curDay - msgDay === 1) return '昨天';
    }
    const d = new Date(ts);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function cleanMessagePreview(message) {
    if (!message) return '';
    const type = asText(message.type);
    if (type === 'voice') return '[语音]';
    if (type === 'image') return '[图片]';
    if (type === 'video') return '[视频]';
    if (type === 'sticker') return asText(message.content) || '[表情]';
    if (type === 'recalled') return '撤回了一条消息';
    if (type === 'transfer') return `[LINE Pay] ${asText(message.transfer?.note) || '转账消息'}`;
    const callInfo = parseCallBubbleMessage(message.content);
    if (callInfo) return `[${callInfo.label} · ${callInfo.detail}]`;
    return stripCallIdSuffix(asText(message.content));
}

function voiceDurationLabel(message) {
    const ms = Number(message?.voice?.durationMs);
    let sec;
    if (Number.isFinite(ms) && ms > 0) sec = Math.max(1, Math.min(59, Math.round(ms / 1000)));
    else sec = Math.max(2, Math.min(59, Math.ceil(parseQQVoiceText(asText(message?.content)).displayText.length / 4)));
    return `0:${String(sec).padStart(2, '0')}`;
}

function formatMoney(amount, currency = '日元') {
    return formatPlatformMoney(amount, currency, '日元');
}

function currentLineThemeLabel(scopeId) {
    const id = getLineThemeId(scopeId);
    const preset = LINE_THEME_PRESETS.find((t) => t.id === id);
    return preset ? preset.label : '经典 LINE 天蓝';
}

/**
 * 1:1 iOS LINE 14/15 App running on the shared QQ v2 Facade/Repository engine
 * and unified `./platform-chat-core.js` messaging core.
 */
export function createLineApp({
    facade,
    shell = {},
    onError = () => {},
    getSettings = getPhoneSettings,
    isVisible = () => true,
    isCurrent = () => true,
    onDeferredRender = () => {},
} = {}) {
    if (!facade?.query || !facade?.intent) throw new TypeError('LINE App needs an injected Facade');

    let root = null;
    let viewport = null;
    let disposed = false;
    let renderEpoch = 0;
    let resolveReady;
    const ready = new Promise((resolve) => { resolveReady = resolve; });
    const settleReady = (ok) => { resolveReady?.(ok); resolveReady = null; };

    let activeTab = 'chats'; // 'home' | 'chats' | 'voom' | 'wallet'
    let activeFolder = 'all'; // 'all' | 'friends' | 'groups' | 'unread'
    const pageStack = [];
    const underlayStack = [];
    let skipNextTransition = false;
    let searchQuery = '';
    let inChatSearchOpen = false;
    let inChatSearchQuery = '';
    let activeDrawer = ''; // '' | 'plus' | 'sticker'
    let animateDrawerNext = false;
    let toolsExpandedWhileTyping = false;
    let swipedState = { id: '', dir: '' };
    let activeProfileSheet = null;
    let activeProfileSheetDispose = null;
    let pendingProfileCloseDispose = null;
    let profileSheetCloseTimer = null;
    let activeCallHandle = null;
    let toastTimer = null;
    let transitionTimer = null;
    let refreshTimer = null;
    let pendingReloadChat = false;
    let pendingScrollRestore = null;
    let forceScrollBottomNext = false;
    let lastNavDepth = 0;
    let lastSceneKey = '';
    let selfStatus = '';
    let activeScopeId = '';
    let unsubscribeNotifOpen = null;
    let unsubscribeSettings = null;
    let unbindStreamScroll = null;
    const bubbleCleanupFns = [];
    const activeLayerDisposers = new Set();
    const activeLayerElements = new Set();

    const collapsedGroups = new Set();
    const localUnreadOverrides = new Map();
    const expandedTranscripts = new Set();
    const drafts = new Map();
    const quoteDrafts = new Map();
    const selectedMessages = new Map();
    const selectionModeIds = new Set();
    const sceneScrollTops = new Map();
    const mediaCache = createPlatformMediaCache(facade);
    const batchSubmitters = new Map();
    const composerAutoHeight = createComposerAutoHeightController();

    const topPage = () => pageStack[pageStack.length - 1] || null;
    const currentSceneKey = () => {
        const top = topPage();
        return top ? `${pageStack.length}:${top.type}:${top.conversationId || ''}` : `tab:${activeTab}`;
    };
    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;

    function scheduleCoalescedRefresh(event = {}) {
        if (disposed || !viewport || !isCurrent()) return;
        if (!isVisible()) {
            onDeferredRender();
            return;
        }
        if (event?.source === 'facade') {
            pendingReloadChat = true;
        }
        if (refreshTimer !== null) return;
        refreshTimer = setTimeout(async () => {
            refreshTimer = null;
            if (disposed || !isCurrent() || !isVisible()) return;
            const shouldReload = pendingReloadChat;
            pendingReloadChat = false;
            const current = topPage();
            if (shouldReload && current?.type === 'chat' && current.conversationId) {
                try {
                    await session.loadMessages(current.conversationId, { retain: true });
                } catch { /* isolate transient reload error */ }
            }
            if (!disposed && isCurrent() && isVisible()) {
                await render();
            }
        }, 24);
    }

    const session = createPlatformSessionController({
        facade,
        platform: LINE_PLATFORM_ID,
        onRefresh: scheduleCoalescedRefresh,
    });

    function getCurrentThemeMode() {
        return getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light';
    }

    function syncPhoneTheme() {
        if (disposed || !root) return;
        const themeMode = getCurrentThemeMode();
        if (root.getAttribute('data-yuzi-phone-theme') !== themeMode) {
            root.setAttribute('data-yuzi-phone-theme', themeMode);
        }
        for (const layerEl of activeLayerElements) {
            if (layerEl?.getAttribute?.('data-yuzi-phone-theme') !== themeMode) {
                layerEl?.setAttribute?.('data-yuzi-phone-theme', themeMode);
            }
        }
    }

    function createLineBody(isGrouped = false) {
        const body = el('main', isGrouped ? 'yuzi-ln-body is-grouped phone-app-body' : 'yuzi-ln-body phone-app-body');
        body.style.padding = '0';
        body.style.color = 'var(--yuzi-ln-text)';
        return body;
    }

    function showToast(text, isError = false) {
        if (disposed) return;
        const message = asText(text);
        if (!message) return;
        if (typeof shell?.showToast === 'function') {
            shell.showToast(message, isError);
            return;
        }
        if (!root) return;
        root.querySelector('.yuzi-ln-toast')?.remove();
        clearTimeout(toastTimer);
        const node = el('div', 'yuzi-ln-toast');
        node.textContent = message;
        root.append(node);
        toastTimer = setTimeout(() => node.remove(), 1800);
    }

    function reportError(err) {
        showToast(err?.message || '操作失败，请重试', true);
        try { onError(err); } catch {}
    }

    const voiceController = createPlatformVoiceController({
        facade,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) void render(); },
        onToast: showToast,
        reportError,
    });

    const imageGenController = createPlatformImageGenController({
        facade,
        getSettings,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) void render(); },
        onSuccess: async ({ conversationId }) => {
            if (conversationId) await reloadChat(conversationId);
            else await render();
        },
        onToast: showToast,
        reportError,
    });

    function stopAudio() {
        voiceController.stop();
    }

    function cleanupBubbleListeners() {
        while (bubbleCleanupFns.length) {
            const unbind = bubbleCleanupFns.pop();
            try { unbind?.(); } catch {}
        }
    }

    function cleanupStreamBindings() {
        if (typeof unbindStreamScroll === 'function') {
            try { unbindStreamScroll(); } catch {}
            unbindStreamScroll = null;
        }
        cleanupBubbleListeners();
    }

    function effectiveUnreadCount(conv) {
        const base = Number(conv.unreadCount) || 0;
        if (localUnreadOverrides.get(conv.conversationId) === true) return Math.max(1, base);
        if (localUnreadOverrides.get(conv.conversationId) === false) return 0;
        return base;
    }

    function renderAvatar(personOrConv, sizeClass = '') {
        if (personOrConv?.kind === 'group') {
            const wrap = el('div', `yuzi-ln-avatar is-group-mosaic ${sizeClass}`.trim());
            const members = asArray(personOrConv.group?.members).slice(0, 4);
            const slots = members.length ? members : [{ formalName: personOrConv.title || '群' }];
            slots.forEach((m) => {
                const cell = el('span', 'yuzi-ln-avatar-mosaic-cell');
                cell.style.background = colorForName(m.formalName || m.name);
                cell.textContent = initialChar(m.formalName || m.name);
                const assetId = resolvePlatformAvatarAssetId(m, LINE_PLATFORM_ID);
                const directUrl = asText(m?.avatarUrl);
                if (assetId || directUrl) {
                    mediaCache.bindMediaImage(cell, { assetId, directUrl, alt: '' });
                }
                wrap.append(cell);
            });
            return wrap;
        }
        const name = asText(personOrConv?.formalName || personOrConv?.title || personOrConv?.name || 'L');
        const node = el('div', `yuzi-ln-avatar ${sizeClass}`.trim());
        node.style.background = colorForName(name);
        node.textContent = initialChar(name);
        const assetId = resolvePlatformAvatarAssetId(personOrConv, LINE_PLATFORM_ID);
        const directUrl = asText(personOrConv?.avatarUrl);
        if (assetId || directUrl) {
            mediaCache.bindMediaImage(node, { assetId, directUrl, alt: '' });
        }
        return node;
    }

    async function fetchLineState() {
        const state = await session.loadState();
        let context = asObject(state.context);
        if (!context.scopeId && typeof facade.query.currentContext === 'function') {
            const ctxRes = await facade.query.currentContext();
            context = asObject(ctxRes?.context);
        }
        if (state.scopeId || context.scopeId) {
            activeScopeId = asText(state.scopeId || context.scopeId);
        }
        // Strictly filter LINE conversations and NEVER attach AI assistant
        const lineConversations = asArray(state.conversations).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === LINE_PLATFORM_ID && !c.assistantCharacterId,
        );
        const allFriends = asArray(state.allFriends).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === LINE_PLATFORM_ID && !c.assistantCharacterId,
        );
        const selfProfile = asObject(state.currentProfile);
        const globalSettings = asObject(state.globalSettings);
        const totalUnread = lineConversations.reduce((sum, c) => sum + effectiveUnreadCount(c), 0);
        return {
            lineConversations,
            allFriends,
            context,
            selfProfile,
            globalSettings,
            totalUnread,
            scopeId: activeScopeId,
        };
    }

    function formatConversationPreview(conv) {
        return session.formatCleanPreview(conv, activeScopeId);
    }

    function resolvePersonNameForConv(conv, personId) {
        const cleanId = asText(personId);
        if (!cleanId) return '';
        if (conv?.kind === 'group') {
            const member = asArray(conv.group?.members).find((m) => m.personId === cleanId);
            if (member) return asText(member.formalName || member.name);
        } else if (conv?.personId === cleanId) {
            return asText(conv.remark || conv.formalName || conv.title);
        }
        return '';
    }

    function trackOverlay(disposeFn) {
        if (typeof disposeFn !== 'function') return () => {};
        let disposedLocally = false;
        const wrapped = () => {
            if (disposedLocally) return;
            disposedLocally = true;
            activeLayerDisposers.delete(wrapped);
            try { disposeFn(); } catch { /* isolate overlay cleanup */ }
        };
        activeLayerDisposers.add(wrapped);
        return wrapped;
    }

    function mountTrackedOverlay(element, options = {}) {
        if (!element) return () => {};
        element.setAttribute?.('data-yuzi-phone-theme', getCurrentThemeMode());
        activeLayerElements.add(element);
        const userOnClose = options.onClose;
        let trackedClose = () => {};
        const dispose = mountPlatformTemporaryOverlay(element, {
            ...options,
            onClose: () => {
                activeLayerElements.delete(element);
                activeLayerDisposers.delete(trackedClose);
                userOnClose?.();
            },
        });
        trackedClose = trackOverlay(dispose);
        return trackedClose;
    }

    function closeOverlays() {
        for (const dispose of [...activeLayerDisposers]) {
            dispose();
        }
        activeLayerDisposers.clear();
        root?.querySelectorAll('.is-menu-target').forEach((n) => n.classList.remove('is-menu-target'));
    }

    function flushPendingProfileDismiss() {
        if (profileSheetCloseTimer !== null) {
            clearTimeout(profileSheetCloseTimer);
            profileSheetCloseTimer = null;
        }
        if (pendingProfileCloseDispose) {
            const finish = pendingProfileCloseDispose;
            pendingProfileCloseDispose = null;
            finish();
        }
    }

    function dismissProfileSheet(instant = false) {
        flushPendingProfileDismiss();
        if (!activeProfileSheet) return;
        const sheet = activeProfileSheet;
        const dispose = activeProfileSheetDispose;
        activeProfileSheet = null;
        activeProfileSheetDispose = null;
        root?.removeAttribute('data-ln-cover-open');
        if (instant) {
            dispose?.();
            return;
        }
        pendingProfileCloseDispose = dispose;
        sheet.classList.add('is-closing');
        profileSheetCloseTimer = setTimeout(() => {
            profileSheetCloseTimer = null;
            const finish = pendingProfileCloseDispose;
            pendingProfileCloseDispose = null;
            finish?.();
        }, 220);
    }

    function openImageLightbox(url, title = '图片预览') {
        if (!url || !root || disposed) return;
        const closeViewer = openPlatformMediaViewer({
            url,
            title,
            kind: 'image',
            container: root,
            fallbackHost: root,
            onToast: showToast,
        });
        if (typeof closeViewer === 'function') {
            trackOverlay(closeViewer);
        }
    }

    function openDialog({ title, bodyEl, confirmText = '确定', cancelText = '取消', danger = false, onConfirm }) {
        closeOverlays();
        if (!root) return;
        const backdrop = el('div', 'yuzi-ln-modal-backdrop');
        const dialog = el('div', 'yuzi-ln-dialog', { role: 'dialog', 'aria-label': title });
        const body = el('div', 'yuzi-ln-dialog-body');
        const heading = el('h3', 'yuzi-ln-dialog-title');
        heading.textContent = title;
        body.append(heading);
        if (bodyEl) body.append(bodyEl);
        const actions = el('div', 'yuzi-ln-dialog-actions');
        const cancelBtn = btn(cancelText, 'yuzi-ln-dialog-btn');
        const okBtn = btn(confirmText, `yuzi-ln-dialog-btn ${danger ? 'is-danger' : 'is-confirm'}`);
        actions.append(cancelBtn, okBtn);
        dialog.append(body, actions);
        backdrop.append(dialog);
        const closeDialog = mountTrackedOverlay(backdrop, {
            layerClass: 'yuzi-ln-layer',
            fallbackHost: root,
            closeOnEscape: true,
        });
        cancelBtn.addEventListener('click', closeDialog);
        okBtn.addEventListener('click', async () => {
            okBtn.disabled = true;
            try {
                const keep = await onConfirm?.();
                if (keep !== true) closeDialog();
            } catch (err) {
                reportError(err);
            } finally {
                okBtn.disabled = false;
            }
        });
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeDialog(); });
        const firstInput = dialog.querySelector('input, textarea');
        if (firstInput) setTimeout(() => firstInput.focus(), 20);
    }

    function openActionSheet({ title = '', items = [] }) {
        closeOverlays();
        if (!root) return;
        const backdrop = el('div', 'yuzi-ln-sheet-backdrop', { 'data-ln-action-sheet': '1' });
        const sheet = el('div', 'yuzi-ln-action-sheet');
        let dismissTimer = null;
        let closeSheet = () => {};
        const dismiss = () => {
            if (sheet.classList.contains('is-closing')) return;
            sheet.classList.add('is-closing');
            dismissTimer = setTimeout(() => {
                dismissTimer = null;
                closeSheet();
            }, 190);
        };
        if (title) {
            const head = el('div', 'yuzi-ln-action-sheet-title');
            head.textContent = title;
            sheet.append(head);
        }
        items.filter(Boolean).forEach((item) => {
            const b = btn(item.label, `yuzi-ln-action-sheet-btn${item.danger ? ' is-danger' : ''}`, item.attrs || {});
            b.addEventListener('click', () => {
                closeSheet();
                void Promise.resolve(item.onSelect?.()).catch(reportError);
            });
            sheet.append(b);
        });
        const gap = el('div', 'yuzi-ln-action-sheet-gap');
        const cancelBtn = btn('取消', 'yuzi-ln-action-sheet-btn');
        cancelBtn.addEventListener('click', dismiss);
        sheet.append(gap, cancelBtn);
        backdrop.append(sheet);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) dismiss(); });
        closeSheet = mountTrackedOverlay(backdrop, {
            layerClass: 'yuzi-ln-layer',
            fallbackHost: root,
            closeOnEscape: true,
            onClose: () => {
                if (dismissTimer !== null) {
                    clearTimeout(dismissTimer);
                    dismissTimer = null;
                }
            },
        });
    }

    function startPlatformCall(conv, mode, stateData = null) {
        if (!conv || conv.kind === 'group') {
            showToast('群聊暂不支持发起单人通话');
            return;
        }
        activeCallHandle?.dispose?.();
        activeCallHandle = openPlatformCall({
            facade,
            scopeId: activeScopeId,
            platform: LINE_PLATFORM_ID,
            conversation: conv,
            hostEl: root,
            mode: mode === 'video' ? 'video' : 'voice',
            selfName: asText(stateData?.context?.user?.name) || '我',
            storyTime: asText(stateData?.context?.storyTime),
            renderAvatar: (target) => renderAvatar(target, 'is-profile'),
            onFinished: () => {
                activeCallHandle = null;
                if (topPage()?.type === 'chat' && topPage()?.conversationId === conv.conversationId) {
                    forceScrollBottomNext = true;
                    void reloadChat(conv.conversationId);
                } else {
                    void render();
                }
            },
            onToast: showToast,
        });
    }

    async function applyProfileAssetPatch({ owner, conversationId = '', fieldName, assetId, scope = 'shared' }) {
        const profile = buildScopedProfileAssetPatch({
            fieldName,
            assetId: asText(assetId),
            platform: LINE_PLATFORM_ID,
            scope,
        });
        let res;
        if (owner === 'current') res = await facade.intent.updateCurrentProfile?.({ profile });
        else if (owner === 'group') res = await facade.intent.updateGroupProfile?.({ conversationId, profile });
        else res = await facade.intent.updatePrivateProfile?.({ conversationId, profile });
        if (!res?.ok) throw new Error(res?.error?.message || '更新失败');
        if (assetId) await mediaCache.loadMedia(assetId);
        const label = fieldName === 'backgroundAssetId'
            ? '聊天背景'
            : fieldName === 'profileBackgroundAssetId'
                ? '封面背景'
                : '头像';
        if (scope === 'clear-platform') {
            showToast(`已恢复使用共用${label}`);
        } else if (assetId) {
            showToast(fieldName === 'backgroundAssetId'
                ? '聊天背景已更新'
                : scope === 'platform'
                    ? `${label}已更新（仅在 LINE 生效）`
                    : `${label}已更新（全部软件共用）`);
        } else {
            showToast(fieldName === 'backgroundAssetId' ? '已恢复默认背景' : `已恢复默认${label}`);
        }
        await render();
    }

    function pickScopeAndApply({ owner, conversationId = '', fieldName, assetId, onUpdated = null }) {
        if (fieldName === 'backgroundAssetId') {
            return applyProfileAssetPatch({ owner, conversationId, fieldName, assetId, scope: 'shared' })
                .then(() => onUpdated?.(assetId));
        }
        const label = fieldName === 'profileBackgroundAssetId' ? '封面' : '头像';
        openActionSheet({
            title: `选择${label}生效范围`,
            items: [
                {
                    label: '仅在 LINE 使用',
                    attrs: { 'data-ln-scope-platform': fieldName },
                    onSelect: async () => {
                        await applyProfileAssetPatch({ owner, conversationId, fieldName, assetId, scope: 'platform' });
                        onUpdated?.(assetId);
                    },
                },
                {
                    label: '全部软件共用（同步到 5 个软件）',
                    attrs: { 'data-ln-scope-shared': fieldName },
                    onSelect: async () => {
                        await applyProfileAssetPatch({ owner, conversationId, fieldName, assetId, scope: 'shared' });
                        onUpdated?.(assetId);
                    },
                },
            ],
        });
        return undefined;
    }

    async function openImageLibraryModal({ title, library, selectedAssetId = '', onSelect }) {
        closeOverlays();
        if (!root || disposed) return;
        const closePicker = await openPlatformMediaLibraryPicker({
            facade,
            mediaCache,
            library,
            title,
            selectedAssetId,
            layerClass: 'yuzi-ln-layer',
            dialogClass: 'yuzi-ln-dialog',
            gridClass: 'yuzi-ln-library-grid',
            itemClass: library !== 'avatar' ? 'yuzi-ln-library-item is-square' : 'yuzi-ln-library-item',
            cancelClass: 'yuzi-ln-dialog-btn',
            fallbackHost: root,
            onSelect: (assetId) => Promise.resolve(onSelect?.(assetId)).catch(reportError),
            onToast: showToast,
        });
        if (typeof closePicker !== 'function') return;
        if (disposed) {
            closePicker();
            return;
        }
        trackOverlay(closePicker);
    }

    function openProfileMediaSheet({
        title,
        owner,
        conversationId = '',
        fieldName = 'avatarAssetId',
        mediaKind = 'avatar',
        library = 'avatar',
        currentAssetId = '',
        currentUrl = '',
        hasOverride = false,
        onUpdated = null,
    }) {
        const isAvatar = fieldName === 'avatarAssetId';
        const isCover = fieldName === 'profileBackgroundAssetId';
        const label = isAvatar ? '头像' : isCover ? '封面' : '聊天背景';
        const hasImage = Boolean(asText(currentAssetId) || asText(currentUrl));
        const items = [];
        if ((isAvatar || isCover) && hasImage) {
            items.push({
                label: '查看原图',
                onSelect: async () => {
                    const url = asText(currentAssetId) ? await mediaCache.loadMedia(currentAssetId) : asText(currentUrl);
                    if (url && !disposed) openImageLightbox(url, isCover ? '封面预览' : '头像预览');
                },
            });
        }
        const commitScoped = (assetId) => pickScopeAndApply({ owner, conversationId, fieldName, assetId, onUpdated });
        if (typeof facade.intent.saveMedia === 'function') {
            items.push({
                label: '从相册选择',
                attrs: { 'data-ln-pick-local': fieldName },
                onSelect: () => {
                    pickImageFiles(async ([selected]) => {
                        if (!selected?.file || disposed) return;
                        try {
                            const blob = selected.file;
                            const saved = await facade.intent.saveMedia({
                                media: {
                                    kind: mediaKind,
                                    ...(conversationId ? { conversationId } : {}),
                                    mimeType: blob.type || 'image/png',
                                    blob,
                                },
                            });
                            if (!saved?.ok || !saved.media?.assetId) throw new Error(saved?.error?.message || '图片保存失败');
                            await commitScoped(saved.media.assetId);
                        } catch (err) {
                            reportError(err);
                        }
                    }, {
                        multiple: false,
                        maxSizeMB: 8,
                        onError: (msg) => showToast(msg || '图片读取失败'),
                    });
                },
            });
        }
        if (typeof facade.query.imageLibrary === 'function') {
            items.push({
                label: '从图片资料库选',
                attrs: { 'data-ln-pick-library': library },
                onSelect: () => openImageLibraryModal({
                    title: `选择${label}`,
                    library,
                    selectedAssetId: currentAssetId,
                    onSelect: commitScoped,
                }),
            });
        }
        if ((isAvatar || isCover) && hasOverride) {
            items.push({
                label: `恢复使用共用${label}`,
                attrs: { 'data-ln-restore-shared': fieldName },
                onSelect: async () => {
                    await applyProfileAssetPatch({ owner, conversationId, fieldName, assetId: '', scope: 'clear-platform' });
                    onUpdated?.('');
                },
            });
        }
        if (asText(currentAssetId)) {
            items.push({
                label: isAvatar ? '恢复默认头像' : isCover ? '恢复默认封面' : '恢复经典天蓝背景',
                danger: true,
                attrs: { 'data-ln-clear-asset': fieldName },
                onSelect: async () => {
                    await applyProfileAssetPatch({ owner, conversationId, fieldName, assetId: '', scope: 'shared' });
                    onUpdated?.('');
                },
            });
        }
        if (!items.length) {
            showToast('当前环境暂不支持修改图片');
            return;
        }
        openActionSheet({ title, items });
    }

    function openAddFriendDialog(title = '添加 LINE 好友') {
        const input = el('input', 'yuzi-ln-dialog-input', {
            type: 'text',
            placeholder: '输入好友姓名（与正文角色名一致）',
            autocomplete: 'off',
        });
        openDialog({
            title,
            bodyEl: input,
            confirmText: '添加',
            onConfirm: async () => {
                const name = asText(input.value);
                if (!name) { showToast('请输入姓名'); return true; }
                const res = await addOrMigratePrivateContact({
                    facade,
                    name,
                    targetPlatform: LINE_PLATFORM_ID,
                    container: root,
                    onToast: showToast,
                });
                if (res?.cancelled) return false;
                if (!res?.ok) throw new Error(res?.error?.message || '添加失败');
                showToast(res.migrated ? `已将“${name}”迁移到LINE` : `已添加“${name}”`);
                await render();
                return false;
            },
        });
    }

    async function openCreateGroupDialog(initialFriends = null) {
        const friends = asArray(initialFriends || (await fetchLineState()).allFriends).filter((c) => (
            normalizeMessagingPlatform(c?.platform) === LINE_PLATFORM_ID
            && c?.kind === 'private'
            && !c?.assistantCharacterId
            && ['active', 'contact'].includes(c?.status)
        ));
        if (friends.length < 2) {
            showToast('创建 LINE 群组至少需要 2 位好友');
            return;
        }
        const wrap = el('div');
        const nameInput = el('input', 'yuzi-ln-dialog-input', {
            type: 'text',
            placeholder: '输入群组名称',
            autocomplete: 'off',
        });
        const picker = el('div', 'yuzi-ln-picker-list');
        picker.style.marginTop = '10px';
        const chosen = new Set();
        friends.forEach((f) => {
            const row = el('label', 'yuzi-ln-picker-row');
            const chk = el('input', '', { type: 'checkbox' });
            chk.addEventListener('change', () => {
                if (chk.checked) chosen.add(f.personId);
                else chosen.delete(f.personId);
            });
            const lb = el('span');
            lb.textContent = f.remark || f.formalName || f.title;
            row.append(chk, renderAvatar(f, 'is-mini'), lb);
            picker.append(row);
        });
        wrap.append(nameInput, picker);
        openDialog({
            title: '建立 LINE 群组',
            bodyEl: wrap,
            confirmText: '建立',
            onConfirm: async () => {
                const name = asText(nameInput.value);
                if (!name) { showToast('请填写群组名称'); return true; }
                if (chosen.size < 2) { showToast('请至少选择 2 位好友'); return true; }
                const res = await facade.intent.createGroupConversation({
                    name,
                    memberIds: [...chosen],
                    platform: LINE_PLATFORM_ID,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '建群失败');
                const conv = res.result?.conversation;
                showToast(`已建立群组「${name}」`);
                if (conv?.conversationId) await openChat(conv.conversationId);
                else await render();
                return false;
            },
        });
    }

    function openSendTransferDialog(conversation) {
        const isGroup = conversation.kind === 'group';
        const wrap = el('div');
        const amountInput = el('input', 'yuzi-ln-dialog-input', {
            type: 'number',
            step: '1',
            min: '1',
            placeholder: '输入转账金额（如 12000）',
        });
        const currencyPicker = createCurrencyPicker({
            platform: 'line',
            selectClass: 'yuzi-ln-dialog-input',
            inputClass: 'yuzi-ln-dialog-input',
        });
        const noteInput = el('input', 'yuzi-ln-dialog-input', {
            type: 'text',
            placeholder: '留言（选填，如：今晚居酒屋 AA）',
        });
        noteInput.style.marginTop = '8px';
        wrap.append(amountInput, currencyPicker.element, noteInput);
        let recipientSelect = null;
        if (isGroup) {
            recipientSelect = el('select', 'yuzi-ln-dialog-input');
            recipientSelect.style.marginTop = '8px';
            asArray(conversation.group?.members).forEach((m) => {
                const opt = el('option', '', { value: m.personId });
                opt.textContent = `收款人：${m.formalName}`;
                recipientSelect.append(opt);
            });
            wrap.append(recipientSelect);
        }
        openDialog({
            title: 'LINE Pay 转账',
            bodyEl: wrap,
            confirmText: '发送转账',
            onConfirm: async () => {
                const amt = asText(amountInput.value);
                if (!amt || Number(amt) <= 0) { showToast('请输入有效金额'); return true; }
                const recipientId = recipientSelect ? asText(recipientSelect.value) : '';
                if (isGroup && !recipientId) { showToast('请选择群聊收款人'); return true; }
                const res = await session.sendTransfer(conversation.conversationId, {
                    amount: amt,
                    currency: currencyPicker.getCurrency(),
                    note: asText(noteInput.value) || 'LINE Pay 转账',
                    recipientId,
                    isGroup,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                forceScrollBottomNext = true;
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openSendVoiceDialog(conversation) {
        const input = el('textarea', 'yuzi-ln-dialog-input', {
            rows: '3',
            placeholder: '输入想发送的语音消息内容…',
        });
        openDialog({
            title: '发送语音消息',
            bodyEl: input,
            confirmText: '发送',
            onConfirm: async () => {
                const content = asText(input.value);
                if (!content) { showToast('请输入语音内容'); return true; }
                const res = await session.sendVoice(conversation.conversationId, content, {
                    isGroup: conversation.kind === 'group',
                });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                forceScrollBottomNext = true;
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openSendMediaDialog(conversation, kind) {
        const isVideo = kind === 'video';
        const input = el('textarea', 'yuzi-ln-dialog-input', {
            rows: '3',
            placeholder: isVideo ? '描述要传送的视频画面…' : '描述要传送的照片内容…',
        });
        openDialog({
            title: isVideo ? '拍摄视频' : '传送照片',
            bodyEl: input,
            confirmText: '发送',
            onConfirm: async () => {
                const content = asText(input.value);
                if (!content) { showToast('请输入画面描述'); return true; }
                const isGroup = conversation.kind === 'group';
                const res = isVideo
                    ? await session.sendVideo(conversation.conversationId, content, { isGroup })
                    : await session.sendImage(conversation.conversationId, content, { isGroup });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                forceScrollBottomNext = true;
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openSendLocationDialog(conversation) {
        const input = el('input', 'yuzi-ln-dialog-input', {
            type: 'text',
            placeholder: '输入位置（如：新宿站东口 / 涩谷 109）',
        });
        openDialog({
            title: '分享位置信息',
            bodyEl: input,
            confirmText: '分享',
            onConfirm: async () => {
                const loc = asText(input.value);
                if (!loc) { showToast('请输入位置'); return true; }
                const res = await session.sendText(conversation.conversationId, `[位置] ${loc}`, {
                    isGroup: conversation.kind === 'group',
                });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                forceScrollBottomNext = true;
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openStatusDialog() {
        const wrap = el('div');
        const input = el('input', 'yuzi-ln-dialog-input', {
            type: 'text',
            value: selfStatus,
            placeholder: '写一句你的 LINE 状态消息…',
        });
        const chips = el('div');
        chips.style.display = 'flex';
        chips.style.flexWrap = 'wrap';
        chips.style.gap = '6px';
        chips.style.marginTop = '10px';
        LINE_STATUS_PRESETS.forEach((st) => {
            const c = btn(st, 'yuzi-ln-home-status-pill');
            c.addEventListener('click', () => { input.value = st; });
            chips.append(c);
        });
        wrap.append(input, chips);
        openDialog({
            title: '状态消息',
            bodyEl: wrap,
            confirmText: '保存',
            onConfirm: async () => {
                selfStatus = asText(input.value);
                await facade.intent.updateCurrentProfile?.({ profile: { signature: selfStatus } });
                showToast(selfStatus ? '状态消息已更新' : '已清除状态消息');
                await render();
                return false;
            },
        });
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

    function leaveChatCleanup() {
        closeOverlays();
        stopAudio();
        cleanupStreamBindings();
        activeDrawer = '';
        inChatSearchOpen = false;
        inChatSearchQuery = '';
        pendingScrollRestore = null;
    }

    async function openChat(conversationId) {
        closeOverlays();
        dismissProfileSheet(true);
        cleanupStreamBindings();
        swipedState = { id: '', dir: '' };
        activeDrawer = '';
        inChatSearchOpen = false;
        inChatSearchQuery = '';
        toolsExpandedWhileTyping = false;
        pendingScrollRestore = null;
        forceScrollBottomNext = true;
        localUnreadOverrides.delete(conversationId);
        pageStack.push({ type: 'chat', conversationId });
        if (runtimeOpenedConversationId && runtimeOpenedConversationId !== conversationId) {
            void facade.intent.closeConversation?.({ conversationId: runtimeOpenedConversationId });
        }
        runtimeOpenedConversationId = conversationId;
        try { await facade.intent.openConversation?.({ conversationId }); } catch {}
        session.resetMessages(conversationId);
        await session.loadMessages(conversationId, { retain: false });
        if (refreshTimer !== null) {
            clearTimeout(refreshTimer);
            refreshTimer = null;
            pendingReloadChat = false;
        }
        await render();
    }

    async function reloadChat(conversationId) {
        await session.loadMessages(conversationId, { retain: true });
        await render();
    }

    async function submitText(conversation, rawText) {
        const norm = normalizeComposerSubmission(rawText);
        if (!norm.ok) return;
        const quote = quoteDrafts.get(conversation.conversationId);
        drafts.set(conversation.conversationId, '');
        quoteDrafts.delete(conversation.conversationId);
        toolsExpandedWhileTyping = false;
        const res = await session.sendText(conversation.conversationId, norm.content, {
            quoteMessageId: quote?.messageId || '',
            isGroup: conversation.kind === 'group',
        });
        if (!res?.ok) {
            drafts.set(conversation.conversationId, rawText);
            throw new Error(res?.error?.message || '发送失败');
        }
        forceScrollBottomNext = true;
        await reloadChat(conversation.conversationId);
    }

    function getBatchSubmitter(conv) {
        const cid = conv.conversationId;
        if (!batchSubmitters.has(cid)) {
            batchSubmitters.set(cid, session.createBatchSubmitter(cid, {
                getQuoteMessageId: () => quoteDrafts.get(cid)?.messageId || '',
                getSendOptions: () => ({ isGroup: conv.kind === 'group' }),
                onDraftSaved: () => {
                    drafts.set(cid, '');
                    quoteDrafts.delete(cid);
                    toolsExpandedWhileTyping = false;
                },
            }));
        }
        return batchSubmitters.get(cid);
    }

    function openMessageActionMenu(conversation, message, anchorEl = null, visibleMsgs = [], stateData = null) {
        closeOverlays();
        if (!root || !conversation || !message?.messageId) return;
        anchorEl?.classList?.add('is-menu-target');
        const backdrop = el('div', 'yuzi-ln-overlay-backdrop');
        const overlay = el('div', 'yuzi-ln-msg-overlay', { 'data-ln-msg-overlay': '1' });
        const isSystemOrRecalled = message.senderType === 'system' || message.type === 'system' || message.type === 'recalled';

        // 1. Authentic LINE 6-Emoji Reaction Bar
        const activeReactions = getMessageReactions(activeScopeId, message.messageId);
        const reactionBar = el('div', 'yuzi-ln-reaction-bar');
        LINE_REACTIONS.forEach((emoji) => {
            const active = activeReactions.includes(emoji);
            const rb = btn(emoji, `yuzi-ln-reaction-btn${active ? ' is-active' : ''}`, { 'data-ln-react': emoji });
            if (active) {
                rb.style.background = 'rgba(6, 199, 85, 0.16)';
            }
            rb.addEventListener('click', () => {
                toggleMessageReaction(activeScopeId, message.messageId, emoji);
                closeOverlays();
                void render();
            });
            reactionBar.append(rb);
        });

        // 2. Clean 3-Column Rounded Action Grid (PR #3 LINE style)
        const menu = el('div', 'yuzi-ln-msg-menu', { role: 'menu' });
        const addAction = (label, iconFactory, handler, danger = false) => {
            const b = btn('', `yuzi-ln-msg-menu-btn${danger ? ' is-danger' : ''}`, { role: 'menuitem' });
            b.append(iconFactory());
            const sp = el('span');
            sp.textContent = label;
            b.append(sp);
            b.addEventListener('click', async () => {
                closeOverlays();
                try { await handler(); } catch (err) { reportError(err); }
            });
            menu.append(b);
        };

        if (!isSystemOrRecalled) {
            addAction('回复', LN_ICONS.reply, async () => {
                quoteDrafts.set(conversation.conversationId, message);
                await render();
            });
            const inKeep = isMessageBookmarked(activeScopeId, message.messageId, LINE_PLATFORM_ID);
            addAction(inKeep ? '移出 Keep' : '存入 Keep', LN_ICONS.keep, async () => {
                const res = toggleMessageBookmark(activeScopeId, {
                    platform: LINE_PLATFORM_ID,
                    conversationId: conversation.conversationId,
                    conversationTitle: conversation.remark || conversation.formalName || conversation.title,
                    messageId: message.messageId,
                    senderName: message.senderType === 'self' ? '我' : (message.senderName || conversation.title),
                    content: cleanMessagePreview(message),
                    storyTime: message.storyTime,
                });
                showToast(res.saved ? '已存入 Keep 笔记' : '已移出 Keep 笔记');
                await render();
            });
        }
        if (message.type === 'text' || message.type === 'voice') {
            addAction('复制', LN_ICONS.copy, async () => {
                const txt = message.type === 'voice'
                    ? parseQQVoiceText(message.content).displayText
                    : stripCallIdSuffix(message.content);
                const ok = await copyTextToClipboard(txt);
                showToast(ok ? '已复制' : '复制失败', !ok);
            });
        }
        if (typeof facade.intent.editMessage === 'function' && message.type === 'text') {
            addAction('编辑', LN_ICONS.edit, () => {
                openPlatformEditMessageSheet({
                    facade,
                    conversation,
                    message,
                    container: root,
                    onUpdated: async () => {
                        await reloadChat(conversation.conversationId);
                    },
                    onToast: showToast,
                });
            });
        }
        if (!isSystemOrRecalled && typeof facade.intent.recallMessage === 'function') {
            addAction('收回', LN_ICONS.undo, async () => {
                const res = await session.recallMessage(conversation.conversationId, message.messageId);
                if (!res?.ok) throw new Error(res?.error?.message || '收回失败');
                showToast('已收回消息');
                await reloadChat(conversation.conversationId);
            });
        }
        if (!isSystemOrRecalled) {
            addAction('给正文看', LN_ICONS.spark, async () => {
                await showChatMessagesToStory({
                    platform: LINE_PLATFORM_ID,
                    conversation,
                    messages: [message],
                    selfName: asText(stateData?.context?.user?.name) || '我',
                    scopeId: activeScopeId,
                    resolvePersonName: (pid) => resolvePersonNameForConv(conversation, pid),
                    onToast: showToast,
                });
            });
            if (asArray(visibleMsgs).length > 0) {
                addAction('多选给正文', LN_ICONS.select, () => {
                    openShowToStoryMultiPicker({
                        platform: LINE_PLATFORM_ID,
                        conversation,
                        allMessages: visibleMsgs,
                        initialMessageId: message.messageId,
                        selfName: asText(stateData?.context?.user?.name) || '我',
                        scopeId: activeScopeId,
                        resolvePersonName: (pid) => resolvePersonNameForConv(conversation, pid),
                        container: root,
                        onToast: showToast,
                    });
                });
            }
        }
        if (typeof facade.intent.deleteMessages === 'function') {
            addAction('删除', LN_ICONS.trash, async () => {
                const res = await session.deleteMessages(conversation.conversationId, [message.messageId]);
                if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
                showToast('已删除消息');
                await reloadChat(conversation.conversationId);
            }, true);
        }

        const layer = el('div', 'yuzi-ln-layer');
        layer.style.cssText = 'position:absolute;inset:0;z-index:30;';
        if (!isSystemOrRecalled) overlay.append(reactionBar);
        overlay.append(menu);
        layer.append(backdrop, overlay);

        const closeMenu = mountTrackedOverlay(layer, {
            fallbackHost: root,
            closeOnEscape: true,
            onClose: () => {
                anchorEl?.classList?.remove('is-menu-target');
            },
        });
        backdrop.addEventListener('click', closeMenu);

        const layerRect = layer.getBoundingClientRect();
        const rootRect = root.getBoundingClientRect();
        const ovRect = overlay.getBoundingClientRect();
        const headerRect = root.querySelector('.yuzi-ln-header')?.getBoundingClientRect();
        const composerRect = root.querySelector('.yuzi-ln-composer-wrap')?.getBoundingClientRect();
        if (anchorEl && layerRect.width > 0) {
            const safeTopBound = headerRect && headerRect.height > 0
                ? Math.max(8, headerRect.bottom - layerRect.top + 8)
                : Math.max(8, rootRect.top - layerRect.top + 92);
            const fallbackBottomBound = rootRect.height > 0
                ? (rootRect.bottom - layerRect.top - 58)
                : (layerRect.height - 58);
            const bottomLimit = composerRect && composerRect.height > 0
                ? Math.min(composerRect.top - layerRect.top - 8, fallbackBottomBound)
                : fallbackBottomBound;
            const maxTopBound = Math.max(
                safeTopBound,
                Math.min(layerRect.height - ovRect.height - 12, bottomLimit - ovRect.height),
            );
            const tRect = anchorEl.getBoundingClientRect();
            const relTop = tRect.top - layerRect.top;
            const relBottom = tRect.bottom - layerRect.top;
            const centerX = (tRect.left + tRect.right) / 2 - layerRect.left;
            const left = Math.max(12, Math.min(layerRect.width - ovRect.width - 12, centerX - ovRect.width / 2));
            overlay.style.left = `${Math.round(left)}px`;
            if (relTop - ovRect.height - 10 >= safeTopBound) {
                overlay.style.top = `${Math.round(Math.min(maxTopBound, relTop - ovRect.height - 10))}px`;
            } else {
                overlay.style.top = `${Math.round(Math.max(safeTopBound, Math.min(maxTopBound, relBottom + 10)))}px`;
            }
        } else {
            overlay.style.left = '50%';
            overlay.style.transform = 'translateX(-50%)';
            overlay.style.bottom = '90px';
        }
    }

    function bindMsgLongPress(targetEl, conv, msg, visibleMsgs, stateData) {
        const unbind = bindBubbleLongPress(
            targetEl,
            () => { openMessageActionMenu(conv, msg, targetEl, visibleMsgs, stateData); },
            { delayMs: 420 },
        );
        bubbleCleanupFns.push(unbind);
    }

    function openTransferDetailSheet(conversation, message) {
        closeOverlays();
        if (!root) return;
        const transfer = asObject(message.transfer);
        const status = asText(transfer.status) || 'pending';
        const isIncoming = message.senderType !== 'self';
        const canHandle = isIncoming && status === 'pending' && typeof facade.intent.handleIncomingTransfer === 'function';

        const sheet = el('div', 'yuzi-ln-transfer-sheet');
        let dismissTimer = null;
        let closeSheet = () => {};
        const header = el('header', 'yuzi-ln-header is-sub');
        const closeBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '关闭' });
        closeBtn.append(LN_ICONS.close());
        const dismiss = () => {
            if (sheet.classList.contains('is-closing')) return;
            sheet.classList.add('is-closing');
            dismissTimer = setTimeout(() => {
                dismissTimer = null;
                closeSheet();
            }, 200);
        };
        closeBtn.addEventListener('click', dismiss);
        const title = el('h1', 'yuzi-ln-sub-title');
        title.textContent = 'LINE Pay 转账详情';
        header.append(closeBtn, title, el('div'));

        const body = el('div', 'yuzi-ln-transfer-sheet-body');
        const badge = el('div');
        badge.style.padding = '5px 14px';
        badge.style.borderRadius = '999px';
        badge.style.fontSize = '13px';
        badge.style.fontWeight = '700';
        badge.style.background = status === 'accepted' ? 'rgba(6,199,85,0.14)' : 'var(--yuzi-ln-pill-bg)';
        badge.style.color = status === 'accepted' ? 'var(--yuzi-ln-green)' : 'var(--yuzi-ln-text-secondary)';
        badge.textContent = status === 'accepted'
            ? '已完成收款'
            : status === 'returned' || status === 'rejected'
                ? '已退还'
                : isIncoming ? '待你确认收款' : '等待对方收款';

        const money = el('div');
        money.style.fontSize = '38px';
        money.style.fontWeight = '800';
        money.style.margin = '18px 0 8px';
        money.textContent = formatMoney(transfer.amount, transfer.currency || '日元');

        const note = el('div');
        note.style.fontSize = '14px';
        note.style.color = 'var(--yuzi-ln-text-secondary)';
        note.textContent = asText(transfer.note) || 'LINE Pay 转账';
        body.append(badge, money, note);

        if (canHandle) {
            const acceptBtn = btn('确认收款', 'yuzi-ln-primary-btn', { 'data-ln-accept-transfer': '1' });
            acceptBtn.addEventListener('click', async () => {
                acceptBtn.disabled = true;
                try {
                    const res = await session.handleTransfer(conversation.conversationId, message.messageId, 'accept');
                    if (!res?.ok) throw new Error(res?.error?.message || '收款失败');
                    closeSheet();
                    showToast('已收款至 LINE Pay');
                    await reloadChat(conversation.conversationId);
                } catch (err) {
                    reportError(err);
                    acceptBtn.disabled = false;
                }
            });
            const returnBtn = btn('退还给对方', 'yuzi-ln-search-clear', { 'data-ln-return-transfer': '1' });
            returnBtn.style.marginTop = '14px';
            returnBtn.addEventListener('click', async () => {
                returnBtn.disabled = true;
                try {
                    const res = await session.handleTransfer(conversation.conversationId, message.messageId, 'return');
                    if (!res?.ok) throw new Error(res?.error?.message || '退还失败');
                    closeSheet();
                    showToast('已退还转账');
                    await reloadChat(conversation.conversationId);
                } catch (err) {
                    reportError(err);
                    returnBtn.disabled = false;
                }
            });
            body.append(acceptBtn, returnBtn);
        }
        sheet.append(header, body);
        closeSheet = mountTrackedOverlay(sheet, {
            layerClass: 'yuzi-ln-layer',
            fallbackHost: root,
            closeOnEscape: true,
            onClose: () => {
                if (dismissTimer !== null) {
                    clearTimeout(dismissTimer);
                    dismissTimer = null;
                }
            },
        });
    }

    // Real iOS LINE Full-Screen Cover Profile Sheet sliding UP from bottom (Friends AND Self)
    function openCoverProfileSheet({ isSelf = false, conv = null, stateData = null }) {
        dismissProfileSheet(true);
        if (!root) return;
        const selfName = asText(stateData?.context?.user?.name) || '我';
        const displayName = isSelf ? selfName : (conv.remark || conv.formalName || conv.title);
        const owner = isSelf ? 'current' : 'private';
        const conversationId = isSelf ? '' : conv.conversationId;
        const targetProfile = isSelf ? stateData?.selfProfile : conv;
        const coverAssetId = resolvePlatformCoverAssetId(targetProfile, LINE_PLATFORM_ID);
        const avatarAssetId = resolvePlatformAvatarAssetId(targetProfile, LINE_PLATFORM_ID);
        const avatarUrl = asText(isSelf ? stateData?.context?.user?.avatar : conv?.avatarUrl);

        const sheet = el('div', 'yuzi-ln-profile-sheet', { 'data-ln-profile-sheet': isSelf ? 'self' : conv.conversationId });
        const cover = el('div', 'yuzi-ln-profile-cover');
        const paintCover = (assetId) => {
            const id = asText(assetId);
            if (!id) {
                cover.style.backgroundImage = coverForName(displayName);
                cover.classList.remove('has-cover-img');
                return;
            }
            mediaCache.bindBackgroundImage(cover, id, {
                onLoaded: () => { cover.classList.add('has-cover-img'); },
            });
        };
        cover.style.backgroundImage = coverForName(displayName);
        if (coverAssetId) paintCover(coverAssetId);

        const openCoverPicker = () => openProfileMediaSheet({
            title: isSelf ? '更换我的封面背景' : `更换「${displayName}」的封面背景`,
            owner,
            conversationId,
            fieldName: 'profileBackgroundAssetId',
            mediaKind: 'profile-background',
            library: 'profile-background',
            currentAssetId: coverAssetId,
            hasOverride: hasPlatformCoverOverride(targetProfile, LINE_PLATFORM_ID),
            onUpdated: (newAssetId) => paintCover(newAssetId),
        });

        const bar = el('div', 'yuzi-ln-profile-cover-bar');
        const closeBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '关闭资料', 'data-ln-profile-close': '1' });
        closeBtn.append(LN_ICONS.close());
        closeBtn.addEventListener('click', () => dismissProfileSheet(false));

        const rightBtns = el('div', 'yuzi-ln-header-right');
        if (!isSelf) {
            const starBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '收藏好友' });
            const paintStar = () => starBtn.replaceChildren(LN_ICONS.star(getConvPrefs(activeScopeId, conv.conversationId).favorite));
            paintStar();
            starBtn.addEventListener('click', () => {
                const nextFav = !getConvPrefs(activeScopeId, conv.conversationId).favorite;
                patchConvPrefs(activeScopeId, conv.conversationId, { favorite: nextFav });
                paintStar();
                showToast(nextFav ? '已加入收藏好友' : '已取消收藏');
            });
            const gearBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '聊天设置' });
            gearBtn.append(LN_ICONS.gear());
            gearBtn.addEventListener('click', () => {
                dismissProfileSheet(true);
                pageStack.push({ type: 'chat-menu', conversationId: conv.conversationId });
                void render();
            });
            rightBtns.append(starBtn, gearBtn);
        }
        bar.append(closeBtn, rightBtns);

        const coverEditBtn = btn('换封面', 'yuzi-ln-cover-edit-btn', { 'data-ln-edit-cover': '1' });
        coverEditBtn.addEventListener('click', openCoverPicker);
        cover.append(bar, coverEditBtn);

        const lower = el('div', 'yuzi-ln-profile-lower');
        const avFloat = el('div', 'yuzi-ln-profile-avatar-float', { 'data-ln-profile-avatar': isSelf ? 'self' : conv.conversationId });
        const avatarSeed = isSelf
            ? { formalName: selfName, ...stateData?.selfProfile, avatarUrl }
            : conv;
        avFloat.append(renderAvatar(avatarSeed, 'is-profile-lg'));
        const openAvatarPicker = () => openProfileMediaSheet({
            title: isSelf ? '更换我的 LINE 头像' : `更换「${displayName}」的头像`,
            owner,
            conversationId,
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: avatarAssetId,
            currentUrl: avatarUrl,
            hasOverride: hasPlatformAvatarOverride(targetProfile, LINE_PLATFORM_ID),
            onUpdated: (newAssetId) => {
                avFloat.replaceChildren(renderAvatar({
                    ...avatarSeed,
                    avatarAssetId: newAssetId,
                    platformAvatars: { ...(avatarSeed?.platformAvatars || {}), [LINE_PLATFORM_ID]: newAssetId },
                }, 'is-profile-lg'));
            },
        });
        avFloat.addEventListener('click', openAvatarPicker);

        const nameEl = el('h2', 'yuzi-ln-profile-name');
        nameEl.textContent = displayName;
        const statusEl = el('p', 'yuzi-ln-profile-status');
        statusEl.textContent = isSelf
            ? (selfStatus || stateData?.selfProfile?.signature || '点击下方编辑你的状态消息')
            : (conv.signature || 'LINE 好友 · 点击头像或封面可更换图片');
        const idEl = el('div', 'yuzi-ln-profile-id');
        idEl.textContent = `LINE ID: ${lineIdFor(isSelf ? selfName : conv.formalName, isSelf ? 'self' : conv.personId)}`;

        lower.append(avFloat, nameEl, statusEl, idEl);

        if (!isSelf && conv?.personId) {
            let latestPerson = null;
            let currentVoiceId = asText(conv.voiceId);
            const voicePill = btn(
                `音色：${currentVoiceId ? '已配置' : '未配置'} ›`,
                'yuzi-ln-home-status-pill',
                { 'data-ln-profile-voice': conv.personId },
            );
            voicePill.style.marginTop = '10px';
            voicePill.style.cursor = 'pointer';
            const syncVoicePillLabel = (person) => {
                latestPerson = person || latestPerson;
                currentVoiceId = asText(latestPerson?.voiceId || currentVoiceId);
                const label = latestPerson?.voice?.name || (currentVoiceId ? '已配置' : '未配置');
                voicePill.textContent = `音色：${label} ›`;
            };
            if (typeof facade.query.person === 'function') {
                void facade.query.person({ personId: conv.personId }).then((res) => {
                    if (!disposed && voicePill.isConnected && res?.ok && res.person) {
                        syncVoicePillLabel(res.person);
                    }
                }).catch(() => {});
            }
            voicePill.addEventListener('click', () => {
                void openPlatformContactVoicePicker({
                    facade,
                    personId: conv.personId,
                    currentVoiceId,
                    currentVoice: latestPerson?.voice || null,
                    onUpdated: (updatedPerson, nextVoiceId) => {
                        currentVoiceId = asText(nextVoiceId);
                        syncVoicePillLabel(updatedPerson || { voiceId: currentVoiceId, voice: null });
                        void render();
                    },
                    onToast: showToast,
                });
            });
            lower.append(voicePill);
        }

        const actRow = el('div', 'yuzi-ln-profile-actions');
        const makeAct = (label, iconFactory, onClick, attrs = {}) => {
            const b = btn('', 'yuzi-ln-profile-act-btn', attrs);
            b.append(iconFactory());
            const sp = el('span');
            sp.textContent = label;
            b.append(sp);
            b.addEventListener('click', onClick);
            return b;
        };
        if (isSelf) {
            actRow.append(
                makeAct('编辑资料', LN_ICONS.edit, () => {
                    dismissProfileSheet(true);
                    pageStack.push({ type: 'me-edit' });
                    void render();
                }, { 'data-ln-self-edit': '1' }),
                makeAct('换头像', LN_ICONS.camera, openAvatarPicker),
                makeAct('换封面', LN_ICONS.gallery, openCoverPicker),
            );
        } else {
            actRow.append(
                makeAct('聊天', () => LN_ICONS.tabChats(false), () => {
                    if (topPage()?.type === 'chat' && topPage()?.conversationId === conv.conversationId) {
                        dismissProfileSheet(false);
                    } else {
                        void openChat(conv.conversationId);
                    }
                }, { 'data-ln-profile-chat': '1' }),
                makeAct('语音通话', LN_ICONS.phone, () => {
                    dismissProfileSheet(false);
                    startPlatformCall(conv, 'voice', stateData);
                }),
                makeAct('视频通话', LN_ICONS.video, () => {
                    dismissProfileSheet(false);
                    startPlatformCall(conv, 'video', stateData);
                }),
            );
        }

        lower.append(actRow);
        sheet.append(cover, lower);
        sheet.setAttribute('data-yuzi-phone-theme', getCurrentThemeMode());
        root.setAttribute('data-ln-cover-open', '1');
        let sheetClosed = false;
        const cleanupProfileState = () => {
            if (sheetClosed) return;
            sheetClosed = true;
            activeLayerElements.delete(sheet);
            if (activeProfileSheet === sheet) {
                activeProfileSheet = null;
                activeProfileSheetDispose = null;
            }
            root?.removeAttribute('data-ln-cover-open');
        };
        activeLayerElements.add(sheet);
        const disposeSheet = mountPlatformTemporaryOverlay(sheet, {
            layerClass: 'yuzi-ln-layer',
            fallbackHost: root,
            statusBarTone: 'light',
            closeOnEscape: true,
            onClose: cleanupProfileState,
        });
        activeProfileSheet = sheet;
        activeProfileSheetDispose = disposeSheet;
    }

    function openFriendProfileSheet(conv, stateData = null) {
        openCoverProfileSheet({ isSelf: false, conv, stateData });
    }

    async function triggerVoicePlayback(conversation, message) {
        await voiceController.togglePlay({
            conversationId: conversation.conversationId,
            message,
            onFallbackTranscript: () => {
                expandedTranscripts.add(message.messageId);
                void render();
            },
        });
    }

    function renderTabBar(totalUnread) {
        const bar = el('nav', 'yuzi-ln-tabbar', { 'aria-label': 'LINE 导航', 'data-phone-bottom-bar': '' });
        const tabs = [
            { id: 'home', label: '主页', icon: LN_ICONS.tabHome, badge: 0, inert: false },
            { id: 'chats', label: '聊天', icon: LN_ICONS.tabChats, badge: totalUnread, inert: false },
            { id: 'voom', label: 'VOOM', icon: LN_ICONS.tabVoom, badge: 0, inert: false },
            { id: 'wallet', label: '钱包', icon: LN_ICONS.tabWallet, badge: 0, inert: false },
        ];
        tabs.forEach((item) => {
            const active = !item.inert && activeTab === item.id;
            const tabBtn = btn(
                '',
                `yuzi-ln-tab-btn${active ? ' is-active' : ''}${item.inert ? ' is-inert-decor' : ''}`,
                {
                    'aria-current': active ? 'page' : undefined,
                    'aria-disabled': item.inert ? 'true' : undefined,
                    tabindex: item.inert ? '-1' : undefined,
                    'data-ln-tab': item.id,
                },
            );
            const iconWrap = el('span', 'yuzi-ln-tab-icon-wrap');
            iconWrap.append(item.icon(active));
            if (item.badge > 0) {
                const badge = el('span', 'yuzi-ln-tab-badge');
                badge.textContent = item.badge > 99 ? '99+' : String(item.badge);
                iconWrap.append(badge);
            }
            const label = el('span', 'yuzi-ln-tab-label');
            label.textContent = item.label;
            tabBtn.append(iconWrap, label);
            if (!item.inert) {
                tabBtn.addEventListener('click', () => {
                    if (activeTab === item.id && pageStack.length === 0) return;
                    leaveChatCleanup();
                    dismissProfileSheet(true);
                    activeTab = item.id;
                    searchQuery = '';
                    pageStack.length = 0;
                    void render();
                });
            }
            bar.append(tabBtn);
        });
        return bar;
    }

    function renderSearchBox(placeholder, onChange) {
        const wrap = el('div', 'yuzi-ln-search-wrap');
        const box = el('div', 'yuzi-ln-search-box');
        box.append(LN_ICONS.search());
        const input = el('input', 'yuzi-ln-search-input', {
            type: 'search',
            placeholder,
            value: searchQuery,
            'data-ln-search-input': '1',
        });
        input.addEventListener('input', () => {
            searchQuery = input.value;
            clearBtn.hidden = !searchQuery;
            onChange();
        });
        const clearBtn = btn('清除', 'yuzi-ln-search-clear');
        clearBtn.hidden = !searchQuery;
        clearBtn.addEventListener('click', () => {
            searchQuery = '';
            input.value = '';
            clearBtn.hidden = true;
            onChange();
        });
        box.append(input, clearBtn);
        wrap.append(box);
        return wrap;
    }

    // ---------- TAB 1: 主页 (Home) ----------
    function renderHomeTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-ln-header');
        const title = el('h1', 'yuzi-ln-big-title');
        title.textContent = '主页';
        const right = el('div', 'yuzi-ln-header-right');
        const bellBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '通知', 'data-ln-bell': '1' });
        bellBtn.append(LN_ICONS.bell());
        bellBtn.addEventListener('click', () => { pageStack.push({ type: 'notifications' }); void render(); });
        const addBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '添加好友', 'data-ln-add-friend': '1' });
        addBtn.append(LN_ICONS.addUser());
        addBtn.addEventListener('click', () => openAddFriendDialog());
        const setBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': 'LINE 设置', 'data-ln-open-settings': '1' });
        setBtn.append(LN_ICONS.gear());
        setBtn.addEventListener('click', () => { pageStack.push({ type: 'settings' }); void render(); });
        right.append(bellBtn, addBtn, setBtn);
        header.append(title, right);
        frag.append(header);

        const body = createLineBody(false);
        const selfName = asText(stateData.context.user?.name) || '我';
        const meRow = btn('', 'yuzi-ln-home-me', { 'data-ln-home-me': '1' });
        meRow.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-home-me'));
        const meCopy = el('div', 'yuzi-ln-home-me-copy');
        const h2 = el('h2', 'yuzi-ln-home-me-name');
        h2.textContent = selfName;
        const stPill = el('span', 'yuzi-ln-home-status-pill');
        stPill.textContent = selfStatus || stateData.selfProfile.signature || '+ 设置状态消息';
        meCopy.append(h2, stPill);
        meRow.append(meCopy);
        meRow.addEventListener('click', () => {
            openCoverProfileSheet({ isSelf: true, stateData });
        });
        body.append(meRow);

        const listsWrap = el('div');
        const paintHomeLists = () => {
            listsWrap.replaceChildren();
            const q = searchQuery.trim().toLowerCase();
            const friends = stateData.allFriends
                .filter((c) => !q || asText(c.remark || c.formalName || c.title).toLowerCase().includes(q));
            const groups = stateData.lineConversations
                .filter((c) => c.kind === 'group')
                .filter((c) => !q || asText(c.title).toLowerCase().includes(q));

            const addAccordion = (key, label, items, renderItem) => {
                const collapsed = collapsedGroups.has(key) && !q;
                const head = btn('', `yuzi-ln-accordion-head${collapsed ? ' is-collapsed' : ''}`, { 'data-ln-accordion': key });
                const sp = el('span');
                sp.textContent = `${label} ${items.length}`;
                head.append(sp, LN_ICONS.chevronDown());
                head.addEventListener('click', () => {
                    if (collapsedGroups.has(key)) collapsedGroups.delete(key);
                    else collapsedGroups.add(key);
                    paintHomeLists();
                });
                listsWrap.append(head);
                if (!collapsed) {
                    if (!items.length) {
                        const tip = el('div', 'yuzi-ln-friend-status');
                        tip.style.padding = '4px 16px 12px';
                        tip.textContent = key === 'groups' ? '暂无群组，可在聊天页右上角发起群组' : '暂无 LINE 好友';
                        listsWrap.append(tip);
                    } else {
                        items.forEach((it) => listsWrap.append(renderItem(it)));
                    }
                }
            };

            addAccordion('friends', '好友', friends, (f) => {
                const row = btn('', 'yuzi-ln-friend-row', { 'data-ln-friend-id': f.conversationId });
                row.append(renderAvatar(f, 'is-friend'));
                const info = el('div', 'yuzi-ln-friend-info');
                const nm = el('div', 'yuzi-ln-friend-name');
                nm.textContent = f.remark || f.formalName || f.title;
                info.append(nm);
                if (f.signature) {
                    const st = el('div', 'yuzi-ln-friend-status');
                    st.textContent = f.signature;
                    info.append(st);
                }
                row.append(info);
                row.addEventListener('click', () => openFriendProfileSheet(f, stateData));
                return row;
            });

            addAccordion('groups', '群组', groups, (g) => {
                const row = btn('', 'yuzi-ln-friend-row');
                row.append(renderAvatar(g, 'is-friend'));
                const info = el('div', 'yuzi-ln-friend-info');
                const nm = el('div', 'yuzi-ln-friend-name');
                nm.textContent = `${g.title} (${asArray(g.group?.members).length + 1})`;
                info.append(nm);
                row.append(info);
                row.addEventListener('click', () => {
                    row.classList.add('is-tapped');
                    void openChat(g.conversationId);
                });
                return row;
            });
        };

        body.append(renderSearchBox('搜索好友、群组', paintHomeLists), listsWrap);
        paintHomeLists();

        const services = el('section', 'yuzi-ln-services-section');
        const stTitle = el('h3', 'yuzi-ln-services-title');
        stTitle.textContent = '服务';
        const sGrid = el('div', 'yuzi-ln-services-grid');
        [
            { label: '贴图小铺', cls: 'is-orange', icon: LN_ICONS.smiley, onClick: () => { pageStack.push({ type: 'stickers' }); void render(); } },
            { label: '主题小铺', cls: 'is-purple', icon: LN_ICONS.spark, onClick: () => { pageStack.push({ type: 'themes' }); void render(); } },
            { label: 'Keep 笔记', cls: 'is-blue', icon: LN_ICONS.keep, onClick: () => { pageStack.push({ type: 'keep' }); void render(); } },
            { label: 'LINE Pay', cls: 'is-green', icon: LN_ICONS.transfer, onClick: () => { activeTab = 'wallet'; void render(); } },
        ].forEach((s) => {
            const tile = btn('', 'yuzi-ln-service-tile');
            const ic = el('span', `yuzi-ln-service-icon ${s.cls}`);
            ic.append(s.icon());
            const lb = el('span');
            lb.textContent = s.label;
            tile.append(ic, lb);
            tile.addEventListener('click', s.onClick);
            sGrid.append(tile);
        });
        services.append(stTitle, sGrid);
        body.append(services);

        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    // ---------- TAB 2: 聊天 (Chats) ----------
    function renderChatsTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-ln-header');
        const title = el('h1', 'yuzi-ln-big-title');
        title.textContent = '聊天';
        const right = el('div', 'yuzi-ln-header-right');

        const newChatBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '发起新聊天', 'data-ln-new-chat': '1' });
        newChatBtn.append(LN_ICONS.newChat());
        newChatBtn.addEventListener('click', () => openActionSheet({
            title: '新聊天',
            items: [
                { label: '添加 LINE 好友', onSelect: () => openAddFriendDialog() },
                { label: '建立 LINE 群组', onSelect: () => openCreateGroupDialog(stateData.allFriends) },
            ],
        }));

        const moreBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '更多选项' });
        moreBtn.append(LN_ICONS.moreDots());
        moreBtn.addEventListener('click', () => openActionSheet({
            title: '聊天列表管理',
            items: [
                {
                    label: '全部标为已读',
                    onSelect: () => {
                        stateData.lineConversations.forEach((c) => localUnreadOverrides.set(c.conversationId, false));
                        showToast('已全部标为已读');
                        void render();
                    },
                },
                {
                    label: 'LINE 主题配色',
                    onSelect: () => {
                        pageStack.push({ type: 'themes' });
                        void render();
                    },
                },
            ],
        }));

        right.append(newChatBtn, moreBtn);
        header.append(title, right);
        frag.append(header);

        const body = createLineBody(false);
        const folderBar = el('div', 'yuzi-ln-folder-bar', { 'data-ln-folder-bar': '1' });
        const listContainer = el('div', 'yuzi-ln-chat-list');

        const paintFolders = () => {
            folderBar.replaceChildren();
            const unreadChats = stateData.lineConversations.filter((c) => effectiveUnreadCount(c) > 0).length;
            [
                { id: 'all', label: '全部' },
                { id: 'friends', label: '好友' },
                { id: 'groups', label: '群组' },
                { id: 'unread', label: unreadChats > 0 ? `未读 ${unreadChats}` : '未读' },
            ].forEach((f) => {
                const pill = btn(f.label, `yuzi-ln-folder-pill${activeFolder === f.id ? ' is-active' : ''}`, { 'data-ln-folder': f.id });
                pill.addEventListener('click', () => {
                    if (activeFolder === f.id) return;
                    activeFolder = f.id;
                    paintFolders();
                    paintRows();
                });
                folderBar.append(pill);
            });
        };

        const paintRows = () => {
            listContainer.replaceChildren();
            const q = searchQuery.trim().toLowerCase();
            // Already filtered to LINE and sorted pinned-first + latest storyTime by session.loadState()
            const rows = stateData.lineConversations
                .filter((c) => (c.kind === 'group' ? c.hiddenFromMessages !== true : c.status !== 'contact'))
                .filter((c) => {
                    if (activeFolder === 'friends') return c.kind === 'private';
                    if (activeFolder === 'groups') return c.kind === 'group';
                    if (activeFolder === 'unread') return effectiveUnreadCount(c) > 0;
                    return true;
                })
                .filter((c) => !q
                    || asText(c.title).toLowerCase().includes(q)
                    || asText(c.formalName).toLowerCase().includes(q)
                    || formatConversationPreview(c).toLowerCase().includes(q));

            if (!rows.length) {
                const empty = el('div', 'yuzi-ln-empty');
                empty.textContent = q
                    ? `未找到与“${searchQuery}”相关的 LINE 聊天`
                    : '暂无 LINE 聊天\n点右上角新建聊天或添加好友';
                listContainer.append(empty);
                return;
            }

            rows.forEach((conv) => {
                const unread = effectiveUnreadCount(conv);
                const prefs = getConvPrefs(activeScopeId, conv.conversationId);
                const pinned = prefs.pinned;
                const muted = prefs.muted;
                const swCls = swipedState.id === conv.conversationId
                    ? (swipedState.dir === 'right' ? ' is-swiped-right' : ' is-swiped-left')
                    : '';
                const shellItem = el('div', `yuzi-ln-swipe-item${swCls}`, { 'data-ln-conversation-id': conv.conversationId });

                const leftActs = el('div', 'yuzi-ln-swipe-left-actions');
                const pinBtn = btn(pinned ? '取消置顶' : '置顶', 'yuzi-ln-swipe-btn is-pin');
                pinBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    patchConvPrefs(activeScopeId, conv.conversationId, { pinned: !pinned });
                    swipedState = { id: '', dir: '' };
                    void render();
                });
                leftActs.append(pinBtn);

                const rightActs = el('div', 'yuzi-ln-swipe-right-actions');
                const readBtn = btn(unread > 0 ? '标为已读' : '标为未读', 'yuzi-ln-swipe-btn is-read');
                readBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    localUnreadOverrides.set(conv.conversationId, unread === 0);
                    swipedState = { id: '', dir: '' };
                    void render();
                });
                const delBtn = btn('删除', 'yuzi-ln-swipe-btn is-delete');
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openDialog({
                        title: `删除与“${conv.title}”的聊天室？`,
                        confirmText: '删除',
                        danger: true,
                        onConfirm: async () => {
                            const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                            if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
                            session.resetMessages(conv.conversationId);
                            drafts.delete(conv.conversationId);
                            quoteDrafts.delete(conv.conversationId);
                            swipedState = { id: '', dir: '' };
                            await render();
                        },
                    });
                });
                rightActs.append(readBtn, delBtn);

                const row = btn('', 'yuzi-ln-chat-row');
                row.append(renderAvatar(conv));

                const main = el('div', 'yuzi-ln-chat-row-main');
                const top = el('div', 'yuzi-ln-chat-row-top');
                const nameWrap = el('div', 'yuzi-ln-chat-row-name-wrap');
                const nameEl = el('span', 'yuzi-ln-chat-row-name');
                nameEl.textContent = conv.title || conv.formalName || '未命名';
                nameWrap.append(nameEl);
                if (conv.kind === 'group') {
                    const cnt = el('span', 'yuzi-ln-chat-row-count');
                    cnt.textContent = `(${asArray(conv.group?.members).length + 1})`;
                    nameWrap.append(cnt);
                }
                if (muted) {
                    const mMark = el('span', 'yuzi-ln-muted-icon', {
                        'aria-label': '已开启消息免打扰',
                        'data-ln-muted-icon': '1',
                    });
                    mMark.style.cssText = 'display:inline-flex;align-items:center;color:var(--yuzi-ln-text-muted);opacity:0.85;flex-shrink:0;';
                    const mSvg = LN_ICONS.bellOff();
                    mSvg.style.width = '13px';
                    mSvg.style.height = '13px';
                    mMark.append(mSvg);
                    nameWrap.append(mMark);
                }
                if (pinned) {
                    const pMark = el('span', 'yuzi-ln-pin-mark');
                    pMark.textContent = '📌';
                    nameWrap.append(pMark);
                }
                const timeEl = el('span', 'yuzi-ln-chat-row-time');
                timeEl.textContent = formatListTime(conv.lastMessage?.storyTime, stateData.context.storyTime);
                top.append(nameWrap, timeEl);

                const bottom = el('div', 'yuzi-ln-chat-row-bottom');
                const preview = el('span', 'yuzi-ln-chat-row-preview');
                const cleanPrev = formatConversationPreview(conv);
                preview.textContent = cleanPrev || (conv.lastMessage ? '' : '已互加 LINE 好友');
                bottom.append(preview);
                if (unread > 0) {
                    const pill = el('span', 'yuzi-ln-unread-pill');
                    if (muted) pill.style.background = 'var(--yuzi-ln-text-muted)';
                    pill.textContent = unread > 99 ? '99+' : String(unread);
                    bottom.append(pill);
                }
                main.append(top, bottom);
                row.append(main);

                let startX = 0;
                let startY = 0;
                let axis = '';
                let dragging = false;
                let moved = false;
                row.addEventListener('pointerdown', (e) => {
                    if (e.button !== 0 && e.pointerType === 'mouse') return;
                    startX = e.clientX;
                    startY = e.clientY;
                    axis = '';
                    dragging = true;
                    moved = false;
                });
                row.addEventListener('pointermove', (e) => {
                    if (!dragging) return;
                    const dx = e.clientX - startX;
                    const dy = e.clientY - startY;
                    if (!axis) {
                        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.15) {
                            axis = 'y';
                            return;
                        }
                        if (Math.abs(dx) > 8) {
                            axis = 'x';
                        }
                    }
                    if (axis !== 'x') return;
                    if (Math.abs(dx) > 20) {
                        moved = true;
                        listContainer.querySelectorAll('.yuzi-ln-swipe-item').forEach((n) => n.classList.remove('is-swiped-left', 'is-swiped-right'));
                        if (dx < -30) {
                            swipedState = { id: conv.conversationId, dir: 'left' };
                            shellItem.classList.add('is-swiped-left');
                        } else if (dx > 30) {
                            swipedState = { id: conv.conversationId, dir: 'right' };
                            shellItem.classList.add('is-swiped-right');
                        }
                    }
                });
                const endDrag = () => {
                    dragging = false;
                    axis = '';
                };
                row.addEventListener('pointerup', endDrag);
                row.addEventListener('pointercancel', endDrag);
                row.addEventListener('pointerleave', endDrag);
                row.addEventListener('click', () => {
                    dragging = false;
                    if (moved) { moved = false; return; }
                    if (swipedState.id) {
                        swipedState = { id: '', dir: '' };
                        listContainer.querySelectorAll('.yuzi-ln-swipe-item').forEach((n) => n.classList.remove('is-swiped-left', 'is-swiped-right'));
                        return;
                    }
                    void openChat(conv.conversationId);
                });

                shellItem.append(leftActs, rightActs, row);
                listContainer.append(shellItem);
            });
        };

        paintFolders();
        body.append(renderSearchBox('搜索', paintRows), folderBar, listContainer);
        paintRows();
        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    // ---------- TAB 3: VOOM ----------
    function renderVoomTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-ln-header');
        const title = el('h1', 'yuzi-ln-big-title');
        title.textContent = 'VOOM';
        header.append(title, el('div'));
        frag.append(header);

        const body = createLineBody(true);
        const selfName = asText(stateData.context.user?.name) || '我';
        const selfProfile = {
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        };
        body.append(buildSocialFeedStreamNode({
            platform: LINE_PLATFORM_ID,
            scopeId: activeScopeId,
            facade,
            friends: stateData.lineConversations,
            selfProfile,
            selfName,
            storyTime: stateData.context.storyTime,
            mediaCache,
            hostEl: root,
            getSettings,
            onMutated: () => { scheduleCoalescedRefresh(); },
            onToast: showToast,
            onPreviewImage: (src, caption) => openImageLightbox(src, caption || '图片预览'),
            onOpenSettings: () => openSettingsEntry('comm_worldbook', { returnOnBack: true }),
        }));

        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    // ---------- TAB 4: 钱包 (Wallet / LINE Pay) ----------
    async function renderWalletTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-ln-header');
        const title = el('h1', 'yuzi-ln-big-title');
        title.textContent = '钱包';
        header.append(title, el('div'));
        frag.append(header);

        const body = createLineBody(true);
        const allTransferMessages = [];
        const records = [];
        const pagesList = await Promise.all(
            stateData.lineConversations.map((c) => (
                facade.query.messages?.({ conversationId: c.conversationId, limit: 60 })
                    .then((res) => ({ conv: c, items: asArray(res?.page?.items) }))
                    .catch(() => ({ conv: c, items: [] }))
            )),
        );
        for (const { conv, items } of pagesList) {
            for (const m of items) {
                if (m.type !== 'transfer') continue;
                allTransferMessages.push(m);
                records.push({ conv, msg: m });
            }
        }
        const summary = summarizeTransfersByCurrency(
            allTransferMessages.filter((m) => (m.senderType === 'self' && m.transfer?.status !== 'returned') || (m.senderType !== 'self' && m.transfer?.status === 'accepted')),
            '日元',
        );

        const card = el('section', 'yuzi-ln-wallet-card', { 'data-ln-wallet-card': '1' });
        const brand = el('div', 'yuzi-ln-wallet-brand');
        brand.textContent = 'LINE Pay';
        const stats = el('div', 'yuzi-ln-wallet-stats');
        const s1 = el('div');
        s1.innerHTML = `<div style="font-size:12px;opacity:.88">已收款总额</div><div class="yuzi-ln-wallet-num">${summary.receivedText}</div>`;
        const s2 = el('div');
        s2.innerHTML = `<div style="font-size:12px;opacity:.88">累计转出</div><div class="yuzi-ln-wallet-num">${summary.sentText}</div>`;
        stats.append(s1, s2);
        card.append(brand, stats);
        body.append(card);

        const quickWrap = el('section', 'yuzi-ln-cell-group');
        quickWrap.style.padding = '14px 16px';
        const qGrid = el('div', 'yuzi-ln-services-grid');
        [
            { label: '扫码付款', cls: 'is-green', icon: LN_ICONS.camera, inert: true },
            { label: '好友转账', cls: 'is-blue', icon: LN_ICONS.transfer, inert: false, onClick: () => { activeTab = 'chats'; void render(); } },
            { label: 'LINE Points', cls: 'is-orange', icon: LN_ICONS.spark, inert: true },
            { label: '优惠券', cls: 'is-purple', icon: LN_ICONS.keep, inert: true },
        ].forEach((q) => {
            const tile = btn('', `yuzi-ln-service-tile${q.inert ? ' is-inert-decor' : ''}`, {
                'aria-disabled': q.inert ? 'true' : undefined,
                tabindex: q.inert ? '-1' : undefined,
            });
            const ic = el('span', `yuzi-ln-service-icon ${q.cls}`);
            ic.append(q.icon());
            const lb = el('span');
            lb.textContent = q.label;
            tile.append(ic, lb);
            if (!q.inert && q.onClick) {
                tile.addEventListener('click', q.onClick);
            }
            qGrid.append(tile);
        });
        quickWrap.append(qGrid);
        body.append(quickWrap);

        const ledger = el('section', 'yuzi-ln-cell-group');
        if (!records.length) {
            const empty = el('div', 'yuzi-ln-empty');
            empty.style.padding = '28px 16px';
            empty.textContent = '暂无 LINE Pay 转账记录';
            ledger.append(empty);
        } else {
            records.reverse().forEach(({ conv, msg }) => {
                const row = btn('', 'yuzi-ln-cell');
                const lb = el('span', 'yuzi-ln-cell-label');
                lb.textContent = `${conv.title} · ${asText(msg.transfer?.note) || '转账'}`;
                const vl = el('span', 'yuzi-ln-cell-value');
                vl.textContent = `${msg.senderType === 'self' ? '-' : '+'}${formatMoney(msg.transfer?.amount, msg.transfer?.currency || '日元')}`;
                row.append(lb, vl);
                row.addEventListener('click', () => { void openChat(conv.conversationId); });
                ledger.append(row);
            });
        }
        body.append(ledger);

        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    // ---------- PUSH PAGE: 1:1 LINE 聊天室 ----------
    async function renderChatPage(token, pageInfo, stateData) {
        const conv = stateData.lineConversations.find((c) => c.conversationId === pageInfo.conversationId);
        if (!conv) {
            leaveChatCleanup();
            pageStack.pop();
            return renderChatsTab(stateData);
        }
        if (!session.getPage(conv.conversationId)?.items?.length) {
            await session.loadMessages(conv.conversationId, { retain: false });
        }
        if (!isActive(token)) return document.createDocumentFragment();

        cleanupStreamBindings();

        const frag = document.createDocumentFragment();
        const isGroup = conv.kind === 'group';
        const isRunning = ['queued', 'running'].includes(conv.request?.phase);
        const isTyping = isRunning || (!isGroup && isPacingTyping(activeScopeId, conv.conversationId));
        const otherUnread = stateData.lineConversations
            .filter((c) => c.conversationId !== conv.conversationId)
            .reduce((sum, c) => sum + effectiveUnreadCount(c), 0);

        const header = el('header', 'yuzi-ln-header is-chat-header');
        const left = el('div', 'yuzi-ln-header-left');
        const backBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '返回', 'data-ln-back': '1' });
        backBtn.append(LN_ICONS.back());
        if (otherUnread > 0) {
            const cnt = el('span', 'yuzi-ln-back-count');
            cnt.textContent = otherUnread > 99 ? '99+' : String(otherUnread);
            backBtn.append(cnt);
        }
        backBtn.addEventListener('click', () => {
            leaveChatCleanup();
            pageStack.pop();
            void render();
        });
        const title = el('h1', 'yuzi-ln-sub-title');
        title.textContent = isTyping
            ? '对方正在输入…'
            : isGroup
                ? `${conv.title} (${asArray(conv.group?.members).length + 1})`
                : (conv.remark || conv.formalName || conv.title);
        left.append(backBtn, title);

        const right = el('div', 'yuzi-ln-header-right');
        const searchBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '搜索聊天记录', 'data-ln-inchat-search-btn': '1' });
        searchBtn.append(LN_ICONS.search());
        searchBtn.addEventListener('click', () => {
            inChatSearchOpen = !inChatSearchOpen;
            if (!inChatSearchOpen) inChatSearchQuery = '';
            void render();
        });
        const callBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '通话', 'data-ln-call-btn': '1' });
        callBtn.append(LN_ICONS.phone());
        callBtn.addEventListener('click', () => {
            if (isGroup) {
                showToast('群聊暂不支持发起单人通话');
                return;
            }
            openActionSheet({
                title: `呼叫 ${conv.remark || conv.formalName || conv.title}`,
                items: [
                    {
                        label: '免费语音通话',
                        onSelect: () => startPlatformCall(conv, 'voice', stateData),
                    },
                    {
                        label: '视频通话',
                        onSelect: () => startPlatformCall(conv, 'video', stateData),
                    },
                ],
            });
        });
        const menuBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '聊天菜单', 'data-ln-chat-menu': conv.conversationId });
        menuBtn.append(LN_ICONS.hamburger());
        menuBtn.addEventListener('click', () => {
            pageStack.push({ type: 'chat-menu', conversationId: conv.conversationId });
            void render();
        });
        right.append(searchBtn, callBtn, menuBtn);
        header.append(left, right);
        frag.append(header);

        const room = el('div', 'yuzi-ln-chat-room');
        const bgId = asText(conv.backgroundAssetId);
        if (bgId) {
            mediaCache.bindBackgroundImage(room, bgId, {
                onLoaded: (_target, url) => {
                    room.style.setProperty('--yuzi-ln-chat-bg-image', `url("${url.replace(/"/g, '\\"')}")`);
                    room.classList.add('has-bg');
                },
            });
        }

        if (inChatSearchOpen) {
            const sBar = el('div', 'yuzi-ln-inchat-search');
            const sBox = el('div', 'yuzi-ln-search-box');
            sBox.append(LN_ICONS.search());
            const sInp = el('input', 'yuzi-ln-search-input', {
                type: 'search',
                placeholder: '搜索本聊天室消息',
                value: inChatSearchQuery,
                'data-ln-inchat-search-input': '1',
            });
            sInp.addEventListener('input', () => {
                inChatSearchQuery = sInp.value;
                void render();
            });
            sBox.append(sInp);
            const done = btn('关闭', 'yuzi-ln-search-clear');
            done.addEventListener('click', () => {
                inChatSearchOpen = false;
                inChatSearchQuery = '';
                void render();
            });
            sBar.append(sBox, done);
            room.append(sBar);
        }

        const stream = el('section', 'yuzi-ln-stream phone-app-body', { 'data-ln-stream': conv.conversationId });
        stream.style.background = 'transparent';
        stream.style.color = 'var(--yuzi-ln-text)';
        stream.style.padding = '12px 12px 16px';
        const msgPage = session.getPage(conv.conversationId) || { items: [], hasMore: false };
        const pacedItems = session.getVisibleMessages(conv.conversationId);
        const qFilter = inChatSearchQuery.trim().toLowerCase();
        const visibleMsgs = qFilter
            ? pacedItems.filter((m) => stripCallIdSuffix(asText(m.content)).toLowerCase().includes(qFilter))
            : pacedItems;
        const uxSettings = getGlobalUxSettings();
        const convPresence = !isGroup ? getConversationPresence(activeScopeId, conv.conversationId) : null;
        const inSelectMode = selectionModeIds.has(conv.conversationId);
        const selectedSet = selectedMessages.get(conv.conversationId) || new Set();

        // True upward historical pagination trigger at top of message stream
        if (msgPage.hasMore) {
            const olderBtn = btn('加载更早消息…', 'yuzi-pf-load-older', { 'data-ln-load-older': '1' });
            olderBtn.addEventListener('click', async () => {
                if (olderBtn.disabled) return;
                olderBtn.disabled = true;
                olderBtn.classList.add('is-loading');
                olderBtn.textContent = '加载中…';
                const prevScrollHeight = Number(stream.scrollHeight) || 0;
                const prevScrollTop = Number(stream.scrollTop) || 0;
                try {
                    const nextPage = await session.loadMessages(conv.conversationId, { prepend: true });
                    if (nextPage && !disposed) {
                        pendingScrollRestore = {
                            conversationId: conv.conversationId,
                            prevScrollHeight,
                            prevScrollTop,
                        };
                        await render();
                    }
                } catch (err) {
                    reportError(err);
                    if (olderBtn.isConnected) {
                        olderBtn.disabled = false;
                        olderBtn.classList.remove('is-loading');
                        olderBtn.textContent = '加载更早消息…';
                    }
                }
            });
            stream.append(olderBtn);
        }

        unbindStreamScroll = session.bindInfiniteScrollTop(stream, conv.conversationId, async (_nextPage, info) => {
            pendingScrollRestore = {
                conversationId: conv.conversationId,
                prevScrollHeight: info.prevScrollHeight,
                prevScrollTop: info.prevScrollTop,
            };
            await render();
        });

        let prevDay = '';
        let prevMsg = null;
        const groupMemberCount = isGroup ? Math.max(1, asArray(conv.group?.members).length) : 1;

        visibleMsgs.forEach((msg) => {
            const day = storyDayKey(msg.storyTime);
            const dateBreak = Boolean(day && day !== prevDay);
            if (dateBreak) {
                const pill = el('div', 'yuzi-ln-date-pill');
                pill.textContent = formatDateBadge(msg.storyTime, stateData.context.storyTime);
                stream.append(pill);
                prevDay = day;
            }
            if (msg.senderType === 'system' || msg.type === 'system') {
                const tip = el('div', 'yuzi-ln-system-tip');
                tip.textContent = stripCallIdSuffix(asText(msg.content));
                stream.append(tip);
                prevMsg = null;
                return;
            }
            if (msg.type === 'recalled') {
                const tip = el('div', 'yuzi-ln-system-tip');
                tip.textContent = msg.senderType === 'self'
                    ? '你撤回了一条消息'
                    : `${asText(msg.senderName) || '对方'}撤回了一条消息`;
                stream.append(tip);
                prevMsg = null;
                return;
            }

            const isSelf = msg.senderType === 'self';
            const prevTs = parseStoryTime(prevMsg?.storyTime);
            const curTs = parseStoryTime(msg.storyTime);
            const withinBurstGap = !Number.isFinite(prevTs) || !Number.isFinite(curTs) || Math.abs(curTs - prevTs) <= 3 * 60 * 1000;
            const isBurstCont = Boolean(
                !dateBreak
                && prevMsg
                && withinBurstGap
                && prevMsg.senderType === msg.senderType
                && prevMsg.senderId === msg.senderId
                && prevMsg.type !== 'system'
                && prevMsg.type !== 'recalled',
            );
            const row = el(
                'div',
                `yuzi-ln-msg-row${isSelf ? ' is-self' : ''}${isBurstCont ? ' is-burst-cont' : ''}`,
                { 'data-ln-msg-id': msg.messageId },
            );

            if (inSelectMode) {
                const checked = selectedSet.has(msg.messageId);
                const chk = btn('', `yuzi-ln-msg-check${checked ? ' is-checked' : ''}`);
                if (checked) chk.append(LN_ICONS.check());
                chk.addEventListener('click', () => {
                    if (selectedSet.has(msg.messageId)) selectedSet.delete(msg.messageId);
                    else selectedSet.add(msg.messageId);
                    selectedMessages.set(conv.conversationId, selectedSet);
                    void render();
                });
                row.append(chk);
            }

            // Signature LINE detail: ONLY first message in incoming burst shows circular avatar; self NEVER has right avatar
            const senderPerson = isSelf
                ? null
                : isGroup
                    ? (asArray(conv.group?.members).find((m) => m.personId === msg.senderId) || { formalName: msg.senderName || '成员', avatarAssetId: msg.senderAvatarAssetId })
                    : conv;
            if (!isSelf && senderPerson) {
                if (isBurstCont) {
                    row.append(el('div', 'yuzi-ln-avatar-spacer'));
                } else {
                    const av = renderAvatar(senderPerson, 'is-chat');
                    av.style.cursor = 'pointer';
                    av.addEventListener('click', () => {
                        if (!isGroup) openFriendProfileSheet(conv, stateData);
                    });
                    row.append(av);
                }
            }

            const stack = el('div', 'yuzi-ln-msg-stack');
            if (isGroup && !isSelf && !isBurstCont) {
                const senderLabel = el('span', 'yuzi-ln-msg-sender');
                senderLabel.textContent = asText(msg.senderName || senderPerson?.formalName) || '成员';
                stack.append(senderLabel);
            }

            const bubbleLine = el('div', 'yuzi-ln-bubble-line');
            let contentNode;

            if (msg.type === 'transfer') {
                const tr = asObject(msg.transfer);
                const settled = tr.status && tr.status !== 'pending';
                const card = btn('', `yuzi-ln-pay-bubble${settled ? ' is-settled' : ''}`, { 'data-ln-transfer': msg.messageId });
                const head = el('div', 'yuzi-ln-pay-bubble-head');
                head.innerHTML = `<span>LINE Pay</span><span>${tr.status === 'accepted' ? '已收款' : tr.status === 'returned' ? '已退还' : '转账'}</span>`;
                const bd = el('div', 'yuzi-ln-pay-bubble-body');
                const amt = el('div', 'yuzi-ln-pay-bubble-amount');
                amt.textContent = formatMoney(tr.amount, tr.currency || '日元');
                const nt = el('div', 'yuzi-ln-pay-bubble-note');
                nt.textContent = asText(tr.note) || 'LINE Pay 转账';
                bd.append(amt, nt);
                const foot = el('div', 'yuzi-ln-pay-bubble-foot');
                foot.textContent = settled ? '查看详情' : (isSelf ? '等待对方确认' : '点击确认收款');
                card.append(head, bd, foot);
                card.addEventListener('click', () => openTransferDetailSheet(conv, msg));
                bindMsgLongPress(card, conv, msg, visibleMsgs, stateData);
                contentNode = card;
            } else if (msg.type === 'voice') {
                const isPlaying = voiceController.isPlaying(msg.messageId);
                const isLoading = voiceController.isLoading(msg.messageId);
                const vWrap = el('div', '');
                vWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
                const vb = btn('', `yuzi-ln-bubble yuzi-ln-voice-bubble${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-voice-loading' : ''}`, { 'data-ln-voice': msg.messageId });
                const playCircle = el('span', 'yuzi-ln-voice-play');
                playCircle.append(LN_ICONS.play());
                const bars = el('span', 'yuzi-ln-voice-bars');
                bars.innerHTML = '<span></span><span></span><span></span><span></span><span></span>';
                const dur = el('span');
                dur.style.fontSize = '12.5px';
                dur.textContent = isLoading ? '合成中…' : voiceDurationLabel(msg);
                vb.append(playCircle, bars, dur);
                vb.addEventListener('click', () => { void triggerVoicePlayback(conv, msg); });
                bindMsgLongPress(vb, conv, msg, visibleMsgs, stateData);
                const trBtn = btn(expandedTranscripts.has(msg.messageId) ? '收起' : '文', 'yuzi-ux-transcript-btn', { title: '查看语音原文' });
                trBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (expandedTranscripts.has(msg.messageId)) expandedTranscripts.delete(msg.messageId);
                    else expandedTranscripts.add(msg.messageId);
                    void render();
                });
                vWrap.append(vb, trBtn);
                contentNode = vWrap;
            } else if (msg.type === 'image' || msg.type === 'video') {
                const isVideo = msg.type === 'video';
                const directPath = asText(msg.generatedImagePath);
                const assetId = asText(msg.assetId);
                const wrap = el('div', `yuzi-ux-media-wrap${directPath || assetId ? ' has-image' : ''}`);
                const mc = el('div', 'yuzi-ln-media-card', {
                    'data-ln-media-type': isVideo ? 'video' : 'image',
                });
                mc.style.cursor = 'pointer';
                const ph = el('div', 'yuzi-ln-media-placeholder');
                ph.textContent = `${isVideo ? '🎬 ' : '🖼 '}${asText(msg.content) || (isVideo ? '视频' : '照片')}`;
                mc.append(ph);

                let resolvedImgUrl = directPath;
                if (!isVideo && (assetId || directPath)) {
                    mediaCache.bindMediaImage(mc, {
                        assetId: directPath ? '' : assetId,
                        directUrl: directPath,
                        alt: asText(msg.content),
                        onLoaded: (_img, url) => { resolvedImgUrl = url; },
                    });
                }

                mc.addEventListener('click', async () => {
                    if (isVideo) {
                        const closeViewer = openPlatformMediaViewer({
                            type: 'video',
                            message: msg,
                            conversationId: conv.conversationId,
                            container: root,
                            fallbackHost: root,
                            onToast: showToast,
                        });
                        if (typeof closeViewer === 'function') trackOverlay(closeViewer);
                        return;
                    }
                    const imgUrl = resolvedImgUrl || (assetId ? await mediaCache.loadMedia(assetId) : '');
                    const closeViewer = openPlatformMediaViewer({
                        type: 'image',
                        message: msg,
                        url: imgUrl,
                        imageGenController,
                        conversationId: conv.conversationId,
                        container: root,
                        fallbackHost: root,
                        onRegenerated: async () => {
                            await reloadChat(conv.conversationId);
                        },
                        onToast: showToast,
                    });
                    if (typeof closeViewer === 'function') trackOverlay(closeViewer);
                });

                wrap.append(mc);
                if (!isVideo && imageGenController.isEnabled()) {
                    const genBtn = buildImageGenButton({
                        hasImage: Boolean(directPath),
                        loading: imageGenController.isLoading(msg.messageId),
                        attrs: { 'data-ln-imggen': msg.messageId },
                        onClick: (e) => {
                            e?.stopPropagation?.();
                            void imageGenController.generateMessageImage({
                                conversationId: conv.conversationId,
                                messageId: msg.messageId,
                            });
                        },
                    });
                    wrap.append(genBtn);
                }
                bindMsgLongPress(mc, conv, msg, visibleMsgs, stateData);
                contentNode = wrap;
            } else if (msg.type === 'sticker') {
                const stickerKey = asText(msg.stickerAssetId || msg.stickerId);
                const fallbackDesc = asText(msg.content) || '[表情]';
                if (stickerKey) {
                    const stBubble = el('div', 'yuzi-ln-sticker-bubble', { 'data-ln-custom-sticker': stickerKey });
                    const fb = el('span', 'yuzi-ln-bubble');
                    fb.textContent = fallbackDesc;
                    stBubble.append(fb);
                    mediaCache.bindStickerImage(stBubble, {
                        stickerId: stickerKey,
                        imgClass: 'yuzi-ln-sticker-img',
                        alt: fallbackDesc,
                    });
                    bindMsgLongPress(stBubble, conv, msg, visibleMsgs, stateData);
                    contentNode = stBubble;
                } else {
                    const fb = el('div', 'yuzi-ln-bubble', { 'data-ln-sticker-fallback': '1' });
                    fb.textContent = fallbackDesc;
                    bindMsgLongPress(fb, conv, msg, visibleMsgs, stateData);
                    contentNode = fb;
                }
            } else if (asText(msg.content).startsWith('[位置] ')) {
                const loc = el('div', 'yuzi-ln-location-card');
                const mp = el('div', 'yuzi-ln-location-map');
                mp.append(LN_ICONS.location());
                const inf = el('div', 'yuzi-ln-location-info');
                const nm = el('div', 'yuzi-ln-location-name');
                nm.textContent = asText(msg.content).slice(5);
                const sub = el('div', 'yuzi-ln-location-sub');
                sub.textContent = '位置信息';
                inf.append(nm, sub);
                loc.append(mp, inf);
                bindMsgLongPress(loc, conv, msg, visibleMsgs, stateData);
                contentNode = loc;
            } else if (parseCallBubbleMessage(msg.content)) {
                const callInfo = parseCallBubbleMessage(msg.content);
                const cb = btn('', `yuzi-ux-call-bubble${callInfo.isMissed ? ' is-missed' : ''}`, { 'data-ln-call-bubble': callInfo.callId || '1' });
                cb.textContent = `${callInfo.mode === 'video' ? '📹' : '📞'} ${callInfo.label} · ${callInfo.detail}`;
                cb.addEventListener('click', () => openCallTranscriptModal({
                    hostEl: root,
                    scopeId: activeScopeId,
                    callId: callInfo.callId,
                    fallbackLabel: `${callInfo.label} · ${callInfo.detail}`,
                }));
                bindMsgLongPress(cb, conv, msg, visibleMsgs, stateData);
                contentNode = cb;
            } else {
                const bubble = el('div', 'yuzi-ln-bubble');
                // Signature LINE detail: Quoted reply renders INSIDE the top of the bubble
                if (msg.quote?.content) {
                    const qBox = el('div', 'yuzi-ln-inline-quote');
                    qBox.append(renderAvatar({ formalName: msg.quote.senderName || '对方' }, 'is-quote'));
                    const qCopy = el('div', 'yuzi-ln-inline-quote-copy');
                    const qWho = el('span', 'yuzi-ln-inline-quote-who');
                    qWho.textContent = asText(msg.quote.senderName) || '回复';
                    const qTxt = el('span', 'yuzi-ln-inline-quote-text');
                    qTxt.textContent = stripCallIdSuffix(asText(msg.quote.content));
                    qCopy.append(qWho, qTxt);
                    qBox.append(qCopy);
                    bubble.append(qBox);
                }
                const bodyTxt = el('div');
                bodyTxt.textContent = stripCallIdSuffix(asText(msg.content));
                bubble.append(bodyTxt);
                bindMsgLongPress(bubble, conv, msg, visibleMsgs, stateData);
                contentNode = bubble;
            }

            // Signature LINE detail: authentic Read Receipt ("已读" / "已读 N")
            const meta = el('div', 'yuzi-ln-msg-meta');
            if (isSelf) {
                const receipt = isGroup
                    ? { showReadLabel: true, label: `已读 ${groupMemberCount}` }
                    : getSelfMessageReceiptState(LINE_PLATFORM_ID, msg, convPresence, visibleMsgs);
                if (receipt.showReadLabel) {
                    const readEl = el('span', 'yuzi-ln-read-receipt');
                    readEl.textContent = receipt.label || '已读';
                    meta.append(readEl);
                }
            }
            const clk = el('span');
            clk.textContent = formatClock(msg.storyTime);
            meta.append(clk);

            bubbleLine.append(contentNode, meta);
            stack.append(bubbleLine);

            if (msg.type === 'voice' && expandedTranscripts.has(msg.messageId)) {
                const tr = el('div', 'yuzi-ln-voice-transcript');
                tr.textContent = parseQQVoiceText(msg.content).displayText;
                stack.append(tr);
            }

            const reactEmojis = getMessageReactions(activeScopeId, msg.messageId);
            if (reactEmojis.length > 0) {
                const bar = el('div', 'yuzi-ln-reactions');
                for (const emoji of reactEmojis) {
                    const chip = btn(`${emoji} 1`, 'yuzi-ln-reaction-chip is-mine');
                    chip.addEventListener('click', () => {
                        toggleMessageReaction(activeScopeId, msg.messageId, emoji);
                        void render();
                    });
                    bar.append(chip);
                }
                stack.append(bar);
            }

            row.append(stack);
            stream.append(row);
            prevMsg = msg;
        });

        room.append(stream);

        // B2 Realistic Pacing Deferred Bar (shown above composer when pacing enabled & contact deferred)
        if (!isGroup && uxSettings.pacingEnabled === true && convPresence?.deferred) {
            const defBar = el('div', 'yuzi-pf-deferred-bar', { 'data-ln-deferred-bar': '1' });
            const defTxt = el('span', 'yuzi-pf-deferred-text');
            const statusText = asText(convPresence.deferred.statusText || convPresence.statusText) || '暂时离开';
            defTxt.textContent = `对方当前：${statusText} · 消息已暂存`;
            const wakeBtn = btn('立即请求回复', 'yuzi-pf-deferred-wake', { 'data-ln-deferred-wake': '1' });
            wakeBtn.addEventListener('click', async () => {
                wakeBtn.disabled = true;
                try {
                    const res = await session.retryRequest(conv.conversationId);
                    if (!res?.ok) showToast(res?.error?.message || '请求回复失败');
                    forceScrollBottomNext = true;
                    await reloadChat(conv.conversationId);
                } catch (err) {
                    reportError(err);
                    if (wakeBtn.isConnected) wakeBtn.disabled = false;
                }
            });
            defBar.append(defTxt, wakeBtn);
            room.append(defBar);
        }

        // ---------- 1:1 LINE 底部输入栏 ----------
        const composerWrap = el('div', 'yuzi-ln-composer-wrap', { 'data-phone-bottom-bar': '' });
        if (inSelectMode) {
            const sbar = el('div', 'yuzi-ln-select-bar');
            const cBtn = btn('取消', 'yuzi-ln-search-clear');
            cBtn.addEventListener('click', () => {
                selectionModeIds.delete(conv.conversationId);
                selectedMessages.delete(conv.conversationId);
                void render();
            });
            const info = el('span');
            info.style.fontSize = '13.5px';
            info.textContent = `已选 ${selectedSet.size} 条`;
            const recent5Btn = btn('近5条', 'yuzi-ln-search-clear', { 'data-ln-sel-recent5': '1' });
            recent5Btn.addEventListener('click', () => {
                const items = visibleMsgs.filter((m) => m && !m.deleted && m.type !== 'recalled');
                selectedSet.clear();
                items.slice(-5).forEach((m) => selectedSet.add(m.messageId));
                void render();
            });
            const showBtn = btn('给正文看', 'yuzi-ln-search-clear', { 'data-ln-sel-show-story': '1' });
            showBtn.disabled = selectedSet.size === 0;
            showBtn.addEventListener('click', async () => {
                const chosen = visibleMsgs.filter((m) => selectedSet.has(m.messageId));
                if (!chosen.length) return;
                await showChatMessagesToStory({
                    platform: LINE_PLATFORM_ID,
                    conversation: conv,
                    messages: chosen,
                    selfName: asText(stateData.context.user?.name) || '我',
                    scopeId: activeScopeId,
                    resolvePersonName: (pid) => resolvePersonNameForConv(conv, pid),
                    onToast: showToast,
                });
                selectionModeIds.delete(conv.conversationId);
                selectedMessages.delete(conv.conversationId);
                void render();
            });
            const dBtn = btn('删除', 'yuzi-ln-search-clear');
            dBtn.style.color = 'var(--yuzi-ln-red)';
            dBtn.addEventListener('click', async () => {
                const ids = [...selectedSet];
                if (!ids.length) return;
                const res = await session.deleteMessages(conv.conversationId, ids);
                if (!res?.ok) { showToast(res?.error?.message || '删除失败'); return; }
                selectionModeIds.delete(conv.conversationId);
                selectedMessages.delete(conv.conversationId);
                await reloadChat(conv.conversationId);
            });
            sbar.append(cBtn, info, recent5Btn, showBtn, dBtn);
            composerWrap.append(sbar);
        } else {
            const quote = quoteDrafts.get(conv.conversationId);
            if (quote) {
                const qp = el('div', 'yuzi-ln-quote-preview');
                const qCopy = el('div', 'yuzi-ln-quote-preview-copy');
                const qw = el('div', 'yuzi-ln-quote-preview-who');
                qw.textContent = `回复 ${quote.senderName || conv.title}`;
                const qt = el('div', 'yuzi-ln-quote-preview-txt');
                qt.textContent = cleanMessagePreview(quote);
                qCopy.append(qw, qt);
                const qx = btn('', 'yuzi-ln-icon-btn');
                qx.append(LN_ICONS.close());
                qx.addEventListener('click', () => { quoteDrafts.delete(conv.conversationId); void render(); });
                qp.append(qCopy, qx);
                composerWrap.append(qp);
            }

            const batchMode = session.isBatchSendMode();
            const row = el('div', 'yuzi-ln-composer-row');
            const toolsSlot = el('div', 'yuzi-ln-composer-tools');
            const pill = el('div', 'yuzi-ln-input-pill');
            const inputNode = el('textarea', 'yuzi-ln-input', {
                rows: '1',
                placeholder: conv.canSend ? (batchMode ? 'Aa（批量模式：回车暂存）' : 'Aa') : '当前会话只读',
                'aria-label': 'LINE 消息输入框',
                'data-ln-input': '1',
            });
            inputNode.disabled = !conv.canSend;
            inputNode.value = drafts.get(conv.conversationId) || '';

            const emojiBtn = btn('', 'yuzi-ln-inline-emoji', { 'aria-label': '表情包', 'data-ln-emoji-toggle': '1' });
            emojiBtn.append(LN_ICONS.smiley());
            emojiBtn.addEventListener('click', () => {
                const next = activeDrawer === 'sticker' ? '' : 'sticker';
                if (next && !activeDrawer) animateDrawerNext = true;
                activeDrawer = next;
                void render();
            });
            pill.append(inputNode, emojiBtn);

            const rightSlot = el('div');
            rightSlot.style.cssText = 'display:inline-flex;align-items:center;gap:4px;flex-shrink:0;';

            const syncComposerChrome = () => {
                const hasText = asText(inputNode.value).length > 0;
                // Signature LINE input bar: collapses [+ 📷 🖼] into '>' chevron while typing
                toolsSlot.replaceChildren();
                if (hasText && !toolsExpandedWhileTyping) {
                    const expandBtn = btn('', 'yuzi-ln-tool-btn', { 'aria-label': '展开工具栏', 'data-ln-expand-tools': '1' });
                    expandBtn.append(LN_ICONS.chevronRight());
                    expandBtn.addEventListener('click', () => {
                        toolsExpandedWhileTyping = true;
                        syncComposerChrome();
                    });
                    toolsSlot.append(expandBtn);
                } else {
                    const plusBtn = btn('', 'yuzi-ln-tool-btn', { 'aria-label': '更多功能', 'data-ln-drawer-toggle': '1' });
                    plusBtn.append(LN_ICONS.plus());
                    plusBtn.addEventListener('click', () => {
                        const next = activeDrawer === 'plus' ? '' : 'plus';
                        if (next && !activeDrawer) animateDrawerNext = true;
                        activeDrawer = next;
                        void render();
                    });
                    const camBtn = btn('', 'yuzi-ln-tool-btn', { 'aria-label': '相机' });
                    camBtn.append(LN_ICONS.camera());
                    camBtn.addEventListener('click', () => openSendMediaDialog(conv, 'video'));
                    const galBtn = btn('', 'yuzi-ln-tool-btn', { 'aria-label': '相册' });
                    galBtn.append(LN_ICONS.gallery());
                    galBtn.addEventListener('click', () => openSendMediaDialog(conv, 'image'));
                    toolsSlot.append(plusBtn, camBtn, galBtn);
                }

                // Right slot: Stop while running; in batch mode show queue-send/mic + 「请求回复」; in normal mode show paper plane or mic
                rightSlot.replaceChildren();
                if (isRunning) {
                    const stopBtn = btn('', 'yuzi-ln-send-plane is-stop', { 'aria-label': '停止生成', 'data-ln-stop': '1' });
                    stopBtn.append(LN_ICONS.stopSquare());
                    stopBtn.addEventListener('click', async () => {
                        await session.stopGeneration(conv.conversationId);
                        await render();
                    });
                    rightSlot.append(stopBtn);
                } else if (batchMode && conv.canSend) {
                    if (hasText) {
                        const queueBtn = btn('', 'yuzi-ln-send-plane', { 'aria-label': '暂存发送', 'data-ln-send': '1' });
                        queueBtn.append(LN_ICONS.sendPlane());
                        queueBtn.addEventListener('click', () => { void submitText(conv, inputNode.value).catch(reportError); });
                        rightSlot.append(queueBtn);
                    } else {
                        const micBtn = btn('', 'yuzi-ln-tool-btn', { 'aria-label': '语音消息', 'data-ln-mic': '1' });
                        micBtn.append(LN_ICONS.mic());
                        micBtn.addEventListener('click', () => openSendVoiceDialog(conv));
                        rightSlot.append(micBtn);
                    }
                    const batchBtn = btn('请求回复', 'yuzi-pf-batch-send-btn', { 'data-ln-batch-send': '1' });
                    batchBtn.addEventListener('click', async () => {
                        batchBtn.disabled = true;
                        try {
                            const runBatch = getBatchSubmitter(conv);
                            const res = await runBatch(inputNode.value);
                            if (!res?.ok && res?.status !== 'busy') {
                                showToast(res?.error?.message || '请求回复失败');
                            }
                            forceScrollBottomNext = true;
                            await reloadChat(conv.conversationId);
                        } catch (err) {
                            reportError(err);
                        } finally {
                            if (batchBtn.isConnected) batchBtn.disabled = false;
                        }
                    });
                    rightSlot.append(batchBtn);
                } else if (hasText && conv.canSend) {
                    const sendBtn = btn('', 'yuzi-ln-send-plane', { 'aria-label': '发送', 'data-ln-send': '1' });
                    sendBtn.append(LN_ICONS.sendPlane());
                    sendBtn.addEventListener('click', () => {
                        const textToSend = inputNode.value;
                        drafts.set(conv.conversationId, '');
                        inputNode.value = '';
                        toolsExpandedWhileTyping = false;
                        composerAutoHeight.schedule(inputNode);
                        syncComposerChrome();
                        void submitText(conv, textToSend).catch((err) => {
                            drafts.set(conv.conversationId, textToSend);
                            inputNode.value = textToSend;
                            composerAutoHeight.schedule(inputNode);
                            syncComposerChrome();
                            reportError(err);
                        });
                    });
                    rightSlot.append(sendBtn);
                } else {
                    const micBtn = btn('', 'yuzi-ln-tool-btn', { 'aria-label': '语音消息', 'data-ln-mic': '1' });
                    micBtn.append(LN_ICONS.mic());
                    micBtn.addEventListener('click', () => openSendVoiceDialog(conv));
                    rightSlot.append(micBtn);
                }
            };

            syncComposerChrome();
            composerAutoHeight.schedule(inputNode);
            let suppressNextNewlineInput = false;
            inputNode.addEventListener('input', () => {
                if (suppressNextNewlineInput && /^[\r\n]*$/.test(inputNode.value)) {
                    suppressNextNewlineInput = false;
                    inputNode.value = '';
                    drafts.set(conv.conversationId, '');
                    composerAutoHeight.schedule(inputNode);
                    syncComposerChrome();
                    return;
                }
                suppressNextNewlineInput = false;
                drafts.set(conv.conversationId, inputNode.value);
                if (!asText(inputNode.value)) toolsExpandedWhileTyping = false;
                composerAutoHeight.schedule(inputNode);
                syncComposerChrome();
            });
            inputNode.addEventListener('keydown', (e) => {
                if (!shouldSubmitComposerKey(e)) return;
                e.preventDefault();
                e.stopPropagation();
                const textToSend = inputNode.value;
                suppressNextNewlineInput = true;
                drafts.set(conv.conversationId, '');
                inputNode.value = '';
                toolsExpandedWhileTyping = false;
                composerAutoHeight.schedule(inputNode);
                syncComposerChrome();
                queueMicrotask(() => {
                    if (inputNode.isConnected && /^[\r\n]+$/.test(inputNode.value)) {
                        inputNode.value = '';
                        drafts.set(conv.conversationId, '');
                        composerAutoHeight.schedule(inputNode);
                        syncComposerChrome();
                    }
                });
                void submitText(conv, textToSend).catch((err) => {
                    suppressNextNewlineInput = false;
                    drafts.set(conv.conversationId, textToSend);
                    inputNode.value = textToSend;
                    composerAutoHeight.schedule(inputNode);
                    syncComposerChrome();
                    reportError(err);
                });
            });

            row.append(toolsSlot, pill, rightSlot);
            composerWrap.append(row);

            if (activeDrawer === 'plus') {
                const cls = `yuzi-ln-drawer${animateDrawerNext ? ' is-animating' : ''}`;
                animateDrawerNext = false;
                const drawer = el('div', cls, { 'data-ln-plus-drawer': '1' });
                const grid = el('div', 'yuzi-ln-plus-grid');
                [
                    { label: '照片', icon: LN_ICONS.gallery, onClick: () => openSendMediaDialog(conv, 'image') },
                    { label: '相机', icon: LN_ICONS.camera, onClick: () => openSendMediaDialog(conv, 'video') },
                    {
                        label: '通话',
                        icon: LN_ICONS.phone,
                        onClick: () => {
                            activeDrawer = '';
                            if (isGroup) {
                                showToast('群聊暂不支持发起单人通话');
                                void render();
                                return;
                            }
                            openActionSheet({
                                title: `呼叫 ${conv.remark || conv.formalName || conv.title}`,
                                items: [
                                    { label: '免费语音通话', onSelect: () => startPlatformCall(conv, 'voice', stateData) },
                                    { label: '视频通话', onSelect: () => startPlatformCall(conv, 'video', stateData) },
                                ],
                            });
                        },
                    },
                    { label: '位置', icon: LN_ICONS.location, onClick: () => openSendLocationDialog(conv) },
                    { label: '转账', icon: LN_ICONS.transfer, onClick: () => openSendTransferDialog(conv) },
                    { label: '语音消息', icon: LN_ICONS.mic, onClick: () => openSendVoiceDialog(conv) },
                    { label: 'Keep', icon: LN_ICONS.keep, onClick: () => { activeDrawer = ''; pageStack.push({ type: 'keep' }); void render(); } },
                    {
                        label: '请求回复',
                        icon: LN_ICONS.refresh,
                        onClick: async () => {
                            activeDrawer = '';
                            const res = await session.retryRequest(conv.conversationId);
                            if (!res?.ok) showToast(res?.error?.message || '暂时无法请求回复');
                            else {
                                forceScrollBottomNext = true;
                                await reloadChat(conv.conversationId);
                            }
                        },
                    },
                ].forEach((t) => {
                    const b = btn('', 'yuzi-ln-plus-tile', { 'data-ln-tile': t.label });
                    const c = el('span', 'yuzi-ln-plus-circle');
                    c.append(t.icon());
                    const lb = el('span');
                    lb.textContent = t.label;
                    b.append(c, lb);
                    b.addEventListener('click', t.onClick);
                    grid.append(b);
                });
                drawer.append(grid);
                composerWrap.append(drawer);
            } else if (activeDrawer === 'sticker') {
                const cls = `yuzi-ln-drawer${animateDrawerNext ? ' is-animating' : ''}`;
                animateDrawerNext = false;
                const drawer = el('div', cls, { 'data-ln-emoji-drawer': '1', 'data-ln-sticker-drawer': '1' });

                const openCustomStickers = () => {
                    void openPlatformStickerSheet({
                        facade,
                        conversationId: conv.conversationId,
                        container: root,
                        onSendSticker: async (sticker) => {
                            activeDrawer = '';
                            const res = await session.sendSticker(conv.conversationId, sticker.stickerId, {
                                description: asText(sticker.description),
                                content: asText(sticker.description) || '[表情]',
                                isGroup,
                            });
                            if (!res?.ok) {
                                showToast(res?.error?.message || '发送失败');
                                return;
                            }
                            forceScrollBottomNext = true;
                            await reloadChat(conv.conversationId);
                        },
                        onChanged: () => {
                            mediaCache.invalidateStickers();
                            void render();
                        },
                        onToast: showToast,
                    });
                };

                const headBar = el('div');
                headBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;';
                const headTitle = el('span');
                headTitle.style.cssText = 'font-size:12.5px;font-weight:600;color:var(--yuzi-ln-text-secondary);';
                headTitle.textContent = '表情包';
                const customBtn = btn('上传 / 管理', 'yuzi-ln-search-clear', { 'data-ln-open-custom-stickers': '1' });
                customBtn.style.color = 'var(--yuzi-ln-green)';
                customBtn.style.fontWeight = '600';
                customBtn.addEventListener('click', openCustomStickers);
                headBar.append(headTitle, customBtn);
                drawer.append(headBar);

                const stickersRes = await facade.query.stickers?.();
                if (!isActive(token)) return document.createDocumentFragment();
                const customStickers = asArray(stickersRes?.stickers);
                const grid = el('div', 'yuzi-ln-sticker-grid');

                if (customStickers.length === 0) {
                    const emptyTip = el('div', 'yuzi-pf-sticker-empty');
                    emptyTip.textContent = '暂无表情包，点击「上传 / 管理」添加';
                    grid.append(emptyTip);
                } else {
                    customStickers.forEach((st) => {
                        const label = asText(st.description) || '表情';
                        const cell = btn('', 'yuzi-ln-sticker-pick', {
                            title: label,
                            'aria-label': label,
                            'data-ln-send-custom-sticker': st.stickerId,
                        });
                        const fbLabel = el('span', 'yuzi-pf-sticker-label');
                        fbLabel.textContent = label;
                        cell.append(fbLabel);
                        mediaCache.bindStickerImage(cell, {
                            stickerId: st.stickerId,
                            imgClass: 'yuzi-pf-sticker-img',
                            alt: label,
                        });
                        cell.addEventListener('click', async () => {
                            activeDrawer = '';
                            const res = await session.sendSticker(conv.conversationId, st.stickerId, {
                                description: asText(st.description),
                                content: asText(st.description) || '[表情]',
                                isGroup,
                            });
                            if (!res?.ok) showToast(res?.error?.message || '发送失败');
                            else {
                                forceScrollBottomNext = true;
                                await reloadChat(conv.conversationId);
                            }
                        });
                        grid.append(cell);
                    });
                }

                // Upload / manage custom sticker tile
                const addTile = btn('', 'yuzi-pf-sticker-cell yuzi-pf-sticker-add', { 'data-ln-sticker-manage-tile': '1' });
                addTile.append(LN_ICONS.plus());
                const addLbl = el('span');
                addLbl.textContent = '上传/管理';
                addTile.append(addLbl);
                addTile.addEventListener('click', openCustomStickers);
                grid.append(addTile);

                drawer.append(grid);
                composerWrap.append(drawer);
            }
        }

        room.append(composerWrap);
        frag.append(room);
        return frag;
    }

    // ---------- PUSH PAGE: 聊天菜单 (☰) ----------
    async function renderChatMenuPage(token, pageInfo, stateData) {
        const conv = stateData.lineConversations.find((c) => c.conversationId === pageInfo.conversationId);
        if (!conv) { pageStack.pop(); return renderChatsTab(stateData); }
        const isGroup = conv.kind === 'group';
        let person = null;
        if (!isGroup && conv.personId && typeof facade.query.person === 'function') {
            try {
                const pRes = await facade.query.person({ personId: conv.personId });
                if (pRes?.ok && pRes.person) person = pRes.person;
            } catch {}
        }
        if (!isActive(token)) return document.createDocumentFragment();

        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-ln-header is-sub');
        const left = el('div', 'yuzi-ln-header-left');
        const backBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '返回', 'data-ln-back': '1' });
        backBtn.append(LN_ICONS.back());
        backBtn.addEventListener('click', () => { pageStack.pop(); void render(); });
        const title = el('h1', 'yuzi-ln-sub-title');
        title.textContent = isGroup ? '群聊菜单' : '聊天室菜单';
        left.append(backBtn, title);
        header.append(left, el('div'));
        frag.append(header);

        const body = createLineBody(true);
        const quickRow = el('section', 'yuzi-ln-menu-quick-row');
        const convPrefs = getConvPrefs(activeScopeId, conv.conversationId);
        const muted = convPrefs.muted;
        const pinned = convPrefs.pinned;
        const openGroupManager = () => {
            openPlatformGroupManageSheet({
                facade,
                conversation: conv,
                samePlatformFriends: stateData.allFriends,
                container: root,
                onUpdated: () => { void render(); },
                onLeft: () => {
                    pageStack.length = 0;
                    void render();
                },
                onToast: showToast,
            });
        };

        [
            {
                label: muted ? '已静音' : '消息免打扰',
                active: muted,
                icon: muted ? LN_ICONS.bellOff : LN_ICONS.bell,
                onClick: () => {
                    const nextMuted = !muted;
                    patchConvPrefs(activeScopeId, conv.conversationId, { muted: nextMuted });
                    void facade.intent.syncLiveStatusWorldbook?.({});
                    showToast(nextMuted ? '已开启消息免打扰' : '已关闭消息免打扰');
                    void render();
                },
            },
            {
                label: pinned ? '已置顶' : '置顶聊天',
                active: pinned,
                icon: LN_ICONS.pin,
                onClick: () => {
                    const nextPinned = !pinned;
                    patchConvPrefs(activeScopeId, conv.conversationId, { pinned: nextPinned });
                    showToast(nextPinned ? '已置顶聊天' : '已取消置顶');
                    void render();
                },
            },
            isGroup
                ? {
                    label: '群聊管理',
                    active: false,
                    icon: LN_ICONS.users,
                    onClick: openGroupManager,
                }
                : {
                    label: '免费通话',
                    active: false,
                    icon: LN_ICONS.phone,
                    onClick: () => openActionSheet({
                        title: `呼叫 ${conv.remark || conv.formalName || conv.title}`,
                        items: [
                            { label: '免费语音通话', onSelect: () => startPlatformCall(conv, 'voice', stateData) },
                            { label: '视频通话', onSelect: () => startPlatformCall(conv, 'video', stateData) },
                        ],
                    }),
                },
            {
                label: '搜索消息',
                active: false,
                icon: LN_ICONS.search,
                onClick: () => {
                    inChatSearchOpen = true;
                    pageStack.pop();
                    void render();
                },
            },
        ].forEach((q) => {
            const b = btn('', 'yuzi-ln-menu-quick-btn');
            const ic = el('span', `yuzi-ln-menu-quick-icon${q.active ? ' is-active' : ''}`);
            ic.append(q.icon());
            const lb = el('span');
            lb.textContent = q.label;
            b.append(ic, lb);
            b.addEventListener('click', q.onClick);
            quickRow.append(b);
        });
        body.append(quickRow);

        const g1 = el('section', 'yuzi-ln-cell-group');
        if (!isGroup) {
            const avRow = btn('', 'yuzi-ln-cell', { 'data-ln-edit-friend-avatar': conv.conversationId });
            const lb = el('span', 'yuzi-ln-cell-label');
            lb.textContent = '更换对方头像';
            const arr = el('span', 'yuzi-ln-cell-arrow');
            arr.append(LN_ICONS.chevronRight());
            avRow.append(lb, renderAvatar(conv, 'is-mini'), arr);
            avRow.addEventListener('click', () => openProfileMediaSheet({
                title: `更换「${conv.remark || conv.formalName || conv.title}」的头像`,
                owner: 'private',
                conversationId: conv.conversationId,
                fieldName: 'avatarAssetId',
                mediaKind: 'avatar',
                library: 'avatar',
                currentAssetId: resolvePlatformAvatarAssetId(conv, LINE_PLATFORM_ID),
                currentUrl: conv.avatarUrl,
                hasOverride: hasPlatformAvatarOverride(conv, LINE_PLATFORM_ID),
            }));
            g1.append(avRow);

            const remRow = btn('', 'yuzi-ln-cell');
            const rLb = el('span', 'yuzi-ln-cell-label');
            rLb.textContent = '好友备注名';
            const rVal = el('span', 'yuzi-ln-cell-value');
            rVal.textContent = conv.remark || '未设置';
            const rArr = el('span', 'yuzi-ln-cell-arrow');
            rArr.append(LN_ICONS.chevronRight());
            remRow.append(rLb, rVal, rArr);
            remRow.addEventListener('click', () => {
                const inp = el('input', 'yuzi-ln-dialog-input', { value: conv.remark || '', placeholder: '输入备注名' });
                openDialog({
                    title: '设置备注名',
                    bodyEl: inp,
                    confirmText: '保存',
                    onConfirm: async () => {
                        const res = await facade.intent.updatePrivateProfile?.({
                            conversationId: conv.conversationId,
                            profile: { remark: asText(inp.value) },
                        });
                        if (!res?.ok) throw new Error(res?.error?.message || '保存失败');
                        await render();
                    },
                });
            });
            g1.append(remRow);

            // Fish Audio 联系人音色绑定
            if (conv.personId) {
                const currentVoiceId = asText(person?.voiceId || conv.voiceId);
                const currentVoice = person?.voice || conv.voice || null;
                const voiceLabel = currentVoice?.name || (currentVoiceId ? '已配置' : '未配置');
                const voiceRow = btn('', 'yuzi-ln-cell', { 'data-ln-contact-voice': conv.personId });
                const vLb = el('span', 'yuzi-ln-cell-label');
                vLb.textContent = '联系人音色（Fish Audio）';
                const vVal = el('span', 'yuzi-ln-cell-value');
                vVal.textContent = voiceLabel;
                const vArr = el('span', 'yuzi-ln-cell-arrow');
                vArr.append(LN_ICONS.chevronRight());
                voiceRow.append(vLb, vVal, vArr);
                voiceRow.addEventListener('click', () => {
                    void openPlatformContactVoicePicker({
                        facade,
                        personId: conv.personId,
                        currentVoiceId,
                        currentVoice,
                        onUpdated: () => { void render(); },
                        onToast: showToast,
                    });
                });
                g1.append(voiceRow);
            }
        } else {
            // QQ 级完整群聊管理入口
            const memberCount = asArray(conv.group?.memberIds).length + (conv.group?.selfExited ? 0 : 1);
            const grpRow = btn('', 'yuzi-ln-cell', { 'data-ln-group-manage': conv.conversationId });
            const gLb = el('span', 'yuzi-ln-cell-label');
            gLb.textContent = '群聊管理';
            const gVal = el('span', 'yuzi-ln-cell-value');
            gVal.textContent = `${memberCount} 人`;
            const gArr = el('span', 'yuzi-ln-cell-arrow');
            gArr.append(LN_ICONS.chevronRight());
            grpRow.append(gLb, gVal, gArr);
            grpRow.addEventListener('click', openGroupManager);
            g1.append(grpRow);
        }

        const bgRow = btn('', 'yuzi-ln-cell', { 'data-ln-edit-chat-bg': conv.conversationId });
        const bgLb = el('span', 'yuzi-ln-cell-label');
        bgLb.textContent = '设置当前聊天壁纸';
        const bgArr = el('span', 'yuzi-ln-cell-arrow');
        bgArr.append(LN_ICONS.chevronRight());
        if (asText(conv.backgroundAssetId)) {
            const thumb = el('span', 'yuzi-ln-bg-thumb');
            const bgAsset = asText(conv.backgroundAssetId);
            mediaCache.bindMediaImage(thumb, { assetId: bgAsset, alt: '' });
            bgRow.append(bgLb, thumb, bgArr);
        } else {
            const val = el('span', 'yuzi-ln-cell-value');
            val.textContent = '经典天蓝';
            bgRow.append(bgLb, val, bgArr);
        }
        bgRow.addEventListener('click', () => openProfileMediaSheet({
            title: '设置当前聊天壁纸',
            owner: isGroup ? 'group' : 'private',
            conversationId: conv.conversationId,
            fieldName: 'backgroundAssetId',
            mediaKind: 'background',
            library: 'chat-background',
            currentAssetId: conv.backgroundAssetId,
        }));
        g1.append(bgRow);

        const themeRow = btn('', 'yuzi-ln-cell', { 'data-ln-chat-theme': '1' });
        const tLb = el('span', 'yuzi-ln-cell-label');
        tLb.textContent = 'LINE 主题色';
        const tVal = el('span', 'yuzi-ln-cell-value');
        tVal.textContent = currentLineThemeLabel(activeScopeId);
        const tArr = el('span', 'yuzi-ln-cell-arrow');
        tArr.append(LN_ICONS.chevronRight());
        themeRow.append(tLb, tVal, tArr);
        themeRow.addEventListener('click', () => {
            pageStack.push({ type: 'themes' });
            void render();
        });
        g1.append(themeRow);

        // 完整 5 项单会话世界书配置面板
        const globalWbEnabled = stateData.globalSettings?.worldbook?.enabled === true;
        const wbStatus = !globalWbEnabled
            ? '全局未开'
            : (conv.injection?.enabled === true ? '已开启' : '已关闭');
        const wbRow = btn('', 'yuzi-ln-cell', { 'data-ln-worldbook-config': conv.conversationId });
        const wbLb = el('span', 'yuzi-ln-cell-label');
        wbLb.textContent = '单会话世界书配置';
        const wbVal = el('span', 'yuzi-ln-cell-value');
        wbVal.textContent = wbStatus;
        const wbArr = el('span', 'yuzi-ln-cell-arrow');
        wbArr.append(LN_ICONS.chevronRight());
        wbRow.append(wbLb, wbVal, wbArr);
        wbRow.addEventListener('click', () => {
            openPlatformWorldbookSheet({
                facade,
                conversation: conv,
                globalWorldbookEnabled: globalWbEnabled,
                container: root,
                onUpdated: () => { void render(); },
                onToast: showToast,
            });
        });
        g1.append(wbRow);

        const platRow = btn('', 'yuzi-ln-cell');
        const pLb = el('span', 'yuzi-ln-cell-label');
        pLb.textContent = '所属通讯软件';
        const pVal = el('span', 'yuzi-ln-cell-value');
        pVal.textContent = 'LINE（可迁移）';
        const pArr = el('span', 'yuzi-ln-cell-arrow');
        pArr.append(LN_ICONS.chevronRight());
        platRow.append(pLb, pVal, pArr);
        platRow.addEventListener('click', () => openActionSheet({
            title: `将“${conv.title}”迁移到其他通讯软件`,
            items: [
                {
                    label: '迁移到 微信',
                    onSelect: async () => {
                        const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WECHAT_PLATFORM_ID });
                        if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                        leaveChatCleanup();
                        pageStack.length = 0;
                        showToast('已迁移到微信');
                        await render();
                    },
                },
                {
                    label: '迁移到 WhatsApp',
                    onSelect: async () => {
                        const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WHATSAPP_PLATFORM_ID });
                        if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                        leaveChatCleanup();
                        pageStack.length = 0;
                        showToast('已迁移到 WhatsApp');
                        await render();
                    },
                },
                {
                    label: '迁移到 KakaoTalk',
                    onSelect: async () => {
                        const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: KAKAOTALK_PLATFORM_ID });
                        if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                        leaveChatCleanup();
                        pageStack.length = 0;
                        showToast('已迁移到 KakaoTalk');
                        await render();
                    },
                },
                {
                    label: '迁移到 QQ',
                    onSelect: async () => {
                        const res = await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: QQ_PLATFORM_ID });
                        if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                        leaveChatCleanup();
                        pageStack.length = 0;
                        showToast('已迁移到 QQ');
                        await render();
                    },
                },
            ],
        }));
        g1.append(platRow);
        body.append(g1);

        const g2 = el('section', 'yuzi-ln-cell-group');
        const delRow = btn('', 'yuzi-ln-cell', { 'data-ln-delete-conv': conv.conversationId });
        const dLb = el('span', 'yuzi-ln-cell-label is-danger');
        dLb.textContent = isGroup ? '清空群聊记录' : '删除聊天室';
        delRow.append(dLb);
        delRow.addEventListener('click', () => openDialog({
            title: isGroup ? `确定清空“${conv.title}”的群聊记录？` : `确定删除“${conv.title}”的聊天记录？`,
            confirmText: isGroup ? '清空' : '删除',
            danger: true,
            onConfirm: async () => {
                const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
                session.resetMessages(conv.conversationId);
                drafts.delete(conv.conversationId);
                quoteDrafts.delete(conv.conversationId);
                leaveChatCleanup();
                pageStack.length = 0;
                showToast(isGroup ? '已清空群聊记录' : '已删除会话');
                await render();
            },
        }));
        g2.append(delRow);
        body.append(g2);

        frag.append(body);
        return frag;
    }

    function renderSubPageHeader(titleText, { rightBtn = null } = {}) {
        const header = el('header', 'yuzi-ln-header is-sub');
        const left = el('div', 'yuzi-ln-header-left');
        const backBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '返回', 'data-ln-back': '1' });
        backBtn.append(LN_ICONS.back());
        backBtn.addEventListener('click', () => {
            pageStack.pop();
            void render();
        });
        const title = el('h1', 'yuzi-ln-sub-title');
        title.textContent = titleText;
        left.append(backBtn, title);
        const right = el('div', 'yuzi-ln-header-right');
        if (rightBtn) right.append(rightBtn);
        header.append(left, right);
        return header;
    }

    function renderMeEditPage(stateData) {
        const frag = document.createDocumentFragment();
        frag.append(renderSubPageHeader('个人资料'));
        const body = createLineBody(true);
        const selfName = asText(stateData.context.user?.name) || '我';
        const g1 = el('section', 'yuzi-ln-cell-group');

        const avRow = btn('', 'yuzi-ln-cell', { 'data-ln-edit-self-avatar': '1' });
        const aLb = el('span', 'yuzi-ln-cell-label');
        aLb.textContent = '头像';
        const aArr = el('span', 'yuzi-ln-cell-arrow');
        aArr.append(LN_ICONS.chevronRight());
        avRow.append(aLb, renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-friend'), aArr);
        avRow.addEventListener('click', () => openProfileMediaSheet({
            title: '更换我的 LINE 头像',
            owner: 'current',
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: resolvePlatformAvatarAssetId(stateData.selfProfile, LINE_PLATFORM_ID),
            currentUrl: stateData.context.user?.avatar,
            hasOverride: hasPlatformAvatarOverride(stateData.selfProfile, LINE_PLATFORM_ID),
        }));

        const makeRow = (label, value, onClick = null) => {
            const r = onClick ? btn('', 'yuzi-ln-cell') : el('div', 'yuzi-ln-cell');
            const l = el('span', 'yuzi-ln-cell-label');
            l.textContent = label;
            const v = el('span', 'yuzi-ln-cell-value');
            v.textContent = value || '未设置';
            r.append(l, v);
            if (onClick) {
                const a = el('span', 'yuzi-ln-cell-arrow');
                a.append(LN_ICONS.chevronRight());
                r.append(a);
                r.addEventListener('click', onClick);
            }
            return r;
        };

        g1.append(
            avRow,
            makeRow('姓名', selfName),
            makeRow('LINE ID', lineIdFor(selfName, 'self')),
            makeRow('状态消息', selfStatus || stateData.selfProfile.signature || '未设置', openStatusDialog),
        );
        body.append(g1);
        frag.append(body);
        return frag;
    }

    function renderSettingsPage() {
        const frag = document.createDocumentFragment();
        frag.append(renderSubPageHeader('设置'));
        const body = createLineBody(true);

        const g1 = el('section', 'yuzi-ln-cell-group');
        const commRow = btn('', 'yuzi-ln-cell', { 'data-ln-open-comm-settings': '1' });
        const commLb = el('span', 'yuzi-ln-cell-label');
        commLb.textContent = '前往通讯与社交设置';
        const commArr = el('span', 'yuzi-ln-cell-arrow');
        commArr.append(LN_ICONS.chevronRight());
        commRow.append(commLb, commArr);
        commRow.addEventListener('click', () => openSettingsEntry('comm'));

        const themeRow = btn('', 'yuzi-ln-cell', { 'data-ln-settings-theme': '1' });
        const themeLb = el('span', 'yuzi-ln-cell-label');
        themeLb.textContent = 'LINE 主题配色';
        const themeVal = el('span', 'yuzi-ln-cell-value');
        themeVal.textContent = currentLineThemeLabel(activeScopeId);
        const themeArr = el('span', 'yuzi-ln-cell-arrow');
        themeArr.append(LN_ICONS.chevronRight());
        themeRow.append(themeLb, themeVal, themeArr);
        themeRow.addEventListener('click', () => {
            pageStack.push({ type: 'themes' });
            void render();
        });

        g1.append(commRow, themeRow);

        const tip = el('div', 'yuzi-ln-empty');
        tip.style.padding = '18px 16px';
        tip.textContent = 'AI 接口、主动消息、拟真节奏、世界书注入与图片表情库已统一收拢至手机「设置 → 通讯与社交」，五端共用、改一处即同步。';
        body.append(g1, tip);
        frag.append(body);
        return frag;
    }

    function renderKeepPage() {
        const frag = document.createDocumentFragment();
        const addBtn = btn('记一条', 'yuzi-ln-search-clear', { 'data-ln-keep-add': '1' });
        addBtn.addEventListener('click', () => {
            const inp = el('textarea', 'yuzi-ln-dialog-input', { rows: '3', placeholder: '写下随手备忘存入 Keep…' });
            openDialog({
                title: '新建 Keep 随手记',
                bodyEl: inp,
                confirmText: '保存',
                onConfirm: () => {
                    if (!asText(inp.value)) { showToast('请输入内容'); return true; }
                    addKeepMemo(activeScopeId, inp.value, LINE_PLATFORM_ID);
                    showToast('已保存到 Keep 笔记');
                    void render();
                    return false;
                },
            });
        });
        frag.append(renderSubPageHeader('Keep 笔记', { rightBtn: addBtn }));
        const body = createLineBody(true);
        const items = listBookmarks(activeScopeId, LINE_PLATFORM_ID);
        if (!items.length) {
            const empty = el('div', 'yuzi-ln-empty');
            empty.textContent = 'Keep 笔记暂无收藏内容\n长按聊天消息选「存入 Keep 笔记」，或点右上角新建随手记';
            body.append(empty);
        } else {
            const list = el('div', 'yuzi-ux-list-card');
            items.forEach((item) => {
                const card = el('div', 'yuzi-ux-bookmark-item', { 'data-ln-keep-id': item.id });
                const meta = el('div', 'yuzi-ux-bookmark-meta');
                const who = el('span');
                who.textContent = item.isMemo ? 'Keep 随手记' : `${item.senderName} · ${item.conversationTitle}`;
                const del = btn('删除', 'yuzi-ln-search-clear', { 'aria-label': '删除笔记' });
                del.style.color = 'var(--yuzi-ln-danger, #DC2626)';
                del.addEventListener('click', (e) => {
                    e.stopPropagation();
                    removeBookmarkById(activeScopeId, item.id);
                    showToast('已删除');
                    void render();
                });
                meta.append(who, del);
                const txt = el('div', 'yuzi-ux-bookmark-text');
                txt.textContent = stripCallIdSuffix(item.content);
                card.append(meta, txt);
                if (item.conversationId) {
                    card.addEventListener('click', () => {
                        pageStack.length = 0;
                        void openChat(item.conversationId);
                    });
                }
                list.append(card);
            });
            body.append(list);
        }
        frag.append(body);
        return frag;
    }

    function renderThemesPage() {
        const frag = document.createDocumentFragment();
        frag.append(renderSubPageHeader('主题小铺'));
        const body = createLineBody(true);
        const activeTheme = getLineThemeId(activeScopeId);
        const group = el('section', 'yuzi-ln-cell-group');
        LINE_THEME_PRESETS.forEach((preset) => {
            const row = btn('', 'yuzi-ln-cell', { 'data-ln-theme-pick': preset.id });
            const swatch = el('span', '');
            swatch.style.cssText = `display:inline-block;width:24px;height:24px;border-radius:8px;background:${preset.canvasBg};border:2px solid ${preset.accent};margin-right:10px;flex-shrink:0;`;
            const lb = el('span', 'yuzi-ln-cell-label');
            lb.textContent = preset.label;
            const status = el('span', 'yuzi-ln-cell-value');
            status.textContent = activeTheme === preset.id ? '使用中 ✓' : '套用';
            row.append(swatch, lb, status);
            row.addEventListener('click', () => {
                setLineThemeId(activeScopeId, preset.id);
                showToast(`已切换 LINE 主题：${preset.label}`);
                void render();
            });
            group.append(row);
        });
        body.append(group);
        frag.append(body);
        return frag;
    }

    async function renderNotificationsPage(stateData) {
        const frag = document.createDocumentFragment();
        frag.append(renderSubPageHeader('通知'));
        const body = createLineBody(true);
        const events = [];
        for (const conv of stateData.lineConversations) {
            const unread = effectiveUnreadCount(conv);
            const cleanPrev = formatConversationPreview(conv);
            if (unread > 0) {
                events.push({
                    title: `${conv.remark || conv.formalName || conv.title} 发来 ${unread} 条新消息`,
                    sub: cleanPrev || '点击查看聊天',
                    conversationId: conv.conversationId,
                });
            }
            if (conv.lastMessage?.type === 'transfer') {
                events.push({
                    title: `LINE Pay 转账动态 · ${conv.remark || conv.formalName || conv.title}`,
                    sub: cleanPrev || 'LINE Pay 转账',
                    conversationId: conv.conversationId,
                });
            }
        }
        if (!events.length) {
            const empty = el('div', 'yuzi-ln-empty');
            empty.textContent = '暂无新通知\n有未读消息或 LINE Pay 转账时会实时汇总在这里';
            body.append(empty);
        } else {
            const list = el('div', 'yuzi-ux-list-card');
            events.forEach((ev) => {
                const card = el('div', 'yuzi-ux-bookmark-item', { 'data-ln-notif-item': ev.conversationId });
                const t1 = el('div', 'yuzi-ux-bookmark-text');
                t1.style.fontWeight = '600';
                t1.textContent = ev.title;
                const t2 = el('div', 'yuzi-ux-bookmark-meta');
                t2.textContent = ev.sub;
                card.append(t1, t2);
                card.addEventListener('click', () => {
                    pageStack.length = 0;
                    void openChat(ev.conversationId);
                });
                list.append(card);
            });
            body.append(list);
        }
        frag.append(body);
        return frag;
    }

    async function renderStickersPage() {
        const frag = document.createDocumentFragment();
        const manageBtn = btn('上传/管理', 'yuzi-ln-search-clear', { 'data-ln-stickers-manage': '1' });
        manageBtn.style.color = 'var(--yuzi-ln-green)';
        manageBtn.addEventListener('click', () => {
            void openPlatformStickerSheet({
                facade,
                container: root,
                onSendSticker: () => {
                    showToast('请在聊天室中发送该表情');
                },
                onChanged: () => {
                    mediaCache.invalidateStickers();
                    void render();
                },
                onToast: showToast,
            });
        });
        frag.append(renderSubPageHeader('贴图小铺', { rightBtn: manageBtn }));
        const body = createLineBody(true);
        const res = await facade.query.stickers?.();
        const stickers = asArray(res?.stickers);
        if (!stickers.length) {
            const empty = el('div', 'yuzi-ln-empty');
            empty.textContent = '暂无自定义表情\n点击右上角「上传/管理」添加表情包，五端共用';
            body.append(empty);
        } else {
            const wrap = el('section', 'yuzi-ln-cell-group');
            wrap.style.padding = '14px';
            const grid = el('div', 'yuzi-ln-library-grid');
            grid.style.maxBlockSize = 'none';
            stickers.forEach((st) => {
                const label = asText(st.description) || '表情';
                const cell = el('div', 'yuzi-ln-library-item is-square', { title: label });
                const fbLabel = el('span', 'yuzi-pf-sticker-label');
                fbLabel.textContent = label;
                cell.append(fbLabel);
                mediaCache.bindStickerImage(cell, {
                    stickerId: st.stickerId,
                    imgClass: 'yuzi-pf-sticker-img',
                    alt: label,
                });
                grid.append(cell);
            });
            wrap.append(grid);
            body.append(wrap);
        }
        frag.append(body);
        return frag;
    }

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
            const stateData = await fetchLineState();
            if (!isActive(token)) return;
            syncPhoneTheme();
            const activeLineTheme = getLineThemeId(activeScopeId);
            root.classList.remove('is-theme-sky', 'is-theme-sakura', 'is-theme-clean', 'is-theme-night');
            root.classList.add(`is-theme-${activeLineTheme}`);

            const current = topPage();
            let content;
            if (current?.type === 'chat') content = await renderChatPage(token, current, stateData);
            else if (current?.type === 'chat-menu') content = await renderChatMenuPage(token, current, stateData);
            else if (current?.type === 'me-edit') content = renderMeEditPage(stateData);
            else if (current?.type === 'settings') content = renderSettingsPage();
            else if (current?.type === 'stickers') content = await renderStickersPage();
            else if (current?.type === 'keep') content = renderKeepPage();
            else if (current?.type === 'themes') content = renderThemesPage();
            else if (current?.type === 'notifications') content = await renderNotificationsPage(stateData);
            else if (activeTab === 'home') content = renderHomeTab(stateData);
            else if (activeTab === 'voom') content = renderVoomTab(stateData);
            else if (activeTab === 'wallet') content = await renderWalletTab(stateData);
            else content = renderChatsTab(stateData);

            if (!isActive(token)) return;
            const nextDepth = pageStack.length;
            const nextKey = currentSceneKey();

            if (transitionTimer) {
                clearTimeout(transitionTimer);
                transitionTimer = null;
            }
            viewport.querySelectorAll('.yuzi-ln-scene.is-leaving').forEach((n) => n.remove());

            const oldScene = viewport.querySelector('.yuzi-ln-scene');
            let prevStreamScrollTop = 0;
            let prevStreamAtBottom = true;
            let focusSnapshot = null;

            let sameSceneBodyAnchor = null;
            if (oldScene && lastSceneKey) {
                const prevScrollEl = oldScene.querySelector('.yuzi-ln-body');
                if (prevScrollEl) {
                    sceneScrollTops.set(lastSceneKey, prevScrollEl.scrollTop);
                    if (lastSceneKey === nextKey) {
                        sameSceneBodyAnchor = captureScrollAnchor(prevScrollEl);
                    }
                }
                if (lastSceneKey === nextKey && current?.type === 'chat') {
                    const prevStream = oldScene.querySelector('.yuzi-ln-stream');
                    if (prevStream) {
                        prevStreamScrollTop = prevStream.scrollTop;
                        prevStreamAtBottom = (prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight) <= 48;
                    }
                    const activeEl = document.activeElement;
                    if (activeEl && oldScene.contains(activeEl)) {
                        const sel = activeEl.matches('[data-ln-input="1"]')
                            ? '[data-ln-input="1"]'
                            : activeEl.matches('[data-ln-inchat-search-input="1"]')
                                ? '[data-ln-inchat-search-input="1"]'
                                : '';
                        if (sel) {
                            focusSnapshot = {
                                selector: sel,
                                start: typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null,
                                end: typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null,
                            };
                        }
                    }
                }
            }

            const nextScene = el('div', 'yuzi-ln-scene', { 'data-ln-scene-key': nextKey });
            nextScene.append(content);

            const transitionMode = (skipNextTransition || !oldScene)
                ? 'none'
                : nextDepth > lastNavDepth
                    ? 'push'
                    : nextDepth < lastNavDepth
                        ? 'pop'
                        : 'none';
            skipNextTransition = false;

            if (nextDepth === 0) {
                underlayStack.length = 0;
            } else if (nextDepth > lastNavDepth && oldScene) {
                const snap = oldScene.cloneNode(true);
                snap.className = 'yuzi-ln-scene';
                snap.setAttribute('aria-hidden', 'true');
                underlayStack.push(snap);
            } else if (nextDepth < lastNavDepth) {
                while (underlayStack.length > nextDepth) underlayStack.pop();
            }

            const applyStreamScroll = () => {
                if (current?.type !== 'chat') return;
                const st = nextScene.querySelector('.yuzi-ln-stream');
                if (!st) return;
                if (pendingScrollRestore && pendingScrollRestore.conversationId === current.conversationId) {
                    const { prevScrollHeight, prevScrollTop } = pendingScrollRestore;
                    pendingScrollRestore = null;
                    const delta = st.scrollHeight - prevScrollHeight;
                    st.scrollTop = Math.max(0, prevScrollTop + delta);
                } else if (forceScrollBottomNext || transitionMode !== 'none' || lastSceneKey !== nextKey || prevStreamAtBottom) {
                    forceScrollBottomNext = false;
                    st.scrollTop = st.scrollHeight;
                    requestAnimationFrame(() => {
                        if (!disposed && st.isConnected && !pendingScrollRestore) {
                            st.scrollTop = st.scrollHeight;
                        }
                    });
                } else {
                    st.scrollTop = prevStreamScrollTop;
                }
            };

            if (transitionMode === 'none') {
                viewport.replaceChildren(nextScene);
                bindPhoneScrollGuards(nextScene);
                if (current?.type === 'chat') {
                    applyStreamScroll();
                    if (focusSnapshot) {
                        const targetInput = nextScene.querySelector(focusSnapshot.selector);
                        if (targetInput && !targetInput.disabled) {
                            targetInput.focus({ preventScroll: true });
                            if (focusSnapshot.start !== null && typeof targetInput.setSelectionRange === 'function') {
                                try { targetInput.setSelectionRange(focusSnapshot.start, focusSnapshot.end ?? focusSnapshot.start); } catch {}
                            }
                        }
                    }
                    const composerEl = nextScene.querySelector('[data-ln-input="1"]');
                    if (composerEl) composerAutoHeight.schedule(composerEl);
                } else if (nextKey === lastSceneKey) {
                    const bd = nextScene.querySelector('.yuzi-ln-body');
                    if (bd) {
                        if (sameSceneBodyAnchor) restoreScrollAnchor(bd, sameSceneBodyAnchor);
                        else if (sceneScrollTops.has(nextKey)) bd.scrollTop = sceneScrollTops.get(nextKey);
                    }
                }
            } else {
                oldScene.classList.remove('is-push-in', 'is-pop-in');
                oldScene.classList.add('is-leaving', transitionMode === 'push' ? 'is-push-out' : 'is-pop-out');
                oldScene.setAttribute('aria-hidden', 'true');
                nextScene.classList.add(transitionMode === 'push' ? 'is-push-in' : 'is-pop-in');
                viewport.prepend(nextScene);
                bindPhoneScrollGuards(nextScene);

                if (current?.type === 'chat') {
                    applyStreamScroll();
                    const composerEl = nextScene.querySelector('[data-ln-input="1"]');
                    if (composerEl) composerAutoHeight.schedule(composerEl);
                } else if (transitionMode === 'pop' && sceneScrollTops.has(nextKey)) {
                    const bd = nextScene.querySelector('.yuzi-ln-body');
                    if (bd) bd.scrollTop = sceneScrollTops.get(nextKey);
                }

                const durationMs = transitionMode === 'push' ? 365 : 345;
                transitionTimer = setTimeout(() => {
                    oldScene.remove();
                    nextScene.classList.remove('is-push-in', 'is-pop-in');
                    transitionTimer = null;
                }, durationMs);
            }

            lastNavDepth = nextDepth;
            lastSceneKey = nextKey;
            settleReady(true);
        } catch (err) {
            if (isActive(token)) {
                reportError(err);
                settleReady(false);
            }
        }
    }

    return Object.freeze({
        mount(container) {
            if (!container) throw new TypeError('LINE App mount requires a container');
            root = el('div', 'yuzi-ln-app', { 'data-yuzi-ln-app': '1' });
            viewport = el('div', 'yuzi-ln-viewport');
            // True iOS interactive finger-tracking left-edge swipe-back gesture
            let drag = null;
            const cleanupDrag = () => {
                if (!drag) return;
                drag.underlay?.remove();
                if (drag.topScene) {
                    drag.topScene.classList.remove('is-drag-top', 'is-drag-settling');
                    drag.topScene.style.transform = '';
                }
                drag = null;
            };
            viewport.addEventListener('pointerdown', (e) => {
                const hasBlockingOverlay = activeLayerElements.size > 0
                    || Boolean(activeProfileSheet)
                    || Boolean(document.querySelector('[data-pf-media-library-picker="1"], .yuzi-pf-media-viewer'));
                if (pageStack.length === 0 || e.button !== 0 || hasBlockingOverlay) return;
                const rect = viewport.getBoundingClientRect();
                if (e.clientX - rect.left <= 28 && rect.width > 0) {
                    const topScene = viewport.querySelector('.yuzi-ln-scene:not(.is-leaving)');
                    if (!topScene) return;
                    drag = {
                        pointerId: e.pointerId,
                        startX: e.clientX,
                        startY: e.clientY,
                        startTime: Date.now(),
                        width: rect.width,
                        active: false,
                        dx: 0,
                        topScene,
                        underlay: null,
                    };
                }
            });
            viewport.addEventListener('pointermove', (e) => {
                if (!drag || e.pointerId !== drag.pointerId) return;
                const dx = Math.max(0, e.clientX - drag.startX);
                const dy = Math.abs(e.clientY - drag.startY);
                if (!drag.active) {
                    if (dy > 24 && dy > dx) { cleanupDrag(); return; }
                    if (dx < 8) return;
                    drag.active = true;
                    const cached = underlayStack[underlayStack.length - 1];
                    if (cached) {
                        drag.underlay = cached.cloneNode(true);
                        drag.underlay.className = 'yuzi-ln-scene is-drag-under';
                        viewport.append(drag.underlay);
                    }
                    drag.topScene.classList.add('is-drag-top');
                }
                drag.dx = dx;
                const progress = Math.min(1, dx / drag.width);
                drag.topScene.style.transform = `translate3d(${dx}px, 0, 0)`;
                if (drag.underlay) {
                    drag.underlay.style.transform = `translate3d(${(-28 * (1 - progress)).toFixed(2)}%, 0, 0)`;
                    drag.underlay.style.setProperty('--yuzi-ln-drag-scrim', (0.14 * (1 - progress)).toFixed(3));
                }
            });
            const finishDrag = (e) => {
                if (!drag || (e && e.pointerId !== drag.pointerId)) return;
                const state = drag;
                drag = null;
                if (!state.active) return;
                const elapsed = Math.max(1, Date.now() - state.startTime);
                const velocity = state.dx / elapsed;
                const shouldPop = state.dx >= state.width * 0.34 || (velocity > 0.45 && state.dx > 32);
                state.topScene.classList.add('is-drag-settling');
                state.underlay?.classList.add('is-drag-settling');
                if (shouldPop) {
                    state.topScene.style.transform = 'translate3d(100%, 0, 0)';
                    if (state.underlay) {
                        state.underlay.style.transform = 'translate3d(0, 0, 0)';
                        state.underlay.style.setProperty('--yuzi-ln-drag-scrim', '0');
                    }
                    transitionTimer = setTimeout(() => {
                        state.underlay?.remove();
                        transitionTimer = null;
                        leaveChatCleanup();
                        skipNextTransition = true;
                        pageStack.pop();
                        void render();
                    }, 225);
                } else {
                    state.topScene.style.transform = 'translate3d(0, 0, 0)';
                    if (state.underlay) {
                        state.underlay.style.transform = 'translate3d(-28%, 0, 0)';
                        state.underlay.style.setProperty('--yuzi-ln-drag-scrim', '0.14');
                    }
                    setTimeout(() => {
                        state.underlay?.remove();
                        state.topScene.classList.remove('is-drag-top', 'is-drag-settling');
                        state.topScene.style.transform = '';
                    }, 225);
                }
            };
            viewport.addEventListener('pointerup', finishDrag);
            viewport.addEventListener('pointercancel', finishDrag);
            root.append(viewport);
            syncPhoneTheme();
            container.replaceChildren(root);

            unsubscribeSettings?.();
            unsubscribeSettings = subscribePhoneSettingsUpdates(() => {
                syncPhoneTheme();
            });
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                window.removeEventListener('yuzi-phone-resize-start', closeOverlays);
                window.addEventListener('yuzi-phone-resize-start', closeOverlays);
            }

            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = subscribePendingChatOpenTarget((target) => {
                if (disposed || target?.platform !== LINE_PLATFORM_ID || !target?.conversationId) return false;
                void openChat(target.conversationId);
                return true;
            });
            const pendingCid = consumePendingChatOpenTarget(LINE_PLATFORM_ID);
            if (pendingCid) {
                void openChat(pendingCid);
            } else {
                void render();
            }
            return this;
        },
        whenReady: () => ready,
        async refresh() {
            const current = topPage();
            if (current?.type === 'chat') {
                await session.loadMessages(current.conversationId, { retain: true });
            }
            await render();
        },
        handleChange() { return false; },
        resume() {
            syncRuntimeOpenedConversation(true);
        },
        suspend() {
            syncRuntimeOpenedConversation(false);
            stopAudio();
            composerAutoHeight.cancel();
        },
        destroy() {
            if (disposed) return;
            syncRuntimeOpenedConversation(false);
            disposed = true;
            if (refreshTimer !== null) {
                clearTimeout(refreshTimer);
                refreshTimer = null;
            }
            clearTimeout(toastTimer);
            clearTimeout(transitionTimer);
            cleanupStreamBindings();
            activeCallHandle?.dispose?.();
            activeCallHandle = null;
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('yuzi-phone-resize-start', closeOverlays);
            }
            unsubscribeSettings?.();
            unsubscribeSettings = null;
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = null;
            session.dispose();
            batchSubmitters.clear();
            settleReady(false);
            voiceController.destroy();
            imageGenController.destroy();
            closeOverlays();
            dismissProfileSheet(true);
            activeLayerElements.clear();
            composerAutoHeight.dispose();
            mediaCache.dispose();
            root?.removeAttribute('data-yuzi-phone-theme');
            root?.remove();
            root = null;
            viewport = null;
        },
    });
}
