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
    getMessageReactions,
    patchConvPrefs,
    toggleMessageReaction,
} from './client-store.js';
import {
    filterMessagesForPacing,
    getSelfMessageReceiptState,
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
    launchVoiceVideoCall,
    openCallTranscriptModal,
    parseCallBubbleMessage,
} from './call-overlay.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { triggerManualProactiveCycle } from '../../settings-app/pages/comm-settings.js';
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

const KT_GIFT_PRESETS = Object.freeze([
    { emoji: '☕', name: '星巴克冰美式兑换券', brand: 'Starbucks Gifticon', note: '提提神，别太累啦' },
    { emoji: '🍰', name: '圣水洞草莓提拉米苏礼券', brand: 'Seoul Bakery', note: '甜一点，心情会变好' },
    { emoji: '💐', name: '法式香槟玫瑰花束', brand: 'Kakao Flower', note: '送给今天的你' },
    { emoji: '🧴', name: 'Jo Malone 护手霜礼盒', brand: 'Beauty Gift', note: '随手给你挑的小礼物' },
    { emoji: '🍨', name: '哈根达斯双球兑换券', brand: 'Sweet Coupon', note: '降温解暑必备' },
    { emoji: '🎂', name: '限定纪念日奶油蛋糕', brand: 'Cake Shop', note: '值得庆祝的日子！' },
]);

function parseKtGiftMessage(content) {
    const m = /^\[礼物\]\s*([^|]+)\|([^|]+)(?:\|(.*))?$/u.exec(String(content ?? '').trim());
    if (!m) return null;
    return { emoji: m[1].trim() || '🎁', title: m[2].trim(), note: (m[3] || '').trim() };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const AVATAR_PALETTE = ['#2A9D8F', '#5E60CE', '#E76F51', '#3A86FF', '#F4A261', '#EC4899', '#06A77D'];
const KT_REACTIONS = Object.freeze(['❤️', '👍', '😆', '😮', '😢', '✅']);
const KT_BG_PRESETS = Object.freeze([
    { id: 'slate', label: '经典雾霾蓝（默认）', cls: '' },
    { id: 'sky', label: '晴空淡蓝', cls: 'is-bg-sky' },
    { id: 'lilac', label: '首尔香芋紫', cls: 'is-bg-lilac' },
]);
const KT_MUSIC_PRESETS = Object.freeze([
    'Ditto - NewJeans',
    'Love wins all - IU',
    'Supernova - aespa',
    'APT. - ROSÉ',
    'Spring Day - BTS',
]);
const BUILTIN_KT_EMOTICONS = Object.freeze([
    { id: 'bear-love', label: '熊熊比心', body: '#EAA23A', ear: '#D98A1F', cheeks: '#FF8FA3', badge: '사랑해 ♥', kind: 'bear' },
    { id: 'peach-joy', label: '桃子开心', body: '#FFB7C5', ear: '#FF94A8', cheeks: '#FF5D8F', badge: '최고야!', kind: 'peach' },
    { id: 'duck-ok', label: '鸭鸭收到', body: '#FFE066', ear: '#F4A261', cheeks: '#FF8FA3', badge: '오케이!', kind: 'duck' },
    { id: 'cat-hi', label: '猫猫打招呼', body: '#CBD5E1', ear: '#94A3B8', cheeks: '#FDA4AF', badge: '안녕~', kind: 'cat' },
    { id: 'bear-coffee', label: '喝冰美式', body: '#EAA23A', ear: '#D98A1F', cheeks: '#FF8FA3', badge: '아아 한잔', kind: 'bear' },
    { id: 'peach-shy', label: '桃子害羞', body: '#FFB7C5', ear: '#FF94A8', cheeks: '#FF4D6D', badge: '부끄..', kind: 'peach' },
    { id: 'duck-cheer', label: '加油打气', body: '#FFE066', ear: '#F4A261', cheeks: '#FF8FA3', badge: '화이팅!', kind: 'duck' },
    { id: 'cat-sleep', label: '晚安好梦', body: '#C7D2FE', ear: '#818CF8', cheeks: '#F9A8D4', badge: '잘자요', kind: 'cat' },
]);
const BUILTIN_KT_EMO_MAP = Object.freeze(Object.fromEntries(BUILTIN_KT_EMOTICONS.map((e) => [e.id, e])));

const asText = (value) => String(value ?? '').trim();
const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function hashSeed(value) {
    const s = asText(value) || 'KT';
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
}

function avatarColorFor(name) {
    return AVATAR_PALETTE[hashSeed(name) % AVATAR_PALETTE.length];
}

function initialChar(name) {
    const t = asText(name);
    return t ? Array.from(t)[0].toUpperCase() : '?';
}

function parseBuiltinKtEmoticon(content) {
    const m = asText(content).match(/^\[KT表情:([a-z0-9_-]+)\]$/i);
    return m ? (BUILTIN_KT_EMO_MAP[m[1].toLowerCase()] || null) : null;
}

function buildKtEmoticonSvg(emo) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('aria-label', emo.label);
    const add = (tag, attrs) => {
        const n = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        svg.append(n);
        return n;
    };
    if (emo.kind === 'bear') {
        add('circle', { cx: '34', cy: '28', r: '12', fill: emo.body, stroke: '#3C1E1E', 'stroke-width': '2.4' });
        add('circle', { cx: '86', cy: '28', r: '12', fill: emo.body, stroke: '#3C1E1E', 'stroke-width': '2.4' });
        add('circle', { cx: '60', cy: '54', r: '31', fill: emo.body, stroke: '#3C1E1E', 'stroke-width': '2.4' });
        add('line', { x1: '43', y1: '43', x2: '52', y2: '43', stroke: '#3C1E1E', 'stroke-width': '3', 'stroke-linecap': 'round' });
        add('line', { x1: '68', y1: '43', x2: '77', y2: '43', stroke: '#3C1E1E', 'stroke-width': '3', 'stroke-linecap': 'round' });
        add('circle', { cx: '48', cy: '50', r: '2.8', fill: '#3C1E1E' });
        add('circle', { cx: '72', cy: '50', r: '2.8', fill: '#3C1E1E' });
        add('ellipse', { cx: '55', cy: '60', rx: '6.5', ry: '5', fill: '#FFFFFF' });
        add('ellipse', { cx: '65', cy: '60', rx: '6.5', ry: '5', fill: '#FFFFFF' });
        add('circle', { cx: '60', cy: '57', r: '3.2', fill: '#3C1E1E' });
    } else if (emo.kind === 'peach') {
        add('path', { d: 'M60 18C77 28 91 46 89 65c-2 16-14 24-29 24S33 81 31 65C29 46 43 28 60 18Z', fill: emo.body, stroke: '#D6456B', 'stroke-width': '2.4' });
        add('circle', { cx: '47', cy: '54', r: '3.2', fill: '#3C1E1E' });
        add('circle', { cx: '73', cy: '54', r: '3.2', fill: '#3C1E1E' });
        add('ellipse', { cx: '41', cy: '61', rx: '5.5', ry: '3.2', fill: emo.cheeks, opacity: '0.8' });
        add('ellipse', { cx: '79', cy: '61', rx: '5.5', ry: '3.2', fill: emo.cheeks, opacity: '0.8' });
        add('path', { d: 'M53 63q7 7 14 0', fill: '#D6456B', stroke: '#3C1E1E', 'stroke-width': '2' });
    } else {
        add('circle', { cx: '60', cy: '54', r: '30', fill: emo.body, stroke: '#3C1E1E', 'stroke-width': '2.4' });
        add('circle', { cx: '48', cy: '49', r: '3', fill: '#3C1E1E' });
        add('circle', { cx: '72', cy: '49', r: '3', fill: '#3C1E1E' });
        add('ellipse', { cx: '60', cy: '58', rx: '8', ry: '4.8', fill: emo.ear });
        add('ellipse', { cx: '40', cy: '56', rx: '5', ry: '3', fill: emo.cheeks, opacity: '0.7' });
        add('ellipse', { cx: '80', cy: '56', rx: '5', ry: '3', fill: emo.cheeks, opacity: '0.7' });
    }
    add('rect', { x: '16', y: '88', width: '88', height: '24', rx: '12', fill: '#FEE500', stroke: '#3C1E1E', 'stroke-width': '2' });
    const txt = add('text', {
        x: '60',
        y: '104.5',
        'text-anchor': 'middle',
        fill: '#3C1E1E',
        'font-size': '12.5',
        'font-weight': '800',
        'font-family': '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif',
    });
    txt.textContent = emo.badge;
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

function svgIcon(paths, { viewBox = '0 0 24 24', strokeWidth = '1.9', fill = 'none' } = {}) {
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

const KT_ICONS = Object.freeze({
    // Exact 5 official KakaoTalk bottom tabs (Friends / Chats / OpenChat / Shopping / More)
    tabFriends: (active) => svgIcon([
        { tag: 'circle', cx: '12', cy: '8', r: '3.6', fill: active ? 'currentColor' : 'none' },
        { d: 'M5 19.6c1-3.6 3.5-5.4 7-5.4s6 1.8 7 5.4', fill: active ? 'currentColor' : 'none' },
    ]),
    tabChats: (active) => svgIcon([{
        d: 'M12 4.2C7.1 4.2 3.2 7.2 3.2 11c0 2.3 1.5 4.4 3.8 5.6l-.8 3.2 3.5-2.1c.7.15 1.5.22 2.3.22 4.9 0 8.8-3 8.8-6.92S16.9 4.2 12 4.2Z',
        fill: active ? 'currentColor' : 'none',
    }]),
    tabOpenChat: (active) => svgIcon([
        { d: 'M9.5 4.8C5.6 4.8 2.6 7.3 2.6 10.4c0 1.8 1 3.3 2.5 4.3l-.6 2.4 2.7-1.3c.7.18 1.5.28 2.3.28 3.9 0 6.9-2.5 6.9-5.68S13.4 4.8 9.5 4.8Z', fill: active ? 'currentColor' : 'none' },
        { d: 'M16.5 10.2c2.8.5 4.9 2.3 4.9 4.6 0 1.4-.7 2.6-1.9 3.4l.5 2-2.1-1c-.6.15-1.3.22-2 .22-2.2 0-4.1-.9-5-2.2', fill: active ? 'currentColor' : 'none' },
    ]),
    tabShop: (active) => svgIcon([
        { d: 'M5.5 8.5h13l-1 11.2a1.5 1.5 0 0 1-1.5 1.3H8a1.5 1.5 0 0 1-1.5-1.3l-1-11.2Z', fill: active ? 'currentColor' : 'none' },
        { d: 'M8.8 8.5V6.8a3.2 3.2 0 0 1 6.4 0v1.7' },
    ]),
    tabMore: () => svgIcon([
        { tag: 'circle', cx: '5.5', cy: '12', r: '1.7', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '12', cy: '12', r: '1.7', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '18.5', cy: '12', r: '1.7', fill: 'currentColor', stroke: 'none' },
    ]),
    back: () => svgIcon([{ d: 'M15 5 8 12l7 7' }], { strokeWidth: '2.1' }),
    search: () => svgIcon([{ tag: 'circle', cx: '10.8', cy: '10.8', r: '6.4' }, { d: 'm19 19-3.6-3.6' }]),
    phone: () => svgIcon([{ d: 'M6.6 4.5h2.6l1.2 3.7-1.7 1.3a11.5 11.5 0 0 0 5.8 5.8l1.3-1.7 3.7 1.2v2.6a1.5 1.5 0 0 1-1.6 1.5A14.4 14.4 0 0 1 5.1 6.1 1.5 1.5 0 0 1 6.6 4.5Z' }]),
    menu: () => svgIcon([{ d: 'M4.5 7h15M4.5 12h15M4.5 17h15' }]),
    newChat: () => svgIcon([{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5Z' }, { d: 'M12 8.4v5.2M9.4 11h5.2' }]),
    addUser: () => svgIcon([{ tag: 'circle', cx: '9.5', cy: '8', r: '3.2' }, { d: 'M3.5 19.5c.7-3 3-4.8 6-4.8s5.3 1.8 6 4.8' }, { d: 'M18.5 8v5M16 10.5h5' }]),
    gear: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '3' }, { d: 'M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5' }]),
    plus: () => svgIcon([{ d: 'M12 5v14M5 12h14' }], { strokeWidth: '2.2' }),
    smiley: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.8' }, { tag: 'circle', cx: '9.2', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '14.8', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { d: 'M8.5 14.3a3.9 3.9 0 0 0 7 0' }]),
    sendUp: () => svgIcon([{ d: 'M12 18.5V6M6.5 11.5 12 6l5.5 5.5' }], { strokeWidth: '2.3' }),
    close: () => svgIcon([{ d: 'M6 6l12 12M18 6 6 18' }], { strokeWidth: '2.1' }),
    pin: () => svgIcon([{ d: 'M14.5 4.5 19.5 9.5l-2 2-2.2-.6-3.8 3.8.6 2.3-1.4 1.4-3.5-3.5L4 18l3.1-3.2-3.5-3.5 1.4-1.4 2.3.6 3.8-3.8-.6-2.2 2-2Z' }]),
    bellOff: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 0 1 9.4-3.9M17.5 10c0 3 .8 4.6 1.4 5.4M4.8 15.8h10.8M10 19a2 2 0 0 0 4 0M4 4l16 16' }]),
    play: () => svgIcon([{ d: 'm8 6 10 6-10 6V6Z', fill: 'currentColor', stroke: 'none' }]),
    gallery: () => svgIcon([{ tag: 'rect', x: '3.5', y: '5.2', width: '17', height: '13.6', rx: '2.2' }, { tag: 'circle', cx: '8.4', cy: '9.6', r: '1.3' }, { d: 'm4.6 16.6 4.4-4.2 3.1 3 2.4-2.2 4.9 4.4' }]),
    mic: () => svgIcon([{ tag: 'rect', x: '9', y: '4', width: '6', height: '10', rx: '3' }, { d: 'M6 11.5a6 6 0 0 0 12 0M12 17.5v3M9 20.5h6' }]),
    wallet: () => svgIcon([{ tag: 'rect', x: '3.5', y: '6', width: '17', height: '12.5', rx: '2.4' }, { d: 'M15 10.2h5.5v4.2H15a2.1 2.1 0 0 1 0-4.2Z' }]),
    gift: () => svgIcon([{ tag: 'rect', x: '4', y: '10', width: '16', height: '10', rx: '2' }, { d: 'M12 10v10M4 10h16M7.5 10C6 10 5.5 7 8 7c2 0 4 3 4 3s2-3 4-3c2.5 0 2 3 .5 3' }]),
    spark: () => svgIcon([{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3Z' }]),
    chat: () => svgIcon([{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5Z' }]),
    edit: () => svgIcon([{ d: 'M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4L16.5 4.5Z' }]),
    reply: () => svgIcon([{ d: 'M9 7 4 12l5 5M4 12h10.5a5 5 0 0 1 5 5v1' }]),
    copy: () => svgIcon([{ tag: 'rect', x: '8', y: '8', width: '11', height: '12', rx: '1.6' }, { d: 'M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15' }]),
    trash: () => svgIcon([{ d: 'M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12' }]),
    tailLeft: () => svgIcon([{ d: 'M9 0H1c3.2 2.4 5.8 6.4 8 12V0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 9 12' }),
    tailRight: () => svgIcon([{ d: 'M0 0h8c-3.2 2.4-5.8 6.4-8 12V0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 9 12' }),
});

function formatKoreanTime(storyTime) {
    const m = asText(storyTime).match(/(\d{1,2}):(\d{2})/);
    if (!m) return asText(storyTime).slice(-5);
    const h = Number(m[1]);
    const period = h >= 12 ? '下午' : '上午';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${period} ${h12}:${m[2]}`;
}

function parseMinutes(storyTime) {
    const m = asText(storyTime).match(/(\d{4}-\d{2}-\d{2})?\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const base = m[1] ? Math.floor(Date.parse(`${m[1]}T00:00:00Z`) / 60000) : 0;
    return base + Number(m[2]) * 60 + Number(m[3]);
}

function previewText(msg) {
    if (!msg) return '';
    if (parseBuiltinKtEmoticon(msg.content)) return '表情包';
    if (msg.type === 'voice') return '语音消息';
    if (msg.type === 'image') return '照片';
    if (msg.type === 'video') return '视频';
    if (msg.type === 'transfer') return `[KakaoPay] ${asText(msg.transfer?.amount) || asText(msg.content)}`;
    if (msg.type === 'sticker') return '表情包';
    return parseQQVoiceText(asText(msg.content)).displayText;
}

export function createKakaoTalkApp({
    facade,
    shell = {},
    onError = () => {},
    getSettings = getPhoneSettings,
    isVisible = () => true,
    isCurrent = () => true,
    onDeferredRender = () => {},
} = {}) {
    if (!facade?.query || !facade?.intent) throw new TypeError('KakaoTalk App needs an injected Facade');

    let root = null;
    let viewport = null;
    let disposed = false;
    let renderEpoch = 0;
    let resolveReady;
    const ready = new Promise((res) => { resolveReady = res; });
    const settleReady = (v) => { resolveReady?.(v); resolveReady = null; };

    let activeTab = 'chats'; // 'friends' | 'chats' | 'openchat' | 'shop' | 'more'
    let chatFolder = 'all'; // 'all' | 'unread' | 'group'
    let searchQuery = '';
    const pageStack = []; // { type: 'chat' | 'room-menu', conversationId }
    let lastDepth = 0;
    let skipNextTransition = false;
    let transitionTimer = null;
    const underlayCache = [];

    let activeScopeId = '';
    let unsubscribePacing = null;
    let unsubscribeNotifOpen = null;
    let inChatSearchOpen = false;
    let inChatSearchQuery = '';
    const expandedVoiceIds = new Set();
    const drafts = new Map();
    const replyTargetByConv = new Map();
    let selfStatus = '서울의 밤을 걷는 중 ✨';
    let openDrawer = ''; // '' | 'attach' | 'emoticon'
    let emoTab = 'emoticons';
    let toastTimer = null;
    let toastNode = null;
    let activeOverlay = null;
    let openSwipeRow = null;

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
        toastNode = el('div', 'yuzi-kt-toast');
        toastNode.textContent = message;
        root.append(toastNode);
        toastTimer = setTimeout(() => { toastNode?.remove(); toastNode = null; }, 2000);
    }

    function closeOverlays() {
        activeOverlay?.remove();
        activeOverlay = null;
        root?.removeAttribute('data-kt-cover-open');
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
            const cntCls = members.length === 2 ? ' is-two' : members.length === 3 ? ' is-three' : '';
            const box = el('span', `yuzi-kt-avatar is-mosaic${cntCls}${sizeClass ? ` ${sizeClass}` : ''}`);
            members.forEach((m) => {
                const cell = el('span', 'yuzi-kt-mosaic-cell');
                const nm = asText(m.formalName) || '?';
                cell.style.background = avatarColorFor(nm);
                cell.textContent = initialChar(nm);
                const mAsset = resolvePlatformAvatarAssetId(m, KAKAOTALK_PLATFORM_ID);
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
        const node = el('span', `yuzi-kt-avatar${sizeClass ? ` ${sizeClass}` : ''}`);
        node.style.background = avatarColorFor(label);
        node.textContent = initialChar(label);
        const directUrl = asText(entity?.avatarUrl);
        const assetId = resolvePlatformAvatarAssetId(entity, KAKAOTALK_PLATFORM_ID);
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

    function pushPage(next) {
        closeOverlays();
        openDrawer = '';
        pageStack.push(next);
        void render();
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

    function popPage() {
        if (!pageStack.length) return;
        closeOverlays();
        openDrawer = '';
        pageStack.pop();
        void render();
    }

    function openActionSheet({ title = '', items = [] }) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-kt-sheet-backdrop');
        const mainCard = el('div', 'yuzi-kt-sheet-card');
        if (title) {
            const hd = el('div', 'yuzi-kt-sheet-title');
            hd.textContent = title;
            mainCard.append(hd);
        }
        items.forEach((item) => {
            const b = btn(item.label, `yuzi-kt-sheet-btn${item.danger ? ' is-danger' : ''}`);
            b.addEventListener('click', () => {
                closeOverlays();
                void Promise.resolve(item.onSelect?.()).catch(report);
            });
            mainCard.append(b);
        });
        const cancelCard = el('div', 'yuzi-kt-sheet-card');
        const cBtn = btn('取消', 'yuzi-kt-sheet-btn');
        cBtn.addEventListener('click', closeOverlays);
        cancelCard.append(cBtn);
        backdrop.append(mainCard, cancelCard);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
        root.append(backdrop);
        activeOverlay = backdrop;
    }

    function openPromptDialog({ title, placeholder = '', initialValue = '', confirmText = '确定', danger = false, onConfirm }) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-kt-dialog-backdrop');
        const dlg = el('div', 'yuzi-kt-dialog');
        const body = el('div', 'yuzi-kt-dialog-body');
        const h = el('h3', 'yuzi-kt-dialog-title');
        h.textContent = title;
        body.append(h);
        let input = null;
        if (placeholder !== null) {
            input = el('input', 'yuzi-kt-dialog-input', { type: 'text', placeholder, value: initialValue });
            body.append(input);
        }
        const actions = el('div', 'yuzi-kt-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-kt-dialog-btn');
        cancelBtn.addEventListener('click', closeOverlays);
        const okBtn = btn(confirmText, `yuzi-kt-dialog-btn ${danger ? 'is-danger' : 'is-primary'}`);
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

    function openTransferDialog(conv, { title = 'KakaoPay 转账', onSent } = {}) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-kt-dialog-backdrop');
        const dlg = el('div', 'yuzi-kt-dialog');
        const body = el('div', 'yuzi-kt-dialog-body');
        const h = el('h3', 'yuzi-kt-dialog-title');
        h.textContent = title;
        const amountInput = el('input', 'yuzi-kt-dialog-input', {
            type: 'number',
            step: '1',
            min: '1',
            placeholder: '输入金额（如 35000）',
        });
        const currencyPicker = createCurrencyPicker({
            platform: 'kakaotalk',
            selectClass: 'yuzi-kt-dialog-input',
            inputClass: 'yuzi-kt-dialog-input',
        });
        const noteInput = el('input', 'yuzi-kt-dialog-input', {
            type: 'text',
            placeholder: '备注（选填）',
        });
        noteInput.style.marginTop = '8px';
        body.append(h, amountInput, currencyPicker.element, noteInput);
        const actions = el('div', 'yuzi-kt-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-kt-dialog-btn');
        cancelBtn.addEventListener('click', closeOverlays);
        const okBtn = btn('发送', 'yuzi-kt-dialog-btn is-primary');
        const submit = () => {
            const val = asText(amountInput.value);
            if (!val || Number(val) <= 0) { showToast('请输入有效金额'); return; }
            const currency = currencyPicker.getCurrency();
            const note = asText(noteInput.value) || 'KakaoPay 转账';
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
                platform: KAKAOTALK_PLATFORM_ID,
                scope,
            });
            if (owner === 'current') await facade.intent.updateCurrentProfile?.({ profile });
            else if (owner === 'private') await facade.intent.updatePrivateProfile?.({ conversationId, profile });
            else if (owner === 'group') await facade.intent.updateGroupProfile?.({ conversationId, profile });
            const label = fieldName === 'profileBackgroundAssetId' ? '封面' : fieldName === 'backgroundAssetId' ? '背景' : '头像';
            if (scope === 'clear-platform') showToast(`已恢复使用共用${label}`);
            else if (assetId) {
                showToast(fieldName === 'backgroundAssetId'
                    ? '聊天背景已更新'
                    : scope === 'platform'
                        ? `${label}已更新（仅在 KakaoTalk 生效）`
                        : `${label}已更新（全部软件共用）`);
            } else {
                showToast('已恢复默认');
            }
            await render();
        };

        const pickScopeAndApply = (assetId) => {
            if (fieldName === 'backgroundAssetId' || owner === 'group') {
                return applyAsset(assetId, 'shared');
            }
            const label = fieldName === 'profileBackgroundAssetId' ? '封面' : '头像';
            openActionSheet({
                title: `选择${label}生效范围`,
                items: [
                    { label: '仅在 KakaoTalk 使用', onSelect: () => applyAsset(assetId, 'platform') },
                    { label: '全部软件共用（同步到 5 个软件）', onSelect: () => applyAsset(assetId, 'shared') },
                ],
            });
            return undefined;
        };

        const openLibrary = async () => {
            const res = await facade.query.imageLibrary?.({ library });
            const assets = asArray(res?.assets);
            closeOverlays();
            const backdrop = el('div', 'yuzi-kt-dialog-backdrop');
            const dlg = el('div', 'yuzi-kt-dialog');
            const body = el('div', 'yuzi-kt-dialog-body');
            const h = el('h3', 'yuzi-kt-dialog-title');
            h.textContent = '从图片资料库选择';
            body.append(h);
            if (!assets.length) {
                const empty = el('div', 'yuzi-kt-empty');
                empty.style.padding = '16px 6px';
                empty.textContent = '图库暂无素材，可直接从相册上传';
                body.append(empty);
            } else {
                const grid = el('div', 'yuzi-kt-library-grid');
                assets.forEach((a) => {
                    const it = btn('', 'yuzi-kt-library-item');
                    void loadMediaUrl(a.assetId).then((url) => {
                        if (!url || !it.isConnected) return;
                        const img = el('img', '', { alt: '' });
                        img.src = url;
                        it.replaceChildren(img);
                    });
                    it.addEventListener('click', () => { closeOverlays(); void pickScopeAndApply(a.assetId); });
                    grid.append(it);
                });
                body.append(grid);
            }
            const actions = el('div', 'yuzi-kt-dialog-actions');
            const cBtn = btn('关闭', 'yuzi-kt-dialog-btn');
            cBtn.style.gridColumn = '1 / -1';
            cBtn.addEventListener('click', closeOverlays);
            actions.append(cBtn);
            dlg.append(body, actions);
            backdrop.append(dlg);
            backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlays(); });
            root.append(backdrop);
            activeOverlay = backdrop;
        };

        const label = fieldName === 'profileBackgroundAssetId' ? '封面' : '头像';
        const items = [
            {
                label: '从本地相册上传',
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
            items.push({ label: `恢复使用共用${label}`, onSelect: () => applyAsset('', 'clear-platform') });
        }
        if (asText(currentAssetId)) items.push({ label: '恢复默认', danger: true, onSelect: () => applyAsset('', 'shared') });
        openActionSheet({ title, items });
    }

    // ---------- Iconic KakaoTalk Full-Screen Profile Card ----------
    function openFullProfileSheet({ isSelf = false, conv = null, stateData }) {
        closeOverlays();
        const name = isSelf ? (asText(stateData.context.user?.name) || '我') : conv.title;
        const statusMsg = isSelf ? selfStatus : (asText(conv.signature) || '오늘도 좋은 하루 보내세요 💛');
        const targetProfile = isSelf ? stateData.selfProfile : conv;
        const coverAssetId = resolvePlatformCoverAssetId(targetProfile, KAKAOTALK_PLATFORM_ID);
        const avatarAssetId = resolvePlatformAvatarAssetId(targetProfile, KAKAOTALK_PLATFORM_ID);

        const sheet = el('div', 'yuzi-kt-profile-sheet', { 'data-kt-profile-sheet': '1' });
        const gradients = [
            'linear-gradient(160deg, #1E3A5F 0%, #4A6FA5 52%, #9AB8D3 100%)',
            'linear-gradient(160deg, #3D2C5E 0%, #77567A 52%, #C47AC0 100%)',
            'linear-gradient(160deg, #1B4332 0%, #40916C 55%, #95D5B2 100%)',
        ];
        sheet.style.backgroundImage = gradients[hashSeed(name) % gradients.length];
        if (coverAssetId) {
            void loadMediaUrl(coverAssetId).then((url) => {
                if (url && !disposed && sheet.isConnected) sheet.style.backgroundImage = `url(${url})`;
            });
        }

        const top = el('div', 'yuzi-kt-profile-top');
        const closeBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '关闭资料卡', 'data-kt-profile-close': '1' });
        closeBtn.style.color = '#FFFFFF';
        closeBtn.append(KT_ICONS.close());
        closeBtn.addEventListener('click', closeOverlays);

        const coverBtn = btn('换封面', 'yuzi-kt-profile-music', { 'data-kt-edit-cover': '1' });
        coverBtn.style.margin = '0';
        coverBtn.addEventListener('click', () => openMediaPicker({
            title: `更换${isSelf ? '我的' : `“${name}”的`}个人主页封面`,
            owner: isSelf ? 'current' : 'private',
            conversationId: conv?.conversationId || '',
            fieldName: 'profileBackgroundAssetId',
            mediaKind: 'profile-background',
            library: 'profile-background',
            currentAssetId: coverAssetId,
            hasOverride: hasPlatformCoverOverride(targetProfile, KAKAOTALK_PLATFORM_ID),
        }));
        top.append(closeBtn, coverBtn);

        const bottom = el('div', 'yuzi-kt-profile-bottom');

        const avBtn = btn('', '', { 'aria-label': '更换头像' });
        avBtn.append(renderAvatar(isSelf
            ? { formalName: name, ...stateData.selfProfile, avatarUrl: stateData.context.user?.avatar }
            : conv, 'is-profile'));
        avBtn.addEventListener('click', () => openMediaPicker({
            title: `更换${isSelf ? '我的' : `“${name}”的`}头像`,
            owner: isSelf ? 'current' : 'private',
            conversationId: conv?.conversationId || '',
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: avatarAssetId,
            hasOverride: hasPlatformAvatarOverride(targetProfile, KAKAOTALK_PLATFORM_ID),
        }));

        const nm = el('h2', 'yuzi-kt-profile-name');
        nm.textContent = name;
        const st = el('p', 'yuzi-kt-profile-status');
        st.textContent = statusMsg;

        const acts = el('div', 'yuzi-kt-profile-actions');
        const makeAct = (label, icon, onClick) => {
            const b = btn('', 'yuzi-kt-profile-act');
            b.append(icon, document.createTextNode(label));
            b.addEventListener('click', onClick);
            return b;
        };
        if (isSelf) {
            acts.append(
                makeAct('编辑状态', KT_ICONS.edit(), () => openPromptDialog({
                    title: '编辑状态消息',
                    placeholder: '输入状态消息…',
                    initialValue: selfStatus,
                    confirmText: '保存',
                    onConfirm: (val) => { if (val) selfStatus = val; void render(); },
                })),
                makeAct('更换头像', KT_ICONS.gallery(), () => openMediaPicker({
                    title: '更换我的 KakaoTalk 头像',
                    owner: 'current',
                    fieldName: 'avatarAssetId',
                    mediaKind: 'avatar',
                    library: 'avatar',
                    currentAssetId: avatarAssetId,
                    hasOverride: hasPlatformAvatarOverride(stateData.selfProfile, KAKAOTALK_PLATFORM_ID),
                })),
            );
        } else {
            acts.append(
                makeAct('1:1 聊天', KT_ICONS.chat(), () => {
                    closeOverlays();
                    pushPage({ type: 'chat', conversationId: conv.conversationId });
                }),
                makeAct('语音通话', KT_ICONS.phone(), () => {
                    closeOverlays();
                    launchVoiceVideoCall({
                        hostEl: root,
                        platform: KAKAOTALK_PLATFORM_ID,
                        scopeId: activeScopeId,
                        conversation: conv,
                        mode: 'voice',
                        avatarNode: renderAvatar(conv, 'is-profile'),
                        facade,
                        storyTime: stateData.context.storyTime,
                        onFinished: () => { void render(); },
                    });
                }),
                makeAct('换头像', KT_ICONS.gallery(), () => openMediaPicker({
                    title: `更换“${name}”的头像`,
                    owner: 'private',
                    conversationId: conv.conversationId,
                    fieldName: 'avatarAssetId',
                    mediaKind: 'avatar',
                    library: 'avatar',
                    currentAssetId: avatarAssetId,
                    hasOverride: hasPlatformAvatarOverride(conv, KAKAOTALK_PLATFORM_ID),
                })),
            );
        }

        bottom.append(avBtn, nm, st, acts);
        sheet.append(top, bottom);
        root.setAttribute('data-kt-cover-open', '1');
        root.append(sheet);
        activeOverlay = sheet;
    }

    function openMessageOverlay(conv, msg) {
        closeOverlays();
        const overlay = el('div', 'yuzi-kt-overlay', { 'data-kt-msg-overlay': '1' });
        const reactBar = el('div', 'yuzi-kt-react-bar');
        KT_REACTIONS.forEach((em) => {
            const rb = btn(em, 'yuzi-kt-react-btn', { 'data-kt-react': em });
            rb.addEventListener('click', () => {
                toggleMessageReaction(activeScopeId, msg.messageId, em);
                closeOverlays();
                void render();
            });
            reactBar.append(rb);
        });

        const menu = el('div', 'yuzi-kt-ctx-menu');
        [
            { label: '回复', icon: KT_ICONS.reply(), onSelect: () => { replyTargetByConv.set(conv.conversationId, msg); void render(); } },
            { label: '复制', icon: KT_ICONS.copy(), onSelect: () => { try { navigator.clipboard?.writeText(previewText(msg)); } catch {} showToast('已复制'); } },
            {
                label: '给正文角色看',
                icon: KT_ICONS.reply(),
                onSelect: () => showChatMessagesToStory({
                    platform: KAKAOTALK_PLATFORM_ID,
                    conversation: conv,
                    messages: [msg],
                    onToast: showToast,
                }),
            },
            {
                label: '多选给正文看',
                icon: KT_ICONS.reply(),
                onSelect: () => openShowToStoryMultiPicker({
                    hostEl: root,
                    platform: KAKAOTALK_PLATFORM_ID,
                    conversation: conv,
                    allMessages: asArray(pages.get(conv.conversationId)?.items),
                    initialMessageId: msg.messageId,
                    onToast: showToast,
                }),
            },
            {
                label: '删除',
                icon: KT_ICONS.trash(),
                danger: true,
                onSelect: async () => {
                    await facade.intent.deleteMessages?.({ conversationId: conv.conversationId, messageIds: [msg.messageId] });
                    showToast('已删除消息');
                    await render();
                },
            },
        ].forEach((act) => {
            const it = btn('', `yuzi-kt-ctx-item${act.danger ? ' is-danger' : ''}`);
            const lb = el('span');
            lb.textContent = act.label;
            it.append(lb, act.icon);
            it.addEventListener('click', () => { closeOverlays(); void Promise.resolve(act.onSelect()).catch(report); });
            menu.append(it);
        });
        overlay.append(reactBar, menu);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlays(); });
        root.append(overlay);
        activeOverlay = overlay;
    }

    async function fetchKakaoState() {
        const [ctxRes, convRes, profRes, setRes] = await Promise.all([
            facade.query.currentContext?.(),
            facade.query.conversations?.(),
            facade.query.currentProfile?.(),
            facade.query.globalSettings?.(),
        ]);
        const context = asObject(ctxRes?.context);
        if (context.scopeId) activeScopeId = asText(context.scopeId);
        const conversations = asArray(convRes?.conversations).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === KAKAOTALK_PLATFORM_ID && !c.assistantCharacterId,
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

    function openAddPrivateFriendDialog() {
        openPromptDialog({
            title: '添加 KakaoTalk 好友',
            placeholder: '输入好友姓名（如 金智恩 / 민지）',
            confirmText: '添加',
            onConfirm: async (name) => {
                if (!name) return;
                const res = await facade.intent.createPrivateConversation?.({ name, platform: KAKAOTALK_PLATFORM_ID });
                const conv = res?.result?.conversation || res?.conversation;
                if (conv?.conversationId && normalizeMessagingPlatform(conv.platform) !== KAKAOTALK_PLATFORM_ID) {
                    await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: KAKAOTALK_PLATFORM_ID });
                }
                showToast(`已添加好友 ${name}`);
                await render();
            },
        });
    }

    function openCreateGroupDialog(stateData) {
        const friends = stateData.conversations.filter((c) => c.kind !== 'group' && c.personId);
        if (friends.length < 2) { showToast('至少需要 2 位好友才能建群'); return; }
        openPromptDialog({
            title: '新建 KakaoTalk 群聊',
            placeholder: '输入群聊名称',
            confirmText: '创建',
            onConfirm: async (name) => {
                if (!name) return;
                await facade.intent.createGroupConversation?.({
                    name,
                    memberIds: friends.slice(0, 4).map((f) => f.personId),
                    platform: KAKAOTALK_PLATFORM_ID,
                });
                showToast(`已创建群聊“${name}”`);
                await render();
            },
        });
    }

    function openGiftPickerSheet(conv) {
        openActionSheet({
            title: `给 ${conv.title} 送一份 Kakao 礼物券`,
            items: [
                ...KT_GIFT_PRESETS.map((g) => ({
                    label: `${g.emoji} ${g.name}`,
                    onSelect: async () => {
                        const prep = conv.kind !== 'group' ? prepareOutgoingSend(activeScopeId, conv.conversationId) : { silent: false };
                        await facade.intent.sendText?.({
                            conversationId: conv.conversationId,
                            content: `[礼物] ${g.emoji}|${g.name}|${g.note}`,
                            ...(prep.silent ? { silent: true } : {}),
                        });
                        showToast(`已送出「${g.name}」`);
                        if (topPage()?.conversationId !== conv.conversationId) {
                            pushPage({ type: 'chat', conversationId: conv.conversationId });
                        } else {
                            await render();
                        }
                    },
                })),
                {
                    label: '🎁 自定义礼物券名称…',
                    onSelect: () => openPromptDialog({
                        title: `自定义送给 ${conv.title} 的礼物`,
                        placeholder: '如：银座限定香水礼盒',
                        confirmText: '送出礼物',
                        onConfirm: async (val) => {
                            if (!val) return;
                            const prep = conv.kind !== 'group' ? prepareOutgoingSend(activeScopeId, conv.conversationId) : { silent: false };
                            await facade.intent.sendText?.({
                                conversationId: conv.conversationId,
                                content: `[礼物] 🎁|${val}|心意满满的一份礼物`,
                                ...(prep.silent ? { silent: true } : {}),
                            });
                            showToast(`已送出「${val}」`);
                            if (topPage()?.conversationId !== conv.conversationId) {
                                pushPage({ type: 'chat', conversationId: conv.conversationId });
                            } else {
                                await render();
                            }
                        },
                    }),
                },
            ],
        });
    }

    function openNewChatSheet(stateData) {
        openActionSheet({
            title: '新建 KakaoTalk 聊天',
            items: [
                { label: '添加好友私聊', onSelect: () => openAddPrivateFriendDialog() },
                { label: '创建群聊 / 开放聊天室', onSelect: () => openCreateGroupDialog(stateData) },
            ],
        });
    }

    function renderBottomTabBar(unreadTotal) {
        const bar = el('nav', 'yuzi-kt-tabbar', { 'data-phone-bottom-bar': '', 'aria-label': 'KakaoTalk 导航' });
        const tabs = [
            { id: 'friends', label: '好友', icon: KT_ICONS.tabFriends },
            { id: 'chats', label: '聊天', icon: KT_ICONS.tabChats, badge: unreadTotal },
            { id: 'openchat', label: '开放聊天', icon: KT_ICONS.tabOpenChat },
            { id: 'shop', label: '购物', icon: KT_ICONS.tabShop },
            { id: 'more', label: '更多', icon: KT_ICONS.tabMore },
        ];
        tabs.forEach((tItem) => {
            const active = activeTab === tItem.id;
            const b = btn('', `yuzi-kt-tab-btn${active ? ' is-active' : ''}`, { 'data-kt-tab': tItem.id });
            const wrap = el('span', 'yuzi-kt-tab-icon-wrap');
            wrap.append(tItem.icon(active));
            if (tItem.badge > 0) {
                const badge = el('span', 'yuzi-kt-tab-badge');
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

    function bindRowSwipe(row, conv) {
        let startX = 0;
        let startY = 0;
        let dragging = false;
        let offset = 0;
        const reset = () => { row.style.transform = ''; if (openSwipeRow === reset) openSwipeRow = null; };
        row.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            if (openSwipeRow && openSwipeRow !== reset) openSwipeRow();
            startX = e.clientX; startY = e.clientY; dragging = false; offset = 0;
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
            offset = Math.max(-144, Math.min(72, dx));
            row.style.transform = `translate3d(${offset}px, 0, 0)`;
        });
        const end = () => {
            if (!dragging) { startX = 0; startY = 0; return; }
            row.style.transition = '';
            if (offset > 34) { row.style.transform = 'translate3d(72px, 0, 0)'; openSwipeRow = reset; }
            else if (offset < -42) { row.style.transform = 'translate3d(-144px, 0, 0)'; openSwipeRow = reset; }
            else reset();
            startX = 0; startY = 0;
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

    // ---------- TAB 1: 好友 (Friends) ----------
    function renderFriendsTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-kt-header');
        const h1 = el('h1', 'yuzi-kt-big-title');
        h1.textContent = '好友';
        const acts = el('div', 'yuzi-kt-header-actions');
        const addBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '添加好友' });
        addBtn.append(KT_ICONS.addUser());
        addBtn.addEventListener('click', () => openNewChatSheet(stateData));
        const setBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '设置' });
        setBtn.append(KT_ICONS.gear());
        setBtn.addEventListener('click', () => { activeTab = 'more'; void render(); });
        acts.append(addBtn, setBtn);
        header.append(h1, acts);

        const body = el('main', 'yuzi-kt-body');
        const selfName = asText(stateData.context.user?.name) || '我';

        // My Profile row (opens full-screen Kakao profile!)
        const myRow = btn('', 'yuzi-kt-friend-row', { 'data-kt-self-profile': '1' });
        const myMain = el('div', 'yuzi-kt-row-main');
        const myNm = el('div', 'yuzi-kt-row-name');
        myNm.style.fontSize = '16.5px';
        myNm.textContent = selfName;
        const mySt = el('div', 'yuzi-kt-row-preview');
        mySt.textContent = selfStatus;
        myMain.append(myNm, mySt);
        const myMusic = el('span', 'yuzi-kt-music-pill');
        myMusic.innerHTML = `<span>▶</span> ${KT_MUSIC_PRESETS[0].split(' - ')[0]}`;
        myRow.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-self'), myMain, myMusic);
        myRow.addEventListener('click', () => openFullProfileSheet({ isSelf: true, stateData }));
        body.append(myRow, el('div', 'yuzi-kt-divider'));

        const friends = stateData.conversations.filter((c) => c.kind !== 'group');
        const sec = el('div', 'yuzi-kt-sec-label');
        sec.textContent = `好友 ${friends.length}`;
        body.append(sec);

        friends.forEach((f) => {
            const row = btn('', 'yuzi-kt-friend-row', { 'data-kt-friend-item': f.conversationId });
            const main = el('div', 'yuzi-kt-row-main');
            const nm = el('div', 'yuzi-kt-row-name');
            nm.textContent = f.title;
            const st = el('div', 'yuzi-kt-row-preview');
            st.textContent = asText(f.signature) || '오늘도 화이팅!';
            main.append(nm, st);
            const track = KT_MUSIC_PRESETS[hashSeed(f.title) % KT_MUSIC_PRESETS.length];
            const pill = el('span', 'yuzi-kt-music-pill');
            pill.innerHTML = `<span>▶</span> ${track.split(' - ')[0]}`;
            row.append(renderAvatar(f, 'is-friend'), main, pill);
            row.addEventListener('click', () => openFullProfileSheet({ isSelf: false, conv: f, stateData }));
            body.append(row);
        });

        frag.append(header, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 2: 聊天 (Chats — Default Active Tab) ----------
    function renderChatsTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-kt-header');
        const h1 = el('h1', 'yuzi-kt-big-title');
        h1.textContent = '聊天';
        const acts = el('div', 'yuzi-kt-header-actions');
        const newBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '新建聊天', 'data-kt-new-chat': '1' });
        newBtn.append(KT_ICONS.newChat());
        newBtn.addEventListener('click', () => openNewChatSheet(stateData));
        const setBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '设置' });
        setBtn.append(KT_ICONS.gear());
        setBtn.addEventListener('click', () => { activeTab = 'more'; void render(); });
        acts.append(newBtn, setBtn);
        header.append(h1, acts);

        const searchWrap = el('div', 'yuzi-kt-search-wrap');
        const searchBox = el('div', 'yuzi-kt-search-box');
        searchBox.append(KT_ICONS.search());
        const searchInput = el('input', 'yuzi-kt-search-input', { type: 'search', placeholder: '搜索聊天室、好友', value: searchQuery });
        searchInput.addEventListener('input', () => { searchQuery = searchInput.value; paintList(); });
        searchBox.append(searchInput);
        searchWrap.append(searchBox);

        const unreadRooms = stateData.conversations.filter((c) => (Number(c.unreadCount) || 0) > 0).length;
        const pillBar = el('div', 'yuzi-kt-pill-bar');
        [
            { id: 'all', label: '全部', count: 0 },
            { id: 'unread', label: '未读', count: unreadRooms },
            { id: 'group', label: '群聊', count: 0 },
        ].forEach((f) => {
            const p = btn('', `yuzi-kt-pill${chatFolder === f.id ? ' is-active' : ''}`, { 'data-kt-folder': f.id });
            p.append(document.createTextNode(f.label));
            if (f.count > 0) {
                const c = el('span', 'yuzi-kt-pill-count');
                c.textContent = String(f.count);
                p.append(c);
            }
            p.addEventListener('click', () => { chatFolder = f.id; void render(); });
            pillBar.append(p);
        });

        const body = el('main', 'yuzi-kt-body');
        const paintList = () => {
            body.replaceChildren();
            const q = asText(searchQuery).toLowerCase();
            let list = [...stateData.conversations];
            if (chatFolder === 'unread') list = list.filter((c) => (Number(c.unreadCount) || 0) > 0);
            else if (chatFolder === 'group') list = list.filter((c) => c.kind === 'group');
            if (q) list = list.filter((c) => asText(c.title).toLowerCase().includes(q) || previewText(c.lastMessage).toLowerCase().includes(q));
            list.sort((a, b) => {
                const pa = getConvPrefs(activeScopeId, a.conversationId).pinned ? 1 : 0;
                const pb = getConvPrefs(activeScopeId, b.conversationId).pinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return asText(b.lastMessage?.storyTime).localeCompare(asText(a.lastMessage?.storyTime));
            });
            if (!list.length) {
                const empty = el('div', 'yuzi-kt-empty');
                empty.textContent = q ? `未找到“${searchQuery}”` : '暂无 KakaoTalk 聊天\n点击右上角新建聊天或添加好友';
                body.append(empty);
                return;
            }
            list.forEach((conv) => {
                const prefs = getConvPrefs(activeScopeId, conv.conversationId);
                const wrap = el('div', 'yuzi-kt-swipe-wrap');
                const left = el('div', 'yuzi-kt-swipe-left');
                const pinBtn = btn(prefs.pinned ? '取消置顶' : '置顶', 'yuzi-kt-swipe-btn is-pin');
                pinBtn.addEventListener('click', () => {
                    patchConvPrefs(activeScopeId, conv.conversationId, { pinned: !prefs.pinned });
                    void render();
                });
                left.append(pinBtn);

                const right = el('div', 'yuzi-kt-swipe-right');
                const muteBtn = btn(prefs.muted ? '开启提醒' : '免打扰', 'yuzi-kt-swipe-btn is-mute');
                muteBtn.addEventListener('click', () => {
                    patchConvPrefs(activeScopeId, conv.conversationId, { muted: !prefs.muted });
                    void facade.intent.syncLiveStatusWorldbook?.({});
                    void render();
                });
                const delBtn = btn('退出', 'yuzi-kt-swipe-btn is-delete');
                delBtn.addEventListener('click', () => openPromptDialog({
                    title: `退出“${conv.title}”聊天室？`,
                    placeholder: null,
                    confirmText: '退出',
                    danger: true,
                    onConfirm: async () => {
                        await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                        showToast('已退出聊天室');
                        await render();
                    },
                }));
                right.append(muteBtn, delBtn);

                const row = btn('', 'yuzi-kt-chat-row', { 'data-kt-chat': conv.conversationId });
                const main = el('div', 'yuzi-kt-row-main');
                const top = el('div', 'yuzi-kt-row-top');
                const tGrp = el('span', 'yuzi-kt-row-title-group');
                const nm = el('span', 'yuzi-kt-row-name');
                nm.textContent = conv.title;
                tGrp.append(nm);
                if (conv.kind === 'group') {
                    const cnt = el('span', 'yuzi-kt-row-count');
                    cnt.textContent = String(asArray(conv.group?.members).length + 1);
                    tGrp.append(cnt);
                }
                if (prefs.pinned) {
                    const pi = KT_ICONS.pin();
                    pi.classList.add('yuzi-kt-row-icon');
                    tGrp.append(pi);
                }
                if (prefs.muted) {
                    const mi = KT_ICONS.bellOff();
                    mi.classList.add('yuzi-kt-row-icon');
                    tGrp.append(mi);
                }
                const tm = el('span', 'yuzi-kt-row-time');
                tm.textContent = formatKoreanTime(conv.lastMessage?.storyTime);
                top.append(tGrp, tm);

                const bottom = el('div', 'yuzi-kt-row-bottom');
                const pv = el('span', 'yuzi-kt-row-preview');
                pv.textContent = conv.request?.phase === 'running' ? '正在输入…' : (previewText(conv.lastMessage) || '开始聊天');
                bottom.append(pv);
                const unread = Number(conv.unreadCount) || 0;
                if (unread > 0) {
                    const bdg = el('span', 'yuzi-kt-unread-pill');
                    bdg.textContent = unread > 99 ? '99+' : String(unread);
                    bottom.append(bdg);
                }
                main.append(top, bottom);
                row.append(renderAvatar(conv), main);

                bindRowSwipe(row, conv);
                wrap.append(left, right, row);
                body.append(wrap);
            });
        };
        paintList();
        frag.append(header, searchWrap, pillBar, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 3: 开放聊天 (OpenChat — Exact match to kt-us-2.jpg!) ----------
    function renderOpenChatTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-kt-header');
        const h1 = el('h1', 'yuzi-kt-big-title');
        h1.textContent = '开放聊天';
        header.append(h1, el('div'));

        const body = el('main', 'yuzi-kt-body');
        const s1 = el('div', 'yuzi-kt-sec-label');
        s1.textContent = '创建开放聊天';
        const cards = el('div', 'yuzi-kt-open-cards');
        [
            { label: '社群频道', emoji: '💬', bg: '#FFF3BF', onClick: () => openCreateGroupDialog(stateData) },
            { label: '1:1 开放聊', emoji: '💛', bg: '#FFE8CC', onClick: () => openAddPrivateFriendDialog() },
            { label: '兴趣群聊', emoji: '✨', bg: '#D3F9D8', onClick: () => openCreateGroupDialog(stateData) },
        ].forEach((c) => {
            const card = btn('', 'yuzi-kt-open-card', { 'data-kt-open-card': c.label });
            const ic = el('span', 'yuzi-kt-open-icon');
            ic.style.background = c.bg;
            ic.textContent = c.emoji;
            card.append(ic, document.createTextNode(c.label));
            card.addEventListener('click', c.onClick);
            cards.append(card);
        });

        const s2 = el('div', 'yuzi-kt-sec-label');
        s2.textContent = '我的开放聊天室';
        body.append(s1, cards, s2);

        const groups = stateData.conversations.filter((c) => c.kind === 'group');
        if (!groups.length) {
            const empty = el('div', 'yuzi-kt-empty');
            empty.textContent = '暂无开放聊天室\n点击上方卡片即可创建';
            body.append(empty);
        } else {
            groups.forEach((g) => {
                const row = btn('', 'yuzi-kt-chat-row');
                const main = el('div', 'yuzi-kt-row-main');
                const top = el('div', 'yuzi-kt-row-top');
                const nm = el('span', 'yuzi-kt-row-name');
                nm.textContent = `${g.title} ${asArray(g.group?.members).length + 1}`;
                top.append(nm);
                const pv = el('div', 'yuzi-kt-row-preview');
                pv.textContent = previewText(g.lastMessage) || '点击加入聊天';
                main.append(top, pv);
                row.append(renderAvatar(g), main);
                row.addEventListener('click', () => pushPage({ type: 'chat', conversationId: g.conversationId }));
                body.append(row);
            });
        }
        frag.append(header, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 4: 购物 / 礼物 (Shopping & Gift) ----------
    function renderShopTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-kt-header');
        const h1 = el('h1', 'yuzi-kt-big-title');
        h1.textContent = '购物';
        header.append(h1, el('div'));

        const body = el('main', 'yuzi-kt-body is-grouped');
        const card = el('section', 'yuzi-kt-card-group');
        const friends = stateData.conversations.filter((c) => c.kind !== 'group');
        [
            {
                title: '🎁 Kakao 送礼物 (선물하기)',
                sub: '挑选咖啡券、蛋糕、花束或自定义礼物直接送给好友',
                onClick: () => {
                    if (!friends.length) { showToast('请先添加 KakaoTalk 好友'); return; }
                    openActionSheet({
                        title: '选择收礼好友',
                        items: friends.slice(0, 10).map((f) => ({
                            label: f.title,
                            onSelect: () => openGiftPickerSheet(f),
                        })),
                    });
                },
            },
            { title: '🧸 Kakao Friends 表情包商店', sub: '聊天室已内置 8 款经典韩系贴图，商店暂未开放', onClick: () => showToast('暂未开放') },
            { title: '🛍️ 热门好物精选', sub: '暂未开放', onClick: () => showToast('暂未开放') },
        ].forEach((item) => {
            const r = btn('', 'yuzi-kt-cell');
            const m = el('div', 'yuzi-kt-row-main');
            const t1 = el('div', 'yuzi-kt-row-name');
            t1.textContent = item.title;
            const t2 = el('div', 'yuzi-kt-row-preview');
            t2.textContent = item.sub;
            m.append(t1, t2);
            r.append(m);
            r.addEventListener('click', item.onClick);
            card.append(r);
        });
        body.append(card);
        frag.append(header, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- TAB 5: 更多 (More + Real KakaoPay Transfer Summary!) ----------
    async function renderMoreTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-kt-header');
        const h1 = el('h1', 'yuzi-kt-big-title');
        h1.textContent = '更多';
        header.append(h1, el('div'));

        const transferMessages = [];
        for (const c of stateData.conversations) {
            const res = await facade.query.messages?.({ conversationId: c.conversationId, limit: 60 });
            for (const m of asArray(res?.page?.items)) {
                if (m.type !== 'transfer') continue;
                if ((m.senderType === 'self' && m.transfer?.status !== 'returned')
                    || (m.senderType !== 'self' && m.transfer?.status === 'accepted')) {
                    transferMessages.push(m);
                }
            }
        }
        const paySummary = summarizeTransfersByCurrency(transferMessages, '韩元');

        const body = el('main', 'yuzi-kt-body');
        const pay = el('section', 'yuzi-kt-pay-banner', { 'data-kt-pay-summary': '1' });
        const pTop = el('div', 'yuzi-kt-pay-top');
        const logo = el('span', 'yuzi-kt-pay-logo');
        logo.textContent = '💬 pay';
        const bal = el('span', 'yuzi-kt-pay-bal');
        bal.textContent = paySummary.count
            ? `收 ${paySummary.receivedText} · 转 ${paySummary.sentText}`
            : '暂无转账流水';
        pTop.append(logo, bal);
        const links = el('div', 'yuzi-kt-pay-links');
        [
            {
                label: '转账',
                onClick: () => {
                    const friends = stateData.conversations.filter((c) => c.kind !== 'group');
                    if (!friends.length) { showToast('请先添加好友'); return; }
                    openActionSheet({
                        title: 'KakaoPay 转账 · 选择好友',
                        items: friends.slice(0, 10).map((f) => ({
                            label: f.title,
                            onSelect: () => openTransferDialog(f, {
                                title: `KakaoPay 转账给 ${f.title}`,
                                onSent: () => {
                                    showToast(`已向 ${f.title} 转账`);
                                    pushPage({ type: 'chat', conversationId: f.conversationId });
                                },
                            }),
                        })),
                    });
                },
            },
            { label: '付款', onClick: () => showToast('暂未开放') },
            { label: '资产', onClick: () => showToast('暂未开放') },
        ].forEach((act) => {
            const lb = btn(act.label, '');
            lb.addEventListener('click', act.onClick);
            links.append(lb);
        });
        pay.append(pTop, links);

        const grid = el('div', 'yuzi-kt-more-grid');
        [
            { label: '送礼物', icon: KT_ICONS.gift(), onClick: () => { activeTab = 'shop'; void render(); } },
            { label: '表情包', icon: KT_ICONS.smiley(), onClick: () => showToast('进入任意聊天室点击笑脸即可使用 8 款表情包') },
            { label: '个人主页', icon: KT_ICONS.tabFriends(false), onClick: () => openFullProfileSheet({ isSelf: true, stateData }) },
            { label: '新建聊天', icon: KT_ICONS.newChat(), onClick: () => openNewChatSheet(stateData) },
        ].forEach((tile) => {
            const b = btn('', 'yuzi-kt-more-tile');
            b.append(tile.icon, document.createTextNode(tile.label));
            b.addEventListener('click', tile.onClick);
            grid.append(b);
        });

        const setWrap = el('div', '');
        setWrap.style.padding = '0 16px 24px';
        const card = el('section', 'yuzi-kt-card-group');
        card.style.border = '1px solid var(--yuzi-kt-separator)';
        const commBtn = btn('', 'yuzi-kt-cell', { 'data-kt-open-comm-settings': '1' });
        const commLb = el('span', 'yuzi-kt-cell-label');
        commLb.textContent = '前往通讯与社交设置 ›';
        commBtn.append(commLb);
        commBtn.addEventListener('click', () => openSettingsEntry('comm'));

        const proBtn = btn('', 'yuzi-kt-cell', { 'data-kt-manual-proactive': '1' });
        const proLb = el('span', 'yuzi-kt-cell-label');
        proLb.textContent = '手动刷新主动消息 ›';
        proBtn.append(proLb);
        proBtn.addEventListener('click', async () => {
            proBtn.disabled = true;
            try {
                await triggerManualProactiveCycle(facade, (msg) => showToast(msg));
            } finally {
                if (proBtn.isConnected) proBtn.disabled = false;
            }
        });
        card.append(commBtn, proBtn);
        setWrap.append(card);

        body.append(pay, grid, setWrap);
        frag.append(header, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- CHAT ROOM (1:1 iOS 26 KakaoTalk!) ----------
    async function renderChatPage(token, page, stateData) {
        const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId)
            || (await facade.query.conversation?.({ conversationId: page.conversationId }))?.conversation;
        if (!conv) { pageStack.pop(); return renderChatsTab(stateData); }
        const msgRes = await facade.query.messages?.({ conversationId: conv.conversationId });
        if (!isActive(token)) return document.createDocumentFragment();
        if (msgRes?.page) pages.set(conv.conversationId, msgRes.page);
        const messages = asArray(msgRes?.page?.items);
        const isGroup = conv.kind === 'group';
        const memberMap = new Map(asArray(conv.group?.members).map((m) => [m.personId, m]));

        const bgPreset = KT_BG_PRESETS.find((p) => p.id === (getConvPrefs(activeScopeId, conv.conversationId).ktBgId || 'slate')) || KT_BG_PRESETS[0];
        const canvas = el('div', `yuzi-kt-chat-canvas${bgPreset.cls ? ` ${bgPreset.cls}` : ''}`);
        if (asText(conv.backgroundAssetId)) {
            const bgImg = el('img', 'yuzi-kt-chat-custom-bg', { alt: '' });
            const bgId = asText(conv.backgroundAssetId);
            if (mediaUrls.has(bgId)) bgImg.src = mediaUrls.get(bgId).url;
            else void loadMediaUrl(bgId).then((url) => { if (url && !disposed && bgImg.isConnected) bgImg.src = url; });
            canvas.append(bgImg);
        }

        // iOS 26 Liquid Glass Floating Pill Header (exact match to kt-kr-0 & kt-us-0!)
        const header = el('header', 'yuzi-kt-chat-header');
        const backBtn = btn('', 'yuzi-kt-glass-circle', { 'aria-label': '返回', 'data-kt-back': '1' });
        backBtn.append(KT_ICONS.back());
        backBtn.addEventListener('click', popPage);

        const titleWrap = el('div', 'yuzi-kt-chat-title-wrap');
        const titleEl = el('span', 'yuzi-kt-chat-title');
        titleEl.textContent = conv.title;
        titleWrap.append(titleEl);
        if (isGroup) {
            const cnt = el('span', 'yuzi-kt-chat-count');
            cnt.textContent = String(asArray(conv.group?.members).length + 1);
            titleWrap.append(cnt);
        }

        const pill = el('div', 'yuzi-kt-glass-pill');
        const searchBtn = btn('', 'yuzi-kt-glass-pill-btn', { 'aria-label': '触发好友回复' });
        searchBtn.append(KT_ICONS.spark());
        searchBtn.addEventListener('click', async () => {
            const res = await facade.intent.triggerProactive?.({ conversationId: conv.conversationId });
            if (res?.ok === false) showToast(res?.error?.message || '当前不可触发');
            else showToast('已请求对方发来消息');
        });
        const callBtn = btn('', 'yuzi-kt-glass-pill-btn', { 'aria-label': 'Voice Talk 语音通话', 'data-kt-call-btn': '1' });
        callBtn.append(KT_ICONS.phone());
        callBtn.addEventListener('click', () => {
            if (isGroup) {
                showToast('群聊暂不支持 1:1 Voice Talk 语音通话');
                return;
            }
            launchVoiceVideoCall({
                hostEl: root,
                platform: KAKAOTALK_PLATFORM_ID,
                scopeId: activeScopeId,
                conversation: conv,
                mode: 'voice',
                avatarNode: renderAvatar(conv, 'is-profile'),
                facade,
                storyTime: stateData.context.storyTime,
                onFinished: () => { void render(); },
            });
        });
        const menuBtn = btn('', 'yuzi-kt-glass-pill-btn', { 'aria-label': '聊天室菜单', 'data-kt-room-menu': conv.conversationId });
        menuBtn.append(KT_ICONS.menu());
        menuBtn.addEventListener('click', () => pushPage({ type: 'room-menu', conversationId: conv.conversationId }));
        pill.append(searchBtn, callBtn, menuBtn);
        header.append(backBtn, titleWrap, pill);

        // Message Stream
        const stream = el('section', 'yuzi-kt-stream', { 'data-kt-stream': conv.conversationId });
        const datePill = el('div', 'yuzi-kt-date-pill');
        datePill.textContent = '2026年 7月 10日 星期五';
        stream.append(datePill);

        const bindLongPress = (target, msg) => {
            let timer = null;
            target.addEventListener('contextmenu', (e) => { e.preventDefault(); openMessageOverlay(conv, msg); });
            target.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                timer = setTimeout(() => openMessageOverlay(conv, msg), 420);
            });
            const stop = () => { clearTimeout(timer); timer = null; };
            target.addEventListener('pointerup', stop);
            target.addEventListener('pointercancel', stop);
            target.addEventListener('pointermove', stop);
        };

        const visibleMessages = filterMessagesForPacing(activeScopeId, messages);
        const convPresence = !isGroup ? getConversationPresence(activeScopeId, conv.conversationId) : null;
        const searchKw = inChatSearchOpen ? asText(inChatSearchQuery).toLowerCase() : '';
        const filteredMessages = searchKw
            ? visibleMessages.filter((m) => asText(m.content).toLowerCase().includes(searchKw))
            : visibleMessages;

        filteredMessages.forEach((msg, idx) => {
            if (msg.senderType === 'system' || msg.type === 'system') {
                const sys = el('div', 'yuzi-kt-date-pill');
                sys.textContent = asText(msg.content);
                stream.append(sys);
                return;
            }
            const own = msg.senderType === 'self';
            const prev = filteredMessages[idx - 1];
            const next = filteredMessages[idx + 1];
            const prevMin = parseMinutes(prev?.storyTime);
            const curMin = parseMinutes(msg.storyTime);
            const nextMin = parseMinutes(next?.storyTime);
            const samePrev = Boolean(prev && prev.senderType !== 'system' && prev.senderId === msg.senderId
                && prevMin !== null && curMin !== null && Math.abs(curMin - prevMin) <= 3);
            const sameNext = Boolean(next && next.senderType !== 'system' && next.senderId === msg.senderId
                && nextMin !== null && curMin !== null && Math.abs(nextMin - curMin) <= 3);
            const isFirst = !samePrev;
            const showTime = !sameNext;
            // Authentic KakaoTalk yellow unread "1": stays lit while offline/unread, vanishes on read!
            const receipt = own && !isGroup
                ? getSelfMessageReceiptState(KAKAOTALK_PLATFORM_ID, msg, convPresence, visibleMessages)
                : { showUnreadOne: own && !visibleMessages.slice(visibleMessages.indexOf(msg) + 1).some((m) => m.senderType !== 'self' && m.senderType !== 'system') };
            const showUnreadNum = own && receipt.showUnreadOne === true;

            const row = el('article', [
                'yuzi-kt-msg-row',
                own ? 'is-self' : 'is-other',
                samePrev ? 'is-cont' : '',
                isFirst ? 'is-first' : '',
                searchKw ? 'yuzi-kt-search-hit' : '',
            ].filter(Boolean).join(' '), { 'data-kt-msg': msg.messageId });

            if (!own) {
                const avCol = el('div', 'yuzi-kt-avatar-col');
                if (isFirst) {
                    const senderEntity = isGroup ? (memberMap.get(msg.senderId) || { formalName: msg.senderName }) : conv;
                    const avBtn = btn('', '', { 'aria-label': '查看资料' });
                    avBtn.append(renderAvatar(senderEntity, 'is-msg'));
                    if (!isGroup) avBtn.addEventListener('click', () => openFullProfileSheet({ isSelf: false, conv, stateData }));
                    avCol.append(avBtn);
                }
                row.append(avCol);
            }

            const col = el('div', 'yuzi-kt-msg-col');
            if (!own && isFirst) {
                const nm = el('span', 'yuzi-kt-sender-name');
                nm.textContent = isGroup ? (asText(msg.senderName) || '成员') : conv.title;
                col.append(nm);
            }

            const line = el('div', 'yuzi-kt-bubble-line');
            const emo = parseBuiltinKtEmoticon(msg.content);

            let contentNode;
            if (emo) {
                const svg = buildKtEmoticonSvg(emo);
                svg.classList.add('yuzi-kt-emoticon-svg');
                contentNode = svg;
            } else if (parseKtGiftMessage(msg.content)) {
                const g = parseKtGiftMessage(msg.content);
                const gCard = el('div', 'yuzi-kt-gift-card', { 'data-kt-gift-card': '1' });
                const ban = el('div', 'yuzi-kt-gift-banner');
                const em = el('span', 'yuzi-kt-gift-emoji');
                em.textContent = g.emoji;
                const info = el('div');
                const tit = el('div', 'yuzi-kt-gift-title');
                tit.textContent = g.title;
                const brd = el('div', 'yuzi-kt-gift-brand');
                brd.textContent = 'KakaoTalk 선물하기 · 电子礼物券';
                info.append(tit, brd);
                ban.append(em, info);
                const bd = el('div', 'yuzi-kt-gift-body');
                bd.textContent = g.note || '送给你的一份小礼物 💛';
                gCard.append(ban, bd);
                contentNode = gCard;
            } else if (parseCallBubbleMessage(msg.content)) {
                const ci = parseCallBubbleMessage(msg.content);
                const cb = btn('', `yuzi-ux-call-bubble${ci.isMissed ? ' is-missed' : ''}`, { 'data-kt-call-bubble': ci.callId || '1' });
                cb.textContent = `${ci.mode === 'video' ? '📹' : '📞'} ${ci.label} · ${ci.detail}`;
                cb.addEventListener('click', () => openCallTranscriptModal({
                    hostEl: root,
                    scopeId: activeScopeId,
                    callId: ci.callId,
                    fallbackLabel: `${ci.label} · ${ci.detail}`,
                }));
                contentNode = cb;
            } else if (msg.type === 'transfer') {
                const tr = asObject(msg.transfer);
                const status = asText(tr.status) || 'pending';
                const card = el('div', 'yuzi-kt-pay-msg');
                const hd = el('div', 'yuzi-kt-pay-msg-head');
                hd.innerHTML = '<span>💬 kakao pay</span><span>转账</span>';
                const bd = el('div', 'yuzi-kt-pay-msg-body');
                const amt = el('div', 'yuzi-kt-pay-msg-amount');
                amt.textContent = formatPlatformMoney(tr.amount, tr.currency, '韩元');
                const note = el('div', 'yuzi-kt-pay-msg-note');
                note.textContent = `${asText(tr.note) || 'KakaoPay 转账'} · ${status === 'accepted' ? '已收款' : status === 'rejected' ? '已退回' : '待领取'}`;
                bd.append(amt, note);
                if (!own && status === 'pending') {
                    const aRow = el('div', 'yuzi-kt-pay-msg-actions');
                    const acc = btn('领取', 'yuzi-kt-pay-msg-btn is-primary', { 'data-kt-pay-accept': msg.messageId });
                    acc.addEventListener('click', async () => {
                        await facade.intent.handleIncomingTransfer?.({ conversationId: conv.conversationId, messageId: msg.messageId, action: 'accept' });
                        showToast('KakaoPay 已收款');
                        await render();
                    });
                    const dec = btn('退还', 'yuzi-kt-pay-msg-btn');
                    dec.addEventListener('click', async () => {
                        await facade.intent.handleIncomingTransfer?.({ conversationId: conv.conversationId, messageId: msg.messageId, action: 'reject' });
                        showToast('已退还转账');
                        await render();
                    });
                    aRow.append(acc, dec);
                    bd.append(aRow);
                }
                card.append(hd, bd);
                contentNode = card;
            } else if (msg.type === 'image' || msg.type === 'video') {
                const directPath = asText(msg.generatedImagePath);
                const mWrap = el('div', `yuzi-ux-media-wrap${directPath || msg.assetId ? ' has-image' : ''}`);
                const mCard = el('div', `yuzi-kt-media-card${directPath || msg.assetId ? ' has-image' : ''}`);
                if (directPath) {
                    const img = el('img', '', { src: directPath, alt: asText(msg.content) || '照片' });
                    img.addEventListener('click', () => openImageLightbox(directPath, msg.content));
                    mCard.append(img);
                } else if (msg.assetId) {
                    const ph = el('div', '');
                    ph.textContent = `🖼 ${asText(msg.content) || '照片'}`;
                    mCard.append(ph);
                    void loadMediaUrl(msg.assetId).then((url) => {
                        if (!url || disposed || !mCard.isConnected) return;
                        const img = el('img', '', { src: url, alt: asText(msg.content) || '照片' });
                        img.addEventListener('click', () => openImageLightbox(url, msg.content));
                        mCard.replaceChildren(img);
                    });
                } else {
                    const ph = el('div', '');
                    ph.textContent = `${msg.type === 'video' ? '🎬 ' : '🖼 '}${asText(msg.content) || (msg.type === 'video' ? '视频消息' : '照片')}`;
                    mCard.append(ph);
                }
                mWrap.append(mCard);
                if (msg.type === 'image' && imageGenController.isEnabled()) {
                    mWrap.append(buildImageGenButton({
                        hasImage: Boolean(directPath),
                        loading: imageGenController.isLoading(msg.messageId),
                        attrs: { 'data-kt-imggen': msg.messageId },
                        onClick: () => {
                            void imageGenController.generateMessageImage({
                                conversationId: conv.conversationId,
                                messageId: msg.messageId,
                            });
                        },
                    }));
                }
                contentNode = mWrap;
            } else {
                const bubble = el('div', 'yuzi-kt-bubble');
                if (msg.quote) {
                    const q = el('div', 'yuzi-kt-inline-quote');
                    const qt = el('div', 'yuzi-kt-inline-quote-title');
                    qt.textContent = `回复 ${asText(msg.quote.senderName) || '消息'}`;
                    const qb = el('div', 'yuzi-kt-inline-quote-body');
                    qb.textContent = parseQQVoiceText(asText(msg.quote.content)).displayText;
                    q.append(qt, qb);
                    bubble.append(q);
                }
                if (msg.type === 'voice') {
                    const displayText = parseQQVoiceText(asText(msg.content)).displayText;
                    const isPlaying = voiceController.isPlaying(msg.messageId);
                    const isLoading = voiceController.isLoading(msg.messageId);
                    const vRow = el('div', `yuzi-kt-voice-bubble${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-voice-loading' : ''}`);
                    const pBtn = btn('', 'yuzi-kt-voice-play', { 'data-kt-voice-play': msg.messageId });
                    pBtn.append(KT_ICONS.play());
                    pBtn.disabled = isLoading;
                    pBtn.addEventListener('click', () => {
                        void voiceController.togglePlay({
                            conversationId: conv.conversationId,
                            message: msg,
                            onFallbackTranscript: () => {
                                expandedVoiceIds.add(msg.messageId);
                                void render();
                            },
                        });
                    });
                    const dur = el('span');
                    dur.style.fontWeight = '700';
                    dur.textContent = isLoading
                        ? '合成中…'
                        : `${isPlaying ? '播放中 ' : '语音 '}0:${String(Math.max(3, Math.ceil(displayText.length / 4))).padStart(2, '0')}`;
                    const trBtn = btn(expandedVoiceIds.has(msg.messageId) ? '收起' : '文', 'yuzi-ux-transcript-btn', { title: '查看语音原文' });
                    trBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (expandedVoiceIds.has(msg.messageId)) expandedVoiceIds.delete(msg.messageId);
                        else expandedVoiceIds.add(msg.messageId);
                        void render();
                    });
                    vRow.append(pBtn, dur, trBtn);
                    bubble.append(vRow);
                    if (expandedVoiceIds.has(msg.messageId)) {
                        const tr = el('div', 'yuzi-kt-voice-transcript');
                        tr.textContent = displayText;
                        bubble.append(tr);
                    }
                } else {
                    const tx = el('span');
                    tx.textContent = parseQQVoiceText(asText(msg.content)).displayText;
                    bubble.append(tx);
                }
                if (isFirst) {
                    const tail = el('span', 'yuzi-kt-tail');
                    tail.append(own ? KT_ICONS.tailRight() : KT_ICONS.tailLeft());
                    bubble.append(tail);
                }
                contentNode = bubble;
            }

            bindLongPress(contentNode, msg);

            // Outside metadata column (yellow unread `1` + time!)
            const metaCol = el('div', 'yuzi-kt-meta-col');
            if (showUnreadNum) {
                const un = el('span', 'yuzi-kt-unread-num', { 'data-kt-unread-num': '1' });
                un.textContent = isGroup ? String(asArray(conv.group?.members).length) : '1';
                metaCol.append(un);
            }
            if (showTime) {
                const tm = el('span', 'yuzi-kt-time');
                tm.textContent = formatKoreanTime(msg.storyTime);
                metaCol.append(tm);
            }

            line.append(contentNode, metaCol);
            col.append(line);

            const reacts = getMessageReactions(activeScopeId, msg.messageId);
            if (reacts.length) {
                const rWrap = el('div', 'yuzi-kt-reactions');
                reacts.forEach((em) => {
                    const chip = el('span', 'yuzi-kt-react-chip');
                    chip.textContent = `${em} 1`;
                    rWrap.append(chip);
                });
                col.append(rWrap);
            }

            row.append(col);
            stream.append(row);
        });

        if (inChatSearchOpen) {
            const sBar = el('div', 'yuzi-kt-search-bar', { 'data-kt-inchat-search': '1' });
            const sInp = el('input', '', {
                type: 'search',
                placeholder: '搜索本聊天室消息…',
                value: inChatSearchQuery,
            });
            sInp.addEventListener('input', () => { inChatSearchQuery = sInp.value; void render(); });
            const closeSearch = btn('关闭', 'yuzi-ux-btn');
            closeSearch.style.padding = '5px 10px';
            closeSearch.addEventListener('click', () => { inChatSearchOpen = false; inChatSearchQuery = ''; void render(); });
            sBar.append(sInp, closeSearch);
            canvas.append(header, sBar, stream);
            setTimeout(() => sInp.focus(), 40);
        } else {
            canvas.append(header, stream);
        }

        const replyTarget = replyTargetByConv.get(conv.conversationId) || null;
        if (replyTarget) {
            const rb = el('div', 'yuzi-kt-reply-bar');
            const tx = el('span');
            tx.textContent = `回复 ${replyTarget.senderType === 'self' ? '我' : (asText(replyTarget.senderName) || conv.title)}：${previewText(replyTarget).slice(0, 26)}`;
            const cl = btn('', 'yuzi-kt-icon-btn');
            cl.append(KT_ICONS.close());
            cl.addEventListener('click', () => { replyTargetByConv.delete(conv.conversationId); void render(); });
            rb.append(tx, cl);
            canvas.append(rb);
        }

        // iOS 26 Floating Glass Input Capsule (+ | input | smiley | # OR Yellow Send Up-Arrow!)
        const compWrap = el('form', 'yuzi-kt-composer-wrap', { 'data-kt-composer': conv.conversationId });
        const capsule = el('div', 'yuzi-kt-composer-capsule');

        const plusBtn = btn('', 'yuzi-kt-cap-btn is-plus', { 'aria-label': '附件', 'data-kt-attach-btn': '1' });
        plusBtn.append(KT_ICONS.plus());
        plusBtn.addEventListener('click', () => { openDrawer = openDrawer === 'attach' ? '' : 'attach'; void render(); });

        const input = el('textarea', 'yuzi-kt-input', { rows: '1', placeholder: '输入消息', 'data-kt-input': '1' });
        input.value = drafts.get(conv.conversationId) || '';

        const emoBtn = btn('', 'yuzi-kt-cap-btn', { 'aria-label': '表情包', 'data-kt-emo-btn': '1' });
        emoBtn.append(KT_ICONS.smiley());
        emoBtn.addEventListener('click', () => { openDrawer = openDrawer === 'emoticon' ? '' : 'emoticon'; void render(); });

        const rightActionSlot = el('div', '');
        rightActionSlot.style.cssText = 'display:flex;align-items:center;flex:0 0 auto;';

        const sharpBtn = btn('#', 'yuzi-kt-cap-btn is-sharp', { 'aria-label': '聊天记录搜索', 'data-kt-sharp-search': '1' });
        sharpBtn.addEventListener('click', () => {
            inChatSearchOpen = !inChatSearchOpen;
            if (!inChatSearchOpen) inChatSearchQuery = '';
            void render();
        });

        const sendBtn = btn('', 'yuzi-kt-send-btn', { 'aria-label': '发送', 'data-kt-send-btn': '1' });
        sendBtn.append(KT_ICONS.sendUp());

        const doSend = async () => {
            const text = normalizeComposerSubmission(input.value);
            if (!text) return;
            drafts.delete(conv.conversationId);
            const quoted = replyTargetByConv.get(conv.conversationId);
            replyTargetByConv.delete(conv.conversationId);
            openDrawer = '';
            input.value = '';
            const prep = !isGroup ? prepareOutgoingSend(activeScopeId, conv.conversationId) : { silent: false };
            await facade.intent.sendText?.({
                conversationId: conv.conversationId,
                content: text,
                ...(quoted ? { quoteMessageId: quoted.messageId } : {}),
                ...(prep.silent ? { silent: true } : {}),
            });
            await render();
        };
        sendBtn.addEventListener('click', () => { void doSend(); });

        const syncSend = () => {
            rightActionSlot.replaceChildren(asText(input.value).length > 0 ? sendBtn : sharpBtn);
        };
        input.addEventListener('input', () => {
            drafts.set(conv.conversationId, input.value);
            composerAutoHeight.schedule(input);
            syncSend();
        });
        input.addEventListener('keydown', (e) => {
            if (shouldSubmitComposerKey(e)) { e.preventDefault(); void doSend(); }
        });
        syncSend();

        capsule.append(plusBtn, input, emoBtn, rightActionSlot);
        compWrap.append(capsule);
        canvas.append(compWrap);

        if (openDrawer === 'emoticon') {
            const drawer = el('div', 'yuzi-kt-drawer', { 'data-kt-emo-drawer': '1' });
            const segWrap = el('div', '');
            segWrap.style.textAlign = 'center';
            const seg = el('div', 'yuzi-kt-emo-seg');
            [['search', '搜索'], ['emoticons', '表情包'], ['mini', 'Mini']].forEach(([id, lb]) => {
                const s = btn(lb, `yuzi-kt-emo-seg-item${emoTab === id ? ' is-active' : ''}`);
                s.addEventListener('click', () => { emoTab = id; void render(); });
                seg.append(s);
            });
            segWrap.append(seg);
            const grid = el('div', 'yuzi-kt-emo-grid');
            BUILTIN_KT_EMOTICONS.forEach((em) => {
                const eb = btn('', 'yuzi-kt-emo-btn', { 'aria-label': em.label, 'data-kt-send-emo': em.id });
                eb.append(buildKtEmoticonSvg(em));
                eb.addEventListener('click', async () => {
                    openDrawer = '';
                    await facade.intent.sendText?.({ conversationId: conv.conversationId, content: `[KT表情:${em.id}]` });
                    await render();
                });
                grid.append(eb);
            });
            drawer.append(el('div', 'yuzi-kt-drawer-grabber'), segWrap, grid);
            canvas.append(drawer);
        } else if (openDrawer === 'attach') {
            const drawer = el('div', 'yuzi-kt-drawer');
            const grid = el('div', 'yuzi-kt-attach-grid');
            [
                {
                    label: '照片',
                    bg: '#34C759',
                    icon: KT_ICONS.gallery(),
                    onClick: () => openPromptDialog({
                        title: '发送照片',
                        placeholder: '输入画面描述…',
                        confirmText: '发送',
                        onConfirm: async (v) => { if (!v) return; openDrawer = ''; await facade.intent.sendImage?.({ conversationId: conv.conversationId, content: v }); await render(); },
                    }),
                },
                {
                    label: '语音',
                    bg: '#FF9500',
                    icon: KT_ICONS.mic(),
                    onClick: () => openPromptDialog({
                        title: '发送语音消息',
                        placeholder: '输入语音内容…',
                        confirmText: '发送',
                        onConfirm: async (v) => { if (!v) return; openDrawer = ''; await facade.intent.sendVoice?.({ conversationId: conv.conversationId, content: v }); await render(); },
                    }),
                },
                {
                    label: 'KakaoPay',
                    bg: '#FEE500',
                    ink: '#191919',
                    icon: KT_ICONS.wallet(),
                    onClick: () => openTransferDialog(conv, {
                        title: 'KakaoPay 转账',
                        onSent: async () => { openDrawer = ''; await render(); },
                    }),
                },
                {
                    label: '送礼物',
                    bg: '#FF5D8F',
                    icon: KT_ICONS.gift(),
                    onClick: () => {
                        openDrawer = '';
                        openGiftPickerSheet(conv);
                    },
                },
            ].forEach((tItem) => {
                const it = btn('', 'yuzi-kt-attach-item');
                const cir = el('span', 'yuzi-kt-attach-circle');
                cir.style.background = tItem.bg;
                if (tItem.ink) cir.style.color = tItem.ink;
                cir.append(tItem.icon);
                it.append(cir, document.createTextNode(tItem.label));
                it.addEventListener('click', tItem.onClick);
                grid.append(it);
            });
            drawer.append(el('div', 'yuzi-kt-drawer-grabber'), grid);
            canvas.append(drawer);
        }

        const frag = document.createDocumentFragment();
        frag.append(canvas);
        requestAnimationFrame(() => {
            if (stream.isConnected) stream.scrollTop = stream.scrollHeight;
            composerAutoHeight.schedule(input);
        });
        return frag;
    }

    // ---------- CHAT ROOM MENU PAGE ----------
    function renderRoomMenuPage(page, stateData) {
        const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId);
        if (!conv) { pageStack.pop(); return renderChatsTab(stateData); }
        const isGroup = conv.kind === 'group';
        const frag = document.createDocumentFragment();

        const header = el('header', 'yuzi-kt-sub-header');
        const backBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '返回', 'data-kt-back': '1' });
        backBtn.append(KT_ICONS.back());
        backBtn.addEventListener('click', popPage);
        const hTitle = el('h1', 'yuzi-kt-sub-title');
        hTitle.textContent = '聊天室设置';
        header.append(backBtn, hTitle, el('div'));

        const body = el('main', 'yuzi-kt-body is-grouped');
        const g1 = el('section', 'yuzi-kt-card-group');
        const makeRow = (label, val, onClick, danger = false) => {
            const r = btn('', 'yuzi-kt-cell');
            const lb = el('span', `yuzi-kt-cell-label${danger ? ' is-danger' : ''}`);
            lb.textContent = label;
            r.append(lb);
            if (val) {
                const v = el('span', 'yuzi-kt-cell-val');
                v.textContent = val;
                r.append(v);
            }
            r.addEventListener('click', onClick);
            return r;
        };

        const curBg = KT_BG_PRESETS.find((p) => p.id === (getConvPrefs(activeScopeId, conv.conversationId).ktBgId || 'slate'))?.label || '经典雾霾蓝';
        g1.append(
            makeRow('聊天室背景', asText(conv.backgroundAssetId) ? '自定义图片' : curBg, () => openActionSheet({
                title: '切换 KakaoTalk 聊天背景',
                items: [
                    ...KT_BG_PRESETS.map((p) => ({
                        label: p.label,
                        onSelect: async () => {
                            patchConvPrefs(activeScopeId, conv.conversationId, { ktBgId: p.id });
                            if (asText(conv.backgroundAssetId)) {
                                const method = isGroup ? 'updateGroupProfile' : 'updatePrivateProfile';
                                await facade.intent[method]?.({ conversationId: conv.conversationId, profile: { backgroundAssetId: '' } });
                            }
                            showToast(`已切换为「${p.label}」`);
                            await render();
                        },
                    })),
                    {
                        label: '从相册 / 图库上传背景图',
                        onSelect: () => openMediaPicker({
                            title: '上传聊天室背景',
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
            makeRow('更换对方头像', '点击选择', () => openMediaPicker({
                title: `更换“${conv.title}”的头像`,
                owner: isGroup ? 'group' : 'private',
                conversationId: conv.conversationId,
                fieldName: 'avatarAssetId',
                mediaKind: 'avatar',
                library: 'avatar',
                currentAssetId: resolvePlatformAvatarAssetId(conv, KAKAOTALK_PLATFORM_ID),
                hasOverride: !isGroup && hasPlatformAvatarOverride(conv, KAKAOTALK_PLATFORM_ID),
            })),
            makeRow('所属通讯软件', 'KakaoTalk（可迁移）', () => openActionSheet({
                title: `将“${conv.title}”迁移到其他通讯软件`,
                items: [
                    { label: '迁移到 微信', onSelect: async () => { await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WECHAT_PLATFORM_ID }); pageStack.length = 0; showToast('已迁移到微信'); await render(); } },
                    { label: '迁移到 LINE', onSelect: async () => { await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: LINE_PLATFORM_ID }); pageStack.length = 0; showToast('已迁移到 LINE'); await render(); } },
                    { label: '迁移到 WhatsApp', onSelect: async () => { await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: WHATSAPP_PLATFORM_ID }); pageStack.length = 0; showToast('已迁移到 WhatsApp'); await render(); } },
                    { label: '迁移到 QQ', onSelect: async () => { await facade.intent.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: QQ_PLATFORM_ID }); pageStack.length = 0; showToast('已迁移到 QQ'); await render(); } },
                ],
            })),
        );

        const wbRow = el('label', 'yuzi-kt-cell');
        const wbLb = el('span', 'yuzi-kt-cell-label');
        wbLb.textContent = '同步聊天记录到世界书';
        const sw = el('span', 'yuzi-kt-switch');
        const inp = el('input', '', { type: 'checkbox' });
        inp.checked = conv.injection?.enabled === true;
        inp.addEventListener('change', async () => {
            await facade.intent.updateConversationWorldbookSettings?.({ conversationId: conv.conversationId, settings: { enabled: inp.checked } });
            showToast(inp.checked ? '已开启世界书同步（KakaoTalk）' : '已关闭世界书同步');
        });
        sw.append(inp, el('span', 'yuzi-kt-switch-track'));
        wbRow.append(wbLb, sw);
        g1.append(wbRow);

        const g2 = el('section', 'yuzi-kt-card-group');
        g2.append(makeRow(isGroup ? '退出群聊' : '离开聊天室', '', () => openPromptDialog({
            title: `确定离开“${conv.title}”？`,
            placeholder: null,
            confirmText: '离开',
            danger: true,
            onConfirm: async () => {
                await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                pageStack.length = 0;
                showToast('已离开聊天室');
                await render();
            },
        }), true));

        body.append(g1, g2);
        frag.append(header, body);
        return frag;
    }

    // ---------- Render & Parallax Scene Mounting ----------
    async function render() {
        if (disposed || !viewport || !isCurrent()) { settleReady(false); return; }
        if (!isVisible()) { onDeferredRender(); return; }
        syncRuntimeOpenedConversation(true);
        const token = ++renderEpoch;
        try {
            const stateData = await fetchKakaoState();
            if (!isActive(token)) return;
            const themeMode = getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light';
            root.setAttribute('data-yuzi-phone-theme', themeMode);

            const current = topPage();
            let content;
            if (current?.type === 'chat') content = await renderChatPage(token, current, stateData);
            else if (current?.type === 'room-menu') content = renderRoomMenuPage(current, stateData);
            else if (activeTab === 'friends') content = renderFriendsTab(stateData);
            else if (activeTab === 'openchat') content = renderOpenChatTab(stateData);
            else if (activeTab === 'shop') content = renderShopTab(stateData);
            else if (activeTab === 'more') content = await renderMoreTab(stateData);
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

            const prevScene = viewport.querySelector('.yuzi-kt-scene:last-of-type');
            const nextScene = el('div', 'yuzi-kt-scene');
            nextScene.append(content);

            if (nextDepth === 0) underlayCache.length = 0;
            else if (mode === 'push' && prevScene) underlayCache.push(prevScene.cloneNode(true));
            else if (mode === 'pop') while (underlayCache.length > nextDepth) underlayCache.pop();

            clearTimeout(transitionTimer);
            if ((mode === 'push' || mode === 'pop') && prevScene) {
                const ghost = prevScene.cloneNode(true);
                ghost.className = `yuzi-kt-scene ${mode === 'push' ? 'is-push-out' : 'is-pop-out'}`;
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
                const top = vp.querySelector('.yuzi-kt-scene:last-of-type');
                if (!top) return;
                drag = {
                    pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
                    startTime: Date.now(), width: rect.width, active: false, dx: 0, top, under: null,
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
                    drag.under.className = 'yuzi-kt-scene is-drag-under';
                    vp.insertBefore(drag.under, drag.top);
                }
                drag.top.classList.add('is-drag-top');
            }
            drag.dx = dx;
            const progress = Math.min(1, dx / drag.width);
            drag.top.style.transform = `translate3d(${dx}px, 0, 0)`;
            if (drag.under) {
                drag.under.style.transform = `translate3d(${(-28 * (1 - progress)).toFixed(2)}%, 0, 0)`;
                drag.under.style.setProperty('--yuzi-kt-drag-scrim', (0.14 * (1 - progress)).toFixed(3));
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
                    st.under.style.setProperty('--yuzi-kt-drag-scrim', '0');
                }
                transitionTimer = setTimeout(() => { st.under?.remove(); skipNextTransition = true; popPage(); }, 225);
            } else {
                st.top.style.transform = 'translate3d(0, 0, 0)';
                if (st.under) {
                    st.under.style.transform = 'translate3d(-28%, 0, 0)';
                    st.under.style.setProperty('--yuzi-kt-drag-scrim', '0.14');
                }
                setTimeout(() => { st.under?.remove(); st.top.classList.remove('is-drag-top', 'is-drag-settling'); st.top.style.transform = ''; }, 225);
            }
        };
        vp.addEventListener('pointerup', finish);
        vp.addEventListener('pointercancel', finish);
    }

    return Object.freeze({
        whenReady: () => ready,
        mount(container) {
            if (!(container instanceof HTMLElement)) throw new TypeError('KakaoTalk App mount needs an element');
            disposed = false;
            root = container;
            root.classList.add('yuzi-kt-app');
            viewport = el('div', 'yuzi-kt-viewport');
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
                if (disposed || target?.platform !== KAKAOTALK_PLATFORM_ID || !target?.conversationId) return false;
                openDirectChat(target.conversationId);
                return true;
            });
            const pendingCid = consumePendingChatOpenTarget(KAKAOTALK_PLATFORM_ID);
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
            chatFolder = 'all';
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
            root?.classList.remove('yuzi-kt-app');
            root?.replaceChildren();
            root = null;
            viewport = null;
            if (shell) void 0;
        },
    });
}
