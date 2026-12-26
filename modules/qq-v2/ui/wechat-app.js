import { KAKAOTALK_PLATFORM_ID, LINE_PLATFORM_ID, QQ_PLATFORM_ID, WECHAT_PLATFORM_ID, WHATSAPP_PLATFORM_ID, normalizeMessagingPlatform } from '../platforms.js';
import { createMessageWindow } from './message-window.js';
import { createComposerAutoHeightController, normalizeComposerSubmission, shouldSubmitComposerKey } from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import {
    getConvPrefs,
    getConversationPresence,
    isMessageBookmarked,
    listBookmarks,
    patchConvPrefs,
    removeBookmarkById,
    toggleMessageBookmark,
} from './client-store.js';
import {
    filterMessagesForPacing,
    getPresenceUiForPlatform,
    isPacingTyping,
    prepareOutgoingSend,
    subscribePacingUpdates,
} from './pacing-engine.js';
import {
    consumePendingChatOpenTarget,
    subscribePendingChatOpenTarget,
} from './notification-navigation.js';
import { showChatMessagesToStory } from './show-to-story.js';
import {
    launchVoiceVideoCall,
    openCallTranscriptModal,
    parseCallBubbleMessage,
} from './call-overlay.js';
import {
    buildSocialFeedStreamNode,
} from './social-feed.js';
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

const SVG_NS = 'http://www.w3.org/2000/svg';
const CONTACT_SECTION_KEYS = Object.freeze([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']);
const CONTACT_PINYIN_BOUNDARIES = Object.freeze([
    ['A', '\u963f'], ['B', '\u516b'], ['C', '\u64e6'], ['D', '\u642d'], ['E', '\u86fe'], ['F', '\u53d1'],
    ['G', '\u5676'], ['H', '\u54c8'], ['J', '\u51fb'], ['K', '\u5496'], ['L', '\u62c9'], ['M', '\u5988'],
    ['N', '\u62ff'], ['O', '\u54e6'], ['P', '\u556a'], ['Q', '\u671f'], ['R', '\u7136'], ['S', '\u6492'],
    ['T', '\u584c'], ['W', '\u6316'], ['X', '\u6614'], ['Y', '\u538b'], ['Z', '\u531d'],
]);
const CONTACT_COLLATOR = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base' });
const AVATAR_PALETTE = ['#576B95', '#07C160', '#FA9D3B', '#2782D7', '#6467F0', '#E67E22', '#2E8B57', '#C0392B'];
const WX_STATUS_PRESETS = Object.freeze([
    '喝咖啡', '搬砖中', '摸鱼', '听歌', '干饭', '外出中', '发呆', '想静静', '美滋滋',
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

function btn(label = '', className = '', attrs = {}) {
    const node = el('button', className, { type: 'button', ...attrs });
    if (label) node.textContent = label;
    return node;
}

function svgIcon(paths, { viewBox = '0 0 24 24', fill = 'none', stroke = 'currentColor', strokeWidth = '1.65' } = {}) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('fill', fill);
    svg.setAttribute('stroke', stroke);
    svg.setAttribute('stroke-width', strokeWidth);
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const spec of paths) {
        const node = document.createElementNS(SVG_NS, spec.tag || 'path');
        for (const [k, v] of Object.entries(spec)) {
            if (k === 'tag') continue;
            node.setAttribute(k, String(v));
        }
        svg.append(node);
    }
    return svg;
}

const WX_ICONS = Object.freeze({
    tabChat: (active) => svgIcon(
        active
            ? [{ d: 'M12 3.8c-5.1 0-9.2 3.25-9.2 7.25 0 2.25 1.3 4.25 3.35 5.55l-.85 3.1 3.15-1.6c1.1.32 2.3.5 3.55.5 5.1 0 9.2-3.25 9.2-7.55S17.1 3.8 12 3.8Z', fill: 'currentColor', stroke: 'none' }]
            : [{ d: 'M12 4.2c-4.8 0-8.6 3.05-8.6 6.85 0 2.15 1.25 4.05 3.2 5.3l-.75 2.85 2.95-1.5c1 .3 2.08.45 3.2.45 4.8 0 8.6-3.05 8.6-7.1S16.8 4.2 12 4.2Z' }],
    ),
    tabContacts: (active) => svgIcon(
        active
            ? [
                { tag: 'rect', x: '4.2', y: '3.6', width: '15.6', height: '16.8', rx: '2.4', fill: 'currentColor', stroke: 'none' },
                { tag: 'circle', cx: '12', cy: '9.4', r: '2.4', fill: 'var(--yuzi-wx-tabbar-bg)', stroke: 'none' },
                { d: 'M8 16.4c.65-1.95 2.15-2.95 4-2.95s3.35 1 4 2.95', stroke: 'var(--yuzi-wx-tabbar-bg)', 'stroke-width': '1.8' },
            ]
            : [
                { tag: 'rect', x: '4.6', y: '4', width: '14.8', height: '16', rx: '2.1' },
                { tag: 'circle', cx: '12', cy: '9.5', r: '2.2' },
                { d: 'M8.2 16.2c.65-1.85 2-2.75 3.8-2.75s3.15.9 3.8 2.75' },
            ],
    ),
    tabDiscover: (active) => svgIcon(
        active
            ? [
                { tag: 'circle', cx: '12', cy: '12', r: '8.7', fill: 'currentColor', stroke: 'none' },
                { d: 'M15.4 8.6 13.3 13.3 8.6 15.4 10.7 10.7 15.4 8.6Z', fill: 'var(--yuzi-wx-tabbar-bg)', stroke: 'none' },
            ]
            : [
                { tag: 'circle', cx: '12', cy: '12', r: '8.3' },
                { d: 'M15.2 8.8 13.3 13.3 8.8 15.2 10.7 10.7 15.2 8.8Z' },
            ],
    ),
    tabMe: (active) => svgIcon(
        active
            ? [
                { tag: 'circle', cx: '12', cy: '7.5', r: '3.8', fill: 'currentColor', stroke: 'none' },
                { d: 'M4.5 19.6c.8-3.8 3.6-6.1 7.5-6.1s6.7 2.3 7.5 6.1H4.5Z', fill: 'currentColor', stroke: 'none' },
            ]
            : [
                { tag: 'circle', cx: '12', cy: '7.8', r: '3.5' },
                { d: 'M5 19.3c.8-3.4 3.4-5.4 7-5.4s6.2 2 7 5.4' },
            ],
    ),
    search: () => svgIcon([
        { tag: 'circle', cx: '10.8', cy: '10.8', r: '6.6' },
        { d: 'm19.2 19.2-3.6-3.6' },
    ]),
    plusCircle: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '8.6' },
        { d: 'M12 8.1v7.8' },
        { d: 'M8.1 12h7.8' },
    ]),
    addUser: () => svgIcon([
        { tag: 'circle', cx: '9.5', cy: '8', r: '3.3' },
        { d: 'M3.5 19.5c.7-3 3-4.8 6-4.8s5.3 1.8 6 4.8' },
        { d: 'M18.5 8v5M16 10.5h5' },
    ]),
    back: () => svgIcon([{ d: 'M15.2 5 8.2 12l7 7' }], { strokeWidth: '1.9' }),
    more: () => svgIcon([
        { tag: 'circle', cx: '6', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '12', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '18', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' },
    ]),
    chevronRight: () => svgIcon([{ d: 'm9.2 6.2 5.8 5.8-5.8 5.8' }], { strokeWidth: '1.6' }),
    voiceBtn: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '9' },
        { d: 'M8.8 10.6a2.3 2.3 0 0 1 0 2.8' },
        { d: 'M11.1 8.8a5 5 0 0 1 0 6.4' },
        { d: 'M13.6 7a7.4 7.4 0 0 1 0 10' },
    ], { strokeWidth: '1.5' }),
    keyboardBtn: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '9' },
        { tag: 'rect', x: '7.4', y: '9', width: '9.2', height: '6', rx: '1.1' },
        { d: 'M9.5 11h.4M12 11h.4M14.5 11h.4M9.5 13h5' },
    ], { strokeWidth: '1.45' }),
    emojiBtn: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '9' },
        { tag: 'circle', cx: '9.1', cy: '10', r: '1', fill: 'currentColor', stroke: 'none' },
        { tag: 'circle', cx: '14.9', cy: '10', r: '1', fill: 'currentColor', stroke: 'none' },
        { d: 'M8.6 14.3a3.9 3.9 0 0 0 6.8 0' },
    ], { strokeWidth: '1.5' }),
    voiceWave: () => svgIcon([
        { d: 'M5.8 10.4a2.4 2.4 0 0 1 0 3.2' },
        { d: 'M9 8a5.6 5.6 0 0 1 0 8' },
        { d: 'M12.4 5.6a8.8 8.8 0 0 1 0 12.8' },
    ], { strokeWidth: '1.9' }),
    transferArrows: () => svgIcon([
        { d: 'M7 9.5h10l-2.6-2.6' },
        { d: 'M17 14.5H7l2.6 2.6' },
    ], { strokeWidth: '2' }),
    check: () => svgIcon([{ d: 'm5 12.5 4.5 4.5L19 7.5' }], { strokeWidth: '2.1' }),
    group: () => svgIcon([
        { tag: 'circle', cx: '9', cy: '8.5', r: '2.8' },
        { tag: 'circle', cx: '15.8', cy: '9.2', r: '2.2' },
        { d: 'M3.5 18.5c.6-2.6 2.7-4.2 5.5-4.2s4.9 1.6 5.5 4.2' },
        { d: 'M15 14.6c2.1.3 3.8 1.6 4.4 3.9' },
    ]),
    tag: () => svgIcon([
        { d: 'M4 11.5V5.5A1.5 1.5 0 0 1 5.5 4h6l8 8-6.5 6.5-9-7Z' },
        { tag: 'circle', cx: '8.2', cy: '8.2', r: '1.2', fill: 'currentColor', stroke: 'none' },
    ]),
    officialAccount: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '8.5', r: '3' },
        { d: 'M6 18.5c.8-2.8 3-4.3 6-4.3s5.2 1.5 6 4.3' },
    ]),
    photo: () => svgIcon([
        { tag: 'rect', x: '3.5', y: '5.5', width: '17', height: '13', rx: '2' },
        { tag: 'circle', cx: '8.2', cy: '9.6', r: '1.3' },
        { d: 'm4.5 16.5 4.5-4.4 3.2 3.1 2.4-2.3 4.8 4.6' },
    ]),
    album: () => svgIcon([
        { tag: 'rect', x: '3.5', y: '5.5', width: '17', height: '13', rx: '2', stroke: '#2782D7' },
        { tag: 'circle', cx: '8.2', cy: '9.6', r: '1.3', stroke: '#2782D7' },
        { d: 'm4.5 16.5 4.5-4.4 3.2 3.1 2.4-2.3 4.8 4.6', stroke: '#2782D7' },
    ]),
    camera: () => svgIcon([
        { d: 'M4 8.5h3l1.5-2h7l1.5 2h3a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5z' },
        { tag: 'circle', cx: '12', cy: '13.5', r: '3.2' },
    ]),
    videoCall: () => svgIcon([
        { tag: 'rect', x: '3', y: '6.5', width: '13', height: '11', rx: '2' },
        { d: 'm16 10.5 5-3v9l-5-3z' },
    ]),
    location: () => svgIcon([
        { d: 'M12 20.5s6.5-5.6 6.5-10.3a6.5 6.5 0 1 0-13 0c0 4.7 6.5 10.3 6.5 10.3Z' },
        { tag: 'circle', cx: '12', cy: '10.2', r: '2.2' },
    ]),
    redPacket: () => svgIcon([
        { tag: 'rect', x: '5', y: '3.5', width: '14', height: '17', rx: '2' },
        { d: 'M5 9.5c3 2.4 11 2.4 14 0' },
        { tag: 'circle', cx: '12', cy: '11.5', r: '1.6' },
    ]),
    scan: () => svgIcon([
        { d: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16', stroke: '#2782D7' },
        { d: 'M5 12h14', stroke: '#2782D7' },
    ]),
    channels: () => svgIcon([
        { d: 'M8.5 8.5c-2.2 0-3.5 1.6-3.5 3.5s1.3 3.5 3.5 3.5c2 0 3.5-2 3.5-3.5s1.5-3.5 3.5-3.5c2.2 0 3.5 1.6 3.5 3.5s-1.3 3.5-3.5 3.5c-2 0-3.5-2-3.5-3.5s-1.5-3.5-3.5-3.5Z', stroke: '#FA9D3B' },
    ], { strokeWidth: '1.9' }),
    favorites: () => svgIcon([
        { d: 'm12 3.8 7.5 4.2v8L12 20.2 4.5 16V8L12 3.8Z', stroke: '#FA9D3B' },
        { d: 'm4.5 8 7.5 4.2L19.5 8M12 12.2v8', stroke: '#10AEFF' },
    ]),
    cards: () => svgIcon([
        { tag: 'rect', x: '3.5', y: '6', width: '17', height: '12', rx: '2', stroke: '#2782D7' },
        { d: 'M3.5 10.5h17', stroke: '#2782D7' },
    ]),
    moments: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '8.5', stroke: '#07C160' },
        { d: 'M12 3.5v8.5', stroke: '#FA5151' },
        { d: 'M19.4 7.7 12 12', stroke: '#FA9D3B' },
        { d: 'M19.4 16.3 12 12', stroke: '#F7C948' },
        { d: 'M12 20.5V12', stroke: '#1485EE' },
        { d: 'M4.6 16.3 12 12', stroke: '#6467F0' },
        { d: 'M4.6 7.7 12 12', stroke: '#07C160' },
    ], { strokeWidth: '1.8' }),
    pay: () => svgIcon([
        { d: 'M12 3 4.5 6.5v5.3c0 4.6 3.2 8.2 7.5 9.2 4.3-1 7.5-4.6 7.5-9.2V6.5L12 3z', stroke: '#07C160' },
        { d: 'm9 12 2.1 2.1L15.4 9.8', stroke: '#07C160' },
    ], { strokeWidth: '1.9' }),
    gear: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '3.2', stroke: '#2782D7' },
        { d: 'M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5', stroke: '#2782D7' },
    ], { strokeWidth: '1.8' }),
    yellowEmoji: () => svgIcon([
        { tag: 'circle', cx: '12', cy: '12', r: '8.5', stroke: '#FA9D3B' },
        { tag: 'circle', cx: '9.2', cy: '10', r: '1', fill: '#FA9D3B', stroke: 'none' },
        { tag: 'circle', cx: '14.8', cy: '10', r: '1', fill: '#FA9D3B', stroke: 'none' },
        { d: 'M8.6 14.3a3.9 3.9 0 0 0 6.8 0', stroke: '#FA9D3B' },
    ]),
    qr: () => svgIcon([
        { tag: 'rect', x: '4', y: '4', width: '6', height: '6', rx: '1' },
        { tag: 'rect', x: '14', y: '4', width: '6', height: '6', rx: '1' },
        { tag: 'rect', x: '4', y: '14', width: '6', height: '6', rx: '1' },
        { d: 'M14 14h2v2h-2zM18 14h2v2h-2zM16 18h4v2h-4z' },
    ], { strokeWidth: '1.5' }),
    copy: () => svgIcon([
        { tag: 'rect', x: '8', y: '8', width: '11', height: '12', rx: '1.5' },
        { d: 'M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15' },
    ]),
    quote: () => svgIcon([{ d: 'M5 7h14M5 12h10M5 17h12' }]),
    edit: () => svgIcon([{ d: 'M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4L16.5 4.5z' }]),
    undo: () => svgIcon([{ d: 'M9 7 4 12l5 5' }, { d: 'M4 12h10a5 5 0 0 1 0 10h-2' }]),
    select: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.5' }, { d: 'm8.5 12 2.4 2.4L15.6 9.6' }]),
    trash: () => svgIcon([{ d: 'M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12' }]),
    refresh: () => svgIcon([{ d: 'M20 12a8 8 0 1 1-2.3-5.6L20 8.5' }, { d: 'M20 4v4.5h-4.5' }]),
    spark: () => svgIcon([{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3z', stroke: '#FA9D3B' }]),
    plus: () => svgIcon([{ d: 'M12 5v14M5 12h14' }]),
    close: () => svgIcon([{ d: 'M6 6l12 12M18 6 6 18' }]),
});

function colorForName(name) {
    const s = asText(name) || 'W';
    let hash = 0;
    for (let i = 0; i < s.length; i += 1) hash = ((hash << 5) - hash) + s.charCodeAt(i);
    return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

function initialChar(name) {
    return Array.from(asText(name) || '微')[0];
}

function wxIdFor(name, id = '') {
    const seed = asText(id) || asText(name) || 'user';
    let h = 5381;
    for (let i = 0; i < seed.length; i += 1) h = ((h << 5) + h) ^ seed.charCodeAt(i);
    return `wxid_${(h >>> 0).toString(36).slice(0, 8)}`;
}

function parseStoryTime(value) {
    const raw = asText(value);
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(raw);
    if (!match) return null;
    const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4] || 0), Number(match[5] || 0)));
    return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function storyDayStart(ts) {
    if (!Number.isFinite(ts)) return null;
    const d = new Date(ts);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function formatTime(value, currentStoryTime = '') {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const curDay = storyDayStart(parseStoryTime(currentStoryTime));
    const msgDay = storyDayStart(ts);
    if (curDay !== null && msgDay !== null) {
        const diffDays = Math.round((curDay - msgDay) / 86400000);
        if (diffDays === 0) return `${hh}:${mm}`;
        if (diffDays === 1) return `昨天 ${hh}:${mm}`;
    }
    return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${hh}:${mm}`;
}

function formatListTime(value, currentStoryTime = '') {
    const ts = parseStoryTime(value);
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const curDay = storyDayStart(parseStoryTime(currentStoryTime));
    const msgDay = storyDayStart(ts);
    if (curDay !== null && msgDay !== null) {
        const diffDays = Math.round((curDay - msgDay) / 86400000);
        if (diffDays === 0) return `${hh}:${mm}`;
        if (diffDays === 1) return '昨天';
    }
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function needsTimeDivider(prev, msg) {
    if (!prev) return Boolean(asText(msg?.storyTime));
    const t1 = parseStoryTime(prev.storyTime);
    const t2 = parseStoryTime(msg.storyTime);
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return false;
    return Math.abs(t2 - t1) >= 5 * 60 * 1000;
}

function previewText(message) {
    if (!message) return '';
    const type = asText(message.type);
    if (type === 'voice') return '[语音]';
    if (type === 'image') return '[图片]';
    if (type === 'video') return '[视频]';
    if (type === 'sticker') return '[动画表情]';
    if (type === 'transfer') return `[微信转账] ${asText(message.transfer?.note) || '请收款'}`;
    return asText(message.content);
}

function voiceSeconds(message) {
    const ms = Number(message?.voice?.durationMs);
    if (Number.isFinite(ms) && ms > 0) return Math.max(1, Math.min(60, Math.round(ms / 1000)));
    const len = parseQQVoiceText(asText(message?.content)).displayText.length;
    return Math.max(2, Math.min(59, Math.ceil(len / 4)));
}

function formatMoney(amount, currency = '人民币') {
    return formatPlatformMoney(amount, currency, '人民币');
}

function contactBucket(name) {
    const first = Array.from(asText(name))[0] || '';
    const latin = first.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toUpperCase();
    if (/^[A-Z]$/.test(latin)) return latin;
    if (!/[\u3400-\u9fff]/.test(first)) return '#';
    let bucket = '#';
    for (const [letter, boundary] of CONTACT_PINYIN_BOUNDARIES) {
        if (CONTACT_COLLATOR.compare(first, boundary) < 0) break;
        bucket = letter;
    }
    return bucket;
}

function groupContacts(list) {
    const map = new Map();
    for (const item of list) {
        const key = contactBucket(item.formalName || item.title);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(item);
    }
    return CONTACT_SECTION_KEYS
        .filter((k) => map.has(k))
        .map((letter) => ({
            letter,
            contacts: map.get(letter).sort((a, b) => CONTACT_COLLATOR.compare(a.formalName || a.title, b.formalName || b.title)),
        }));
}

/**
 * 1:1 iOS WeChat 8.0.x UI App running on the shared QQ v2 Facade/Repository engine.
 */
export function createWeChatApp({
    facade,
    shell: _shell = {},
    onError = () => {},
    getSettings = getPhoneSettings,
    isVisible = () => true,
    isCurrent = () => true,
    onDeferredRender = () => {},
} = {}) {
    if (!facade?.query || !facade?.intent) throw new TypeError('WeChat App needs an injected Facade');

    let root = null;
    let viewport = null;
    let disposed = false;
    let renderEpoch = 0;
    let resolveReady;
    const ready = new Promise((resolve) => { resolveReady = resolve; });
    const settleReady = (ok) => { resolveReady?.(ok); resolveReady = null; };

    let activeTab = 'chats';
    const pageStack = [];
    const underlayStack = [];
    let skipNextTransition = false;
    let searchActive = false;
    let searchQuery = '';
    let plusMenuOpen = false;
    let swipedId = '';
    let voiceInputMode = false;
    let activeDrawer = ''; // '' | 'plus' | 'emoji'
    let activeModal = null;
    let activeLightbox = null;
    let toastTimer = null;
    let letterToastTimer = null;
    let transitionTimer = null;
    let lastNavDepth = 0;
    let lastSceneKey = '';
    let animateDrawerNext = false;
    let selfStatus = '';
    let activeScopeId = '';
    let unsubscribePacing = null;
    let unsubscribeNotifOpen = null;

    const sceneScrollTops = new Map();
    const drafts = new Map();
    const quoteDrafts = new Map();
    const selectedMessages = new Map();
    const selectionModeIds = new Set();
    const expandedTranscripts = new Set();
    const listenedVoiceIds = new Set();
    const localTickles = new Map(); // conversationId -> string[]
    const localUnreadOverrides = new Map(); // conversationId -> boolean (true = marked unread manually)
    const mediaUrls = new Map();
    const stickerUrls = new Map();
    const composerAutoHeight = createComposerAutoHeightController();

    const pages = createMessageWindow({
        query: (input) => facade.query.messages(input),
        canRead: (id) => !disposed && isCurrent() && isVisible() && topPage()?.type === 'chat' && topPage()?.conversationId === id,
        onDeferred: () => { if (!disposed && isCurrent() && !isVisible()) onDeferredRender(); },
    });

    const topPage = () => pageStack[pageStack.length - 1] || null;
    const currentSceneKey = () => {
        const top = topPage();
        return top ? `${pageStack.length}:${top.type}:${top.conversationId || ''}` : `tab:${activeTab}`;
    };
    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;

    function showToast(text) {
        if (!root || disposed) return;
        root.querySelector('.yuzi-wx-toast')?.remove();
        clearTimeout(toastTimer);
        const node = el('div', 'yuzi-wx-toast');
        node.textContent = text;
        root.append(node);
        toastTimer = setTimeout(() => node.remove(), 1800);
    }

    function reportError(err) {
        showToast(err?.message || '操作失败，请重试');
        try { onError(err); } catch {}
    }

    const voiceController = createPlatformVoiceController({
        facade,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) void render(); },
        onToast: (msg) => showToast(msg),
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
        onToast: (msg) => showToast(msg),
        reportError,
    });

    function stopAudio() {
        voiceController.stop();
    }

    async function loadMediaUrl(assetId) {
        const key = asText(assetId);
        if (!key) return '';
        if (mediaUrls.has(key)) return mediaUrls.get(key).url;
        if (typeof facade.query.mediaRender !== 'function') return '';
        try {
            const res = await facade.query.mediaRender({ assetId: key });
            if (res?.ok && res.render?.url) {
                mediaUrls.set(key, res.render);
                return res.render.url;
            }
        } catch {}
        return '';
    }

    async function loadStickerUrl(stickerId) {
        const key = asText(stickerId);
        if (!key) return '';
        if (stickerUrls.has(key)) return stickerUrls.get(key).url;
        if (typeof facade.query.stickerRender !== 'function') return '';
        try {
            const res = await facade.query.stickerRender({ stickerId: key });
            if (res?.ok && res.render?.url) {
                stickerUrls.set(key, res.render);
                return res.render.url;
            }
        } catch {}
        return '';
    }

    function releaseLeases() {
        for (const entry of mediaUrls.values()) {
            if (entry?.leaseId) void facade.intent.releaseMediaRender?.({ leaseId: entry.leaseId });
        }
        mediaUrls.clear();
        for (const entry of stickerUrls.values()) {
            if (entry?.leaseId) void facade.intent.releaseStickerRender?.({ leaseId: entry.leaseId });
        }
        stickerUrls.clear();
    }

    function effectiveUnreadCount(conv) {
        const base = Number(conv.unreadCount) || 0;
        if (localUnreadOverrides.get(conv.conversationId) === true) return Math.max(1, base);
        if (localUnreadOverrides.get(conv.conversationId) === false) return 0;
        return base;
    }

    function renderAvatar(personOrConv, sizeClass = '') {
        const applyImg = (target, url) => {
            const img = el('img', '', { alt: '' });
            img.src = url;
            target.replaceChildren(img);
        };
        if (personOrConv?.kind === 'group') {
            const wrap = el('div', `yuzi-wx-avatar is-group-grid ${sizeClass}`.trim());
            const members = asArray(personOrConv.group?.members).slice(0, 4);
            const slots = members.length ? members : [{ formalName: personOrConv.title || '群' }];
            slots.forEach((m) => {
                const cell = el('span', 'yuzi-wx-avatar-grid-cell');
                cell.style.background = colorForName(m.formalName || m.name);
                cell.textContent = initialChar(m.formalName || m.name);
                const assetId = resolvePlatformAvatarAssetId(m, WECHAT_PLATFORM_ID);
                if (assetId && mediaUrls.has(assetId)) {
                    applyImg(cell, mediaUrls.get(assetId).url);
                } else if (assetId) {
                    void loadMediaUrl(assetId).then((url) => {
                        if (!url || disposed || !cell.isConnected) return;
                        applyImg(cell, url);
                    });
                }
                wrap.append(cell);
            });
            return wrap;
        }
        const name = asText(personOrConv?.formalName || personOrConv?.title || personOrConv?.name || '微');
        const node = el('div', `yuzi-wx-avatar ${sizeClass}`.trim());
        node.style.background = colorForName(name);
        node.textContent = initialChar(name);
        const assetId = resolvePlatformAvatarAssetId(personOrConv, WECHAT_PLATFORM_ID);
        const directUrl = asText(personOrConv?.avatarUrl);
        if (assetId && mediaUrls.has(assetId)) {
            applyImg(node, mediaUrls.get(assetId).url);
        } else if (assetId) {
            void loadMediaUrl(assetId).then((url) => {
                if (!url || disposed || !node.isConnected) return;
                applyImg(node, url);
            });
        } else if (directUrl) {
            const img = el('img', '', { alt: '' });
            img.src = directUrl;
            img.onload = () => { if (!disposed && node.isConnected) node.replaceChildren(img); };
        }
        return node;
    }

    async function fetchWeChatState() {
        const [convRes, ctxRes, profileRes, settingsRes] = await Promise.all([
            facade.query.conversations?.(),
            facade.query.currentContext?.(),
            facade.query.currentProfile?.(),
            facade.query.globalSettings?.(),
        ]);
        const allConversations = convRes?.ok ? asArray(convRes.conversations) : [];
        const wechatConversations = allConversations.filter(
            (c) => normalizeMessagingPlatform(c?.platform) === WECHAT_PLATFORM_ID && !c.assistantCharacterId,
        );
        const context = asObject(ctxRes?.context);
        if (context.scopeId) activeScopeId = asText(context.scopeId);
        const selfProfile = asObject(profileRes?.profile);
        const globalSettings = asObject(settingsRes?.settings);
        const totalUnread = wechatConversations.reduce((sum, c) => sum + effectiveUnreadCount(c), 0);
        return { wechatConversations, allConversations, context, selfProfile, globalSettings, totalUnread };
    }

    function closeModals() {
        activeModal?.remove();
        activeModal = null;
        activeLightbox?.remove();
        activeLightbox = null;
        root?.querySelector('.yuzi-wx-bubble.is-menu-target')?.classList.remove('is-menu-target');
        root?.querySelector('.yuzi-wx-msg-menu-backdrop')?.remove();
        root?.querySelector('.yuzi-wx-msg-menu')?.remove();
        root?.querySelector('.yuzi-wx-plus-backdrop')?.remove();
        root?.querySelector('.yuzi-wx-plus-menu')?.remove();
        root?.querySelector('.yuzi-wx-sheet-backdrop')?.remove();
        plusMenuOpen = false;
    }

    function openActionSheet({ title = '', items = [] }) {
        closeModals();
        if (!root) return;
        const backdrop = el('div', 'yuzi-wx-sheet-backdrop', { 'data-wx-action-sheet': '1' });
        const sheet = el('div', 'yuzi-wx-action-sheet');
        const dismiss = () => {
            if (sheet.classList.contains('is-closing')) return;
            sheet.classList.add('is-closing');
            setTimeout(() => {
                backdrop.remove();
                if (activeModal === backdrop) activeModal = null;
            }, 190);
        };
        if (title) {
            const head = el('div', 'yuzi-wx-action-sheet-title');
            head.textContent = title;
            sheet.append(head);
        }
        items.filter(Boolean).forEach((item) => {
            const b = btn(item.label, `yuzi-wx-action-sheet-btn${item.danger ? ' is-danger' : ''}`, item.attrs || {});
            b.addEventListener('click', () => {
                backdrop.remove();
                if (activeModal === backdrop) activeModal = null;
                void Promise.resolve(item.onSelect?.()).catch(reportError);
            });
            sheet.append(b);
        });
        const gap = el('div', 'yuzi-wx-action-sheet-gap');
        const cancelBtn = btn('取消', 'yuzi-wx-action-sheet-btn');
        cancelBtn.addEventListener('click', dismiss);
        sheet.append(gap, cancelBtn);
        backdrop.append(sheet);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) dismiss(); });
        root.append(backdrop);
        activeModal = backdrop;
    }

    async function applyProfileAssetPatch({ owner, conversationId = '', fieldName, assetId, scope = 'shared' }) {
        const profile = buildScopedProfileAssetPatch({
            fieldName,
            assetId: asText(assetId),
            platform: WECHAT_PLATFORM_ID,
            scope,
        });
        let res;
        if (owner === 'current') res = await facade.intent.updateCurrentProfile?.({ profile });
        else if (owner === 'group') res = await facade.intent.updateGroupProfile?.({ conversationId, profile });
        else res = await facade.intent.updatePrivateProfile?.({ conversationId, profile });
        if (!res?.ok) throw new Error(res?.error?.message || '更新失败');
        if (assetId) await loadMediaUrl(assetId);
        const label = fieldName === 'backgroundAssetId'
            ? '聊天背景'
            : fieldName === 'profileBackgroundAssetId'
                ? '朋友圈封面'
                : '头像';
        if (scope === 'clear-platform') {
            showToast(`已恢复使用共用${label}`);
        } else if (assetId) {
            showToast(fieldName === 'backgroundAssetId'
                ? '聊天背景已更新'
                : scope === 'platform'
                    ? `${label}已更新（仅在微信生效）`
                    : `${label}已更新（全部软件共用）`);
        } else {
            showToast(fieldName === 'backgroundAssetId' ? '已清除聊天背景' : `已恢复默认${label}`);
        }
        await render();
    }

    function pickScopeAndApply({ owner, conversationId = '', fieldName, assetId }) {
        if (fieldName === 'backgroundAssetId') {
            return applyProfileAssetPatch({ owner, conversationId, fieldName, assetId, scope: 'shared' });
        }
        const label = fieldName === 'profileBackgroundAssetId' ? '封面' : '头像';
        openActionSheet({
            title: `选择${label}生效范围`,
            items: [
                {
                    label: `仅在微信使用`,
                    attrs: { 'data-wx-scope-platform': fieldName },
                    onSelect: () => applyProfileAssetPatch({ owner, conversationId, fieldName, assetId, scope: 'platform' }),
                },
                {
                    label: `全部软件共用（同步到 5 个软件）`,
                    attrs: { 'data-wx-scope-shared': fieldName },
                    onSelect: () => applyProfileAssetPatch({ owner, conversationId, fieldName, assetId, scope: 'shared' }),
                },
            ],
        });
        return undefined;
    }

    async function openImageLibraryModal({ title, library, selectedAssetId = '', onSelect }) {
        if (typeof facade.query.imageLibrary !== 'function') {
            showToast('当前环境未启用图片资料库');
            return;
        }
        const res = await facade.query.imageLibrary({ library });
        const assets = res?.ok ? asArray(res.assets) : [];
        if (!assets.length) {
            showToast(library === 'avatar' ? '图片资料库暂无头像，请先从相册上传' : '图片资料库暂无聊天背景，请先从相册上传');
            return;
        }
        let chosen = asText(selectedAssetId);
        const grid = el('div', 'yuzi-wx-library-grid');
        assets.forEach((asset) => {
            const id = asText(asset.assetId);
            const cell = btn('', `yuzi-wx-library-item${id === chosen ? ' is-selected' : ''}`, { 'data-wx-library-asset': id });
            const applyThumb = (url) => {
                if (!url || disposed || !cell.isConnected) return;
                const img = el('img', '', { alt: '' });
                img.src = url;
                cell.replaceChildren(img);
            };
            if (mediaUrls.has(id)) applyThumb(mediaUrls.get(id).url);
            else void loadMediaUrl(id).then(applyThumb);
            cell.addEventListener('click', () => {
                chosen = id;
                grid.querySelectorAll('.yuzi-wx-library-item').forEach((n) => n.classList.toggle('is-selected', n === cell));
            });
            grid.append(cell);
        });
        openDialog({
            title,
            bodyEl: grid,
            confirmText: '使用',
            onConfirm: async () => {
                if (!chosen) { showToast('请先选择一张图片'); return true; }
                await onSelect(chosen);
                return false;
            },
        });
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
    }) {
        const isAvatar = fieldName === 'avatarAssetId';
        const isCover = fieldName === 'profileBackgroundAssetId';
        const label = isAvatar ? '头像' : isCover ? '封面' : '聊天背景';
        const hasExistingImage = Boolean(asText(currentAssetId) || asText(currentUrl));
        const items = [];
        if ((isAvatar || isCover) && hasExistingImage) {
            items.push({
                label: '查看大图',
                onSelect: async () => {
                    const url = asText(currentAssetId) ? await loadMediaUrl(currentAssetId) : asText(currentUrl);
                    if (url) openImageLightbox(url);
                },
            });
        }
        if (typeof facade.intent.saveMedia === 'function') {
            items.push({
                label: '从相册选择',
                attrs: { 'data-wx-pick-local': fieldName },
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
                            if (!saved?.ok || !saved.media?.assetId) {
                                throw new Error(saved?.error?.message || '图片保存失败');
                            }
                            await pickScopeAndApply({
                                owner,
                                conversationId,
                                fieldName,
                                assetId: saved.media.assetId,
                            });
                        } catch (err) {
                            reportError(err);
                        }
                    }, {
                        multiple: false,
                        maxSizeMB: 8,
                        onError: (message) => showToast(message || '图片读取失败'),
                    });
                },
            });
        }
        if (typeof facade.query.imageLibrary === 'function') {
            items.push({
                label: '从图片资料库选',
                attrs: { 'data-wx-pick-library': library },
                onSelect: () => openImageLibraryModal({
                    title: `选择${label}`,
                    library,
                    selectedAssetId: currentAssetId,
                    onSelect: (assetId) => pickScopeAndApply({ owner, conversationId, fieldName, assetId }),
                }),
            });
        }
        if ((isAvatar || isCover) && hasOverride) {
            items.push({
                label: `恢复使用共用${label}`,
                attrs: { 'data-wx-restore-shared': fieldName },
                onSelect: () => applyProfileAssetPatch({ owner, conversationId, fieldName, assetId: '', scope: 'clear-platform' }),
            });
        }
        if (asText(currentAssetId)) {
            items.push({
                label: isAvatar ? '恢复默认头像' : isCover ? '清除封面' : '清除聊天背景',
                danger: true,
                attrs: { 'data-wx-clear-asset': fieldName },
                onSelect: () => applyProfileAssetPatch({ owner, conversationId, fieldName, assetId: '', scope: 'shared' }),
            });
        }
        if (!items.length) {
            showToast('当前环境暂不支持修改图片');
            return;
        }
        openActionSheet({ title, items });
    }

    function openDialog({ title, bodyEl, confirmText = '确定', cancelText = '取消', danger = false, onConfirm }) {
        closeModals();
        const backdrop = el('div', 'yuzi-wx-modal-backdrop');
        const dialog = el('div', 'yuzi-wx-dialog', { role: 'dialog', 'aria-label': title });
        const body = el('div', 'yuzi-wx-dialog-body');
        const heading = el('h3', 'yuzi-wx-dialog-title');
        heading.textContent = title;
        body.append(heading);
        if (bodyEl) body.append(bodyEl);
        const actions = el('div', 'yuzi-wx-dialog-actions');
        const cancelBtn = btn(cancelText, 'yuzi-wx-dialog-btn');
        const okBtn = btn(confirmText, `yuzi-wx-dialog-btn ${danger ? 'is-danger' : 'is-confirm'}`);
        cancelBtn.addEventListener('click', closeModals);
        okBtn.addEventListener('click', async () => {
            okBtn.disabled = true;
            try {
                const keepOpen = await onConfirm?.();
                if (keepOpen !== true) closeModals();
            } catch (err) {
                reportError(err);
            } finally {
                okBtn.disabled = false;
            }
        });
        actions.append(cancelBtn, okBtn);
        dialog.append(body, actions);
        backdrop.append(dialog);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModals(); });
        root.append(backdrop);
        activeModal = backdrop;
        const firstInput = dialog.querySelector('input, textarea');
        if (firstInput) setTimeout(() => firstInput.focus(), 20);
    }

    function openAddFriendDialog(title = '添加微信朋友') {
        const input = el('input', 'yuzi-wx-dialog-input', {
            type: 'text',
            placeholder: '输入对方姓名（与正文角色名一致）',
            autocomplete: 'off',
        });
        openDialog({
            title,
            bodyEl: input,
            confirmText: '添加',
            onConfirm: async () => {
                const name = asText(input.value);
                if (!name) { showToast('请输入姓名'); return true; }
                const res = await facade.intent.createPrivateConversation({
                    name,
                    platform: WECHAT_PLATFORM_ID,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '添加失败');
                const conv = res.result?.conversation;
                if (conv?.conversationId && normalizeMessagingPlatform(conv.platform) !== WECHAT_PLATFORM_ID) {
                    await facade.intent.updateConversationPlatform?.({
                        conversationId: conv.conversationId,
                        platform: WECHAT_PLATFORM_ID,
                    });
                }
                showToast(`已添加「${name}」`);
                await render();
                return false;
            },
        });
    }

    function openStatusPickerDialog() {
        const grid = el('div', 'yuzi-wx-status-grid');
        let picked = selfStatus;
        WX_STATUS_PRESETS.forEach((st) => {
            const b = btn(st, `yuzi-wx-status-choice${picked === st ? ' is-active' : ''}`);
            b.addEventListener('click', () => {
                picked = picked === st ? '' : st;
                grid.querySelectorAll('.yuzi-wx-status-choice').forEach((n) => n.classList.toggle('is-active', n.textContent === picked));
            });
            grid.append(b);
        });
        openDialog({
            title: '设置我的微信状态',
            bodyEl: grid,
            confirmText: '就这样',
            onConfirm: async () => {
                selfStatus = picked;
                showToast(selfStatus ? `状态已设为「${selfStatus}」` : '已结束状态');
                await render();
            },
        });
    }

    async function openCreateGroupDialog(initialConversations = null) {
        const list = initialConversations || (await fetchWeChatState()).wechatConversations;
        const friends = list.filter((c) => c.kind === 'private' && ['active', 'contact'].includes(c.status));
        if (friends.length < 2) {
            showToast('发起群聊至少需要 2 位微信好友');
            return;
        }
        const wrap = el('div');
        const nameInput = el('input', 'yuzi-wx-dialog-input', {
            type: 'text',
            placeholder: '输入群聊名称',
            autocomplete: 'off',
        });
        const picker = el('div', 'yuzi-wx-picker-list');
        picker.style.marginTop = '10px';
        const chosen = new Set();
        friends.forEach((f) => {
            const row = el('label', 'yuzi-wx-picker-row');
            const chk = el('input', '', { type: 'checkbox' });
            chk.addEventListener('change', () => {
                if (chk.checked) chosen.add(f.personId);
                else chosen.delete(f.personId);
            });
            const av = renderAvatar(f, 'is-sm');
            const label = el('span');
            label.textContent = f.formalName || f.title;
            row.append(chk, av, label);
            picker.append(row);
        });
        wrap.append(nameInput, picker);
        openDialog({
            title: '发起群聊',
            bodyEl: wrap,
            confirmText: '完成',
            onConfirm: async () => {
                const name = asText(nameInput.value);
                if (!name) { showToast('请填写群名称'); return true; }
                if (chosen.size < 2) { showToast('请至少选择 2 位好友'); return true; }
                const res = await facade.intent.createGroupConversation({
                    name,
                    memberIds: [...chosen],
                    platform: WECHAT_PLATFORM_ID,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '建群失败');
                const conv = res.result?.conversation;
                showToast(`已创建群聊「${name}」`);
                if (conv?.conversationId) await openChat(conv.conversationId);
                else await render();
                return false;
            },
        });
    }

    function openSendTransferDialog(conversation, title = '微信转账', defaultNote = '微信转账') {
        const wrap = el('div');
        const amountInput = el('input', 'yuzi-wx-dialog-input', {
            type: 'number',
            step: '0.01',
            min: '0.01',
            placeholder: '输入金额（如 520）',
        });
        const currencyPicker = createCurrencyPicker({
            platform: 'wechat',
            selectClass: 'yuzi-wx-dialog-input',
            inputClass: 'yuzi-wx-dialog-input',
        });
        const noteInput = el('input', 'yuzi-wx-dialog-input', {
            type: 'text',
            placeholder: title === '发红包' ? '恭喜发财，大吉大利' : '添加转账说明（选填）',
        });
        noteInput.style.marginTop = '8px';
        wrap.append(amountInput, currencyPicker.element, noteInput);
        let recipientSelect = null;
        if (conversation.kind === 'group') {
            recipientSelect = el('select', 'yuzi-wx-dialog-input');
            recipientSelect.style.marginTop = '8px';
            asArray(conversation.group?.members).forEach((m) => {
                const opt = el('option', '', { value: m.personId });
                opt.textContent = `收款人：${m.formalName}`;
                recipientSelect.append(opt);
            });
            wrap.append(recipientSelect);
        }
        openDialog({
            title,
            bodyEl: wrap,
            confirmText: title === '发红包' ? '塞钱进红包' : '转账',
            onConfirm: async () => {
                const amt = asText(amountInput.value);
                if (!amt || Number(amt) <= 0) { showToast('请输入有效金额'); return true; }
                const res = await facade.intent.sendTransfer?.({
                    conversationId: conversation.conversationId,
                    amount: amt,
                    currency: currencyPicker.getCurrency(),
                    note: asText(noteInput.value) || defaultNote,
                    ...(recipientSelect ? { recipientId: recipientSelect.value } : {}),
                });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openSendVoiceDialog(conversation) {
        const input = el('textarea', 'yuzi-wx-dialog-input', {
            rows: '3',
            placeholder: '输入你想说的话（将发送为微信语音气泡）',
        });
        openDialog({
            title: '按住说话 · 发送语音',
            bodyEl: input,
            confirmText: '发送',
            onConfirm: async () => {
                const content = asText(input.value);
                if (!content) { showToast('请输入语音内容'); return true; }
                const res = await facade.intent.sendVoice?.({
                    conversationId: conversation.conversationId,
                    content,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '语音发送失败');
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openSendLocationDialog(conversation) {
        const input = el('input', 'yuzi-wx-dialog-input', {
            type: 'text',
            placeholder: '输入位置名称（如：涩谷十字路口 · 东京都）',
        });
        openDialog({
            title: '发送位置',
            bodyEl: input,
            confirmText: '发送',
            onConfirm: async () => {
                const loc = asText(input.value);
                if (!loc) { showToast('请输入位置'); return true; }
                activeDrawer = '';
                const res = await facade.intent.sendText?.({
                    conversationId: conversation.conversationId,
                    content: `[位置] ${loc}`,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                await reloadChat(conversation.conversationId);
                return false;
            },
        });
    }

    function openSendMediaDialog(conversation, kind) {
        const isVideo = kind === 'video';
        const input = el('textarea', 'yuzi-wx-dialog-input', {
            rows: '3',
            placeholder: isVideo ? '描述这段拍摄视频的内容…' : '描述这张照片/图片的内容…',
        });
        openDialog({
            title: isVideo ? '拍摄发送视频' : '相册发送图片',
            bodyEl: input,
            confirmText: '发送',
            onConfirm: async () => {
                const content = asText(input.value);
                if (!content) { showToast('请输入画面描述'); return true; }
                const fn = isVideo ? facade.intent.sendVideo : facade.intent.sendImage;
                const res = await fn?.({
                    conversationId: conversation.conversationId,
                    content,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                await reloadChat(conversation.conversationId);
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

    async function openChat(conversationId) {
        closeModals();
        swipedId = '';
        activeDrawer = '';
        voiceInputMode = false;
        localUnreadOverrides.delete(conversationId);
        pageStack.push({ type: 'chat', conversationId });
        if (runtimeOpenedConversationId && runtimeOpenedConversationId !== conversationId) {
            void facade.intent.closeConversation?.({ conversationId: runtimeOpenedConversationId });
        }
        runtimeOpenedConversationId = conversationId;
        try { await facade.intent.openConversation?.({ conversationId }); } catch {}
        await pages.load(conversationId, { retain: false });
        await render();
    }

    async function reloadChat(conversationId) {
        await pages.load(conversationId, { retain: false });
        await render();
    }

    async function submitText(conversation, rawText) {
        const norm = normalizeComposerSubmission(rawText);
        if (!norm.ok) return;
        const quote = quoteDrafts.get(conversation.conversationId);
        drafts.set(conversation.conversationId, '');
        quoteDrafts.delete(conversation.conversationId);
        const prep = conversation.kind === 'private'
            ? prepareOutgoingSend(activeScopeId, conversation.conversationId)
            : { silent: false };
        const res = await facade.intent.sendText({
            conversationId: conversation.conversationId,
            content: norm.content,
            ...(quote ? { quoteMessageId: quote.messageId } : {}),
            ...(prep.silent ? { silent: true } : {}),
        });
        if (!res?.ok) {
            drafts.set(conversation.conversationId, rawText);
            throw new Error(res?.error?.message || '发送失败');
        }
        await reloadChat(conversation.conversationId);
    }

    async function triggerVoicePlayback(conversation, message) {
        listenedVoiceIds.add(message.messageId);
        await voiceController.togglePlay({
            conversationId: conversation.conversationId,
            message,
            onFallbackTranscript: () => {
                expandedTranscripts.add(message.messageId);
                void render();
            },
        });
    }

    function openMessageActionMenu(conversation, message, anchorEl = null) {
        closeModals();
        anchorEl?.classList?.add('is-menu-target');
        const backdrop = el('div', 'yuzi-wx-msg-menu-backdrop');
        const menu = el('div', 'yuzi-wx-msg-menu', { role: 'menu' });

        const addItem = (label, iconFactory, handler, danger = false) => {
            const item = btn('', `yuzi-wx-msg-menu-btn${danger ? ' is-danger' : ''}`, { role: 'menuitem' });
            item.append(iconFactory());
            const txt = el('span');
            txt.textContent = label;
            item.append(txt);
            item.addEventListener('click', async () => {
                closeModals();
                try { await handler(); } catch (err) { reportError(err); }
            });
            menu.append(item);
        };

        if (message.type === 'text' || message.type === 'voice') {
            addItem('复制', WX_ICONS.copy, async () => {
                const text = message.type === 'voice'
                    ? parseQQVoiceText(message.content).displayText
                    : message.content;
                try { await navigator.clipboard?.writeText?.(text); } catch {}
                showToast('已复制');
            });
        }
        if (message.type === 'voice') {
            addItem(expandedTranscripts.has(message.messageId) ? '收起' : '转文字', WX_ICONS.quote, async () => {
                if (expandedTranscripts.has(message.messageId)) expandedTranscripts.delete(message.messageId);
                else expandedTranscripts.add(message.messageId);
                await render();
            });
        }
        addItem('引用', WX_ICONS.quote, async () => {
            quoteDrafts.set(conversation.conversationId, message);
            await render();
        });
        const isFav = isMessageBookmarked(activeScopeId, message.messageId, WECHAT_PLATFORM_ID);
        addItem(isFav ? '取消收藏' : '收藏', WX_ICONS.favorites, async () => {
            const res = toggleMessageBookmark(activeScopeId, {
                platform: WECHAT_PLATFORM_ID,
                conversationId: conversation.conversationId,
                conversationTitle: conversation.remark || conversation.formalName || conversation.title,
                messageId: message.messageId,
                senderName: message.senderType === 'self' ? '我' : (message.senderName || conversation.title),
                content: previewText(message),
                storyTime: message.storyTime,
            });
            showToast(res.saved ? '已收藏' : '已取消收藏');
            await render();
        });
        if (typeof facade.intent.editMessage === 'function' && message.type === 'text') {
            addItem('编辑', WX_ICONS.edit, () => {
                const input = el('textarea', 'yuzi-wx-dialog-input', { rows: '3' });
                input.value = message.content;
                openDialog({
                    title: '编辑消息',
                    bodyEl: input,
                    confirmText: '保存',
                    onConfirm: async () => {
                        const res = await facade.intent.editMessage({
                            conversationId: conversation.conversationId,
                            messageId: message.messageId,
                            content: input.value,
                        });
                        if (!res?.ok) throw new Error(res?.error?.message || '编辑失败');
                        await reloadChat(conversation.conversationId);
                    },
                });
            });
        }
        if (typeof facade.intent.recallMessage === 'function') {
            addItem('撤回', WX_ICONS.undo, async () => {
                const res = await facade.intent.recallMessage({
                    conversationId: conversation.conversationId,
                    messageId: message.messageId,
                });
                if (!res?.ok) throw new Error(res?.error?.message || '撤回失败');
                await reloadChat(conversation.conversationId);
            });
        }
        addItem('给正文看', WX_ICONS.spark, async () => {
            await showChatMessagesToStory({
                platform: WECHAT_PLATFORM_ID,
                conversation,
                messages: [message],
                onToast: showToast,
            });
        });
        addItem('多选', WX_ICONS.select, async () => {
            selectionModeIds.add(conversation.conversationId);
            selectedMessages.set(conversation.conversationId, new Set([message.messageId]));
            await render();
        });
        if (typeof facade.intent.deleteMessages === 'function') {
            addItem('删除', WX_ICONS.trash, async () => {
                const res = await facade.intent.deleteMessages({
                    conversationId: conversation.conversationId,
                    messageIds: [message.messageId],
                });
                if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
                await reloadChat(conversation.conversationId);
            }, true);
        }

        backdrop.addEventListener('click', closeModals);
        root.append(backdrop, menu);

        // Anchor menu right above (or below) the pressed bubble, never overlapping header!
        const rootRect = root.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const headerRect = root.querySelector('.yuzi-wx-header')?.getBoundingClientRect();
        const safeTopBound = headerRect ? (headerRect.bottom - rootRect.top + 8) : 92;
        if (anchorEl && rootRect.width > 0) {
            const targetRect = anchorEl.getBoundingClientRect();
            const relTop = targetRect.top - rootRect.top;
            const relBottom = targetRect.bottom - rootRect.top;
            const targetCenterX = (targetRect.left + targetRect.right) / 2 - rootRect.left;
            const clampedLeft = Math.max(10, Math.min(rootRect.width - menuRect.width - 10, targetCenterX - menuRect.width / 2));
            menu.style.left = `${Math.round(clampedLeft)}px`;
            menu.style.setProperty('--yuzi-wx-menu-arrow-x', `${Math.round(Math.max(18, Math.min(menuRect.width - 18, targetCenterX - clampedLeft)))}px`);
            if (relTop - menuRect.height - 10 >= safeTopBound) {
                menu.style.top = `${Math.round(relTop - menuRect.height - 10)}px`;
                menu.classList.add('is-above');
            } else {
                menu.style.top = `${Math.round(Math.min(rootRect.height - menuRect.height - 68, relBottom + 10))}px`;
                menu.classList.add('is-below');
            }
        } else {
            menu.style.left = '50%';
            menu.style.transform = 'translateX(-50%)';
            menu.style.bottom = '86px';
        }
    }

    function openTransferDetailSheet(conversation, message) {
        closeModals();
        const transfer = asObject(message.transfer);
        const status = asText(transfer.status) || 'pending';
        const isIncoming = message.senderType !== 'self';
        const canHandle = isIncoming && status === 'pending' && typeof facade.intent.handleIncomingTransfer === 'function';

        const sheet = el('div', 'yuzi-wx-transfer-sheet');
        const header = el('header', 'yuzi-wx-header is-white-header');
        const left = el('div', 'yuzi-wx-header-left');
        const closeBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '关闭' });
        closeBtn.append(WX_ICONS.close());
        const dismissSheet = () => {
            if (sheet.classList.contains('is-closing')) return;
            sheet.classList.add('is-closing');
            setTimeout(() => sheet.remove(), 210);
        };
        closeBtn.addEventListener('click', dismissSheet);
        left.append(closeBtn);
        header.append(left, el('div'), el('div', 'yuzi-wx-header-right'));

        const body = el('div', 'yuzi-wx-transfer-sheet-body');
        const circle = el('div', `yuzi-wx-transfer-status-circle is-${status}`);
        circle.append(status === 'accepted' ? WX_ICONS.check() : WX_ICONS.transferArrows());
        const statusTitle = el('div');
        statusTitle.style.fontSize = '16px';
        statusTitle.style.fontWeight = '500';
        statusTitle.textContent = status === 'accepted'
            ? '已收款'
            : status === 'returned' || status === 'rejected'
                ? '已退还'
                : isIncoming
                    ? '待你收款'
                    : '待对方收款';
        const bigMoney = el('div', 'yuzi-wx-transfer-big-money');
        bigMoney.textContent = formatMoney(transfer.amount, transfer.currency);
        const note = el('div');
        note.style.fontSize = '13.5px';
        note.style.color = 'var(--yuzi-wx-text-secondary)';
        note.textContent = asText(transfer.note) || '微信转账';

        body.append(circle, statusTitle, bigMoney, note);

        if (canHandle) {
            const acceptBtn = btn('收款', 'yuzi-wx-primary-btn');
            acceptBtn.addEventListener('click', async () => {
                acceptBtn.disabled = true;
                try {
                    const res = await facade.intent.handleIncomingTransfer({
                        conversationId: conversation.conversationId,
                        messageId: message.messageId,
                        action: 'accept',
                    });
                    if (!res?.ok) throw new Error(res?.error?.message || '收款失败');
                    sheet.remove();
                    showToast('已收款');
                    await reloadChat(conversation.conversationId);
                } catch (err) {
                    reportError(err);
                    acceptBtn.disabled = false;
                }
            });
            const returnBtn = btn('退还', 'yuzi-wx-link-btn');
            returnBtn.addEventListener('click', async () => {
                returnBtn.disabled = true;
                try {
                    const res = await facade.intent.handleIncomingTransfer({
                        conversationId: conversation.conversationId,
                        messageId: message.messageId,
                        action: 'return',
                    });
                    if (!res?.ok) throw new Error(res?.error?.message || '退还失败');
                    sheet.remove();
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
        root.append(sheet);
    }

    function openImageLightbox(url) {
        if (!url || !root) return;
        activeLightbox?.remove();
        const box = el('div', 'yuzi-wx-lightbox');
        const img = el('img', '', { alt: '图片预览' });
        img.src = url;
        box.append(img);
        box.addEventListener('click', () => { box.remove(); activeLightbox = null; });
        root.append(box);
        activeLightbox = box;
    }

    function togglePlusPopover(stateData) {
        if (plusMenuOpen) {
            closeModals();
            return;
        }
        closeModals();
        plusMenuOpen = true;
        const backdrop = el('div', 'yuzi-wx-plus-backdrop');
        const menu = el('div', 'yuzi-wx-plus-menu', { role: 'menu' });

        const addRow = (label, icon, handler) => {
            const item = btn('', 'yuzi-wx-plus-menu-item', { role: 'menuitem' });
            item.append(icon());
            const span = el('span');
            span.textContent = label;
            item.append(span);
            item.addEventListener('click', () => {
                closeModals();
                void handler();
            });
            menu.append(item);
        };

        addRow('发起群聊', WX_ICONS.group, () => openCreateGroupDialog(stateData.wechatConversations));
        addRow('添加朋友', WX_ICONS.addUser, () => openAddFriendDialog());
        addRow('扫一扫', WX_ICONS.scan, () => openAddFriendDialog('扫一扫 · 添加微信好友'));
        addRow('触发主动消息', WX_ICONS.spark, async () => {
            if (typeof facade.intent.triggerProactive !== 'function') {
                showToast('主动消息服务暂未就绪');
                return;
            }
            showToast('正在检查好友动态…');
            const res = await facade.intent.triggerProactive();
            if (!res?.ok) showToast(res?.error?.message || '本轮暂无新动态');
            else await render();
        });

        backdrop.addEventListener('click', closeModals);
        root.append(backdrop, menu);
    }

    function renderSearchBar(onInputChange) {
        const bar = el('div', 'yuzi-wx-search-bar');
        if (!searchActive) {
            const pill = btn('', 'yuzi-wx-search-pill', { 'data-wx-search-open': '1' });
            pill.append(WX_ICONS.search());
            const lbl = el('span');
            lbl.textContent = '搜索';
            pill.append(lbl);
            pill.addEventListener('click', () => {
                searchActive = true;
                void render();
            });
            bar.append(pill);
            return bar;
        }
        const field = el('div', 'yuzi-wx-search-field');
        field.append(WX_ICONS.search());
        const input = el('input', 'yuzi-wx-search-input', {
            type: 'search',
            placeholder: '搜索',
            value: searchQuery,
            'data-wx-search-input': '1',
        });
        input.addEventListener('input', () => {
            searchQuery = input.value;
            onInputChange?.();
        });
        field.append(input);
        const cancel = btn('取消', 'yuzi-wx-search-cancel');
        cancel.addEventListener('click', () => {
            searchActive = false;
            searchQuery = '';
            void render();
        });
        bar.append(field, cancel);
        setTimeout(() => input.focus(), 10);
        return bar;
    }

    function renderTabBar(totalUnread) {
        const bar = el('nav', 'yuzi-wx-tabbar', { 'aria-label': '微信导航', 'data-phone-bottom-bar': '' });
        const tabs = [
            { id: 'chats', label: '微信', icon: WX_ICONS.tabChat, badge: totalUnread },
            { id: 'contacts', label: '通讯录', icon: WX_ICONS.tabContacts, badge: 0 },
            { id: 'discover', label: '发现', icon: WX_ICONS.tabDiscover, badge: 0 },
            { id: 'me', label: '我', icon: WX_ICONS.tabMe, badge: 0 },
        ];
        tabs.forEach((item) => {
            const active = activeTab === item.id;
            const tabBtn = btn('', `yuzi-wx-tab-btn${active ? ' is-active' : ''}`, {
                'aria-current': active ? 'page' : undefined,
                'data-wx-tab': item.id,
            });
            const iconWrap = el('span', 'yuzi-wx-tab-icon-wrap');
            iconWrap.append(item.icon(active));
            if (item.badge > 0) {
                const badge = el('span', 'yuzi-wx-badge');
                badge.textContent = item.badge > 99 ? '99+' : String(item.badge);
                iconWrap.append(badge);
            }
            const label = el('span', 'yuzi-wx-tab-label');
            label.textContent = item.label;
            tabBtn.append(iconWrap, label);
            tabBtn.addEventListener('click', () => {
                if (activeTab === item.id && pageStack.length === 0) return;
                closeModals();
                activeTab = item.id;
                searchActive = false;
                searchQuery = '';
                pageStack.length = 0;
                void render();
            });
            bar.append(tabBtn);
        });
        return bar;
    }

    function renderChatsTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-wx-header is-borderless');
        const title = el('h1', 'yuzi-wx-header-title');
        title.textContent = stateData.totalUnread > 0 ? `微信(${stateData.totalUnread > 99 ? '99+' : stateData.totalUnread})` : '微信';
        const right = el('div', 'yuzi-wx-header-right');
        const plusBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '更多功能', 'data-wx-plus-menu': '1' });
        plusBtn.append(WX_ICONS.plusCircle());
        plusBtn.addEventListener('click', () => togglePlusPopover(stateData));
        right.append(plusBtn);
        header.append(el('div', 'yuzi-wx-header-left'), title, right);
        frag.append(header);

        const body = el('main', 'yuzi-wx-body is-surface');
        const listContainer = el('div', 'yuzi-wx-chat-list');
        body.append(renderSearchBar(() => renderChatListRows(listContainer, stateData)), listContainer);
        renderChatListRows(listContainer, stateData);
        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    function renderChatListRows(container, stateData) {
        container.replaceChildren();
        const q = searchQuery.trim().toLowerCase();
        const rows = stateData.wechatConversations
            .filter((c) => (c.kind === 'group' ? c.hiddenFromMessages !== true : c.status !== 'contact'))
            .filter((c) => {
                if (!q) return true;
                return asText(c.title).toLowerCase().includes(q)
                    || asText(c.formalName).toLowerCase().includes(q)
                    || previewText(c.lastMessage).toLowerCase().includes(q);
            })
            .sort((a, b) => {
                const pinA = getConvPrefs(activeScopeId, a.conversationId).pinned ? 1 : 0;
                const pinB = getConvPrefs(activeScopeId, b.conversationId).pinned ? 1 : 0;
                if (pinA !== pinB) return pinB - pinA;
                return (parseStoryTime(b.lastMessage?.storyTime) ?? 0) - (parseStoryTime(a.lastMessage?.storyTime) ?? 0);
            });

        if (!rows.length) {
            const empty = el('div', 'yuzi-wx-empty');
            empty.textContent = q
                ? `未找到与“${searchQuery}”相关的微信聊天`
                : '暂无微信聊天\n点右上角「⊕」添加微信朋友或发起群聊';
            container.append(empty);
            return;
        }

        rows.forEach((conv) => {
            const unread = effectiveUnreadCount(conv);
            const shellItem = el('div', `yuzi-wx-swipe-item${swipedId === conv.conversationId ? ' is-swiped' : ''}`, {
                'data-wx-conversation-id': conv.conversationId,
            });
            const actions = el('div', 'yuzi-wx-swipe-actions');
            const markBtn = btn(unread > 0 ? '标为已读' : '标为未读', 'yuzi-wx-swipe-btn is-read');
            markBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                localUnreadOverrides.set(conv.conversationId, unread === 0);
                swipedId = '';
                void render();
            });
            const delBtn = btn('删除', 'yuzi-wx-swipe-btn is-delete');
            delBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                openDialog({
                    title: `删除与“${conv.title}”的聊天？`,
                    confirmText: '删除',
                    danger: true,
                    onConfirm: async () => {
                        const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                        if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
                        swipedId = '';
                        await render();
                    },
                });
            });
            actions.append(markBtn, delBtn);

            const prefs = getConvPrefs(activeScopeId, conv.conversationId);
            const row = btn('', `yuzi-wx-chat-row${prefs.pinned ? ' is-pinned' : ''}`);
            if (prefs.pinned) row.style.background = 'rgba(0, 0, 0, 0.03)';
            const avWrap = el('div', 'yuzi-wx-avatar-wrap');
            avWrap.append(renderAvatar(conv));
            if (unread > 0) {
                const badge = el('span', `yuzi-wx-badge${prefs.muted ? ' is-muted-dot' : ''}`);
                badge.textContent = prefs.muted ? '' : (unread > 99 ? '99+' : String(unread));
                if (prefs.muted) {
                    badge.style.minWidth = '9px';
                    badge.style.height = '9px';
                    badge.style.padding = '0';
                }
                avWrap.append(badge);
            }
            const main = el('div', 'yuzi-wx-chat-row-main');
            const top = el('div', 'yuzi-wx-chat-row-top');
            const name = el('span', 'yuzi-wx-chat-row-name');
            name.textContent = conv.title || conv.formalName || '未命名';
            const time = el('span', 'yuzi-wx-chat-row-time');
            time.textContent = formatListTime(conv.lastMessage?.storyTime, stateData.context.storyTime);
            top.append(name, time);

            const preview = el('div', 'yuzi-wx-chat-row-preview');
            const basePreview = previewText(conv.lastMessage);
            const senderPrefix = conv.kind === 'group' && conv.lastMessage?.senderName && conv.lastMessage?.senderType !== 'self'
                ? `${conv.lastMessage.senderName}: `
                : '';
            preview.textContent = basePreview ? `${senderPrefix}${basePreview}` : (conv.kind === 'group' ? `${asArray(conv.group?.members).length + 1} 人群聊` : '已添加为微信好友');
            main.append(top, preview);
            row.append(avWrap, main);

            let startX = 0;
            let moved = false;
            row.addEventListener('pointerdown', (e) => { startX = e.clientX; moved = false; });
            row.addEventListener('pointermove', (e) => {
                const dx = e.clientX - startX;
                if (Math.abs(dx) > 18) {
                    moved = true;
                    if (dx < -30 && swipedId !== conv.conversationId) {
                        swipedId = conv.conversationId;
                        container.querySelectorAll('.yuzi-wx-swipe-item.is-swiped').forEach((n) => n.classList.remove('is-swiped'));
                        shellItem.classList.add('is-swiped');
                    } else if (dx > 24 && swipedId === conv.conversationId) {
                        swipedId = '';
                        shellItem.classList.remove('is-swiped');
                    }
                }
            });
            row.addEventListener('click', () => {
                if (moved) return;
                if (swipedId) {
                    swipedId = '';
                    shellItem.classList.remove('is-swiped');
                    return;
                }
                row.classList.add('is-tapped');
                void openChat(conv.conversationId);
            });

            shellItem.append(actions, row);
            container.append(shellItem);
        });
    }

    function renderContactsTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-wx-header is-borderless');
        const title = el('h1', 'yuzi-wx-header-title');
        title.textContent = '通讯录';
        const right = el('div', 'yuzi-wx-header-right');
        const addBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '添加朋友' });
        addBtn.append(WX_ICONS.addUser());
        addBtn.addEventListener('click', () => openAddFriendDialog());
        right.append(addBtn);
        header.append(el('div', 'yuzi-wx-header-left'), title, right);
        frag.append(header);

        const shellWrap = el('div', 'yuzi-wx-contacts-shell');
        const body = el('main', 'yuzi-wx-body');
        const friends = stateData.wechatConversations.filter((c) => c.kind === 'private' && ['active', 'contact'].includes(c.status));
        const groups = stateData.wechatConversations.filter((c) => c.kind === 'group' && c.status !== 'dissolved');

        const listArea = el('div');
        const sectionNodes = new Map();
        const paintContactsList = () => {
            listArea.replaceChildren();
            sectionNodes.clear();
            const q = searchQuery.trim().toLowerCase();
            if (!q) {
                const topGroup = el('section', 'yuzi-wx-cell-group');
                const makeTopItem = (label, colorCls, iconFn, onClick, valText = '') => {
                    const b = btn('', 'yuzi-wx-cell');
                    const ic = el('span', `yuzi-wx-cell-icon ${colorCls}`);
                    ic.append(iconFn());
                    const lb = el('span', 'yuzi-wx-cell-label');
                    lb.textContent = label;
                    b.append(ic, lb);
                    if (valText) {
                        const v = el('span', 'yuzi-wx-cell-value');
                        v.textContent = valText;
                        b.append(v);
                    }
                    b.addEventListener('click', onClick);
                    return b;
                };
                topGroup.append(
                    makeTopItem('新的朋友', 'is-orange', WX_ICONS.addUser, () => openAddFriendDialog()),
                    makeTopItem('群聊', 'is-green', WX_ICONS.group, () => { pageStack.push({ type: 'groups' }); void render(); }, groups.length ? String(groups.length) : ''),
                    makeTopItem('标签', 'is-blue', WX_ICONS.tag, () => showToast('暂未开放')),
                    makeTopItem('公众号', 'is-teal', WX_ICONS.officialAccount, () => showToast('暂未开放')),
                );
                listArea.append(topGroup);
            }
            const filtered = q
                ? friends.filter((f) => asText(f.remark || f.formalName || f.title).toLowerCase().includes(q))
                : friends;
            const sections = groupContacts(filtered);
            sections.forEach(({ letter, contacts }) => {
                const letterHead = el('div', 'yuzi-wx-section-letter', { 'data-wx-letter': letter });
                letterHead.textContent = letter;
                sectionNodes.set(letter, letterHead);
                listArea.append(letterHead);
                const secGroup = el('section', 'yuzi-wx-cell-group');
                contacts.forEach((c) => {
                    const row = btn('', 'yuzi-wx-cell');
                    row.append(renderAvatar(c, 'is-sm'));
                    const name = el('span', 'yuzi-wx-cell-label');
                    name.textContent = c.remark || c.formalName || c.title;
                    row.append(name);
                    row.addEventListener('click', () => {
                        row.classList.add('is-tapped');
                        pageStack.push({ type: 'profile', conversationId: c.conversationId });
                        void render();
                    });
                    secGroup.append(row);
                });
                listArea.append(secGroup);
            });
            const footer = el('div', 'yuzi-wx-contacts-footer');
            footer.textContent = `${filtered.length} 个朋友`;
            listArea.append(footer);
        };

        body.append(renderSearchBar(paintContactsList), listArea);
        paintContactsList();
        shellWrap.append(body);

        const sections = groupContacts(friends);
        if (sections.length) {
            const indexBar = el('aside', 'yuzi-wx-index-bar', { 'aria-label': '字母索引' });
            ['↑', ...sections.map((s) => s.letter)].forEach((letter) => {
                const lBtn = btn(letter, 'yuzi-wx-index-letter', { 'data-wx-jump-letter': letter });
                lBtn.addEventListener('click', () => {
                    if (letter === '↑') body.scrollTo({ top: 0, behavior: 'smooth' });
                    else sectionNodes.get(letter)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    indexBar.querySelectorAll('.is-active').forEach((n) => n.classList.remove('is-active'));
                    lBtn.classList.add('is-active');
                    shellWrap.querySelector('.yuzi-wx-letter-toast')?.remove();
                    clearTimeout(letterToastTimer);
                    const toast = el('div', 'yuzi-wx-letter-toast');
                    toast.textContent = letter;
                    shellWrap.append(toast);
                    letterToastTimer = setTimeout(() => toast.remove(), 600);
                });
                indexBar.append(lBtn);
            });
            shellWrap.append(indexBar);
        }

        frag.append(shellWrap, renderTabBar(stateData.totalUnread));
        return frag;
    }

    function renderDiscoverTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-wx-header');
        const title = el('h1', 'yuzi-wx-header-title');
        title.textContent = '发现';
        header.append(el('div', 'yuzi-wx-header-left'), title, el('div', 'yuzi-wx-header-right'));
        frag.append(header);

        const body = el('main', 'yuzi-wx-body');
        const makeRow = (label, iconFactory, onClick, valueText = '') => {
            const row = btn('', 'yuzi-wx-cell is-plain');
            const ic = el('span', 'yuzi-wx-cell-icon is-sm-icon');
            ic.append(iconFactory());
            const lab = el('span', 'yuzi-wx-cell-label');
            lab.textContent = label;
            row.append(ic, lab);
            if (valueText) {
                const val = el('span', 'yuzi-wx-cell-value');
                val.textContent = valueText;
                row.append(val);
            }
            const arrow = el('span', 'yuzi-wx-cell-arrow');
            arrow.append(WX_ICONS.chevronRight());
            row.append(arrow);
            row.addEventListener('click', () => {
                row.classList.add('is-tapped');
                onClick();
            });
            return row;
        };

        const g1 = el('section', 'yuzi-wx-cell-group');
        g1.append(makeRow('朋友圈', WX_ICONS.moments, () => { pageStack.push({ type: 'moments' }); void render(); }));

        const g2 = el('section', 'yuzi-wx-cell-group');
        g2.append(makeRow('视频号', WX_ICONS.channels, () => showToast('暂未开放')));

        const g3 = el('section', 'yuzi-wx-cell-group');
        g3.append(
            makeRow('扫一扫', WX_ICONS.scan, () => openAddFriendDialog('扫一扫 · 添加微信好友')),
            makeRow('看一看', WX_ICONS.spark, () => showToast('暂未开放')),
        );

        const g4 = el('section', 'yuzi-wx-cell-group');
        g4.append(makeRow('表情库', WX_ICONS.yellowEmoji, () => { pageStack.push({ type: 'stickers' }); void render(); }));

        body.append(g1, g2, g3, g4);
        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    function renderMeTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-wx-header is-white-header is-me-header');
        header.append(el('div', 'yuzi-wx-header-left'), el('div'), el('div', 'yuzi-wx-header-right'));
        frag.append(header);

        const body = el('main', 'yuzi-wx-body');
        const selfName = asText(stateData.context.user?.name) || '我';
        const meBlock = el('section', 'yuzi-wx-me-block');
        const meCard = btn('', 'yuzi-wx-me-card');
        meCard.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-lg'));
        const info = el('div', 'yuzi-wx-me-info');
        const h2 = el('h2', 'yuzi-wx-me-name');
        h2.textContent = selfName;
        const wxid = el('p', 'yuzi-wx-me-wxid');
        const idText = el('span');
        idText.textContent = `微信号：${wxIdFor(selfName, 'self')}`;
        const qrWrap = el('span');
        qrWrap.style.display = 'inline-flex';
        qrWrap.style.alignItems = 'center';
        qrWrap.style.gap = '6px';
        const qrSvg = WX_ICONS.qr();
        qrSvg.style.width = '18px';
        qrSvg.style.height = '18px';
        qrSvg.style.flexShrink = '0';
        const chevSvg = WX_ICONS.chevronRight();
        chevSvg.style.width = '16px';
        chevSvg.style.height = '16px';
        chevSvg.style.flexShrink = '0';
        qrWrap.append(qrSvg, chevSvg);
        wxid.append(idText, qrWrap);
        info.append(h2, wxid);
        meCard.append(info);
        meCard.addEventListener('click', () => { pageStack.push({ type: 'me-edit' }); void render(); });

        const statusRow = el('div', 'yuzi-wx-status-row');
        const statusBtn = btn(selfStatus ? `● ${selfStatus}` : '+ 状态', `yuzi-wx-status-pill${selfStatus ? ' is-set' : ''}`, { 'data-wx-status-btn': '1' });
        statusBtn.addEventListener('click', openStatusPickerDialog);
        statusRow.append(statusBtn);

        meBlock.append(meCard, statusRow);
        body.append(meBlock);

        const makeRow = (label, iconFactory, onClick, valueText = '') => {
            const row = btn('', 'yuzi-wx-cell is-plain');
            const ic = el('span', 'yuzi-wx-cell-icon is-sm-icon');
            ic.append(iconFactory());
            const lab = el('span', 'yuzi-wx-cell-label');
            lab.textContent = label;
            row.append(ic, lab);
            if (valueText) {
                const val = el('span', 'yuzi-wx-cell-value');
                val.textContent = valueText;
                row.append(val);
            }
            const arrow = el('span', 'yuzi-wx-cell-arrow');
            arrow.append(WX_ICONS.chevronRight());
            row.append(arrow);
            row.addEventListener('click', () => {
                row.classList.add('is-tapped');
                onClick();
            });
            return row;
        };

        const g1 = el('section', 'yuzi-wx-cell-group');
        g1.append(makeRow('服务', WX_ICONS.pay, () => { pageStack.push({ type: 'services' }); void render(); }));

        const wxFavCount = listBookmarks(activeScopeId, WECHAT_PLATFORM_ID).length;
        const g2 = el('section', 'yuzi-wx-cell-group');
        g2.append(
            makeRow('收藏', WX_ICONS.favorites, () => { pageStack.push({ type: 'favorites' }); void render(); }, wxFavCount ? String(wxFavCount) : ''),
            makeRow('朋友圈', WX_ICONS.album, () => { pageStack.push({ type: 'moments' }); void render(); }),
            makeRow('卡包', WX_ICONS.cards, () => showToast('暂未开放')),
            makeRow('表情', WX_ICONS.yellowEmoji, () => { pageStack.push({ type: 'stickers' }); void render(); }),
        );

        const g3 = el('section', 'yuzi-wx-cell-group');
        g3.append(makeRow('设置', WX_ICONS.gear, () => { pageStack.push({ type: 'settings' }); void render(); }));

        body.append(g1, g2, g3);
        frag.append(body, renderTabBar(stateData.totalUnread));
        return frag;
    }

    function renderSubHeader(titleText, { rightBtn = null, backUnread = 0, white = false } = {}) {
        const header = el('header', `yuzi-wx-header${white ? ' is-white-header' : ''}`);
        const left = el('div', 'yuzi-wx-header-left');
        const backBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '返回', 'data-wx-back': '1' });
        backBtn.append(WX_ICONS.back());
        if (backUnread > 0) {
            const pill = el('span', 'yuzi-wx-back-unread');
            pill.textContent = backUnread > 99 ? '99+' : String(backUnread);
            backBtn.append(pill);
        }
        backBtn.addEventListener('click', () => {
            closeModals();
            stopAudio();
            activeDrawer = '';
            pageStack.pop();
            void render();
        });
        left.append(backBtn);

        const title = el('h1', 'yuzi-wx-header-title');
        title.textContent = titleText;

        const right = el('div', 'yuzi-wx-header-right');
        if (rightBtn) right.append(rightBtn);
        header.append(left, title, right);
        return header;
    }

    async function renderChatPage(token, pageInfo, stateData) {
        const conv = stateData.wechatConversations.find((c) => c.conversationId === pageInfo.conversationId)
            || stateData.allConversations.find((c) => c.conversationId === pageInfo.conversationId);
        if (!conv) {
            pageStack.pop();
            return renderChatsTab(stateData);
        }
        if (!pages.get(conv.conversationId)?.items?.length) {
            await pages.load(conv.conversationId, { retain: false });
        }
        if (!isActive(token)) return document.createDocumentFragment();

        const frag = document.createDocumentFragment();
        const isGroup = conv.kind === 'group';
        const isRunning = ['queued', 'running'].includes(conv.request?.phase);
        const pacingTyping = !isGroup && isPacingTyping(activeScopeId, conv.conversationId);
        const wxPresence = !isGroup
            ? getPresenceUiForPlatform('wechat', getConversationPresence(activeScopeId, conv.conversationId), { isTyping: isRunning || pacingTyping })
            : null;
        const otherUnread = stateData.wechatConversations
            .filter((c) => c.conversationId !== conv.conversationId)
            .reduce((sum, c) => sum + effectiveUnreadCount(c), 0);
        const chatTitle = wxPresence?.titleOverride
            || (isGroup ? `${conv.title}(${asArray(conv.group?.members).length + 1})` : (conv.remark || conv.formalName || conv.title));

        const moreBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '聊天信息', 'data-wx-chat-info': conv.conversationId });
        moreBtn.append(WX_ICONS.more());
        moreBtn.addEventListener('click', () => {
            pageStack.push({ type: 'chat-info', conversationId: conv.conversationId });
            void render();
        });
        frag.append(renderSubHeader(chatTitle, { rightBtn: moreBtn, backUnread: otherUnread }));

        const room = el('div', 'yuzi-wx-chat-room');
        const bgId = asText(conv.backgroundAssetId);
        if (bgId && mediaUrls.has(bgId)) {
            room.style.setProperty('--yuzi-wx-chat-bg-image', `url("${mediaUrls.get(bgId).url}")`);
            room.classList.add('has-bg');
        } else if (bgId) {
            void loadMediaUrl(bgId).then((url) => {
                if (!url || disposed || !room.isConnected) return;
                room.style.setProperty('--yuzi-wx-chat-bg-image', `url("${url}")`);
                room.classList.add('has-bg');
            });
        }

        const stream = el('section', 'yuzi-wx-stream', { 'data-wx-stream': conv.conversationId });
        const msgPage = pages.get(conv.conversationId) || { items: [] };
        const inSelectMode = selectionModeIds.has(conv.conversationId);
        const selectedSet = selectedMessages.get(conv.conversationId) || new Set();
        const selfIdentity = {
            formalName: asText(stateData.context.user?.name) || '我',
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        };

        let prev = null;
        const visibleMsgs = filterMessagesForPacing(activeScopeId, msgPage.items);
        visibleMsgs.forEach((msg) => {
            if (needsTimeDivider(prev, msg)) {
                const pill = el('div', 'yuzi-wx-time-pill');
                pill.textContent = formatTime(msg.storyTime, stateData.context.storyTime);
                stream.append(pill);
            }
            if (msg.senderType === 'system' || msg.type === 'system') {
                const tip = el('div', 'yuzi-wx-system-tip');
                tip.textContent = asText(msg.content);
                stream.append(tip);
                prev = msg;
                return;
            }
            const isSelf = msg.senderType === 'self';
            const row = el('div', `yuzi-wx-msg-row${isSelf ? ' is-self' : ''}`, { 'data-wx-msg-id': msg.messageId });

            if (inSelectMode) {
                const checked = selectedSet.has(msg.messageId);
                const checkBtn = btn('', `yuzi-wx-msg-check${checked ? ' is-checked' : ''}`);
                if (checked) checkBtn.append(WX_ICONS.check());
                checkBtn.addEventListener('click', () => {
                    if (selectedSet.has(msg.messageId)) selectedSet.delete(msg.messageId);
                    else selectedSet.add(msg.messageId);
                    selectedMessages.set(conv.conversationId, selectedSet);
                    void render();
                });
                row.append(checkBtn);
            }

            const senderPerson = isSelf
                ? selfIdentity
                : isGroup
                    ? (asArray(conv.group?.members).find((m) => m.personId === msg.senderId) || { formalName: msg.senderName || '群成员', avatarAssetId: msg.senderAvatarAssetId })
                    : conv;
            const avNode = renderAvatar(senderPerson, 'is-chat');
            avNode.style.cursor = 'pointer';
            // Signature WeChat 8.0 "拍一拍" on double-click + profile on single-click!
            let clickTimer = null;
            avNode.addEventListener('click', () => {
                if (clickTimer) {
                    clearTimeout(clickTimer);
                    clickTimer = null;
                    avNode.classList.remove('is-tickled');
                    void avNode.offsetWidth;
                    avNode.classList.add('is-tickled');
                    const targetName = isSelf ? '自己' : `“${senderPerson.remark || senderPerson.formalName || senderPerson.title || '对方'}”`;
                    const tickleText = `你拍了拍${targetName}`;
                    const list = localTickles.get(conv.conversationId) || [];
                    list.push(tickleText);
                    localTickles.set(conv.conversationId, list);
                    const tip = el('div', 'yuzi-wx-system-tip');
                    tip.textContent = tickleText;
                    stream.append(tip);
                    stream.scrollTop = stream.scrollHeight;
                    const prep = !isGroup
                        ? prepareOutgoingSend(activeScopeId, conv.conversationId, { isPoke: true })
                        : { silent: false };
                    void facade.intent.sendText?.({
                        conversationId: conv.conversationId,
                        content: `[拍一拍] ${tickleText}`,
                        ...(prep.silent ? { silent: true } : {}),
                    }).then(() => reloadChat(conv.conversationId)).catch(() => {});
                    return;
                }
                clickTimer = setTimeout(() => {
                    clickTimer = null;
                    if (!isSelf && !isGroup) {
                        pageStack.push({ type: 'profile', conversationId: conv.conversationId });
                        void render();
                    }
                }, 240);
            });
            row.append(avNode);

            const col = el('div', 'yuzi-wx-msg-col');
            if (isGroup && !isSelf) {
                const senderLabel = el('span', 'yuzi-wx-msg-sender');
                senderLabel.textContent = asText(msg.senderName || senderPerson?.formalName) || '群成员';
                col.append(senderLabel);
            }

            const bindMenu = (target) => {
                let pressTimer = null;
                target.addEventListener('pointerdown', () => {
                    pressTimer = setTimeout(() => openMessageActionMenu(conv, msg, target), 360);
                });
                ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => target.addEventListener(ev, () => clearTimeout(pressTimer)));
                target.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    openMessageActionMenu(conv, msg, target);
                });
            };

            if (msg.type === 'transfer') {
                const tr = asObject(msg.transfer);
                const settled = tr.status && tr.status !== 'pending';
                const card = btn('', `yuzi-wx-transfer-card${settled ? ' is-settled' : ''}`, { 'data-wx-transfer': msg.messageId });
                const trBody = el('div', 'yuzi-wx-transfer-body');
                const trIcon = el('div', 'yuzi-wx-transfer-icon');
                trIcon.append(tr.status === 'accepted' ? WX_ICONS.check() : WX_ICONS.transferArrows());
                const trCopy = el('div', 'yuzi-wx-transfer-copy');
                const trAmt = el('div', 'yuzi-wx-transfer-amount');
                trAmt.textContent = formatMoney(tr.amount, tr.currency);
                const trNote = el('div', 'yuzi-wx-transfer-note');
                trNote.textContent = tr.status === 'accepted'
                    ? (isSelf ? '已被接收' : '已收款')
                    : (tr.status === 'returned' || tr.status === 'rejected')
                        ? '已退还'
                        : (asText(tr.note) || '请收款');
                trCopy.append(trAmt, trNote);
                trBody.append(trIcon, trCopy);
                const trFoot = el('div', 'yuzi-wx-transfer-foot');
                trFoot.textContent = '微信转账';
                card.append(trBody, trFoot);
                card.addEventListener('click', () => openTransferDetailSheet(conv, msg));
                bindMenu(card);
                col.append(card);
            } else if (msg.type === 'voice') {
                const secs = voiceSeconds(msg);
                const isPlaying = voiceController.isPlaying(msg.messageId);
                const isLoading = voiceController.isLoading(msg.messageId);
                const wrap = el('div', 'yuzi-wx-voice-wrap');
                const bubble = btn('', `yuzi-wx-bubble yuzi-wx-voice-bubble${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-voice-loading' : ''}`, {
                    'data-wx-voice-play': msg.messageId,
                });
                bubble.style.minWidth = `${Math.min(205, 76 + secs * 3)}px`;
                const wave = WX_ICONS.voiceWave();
                wave.classList.add('yuzi-wx-voice-wave');
                const dur = el('span');
                dur.textContent = isLoading ? '合成中…' : `${secs}"`;
                bubble.append(wave, dur);
                bubble.addEventListener('click', () => { void triggerVoicePlayback(conv, msg); });
                bindMenu(bubble);
                wrap.append(bubble);
                const trToggle = btn(expandedTranscripts.has(msg.messageId) ? '收起' : '文', 'yuzi-ux-transcript-btn', {
                    title: '查看语音原文',
                });
                trToggle.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (expandedTranscripts.has(msg.messageId)) expandedTranscripts.delete(msg.messageId);
                    else expandedTranscripts.add(msg.messageId);
                    void render();
                });
                wrap.append(trToggle);
                if (!isSelf && !listenedVoiceIds.has(msg.messageId)) {
                    wrap.append(el('span', 'yuzi-wx-voice-unread-dot', { 'aria-label': '未读语音' }));
                }
                col.append(wrap);
                if (expandedTranscripts.has(msg.messageId)) {
                    const trBox = el('div', 'yuzi-wx-voice-transcript');
                    trBox.textContent = parseQQVoiceText(msg.content).displayText;
                    col.append(trBox);
                }
            } else if (msg.type === 'sticker') {
                const stickerWrap = el('div');
                const fallback = el('div', 'yuzi-wx-bubble');
                fallback.textContent = asText(msg.content) || '[动画表情]';
                stickerWrap.append(fallback);
                if (msg.stickerId) {
                    void loadStickerUrl(msg.stickerId).then((url) => {
                        if (!url || disposed || !stickerWrap.isConnected) return;
                        const img = el('img', 'yuzi-wx-sticker-img', { alt: asText(msg.content) || '表情' });
                        img.src = url;
                        stickerWrap.replaceChildren(img);
                    });
                }
                bindMenu(stickerWrap);
                col.append(stickerWrap);
            } else if (msg.type === 'image' || msg.type === 'video') {
                const directPath = asText(msg.generatedImagePath);
                const mediaWrap = el('div', `yuzi-ux-media-wrap${directPath || msg.assetId ? ' has-image' : ''}`);
                const mediaCard = el('div', 'yuzi-wx-media-card');
                const fallback = el('div', 'yuzi-wx-media-fallback');
                fallback.textContent = `${msg.type === 'video' ? '[视频] ' : '[图片] '}${asText(msg.content)}`;
                mediaCard.append(fallback);
                if (directPath) {
                    const img = el('img', '', { alt: asText(msg.content) });
                    img.src = directPath;
                    img.onload = () => {
                        if (!disposed && mediaCard.isConnected) {
                            mediaCard.replaceChildren(img);
                            img.addEventListener('click', () => openImageLightbox(directPath));
                        }
                    };
                } else if (msg.assetId) {
                    void loadMediaUrl(msg.assetId).then((url) => {
                        if (!url || disposed || !mediaCard.isConnected) return;
                        const img = el('img', '', { alt: asText(msg.content) });
                        img.src = url;
                        img.addEventListener('click', () => openImageLightbox(url));
                        mediaCard.replaceChildren(img);
                    });
                }
                mediaWrap.append(mediaCard);
                if (msg.type === 'image' && imageGenController.isEnabled()) {
                    mediaWrap.append(buildImageGenButton({
                        hasImage: Boolean(directPath),
                        loading: imageGenController.isLoading(msg.messageId),
                        attrs: { 'data-wx-imggen': msg.messageId },
                        onClick: () => {
                            void imageGenController.generateMessageImage({
                                conversationId: conv.conversationId,
                                messageId: msg.messageId,
                            });
                        },
                    }));
                }
                bindMenu(mediaWrap);
                col.append(mediaWrap);
            } else if (asText(msg.content).startsWith('[位置] ')) {
                const locName = asText(msg.content).slice(5);
                const card = el('div', 'yuzi-wx-location-card');
                const head = el('div', 'yuzi-wx-location-head');
                const nm = el('div', 'yuzi-wx-location-name');
                nm.textContent = locName;
                const sub = el('div', 'yuzi-wx-location-sub');
                sub.textContent = '位置共享';
                head.append(nm, sub);
                const map = el('div', 'yuzi-wx-location-map');
                map.append(WX_ICONS.location());
                card.append(head, map);
                bindMenu(card);
                col.append(card);
            } else if (parseCallBubbleMessage(msg.content)) {
                const callInfo = parseCallBubbleMessage(msg.content);
                const cb = btn('', `yuzi-ux-call-bubble${callInfo.isMissed ? ' is-missed' : ''}`, { 'data-wx-call-bubble': callInfo.callId || '1' });
                cb.textContent = `${callInfo.mode === 'video' ? '📹' : '📞'} ${callInfo.label} · ${callInfo.detail}`;
                cb.addEventListener('click', () => openCallTranscriptModal({
                    hostEl: root,
                    scopeId: activeScopeId,
                    callId: callInfo.callId,
                    fallbackLabel: `${callInfo.label} · ${callInfo.detail}`,
                }));
                bindMenu(cb);
                col.append(cb);
            } else {
                const bubble = el('div', 'yuzi-wx-bubble');
                bubble.textContent = asText(msg.content);
                bindMenu(bubble);
                col.append(bubble);
            }

            if (msg.quote?.content) {
                const qTag = el('div', 'yuzi-wx-quote-tag');
                const who = asText(msg.quote.senderName);
                qTag.textContent = who ? `${who}：${msg.quote.content}` : msg.quote.content;
                col.append(qTag);
            }

            row.append(col);
            stream.append(row);
            prev = msg;
        });

        // Replay session tickles ("你拍了拍...")
        for (const tickle of localTickles.get(conv.conversationId) || []) {
            const tip = el('div', 'yuzi-wx-system-tip');
            tip.textContent = tickle;
            stream.append(tip);
        }

        room.append(stream);

        const composerWrap = el('div', 'yuzi-wx-composer-wrap', { 'data-phone-bottom-bar': '' });
        if (inSelectMode) {
            const bar = el('div', 'yuzi-wx-select-bar');
            const cancelBtn = btn('取消', 'yuzi-wx-select-btn');
            cancelBtn.addEventListener('click', () => {
                selectionModeIds.delete(conv.conversationId);
                selectedMessages.delete(conv.conversationId);
                void render();
            });
            const countLabel = el('span');
            countLabel.style.fontSize = '13.5px';
            countLabel.style.color = 'var(--yuzi-wx-text-secondary)';
            countLabel.textContent = `已选 ${selectedSet.size} 条`;
            const recent5Btn = btn('近5条', 'yuzi-wx-select-btn', { 'data-wx-sel-recent5': '1' });
            recent5Btn.addEventListener('click', () => {
                const items = asArray(msgPage.items).filter((m) => m && !m.deleted && m.type !== 'recalled');
                selectedSet.clear();
                items.slice(-5).forEach((m) => selectedSet.add(m.messageId));
                void render();
            });
            const showBtn = btn('给正文看', 'yuzi-wx-select-btn', { 'data-wx-sel-show-story': '1' });
            showBtn.disabled = selectedSet.size === 0;
            showBtn.addEventListener('click', async () => {
                const chosen = asArray(msgPage.items).filter((m) => selectedSet.has(m.messageId));
                if (!chosen.length) return;
                await showChatMessagesToStory({
                    platform: WECHAT_PLATFORM_ID,
                    conversation: conv,
                    messages: chosen,
                    selfName: selfIdentity.formalName,
                    onToast: showToast,
                });
                selectionModeIds.delete(conv.conversationId);
                selectedMessages.delete(conv.conversationId);
                void render();
            });
            const delBtn = btn('删除', 'yuzi-wx-select-btn is-danger');
            delBtn.disabled = selectedSet.size === 0;
            delBtn.addEventListener('click', async () => {
                const ids = [...selectedSet];
                if (!ids.length) return;
                const res = await facade.intent.deleteMessages?.({ conversationId: conv.conversationId, messageIds: ids });
                if (!res?.ok) { showToast(res?.error?.message || '删除失败'); return; }
                selectionModeIds.delete(conv.conversationId);
                selectedMessages.delete(conv.conversationId);
                await reloadChat(conv.conversationId);
            });
            bar.append(cancelBtn, countLabel, recent5Btn, showBtn, delBtn);
            composerWrap.append(bar);
        } else {
            const quote = quoteDrafts.get(conv.conversationId);
            if (quote) {
                const qBar = el('div', 'yuzi-wx-quote-bar');
                const qPill = el('div', 'yuzi-wx-quote-bar-pill');
                qPill.textContent = `${quote.senderName || '消息'}：${previewText(quote)}`;
                const qClose = btn('', 'yuzi-wx-header-btn', { 'aria-label': '取消引用' });
                qClose.append(WX_ICONS.close());
                qClose.addEventListener('click', () => {
                    quoteDrafts.delete(conv.conversationId);
                    void render();
                });
                qBar.append(qPill, qClose);
                composerWrap.append(qBar);
            }

            const mentionBar = el('div', 'yuzi-wx-mention-bar');
            mentionBar.hidden = true;
            if (isGroup) composerWrap.append(mentionBar);

            const row = el('div', 'yuzi-wx-composer-row');
            const voiceToggle = btn('', 'yuzi-wx-composer-icon', {
                'aria-label': voiceInputMode ? '切换到键盘输入' : '切换到语音输入',
                'data-wx-voice-toggle': '1',
            });
            voiceToggle.append(voiceInputMode ? WX_ICONS.keyboardBtn() : WX_ICONS.voiceBtn());
            voiceToggle.addEventListener('click', () => {
                voiceInputMode = !voiceInputMode;
                activeDrawer = '';
                void render();
            });
            row.append(voiceToggle);

            let inputNode = null;
            if (voiceInputMode) {
                const holdBtn = btn('按住 说话', 'yuzi-wx-hold-talk-btn', { 'data-wx-hold-talk': '1' });
                holdBtn.disabled = !conv.canSend;
                holdBtn.addEventListener('click', () => openSendVoiceDialog(conv));
                row.append(holdBtn);
            } else {
                inputNode = el('textarea', 'yuzi-wx-input', {
                    rows: '1',
                    placeholder: conv.canSend ? '' : '当前会话只读',
                    'aria-label': '微信消息输入框',
                    'data-wx-input': '1',
                });
                inputNode.disabled = !conv.canSend;
                inputNode.value = drafts.get(conv.conversationId) || '';
                row.append(inputNode);
            }

            const emojiBtn = btn('', 'yuzi-wx-composer-icon', { 'aria-label': '表情', 'data-wx-emoji-toggle': '1' });
            emojiBtn.append(WX_ICONS.emojiBtn());
            emojiBtn.addEventListener('click', () => {
                voiceInputMode = false;
                const next = activeDrawer === 'emoji' ? '' : 'emoji';
                if (next && !activeDrawer) animateDrawerNext = true;
                activeDrawer = next;
                void render();
            });
            row.append(emojiBtn);

            const rightActionSlot = el('div');
            rightActionSlot.style.display = 'inline-flex';
            const syncRightAction = () => {
                rightActionSlot.replaceChildren();
                if (isRunning) {
                    const stopBtn = btn('停止', 'yuzi-wx-send-btn is-stop');
                    stopBtn.addEventListener('click', async () => {
                        await facade.intent.stopGeneration?.({ conversationId: conv.conversationId });
                        await render();
                    });
                    rightActionSlot.append(stopBtn);
                    return;
                }
                const hasText = !voiceInputMode && asText(inputNode?.value).length > 0;
                if (hasText && conv.canSend) {
                    const sendBtn = btn('发送', 'yuzi-wx-send-btn', { 'data-wx-send': '1' });
                    sendBtn.addEventListener('click', () => {
                        void submitText(conv, inputNode.value).catch(reportError);
                    });
                    rightActionSlot.append(sendBtn);
                } else {
                    const plusBtn = btn('', 'yuzi-wx-composer-icon', { 'aria-label': '更多功能', 'data-wx-drawer-toggle': '1' });
                    plusBtn.append(WX_ICONS.plusCircle());
                    plusBtn.addEventListener('click', () => {
                        const next = activeDrawer === 'plus' ? '' : 'plus';
                        if (next && !activeDrawer) animateDrawerNext = true;
                        activeDrawer = next;
                        void render();
                    });
                    rightActionSlot.append(plusBtn);
                }
            };
            syncRightAction();
            row.append(rightActionSlot);

            if (inputNode) {
                inputNode.addEventListener('input', () => {
                    drafts.set(conv.conversationId, inputNode.value);
                    composerAutoHeight.schedule(inputNode);
                    syncRightAction();
                    if (isGroup) {
                        const match = inputNode.value.slice(0, inputNode.selectionStart).match(/@([^\s@]*)$/u);
                        if (!match) {
                            mentionBar.hidden = true;
                            mentionBar.replaceChildren();
                        } else {
                            const query = match[1].toLowerCase();
                            const members = asArray(conv.group?.members).filter((m) => asText(m.formalName).toLowerCase().includes(query));
                            mentionBar.replaceChildren(...members.map((m) => {
                                const chip = btn(`@${m.formalName}`, 'yuzi-wx-mention-chip');
                                chip.addEventListener('click', () => {
                                    const before = inputNode.value.slice(0, inputNode.selectionStart).replace(/@[^\s@]*$/u, `@${m.formalName} `);
                                    const after = inputNode.value.slice(inputNode.selectionStart);
                                    inputNode.value = before + after;
                                    drafts.set(conv.conversationId, inputNode.value);
                                    mentionBar.hidden = true;
                                    inputNode.focus();
                                    syncRightAction();
                                });
                                return chip;
                            }));
                            mentionBar.hidden = members.length === 0;
                        }
                    }
                });
                inputNode.addEventListener('focus', () => {
                    if (activeDrawer) {
                        activeDrawer = '';
                        composerWrap.querySelector('.yuzi-wx-drawer')?.remove();
                    }
                });
                inputNode.addEventListener('keydown', (e) => {
                    if (!shouldSubmitComposerKey(e)) return;
                    e.preventDefault();
                    void submitText(conv, inputNode.value).catch(reportError);
                });
            }

            composerWrap.append(row);

            // Authentic 2x4 = 8-tile WeChat Plus Drawer!
            if (activeDrawer === 'plus') {
                const drawerCls = `yuzi-wx-drawer${animateDrawerNext ? ' is-animating' : ''}`;
                animateDrawerNext = false;
                const drawer = el('div', drawerCls, { 'data-wx-plus-drawer': '1' });
                const grid = el('div', 'yuzi-wx-plus-grid');
                const tiles = [
                    { label: '相册', icon: WX_ICONS.photo, onClick: () => openSendMediaDialog(conv, 'image') },
                    { label: '拍摄', icon: WX_ICONS.camera, onClick: () => openSendMediaDialog(conv, 'video') },
                    {
                        label: '视频通话',
                        icon: WX_ICONS.videoCall,
                        onClick: () => {
                            activeDrawer = '';
                            openActionSheet({
                                title: '发起通话',
                                items: [
                                    {
                                        label: '语音通话',
                                        onSelect: () => launchVoiceVideoCall({
                                            hostEl: root,
                                            platform: WECHAT_PLATFORM_ID,
                                            scopeId: activeScopeId,
                                            conversation: conv,
                                            mode: 'voice',
                                            avatarNode: renderAvatar(conv, 'is-lg'),
                                            facade,
                                            storyTime: stateData.context.storyTime,
                                            onFinished: () => { void reloadChat(conv.conversationId); },
                                        }),
                                    },
                                    {
                                        label: '视频通话',
                                        onSelect: () => launchVoiceVideoCall({
                                            hostEl: root,
                                            platform: WECHAT_PLATFORM_ID,
                                            scopeId: activeScopeId,
                                            conversation: conv,
                                            mode: 'video',
                                            avatarNode: renderAvatar(conv, 'is-lg'),
                                            facade,
                                            storyTime: stateData.context.storyTime,
                                            onFinished: () => { void reloadChat(conv.conversationId); },
                                        }),
                                    },
                                ],
                            });
                        },
                    },
                    { label: '位置', icon: WX_ICONS.location, onClick: () => openSendLocationDialog(conv) },
                    { label: '红包', icon: WX_ICONS.redPacket, onClick: () => openSendTransferDialog(conv, '发红包', '恭喜发财，大吉大利') },
                    { label: '转账', icon: WX_ICONS.transferArrows, onClick: () => openSendTransferDialog(conv) },
                    { label: '语音输入', icon: WX_ICONS.voiceBtn, onClick: () => openSendVoiceDialog(conv) },
                    {
                        label: '请求回复',
                        icon: WX_ICONS.refresh,
                        onClick: async () => {
                            activeDrawer = '';
                            const res = await facade.intent.retryRequest?.({ conversationId: conv.conversationId });
                            if (!res?.ok) showToast(res?.error?.message || '暂时无法请求回复');
                            else await render();
                        },
                    },
                ];
                tiles.forEach((tile) => {
                    const b = btn('', 'yuzi-wx-plus-tile', { 'data-wx-tile': tile.label });
                    const box = el('span', 'yuzi-wx-plus-tile-box');
                    box.append(tile.icon());
                    const lab = el('span');
                    lab.textContent = tile.label;
                    b.append(box, lab);
                    b.disabled = !conv.canSend && tile.label !== '请求回复';
                    b.addEventListener('click', tile.onClick);
                    grid.append(b);
                });
                const dots = el('div', 'yuzi-wx-drawer-dots');
                dots.append(el('span', 'yuzi-wx-drawer-dot is-active'), el('span', 'yuzi-wx-drawer-dot'));
                drawer.append(grid, dots);
                composerWrap.append(drawer);
            } else if (activeDrawer === 'emoji') {
                const drawerCls = `yuzi-wx-drawer${animateDrawerNext ? ' is-animating' : ''}`;
                animateDrawerNext = false;
                const drawer = el('div', drawerCls, { 'data-wx-emoji-drawer': '1' });
                const grid = el('div', 'yuzi-wx-emoji-grid');
                const stickersRes = await facade.query.stickers?.();
                const stickers = asArray(stickersRes?.stickers);
                if (!stickers.length) {
                    const tip = el('div', 'yuzi-wx-empty');
                    tip.style.padding = '22px 12px';
                    tip.textContent = '暂无自定义表情，可在「我 → 表情」中添加';
                    drawer.append(tip);
                } else {
                    stickers.forEach((st) => {
                        const cell = btn(asText(st.description) || '表情', 'yuzi-wx-emoji-cell');
                        void loadStickerUrl(st.stickerId).then((url) => {
                            if (!url || disposed || !cell.isConnected) return;
                            const img = el('img', '', { alt: asText(st.description) });
                            img.src = url;
                            cell.replaceChildren(img);
                        });
                        cell.addEventListener('click', async () => {
                            activeDrawer = '';
                            const res = await facade.intent.sendSticker?.({
                                conversationId: conv.conversationId,
                                stickerId: st.stickerId,
                                content: asText(st.description) || '[表情]',
                            });
                            if (!res?.ok) showToast(res?.error?.message || '表情发送失败');
                            else await reloadChat(conv.conversationId);
                        });
                        grid.append(cell);
                    });
                    drawer.append(grid);
                }
                composerWrap.append(drawer);
            }
        }

        room.append(composerWrap);
        frag.append(room);
        requestAnimationFrame(() => { stream.scrollTop = stream.scrollHeight; });
        return frag;
    }

    function renderProfilePage(pageInfo, stateData) {
        const conv = stateData.wechatConversations.find((c) => c.conversationId === pageInfo.conversationId)
            || stateData.allConversations.find((c) => c.conversationId === pageInfo.conversationId);
        if (!conv) { pageStack.pop(); return renderContactsTab(stateData); }
        const frag = document.createDocumentFragment();
        const moreBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '资料设置' });
        moreBtn.append(WX_ICONS.more());
        moreBtn.addEventListener('click', () => {
            pageStack.push({ type: 'chat-info', conversationId: conv.conversationId });
            void render();
        });
        frag.append(renderSubHeader('', { rightBtn: moreBtn, white: true }));

        const body = el('main', 'yuzi-wx-body');
        const block = el('section', 'yuzi-wx-me-block');
        const card = el('div', 'yuzi-wx-me-card');
        const openFriendAvatarSheet = () => openProfileMediaSheet({
            title: `更换「${conv.remark || conv.formalName || conv.title}」的头像`,
            owner: 'private',
            conversationId: conv.conversationId,
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: resolvePlatformAvatarAssetId(conv, WECHAT_PLATFORM_ID),
            currentUrl: conv.avatarUrl,
            hasOverride: hasPlatformAvatarOverride(conv, WECHAT_PLATFORM_ID),
        });
        const profileAv = renderAvatar(conv, 'is-lg');
        profileAv.style.cursor = 'pointer';
        profileAv.title = '点击更换或查看头像';
        profileAv.addEventListener('click', openFriendAvatarSheet);
        card.append(profileAv);
        const info = el('div', 'yuzi-wx-me-info');
        const h2 = el('h2', 'yuzi-wx-me-name');
        h2.textContent = conv.remark || conv.formalName || conv.title;
        const sub = el('p', 'yuzi-wx-me-wxid');
        sub.textContent = `微信号：${wxIdFor(conv.formalName, conv.personId)}`;
        info.append(h2, sub);
        if (conv.remark && conv.formalName && conv.remark !== conv.formalName) {
            const nick = el('p', 'yuzi-wx-me-wxid');
            nick.textContent = `昵称：${conv.formalName}`;
            info.append(nick);
        }
        if (conv.signature) {
            const sig = el('p', 'yuzi-wx-me-wxid');
            sig.textContent = `个性签名：${conv.signature}`;
            info.append(sig);
        }
        card.append(info);
        block.append(card);
        body.append(block);

        const g1 = el('section', 'yuzi-wx-cell-group');
        const remarkRow = btn('', 'yuzi-wx-cell is-flush');
        const rLab = el('span', 'yuzi-wx-cell-label');
        rLab.textContent = '设置备注和标签';
        const rVal = el('span', 'yuzi-wx-cell-value');
        rVal.textContent = conv.remark || '';
        const rArr = el('span', 'yuzi-wx-cell-arrow');
        rArr.append(WX_ICONS.chevronRight());
        remarkRow.append(rLab, rVal, rArr);
        remarkRow.addEventListener('click', () => {
            const input = el('input', 'yuzi-wx-dialog-input', { value: conv.remark || '', placeholder: '输入备注名' });
            openDialog({
                title: '设置备注',
                bodyEl: input,
                confirmText: '保存',
                onConfirm: async () => {
                    const res = await facade.intent.updatePrivateProfile?.({
                        conversationId: conv.conversationId,
                        profile: { remark: asText(input.value) },
                    });
                    if (!res?.ok) throw new Error(res?.error?.message || '保存失败');
                    await render();
                },
            });
        });
        g1.append(remarkRow);

        const avatarRow = btn('', 'yuzi-wx-cell is-flush', { 'data-wx-edit-friend-avatar': conv.conversationId });
        const aLab = el('span', 'yuzi-wx-cell-label');
        aLab.textContent = '更换头像';
        const aArr = el('span', 'yuzi-wx-cell-arrow');
        aArr.append(WX_ICONS.chevronRight());
        avatarRow.append(aLab, renderAvatar(conv, 'is-mini'), aArr);
        avatarRow.addEventListener('click', openFriendAvatarSheet);
        g1.append(avatarRow);
        body.append(g1);

        const g2 = el('section', 'yuzi-wx-cell-group');
        const sendMsgBtn = btn('', 'yuzi-wx-profile-action');
        sendMsgBtn.append(WX_ICONS.tabChat(false));
        const sendLabel = el('span');
        sendLabel.textContent = conv.status === 'readonly' ? '查看聊天记录' : '发消息';
        sendMsgBtn.append(sendLabel);
        sendMsgBtn.addEventListener('click', () => {
            pageStack.pop();
            void openChat(conv.conversationId);
        });
        g2.append(sendMsgBtn);

        const callBtn = btn('', 'yuzi-wx-profile-action');
        callBtn.append(WX_ICONS.videoCall());
        const callLabel = el('span');
        callLabel.textContent = '音视频通话';
        callBtn.append(callLabel);
        callBtn.addEventListener('click', () => openActionSheet({
            title: `呼叫 ${conv.remark || conv.formalName || conv.title}`,
            items: [
                {
                    label: '语音通话',
                    onSelect: () => launchVoiceVideoCall({
                        hostEl: root,
                        platform: WECHAT_PLATFORM_ID,
                        scopeId: activeScopeId,
                        conversation: conv,
                        mode: 'voice',
                        avatarNode: renderAvatar(conv, 'is-lg'),
                        facade,
                        storyTime: stateData.context.storyTime,
                        onFinished: () => { void render(); },
                    }),
                },
                {
                    label: '视频通话',
                    onSelect: () => launchVoiceVideoCall({
                        hostEl: root,
                        platform: WECHAT_PLATFORM_ID,
                        scopeId: activeScopeId,
                        conversation: conv,
                        mode: 'video',
                        avatarNode: renderAvatar(conv, 'is-lg'),
                        facade,
                        storyTime: stateData.context.storyTime,
                        onFinished: () => { void render(); },
                    }),
                },
            ],
        }));
        g2.append(callBtn);

        if (conv.status !== 'readonly') {
            const removeBtn = btn('删除联系人', 'yuzi-wx-profile-action is-danger');
            removeBtn.addEventListener('click', () => {
                openDialog({
                    title: `将联系人“${conv.formalName}”删除，同时删除与该联系人的聊天记录？`,
                    confirmText: '删除',
                    danger: true,
                    onConfirm: async () => {
                        const res = await facade.intent.removePrivateFriend?.({ conversationId: conv.conversationId });
                        if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
                        pageStack.pop();
                        await render();
                    },
                });
            });
            g2.append(removeBtn);
        }
        body.append(g2);
        frag.append(body);
        return frag;
    }

    function renderChatInfoPage(pageInfo, stateData) {
        const conv = stateData.wechatConversations.find((c) => c.conversationId === pageInfo.conversationId)
            || stateData.allConversations.find((c) => c.conversationId === pageInfo.conversationId);
        if (!conv) { pageStack.pop(); return renderChatsTab(stateData); }
        const isGroup = conv.kind === 'group';
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader(isGroup ? `聊天信息(${asArray(conv.group?.members).length + 1})` : '聊天信息'));

        const body = el('main', 'yuzi-wx-body');
        const grid = el('section', 'yuzi-wx-member-grid');
        const members = isGroup
            ? [{ formalName: asText(stateData.context.user?.name) || '我', ...stateData.selfProfile, avatarUrl: stateData.context.user?.avatar }, ...asArray(conv.group?.members)]
            : [conv];
        members.forEach((m) => {
            const tile = el('div', 'yuzi-wx-member-tile');
            tile.append(renderAvatar(m));
            const nm = el('span', 'yuzi-wx-member-tile-name');
            nm.textContent = m.formalName || m.title || '成员';
            tile.append(nm);
            grid.append(tile);
        });
        const addTile = btn('', 'yuzi-wx-member-tile');
        const addBox = el('span', 'yuzi-wx-member-add-box');
        addBox.append(WX_ICONS.plus());
        const addName = el('span', 'yuzi-wx-member-tile-name');
        addName.textContent = '拉人建群';
        addTile.append(addBox, addName);
        addTile.addEventListener('click', () => { void openCreateGroupDialog(stateData.wechatConversations); });
        grid.append(addTile);
        body.append(grid);

        const g1 = el('section', 'yuzi-wx-cell-group');
        if (!isGroup) {
            const friendAvRow = btn('', 'yuzi-wx-cell is-flush', { 'data-wx-edit-friend-avatar': conv.conversationId });
            const faLab = el('span', 'yuzi-wx-cell-label');
            faLab.textContent = '更换对方头像';
            const faArr = el('span', 'yuzi-wx-cell-arrow');
            faArr.append(WX_ICONS.chevronRight());
            friendAvRow.append(faLab, renderAvatar(conv, 'is-mini'), faArr);
            friendAvRow.addEventListener('click', () => openProfileMediaSheet({
                title: `更换「${conv.remark || conv.formalName || conv.title}」的头像`,
                owner: 'private',
                conversationId: conv.conversationId,
                fieldName: 'avatarAssetId',
                mediaKind: 'avatar',
                library: 'avatar',
                currentAssetId: resolvePlatformAvatarAssetId(conv, WECHAT_PLATFORM_ID),
                currentUrl: conv.avatarUrl,
                hasOverride: hasPlatformAvatarOverride(conv, WECHAT_PLATFORM_ID),
            }));
            g1.append(friendAvRow);
        }

        const bgRow = btn('', 'yuzi-wx-cell is-flush', { 'data-wx-edit-chat-bg': conv.conversationId });
        const bgLab = el('span', 'yuzi-wx-cell-label');
        bgLab.textContent = '设置当前聊天背景';
        const bgArr = el('span', 'yuzi-wx-cell-arrow');
        bgArr.append(WX_ICONS.chevronRight());
        if (asText(conv.backgroundAssetId)) {
            const thumb = el('span', 'yuzi-wx-bg-thumb');
            const bgAsset = asText(conv.backgroundAssetId);
            const paintBgThumb = (url) => {
                if (!url || disposed || !thumb.isConnected) return;
                const img = el('img', '', { alt: '' });
                img.src = url;
                thumb.replaceChildren(img);
            };
            if (mediaUrls.has(bgAsset)) paintBgThumb(mediaUrls.get(bgAsset).url);
            else void loadMediaUrl(bgAsset).then(paintBgThumb);
            bgRow.append(bgLab, thumb, bgArr);
        } else {
            const bgVal = el('span', 'yuzi-wx-cell-value');
            bgVal.textContent = '默认';
            bgRow.append(bgLab, bgVal, bgArr);
        }
        bgRow.addEventListener('click', () => openProfileMediaSheet({
            title: '设置当前聊天背景',
            owner: isGroup ? 'group' : 'private',
            conversationId: conv.conversationId,
            fieldName: 'backgroundAssetId',
            mediaKind: 'background',
            library: 'chat-background',
            currentAssetId: conv.backgroundAssetId,
        }));
        g1.append(bgRow);

        const convPrefs = getConvPrefs(activeScopeId, conv.conversationId);
        const makePrefSwitch = (label, checked, onChange) => {
            const r = el('label', 'yuzi-wx-cell is-flush');
            const l = el('span', 'yuzi-wx-cell-label');
            l.textContent = label;
            const sw = el('span', 'yuzi-wx-switch');
            const inp = el('input', '', { type: 'checkbox' });
            inp.checked = checked;
            inp.addEventListener('change', () => onChange(inp.checked));
            sw.append(inp, el('span', 'yuzi-wx-switch-track'));
            r.append(l, sw);
            return r;
        };
        g1.append(
            makePrefSwitch('置顶聊天', convPrefs.pinned, (pinned) => {
                patchConvPrefs(activeScopeId, conv.conversationId, { pinned });
                showToast(pinned ? '已置顶聊天' : '已取消置顶');
            }),
            makePrefSwitch('消息免打扰', convPrefs.muted, (muted) => {
                patchConvPrefs(activeScopeId, conv.conversationId, { muted });
                void facade.intent.syncLiveStatusWorldbook?.({});
                showToast(muted ? '已开启免打扰' : '已关闭免打扰');
            }),
        );

        const wbRow = el('label', 'yuzi-wx-cell is-flush');
        const wbLab = el('span', 'yuzi-wx-cell-label');
        wbLab.textContent = '同步聊天记录到世界书';
        const wbSwitch = el('span', 'yuzi-wx-switch');
        const wbInput = el('input', '', { type: 'checkbox' });
        wbInput.checked = conv.injection?.enabled === true;
        wbInput.addEventListener('change', async () => {
            const res = await facade.intent.updateConversationWorldbookSettings?.({
                conversationId: conv.conversationId,
                settings: { enabled: wbInput.checked },
            });
            if (!res?.ok) showToast(res?.error?.message || '设置失败');
            else showToast(wbInput.checked ? '已开启世界书同步（微信渠道）' : '已关闭世界书同步');
        });
        wbSwitch.append(wbInput, el('span', 'yuzi-wx-switch-track'));
        wbRow.append(wbLab, wbSwitch);
        g1.append(wbRow);

        const moveRow = btn('', 'yuzi-wx-cell is-flush');
        const mLab = el('span', 'yuzi-wx-cell-label');
        mLab.textContent = '所属通讯软件';
        const mVal = el('span', 'yuzi-wx-cell-value');
        mVal.textContent = '微信（可迁移）';
        const mArr = el('span', 'yuzi-wx-cell-arrow');
        mArr.append(WX_ICONS.chevronRight());
        moveRow.append(mLab, mVal, mArr);
        moveRow.addEventListener('click', () => {
            openActionSheet({
                title: `把“${conv.title}”迁移到其他通讯软件`,
                items: [
                    {
                        label: '迁移到 LINE',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({
                                conversationId: conv.conversationId,
                                platform: LINE_PLATFORM_ID,
                            });
                            if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                            pageStack.length = 0;
                            showToast('已迁移到 LINE');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 WhatsApp',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({
                                conversationId: conv.conversationId,
                                platform: WHATSAPP_PLATFORM_ID,
                            });
                            if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                            pageStack.length = 0;
                            showToast('已迁移到 WhatsApp');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 KakaoTalk',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({
                                conversationId: conv.conversationId,
                                platform: KAKAOTALK_PLATFORM_ID,
                            });
                            if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                            pageStack.length = 0;
                            showToast('已迁移到 KakaoTalk');
                            await render();
                        },
                    },
                    {
                        label: '迁移到 QQ',
                        onSelect: async () => {
                            const res = await facade.intent.updateConversationPlatform?.({
                                conversationId: conv.conversationId,
                                platform: QQ_PLATFORM_ID,
                            });
                            if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                            pageStack.length = 0;
                            showToast('已迁移到 QQ');
                            await render();
                        },
                    },
                ],
            });
        });
        g1.append(moveRow);
        body.append(g1);

        const g2 = el('section', 'yuzi-wx-cell-group');
        const delAction = btn(isGroup ? '删除并退出' : '删除该聊天', 'yuzi-wx-profile-action is-danger');
        delAction.addEventListener('click', () => {
            openDialog({
                title: isGroup ? `确定退出并删除群聊“${conv.title}”？` : `确定删除与“${conv.title}”的聊天？`,
                confirmText: '确认',
                danger: true,
                onConfirm: async () => {
                    const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                    if (!res?.ok) throw new Error(res?.error?.message || '操作失败');
                    pageStack.length = 0;
                    await render();
                },
            });
        });
        g2.append(delAction);
        body.append(g2);

        frag.append(body);
        return frag;
    }

    function renderGroupsPage(stateData) {
        const frag = document.createDocumentFragment();
        const addBtn = btn('', 'yuzi-wx-header-btn', { 'aria-label': '发起群聊' });
        addBtn.append(WX_ICONS.plusCircle());
        addBtn.addEventListener('click', () => { void openCreateGroupDialog(stateData.wechatConversations); });
        frag.append(renderSubHeader('群聊', { rightBtn: addBtn }));

        const body = el('main', 'yuzi-wx-body');
        const groups = stateData.wechatConversations.filter((c) => c.kind === 'group' && c.status !== 'dissolved');
        if (!groups.length) {
            const empty = el('div', 'yuzi-wx-empty');
            empty.textContent = '还没有微信群聊\n点右上角「⊕」发起群聊';
            body.append(empty);
        } else {
            const g = el('section', 'yuzi-wx-cell-group');
            groups.forEach((conv) => {
                const row = btn('', 'yuzi-wx-cell');
                row.append(renderAvatar(conv, 'is-sm'));
                const lab = el('span', 'yuzi-wx-cell-label');
                lab.textContent = `${conv.title} (${asArray(conv.group?.members).length + 1})`;
                row.append(lab);
                row.addEventListener('click', () => {
                    pageStack.pop();
                    row.classList.add('is-tapped');
                void openChat(conv.conversationId);
                });
                g.append(row);
            });
            body.append(g);
        }
        frag.append(body);
        return frag;
    }

    async function renderServicesPage(stateData) {
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader('服务'));
        const body = el('main', 'yuzi-wx-body');

        const allTransferMessages = [];
        const recent = [];
        for (const conv of stateData.wechatConversations) {
            const msgRes = await facade.query.messages?.({ conversationId: conv.conversationId, limit: 50 });
            const items = asArray(msgRes?.page?.items || msgRes?.messages);
            for (const m of items) {
                if (m.type !== 'transfer') continue;
                allTransferMessages.push(m);
                recent.push({ conv, msg: m });
            }
        }
        const summary = summarizeTransfersByCurrency(
            allTransferMessages.filter((m) => m.senderType === 'self' || m.transfer?.status === 'accepted'),
            '人民币',
        );

        const payCard = el('section', 'yuzi-wx-pay-card');
        const s1 = el('div', 'yuzi-wx-pay-stat');
        s1.innerHTML = `<span class="yuzi-wx-pay-stat-label">微信累计收款</span><span class="yuzi-wx-pay-stat-val">${summary.receivedText}</span>`;
        const s2 = el('div', 'yuzi-wx-pay-stat');
        s2.innerHTML = `<span class="yuzi-wx-pay-stat-label">微信累计发出</span><span class="yuzi-wx-pay-stat-val">${summary.sentText}</span>`;
        payCard.append(s1, s2);
        body.append(payCard);

        const group = el('section', 'yuzi-wx-cell-group');
        if (!recent.length) {
            const empty = el('div', 'yuzi-wx-empty');
            empty.textContent = '暂无微信转账记录';
            group.append(empty);
        } else {
            recent.slice(-15).reverse().forEach(({ conv, msg }) => {
                const row = btn('', 'yuzi-wx-cell is-flush');
                const lab = el('span', 'yuzi-wx-cell-label');
                lab.textContent = `${msg.senderType === 'self' ? `转给 ${conv.title}` : `来自 ${conv.title}`} · ${asText(msg.transfer?.note) || '微信转账'}`;
                const val = el('span', 'yuzi-wx-cell-value');
                val.style.color = msg.senderType === 'self' ? 'var(--yuzi-wx-text)' : 'var(--yuzi-wx-green)';
                val.textContent = `${msg.senderType === 'self' ? '-' : '+'}${formatMoney(msg.transfer?.amount, msg.transfer?.currency)}`;
                row.append(lab, val);
                row.addEventListener('click', () => openTransferDetailSheet(conv, msg));
                group.append(row);
            });
        }
        body.append(group);
        frag.append(body);
        return frag;
    }

    function renderMomentsPage(stateData) {
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader('朋友圈'));
        const body = el('main', 'yuzi-wx-body is-surface');
        const selfName = asText(stateData.context.user?.name) || '我';
        const coverAssetId = resolvePlatformCoverAssetId(stateData.selfProfile, WECHAT_PLATFORM_ID);
        const cover = el('div', 'yuzi-wx-moments-cover', { 'data-wx-moments-cover': '1', title: '点击更换朋友圈封面' });
        const coverHint = el('span', 'yuzi-wx-moments-cover-hint');
        coverHint.textContent = '轻触更换封面';
        cover.append(coverHint);
        if (coverAssetId) {
            const paintCover = (url) => {
                if (!url || disposed || !cover.isConnected) return;
                cover.classList.add('has-cover-img');
                cover.style.backgroundImage = `url("${url}")`;
            };
            if (mediaUrls.has(coverAssetId)) paintCover(mediaUrls.get(coverAssetId).url);
            else void loadMediaUrl(coverAssetId).then(paintCover);
        }
        cover.addEventListener('click', () => openProfileMediaSheet({
            title: '更换朋友圈封面',
            owner: 'current',
            fieldName: 'profileBackgroundAssetId',
            mediaKind: 'profile-background',
            library: 'profile-background',
            currentAssetId: coverAssetId,
            hasOverride: hasPlatformCoverOverride(stateData.selfProfile, WECHAT_PLATFORM_ID),
        }));
        const me = el('div', 'yuzi-wx-moments-me');
        const name = el('span', 'yuzi-wx-moments-me-name');
        name.textContent = selfName;
        me.append(name, renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-lg'));
        cover.append(me);
        body.append(cover);
        const friends = stateData.wechatConversations.filter((c) => c.kind === 'private');
        body.append(buildSocialFeedStreamNode({
            hostEl: root,
            scopeId: activeScopeId,
            platform: WECHAT_PLATFORM_ID,
            selfName,
            friends,
            facade,
            storyTime: stateData.context.storyTime,
            getSettings,
            onPreviewImage: (src) => openImageLightbox(src),
            onToast: (msg) => showToast(msg),
            onMutated: () => { void render(); },
            onOpenSettings: () => openSettingsEntry('comm_worldbook'),
        }));
        frag.append(body);
        return frag;
    }

    function renderFavoritesPage() {
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader('收藏'));
        const body = el('main', 'yuzi-wx-body');
        const items = listBookmarks(activeScopeId, WECHAT_PLATFORM_ID);
        if (!items.length) {
            const empty = el('div', 'yuzi-wx-empty');
            empty.textContent = '暂无收藏内容\n聊天中长按或右键任意消息选择「收藏」即可保存';
            body.append(empty);
        } else {
            const list = el('div', 'yuzi-ux-list-card');
            items.forEach((item) => {
                const card = el('div', 'yuzi-ux-bookmark-item', { 'data-wx-bookmark-id': item.id });
                const meta = el('div', 'yuzi-ux-bookmark-meta');
                const who = el('span');
                who.textContent = `${item.senderName} · ${item.conversationTitle}`;
                const del = btn('移除', 'yuzi-ux-post-act is-danger');
                del.addEventListener('click', (e) => {
                    e.stopPropagation();
                    removeBookmarkById(activeScopeId, item.id);
                    showToast('已移除收藏');
                    void render();
                });
                meta.append(who, del);
                const txt = el('div', 'yuzi-ux-bookmark-text');
                txt.textContent = item.content;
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

    async function renderStickersPage() {
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader('我的表情'));
        const body = el('main', 'yuzi-wx-body is-surface');
        const res = await facade.query.stickers?.();
        const stickers = asArray(res?.stickers);
        if (!stickers.length) {
            const empty = el('div', 'yuzi-wx-empty');
            empty.textContent = '表情库暂时为空\n微信与 QQ 共用同一套表情贴图库';
            body.append(empty);
        } else {
            const wrap = el('div', 'yuzi-wx-drawer');
            wrap.style.borderTop = '0';
            const grid = el('div', 'yuzi-wx-emoji-grid');
            grid.style.maxBlockSize = 'none';
            stickers.forEach((st) => {
                const cell = el('div', 'yuzi-wx-emoji-cell');
                cell.textContent = asText(st.description) || '表情';
                void loadStickerUrl(st.stickerId).then((url) => {
                    if (!url || disposed || !cell.isConnected) return;
                    const img = el('img', '', { alt: asText(st.description) });
                    img.src = url;
                    cell.replaceChildren(img);
                });
                grid.append(cell);
            });
            wrap.append(grid);
            body.append(wrap);
        }
        frag.append(body);
        return frag;
    }

    function renderSettingsPage() {
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader('设置'));
        const body = el('main', 'yuzi-wx-body');

        const g1 = el('section', 'yuzi-wx-cell-group');
        const commRow = btn('', 'yuzi-wx-cell is-flush', { 'data-wx-open-comm-settings': '1' });
        const commLab = el('span', 'yuzi-wx-cell-label');
        commLab.textContent = '前往通讯与社交设置';
        const commArr = el('span', 'yuzi-wx-cell-arrow');
        commArr.append(WX_ICONS.chevronRight());
        commRow.append(commLab, commArr);
        commRow.addEventListener('click', () => openSettingsEntry('comm'));

        const proactiveRow = btn('', 'yuzi-wx-cell is-flush', { 'data-wx-manual-proactive': '1' });
        const pLab = el('span', 'yuzi-wx-cell-label');
        pLab.textContent = '手动刷新主动消息';
        const pArr = el('span', 'yuzi-wx-cell-arrow');
        pArr.append(WX_ICONS.chevronRight());
        proactiveRow.append(pLab, pArr);
        proactiveRow.addEventListener('click', async () => {
            proactiveRow.disabled = true;
            try {
                await triggerManualProactiveCycle(facade, (msg) => showToast(msg));
            } finally {
                if (proactiveRow.isConnected) proactiveRow.disabled = false;
            }
        });
        g1.append(commRow, proactiveRow);

        const tip = el('div', 'yuzi-wx-contacts-footer');
        tip.textContent = 'AI 接口、主动消息、拟真节奏、朋友圈与世界书清理、图片表情库已统一收拢至手机「设置 → 通讯与社交」，五端共用、改一处即同步。';
        body.append(g1, tip);
        frag.append(body);
        return frag;
    }

    function renderMeEditPage(stateData) {
        const frag = document.createDocumentFragment();
        frag.append(renderSubHeader('个人信息'));
        const body = el('main', 'yuzi-wx-body');
        const selfName = asText(stateData.context.user?.name) || '我';
        const group = el('section', 'yuzi-wx-cell-group');

        const makeInfoRow = (label, value, onClick = null) => {
            const row = onClick ? btn('', 'yuzi-wx-cell is-flush') : el('div', 'yuzi-wx-cell is-flush');
            const lab = el('span', 'yuzi-wx-cell-label');
            lab.textContent = label;
            const val = el('span', 'yuzi-wx-cell-value');
            val.textContent = value || '未设置';
            row.append(lab, val);
            if (onClick) {
                const arr = el('span', 'yuzi-wx-cell-arrow');
                arr.append(WX_ICONS.chevronRight());
                row.append(arr);
                row.addEventListener('click', onClick);
            }
            return row;
        };

        const selfAvatarRow = btn('', 'yuzi-wx-cell is-flush', { 'data-wx-edit-self-avatar': '1' });
        selfAvatarRow.style.paddingTop = '10px';
        selfAvatarRow.style.paddingBottom = '10px';
        const saLab = el('span', 'yuzi-wx-cell-label');
        saLab.textContent = '头像';
        const saArr = el('span', 'yuzi-wx-cell-arrow');
        saArr.append(WX_ICONS.chevronRight());
        selfAvatarRow.append(
            saLab,
            renderAvatar({
                formalName: selfName,
                ...stateData.selfProfile,
                avatarUrl: stateData.context.user?.avatar,
            }, 'is-me-edit'),
            saArr,
        );
        selfAvatarRow.addEventListener('click', () => openProfileMediaSheet({
            title: '更换我的头像',
            owner: 'current',
            fieldName: 'avatarAssetId',
            mediaKind: 'avatar',
            library: 'avatar',
            currentAssetId: resolvePlatformAvatarAssetId(stateData.selfProfile, WECHAT_PLATFORM_ID),
            currentUrl: stateData.context.user?.avatar,
            hasOverride: hasPlatformAvatarOverride(stateData.selfProfile, WECHAT_PLATFORM_ID),
        }));

        group.append(
            selfAvatarRow,
            makeInfoRow('名字', selfName),
            makeInfoRow('微信号', wxIdFor(selfName, 'self')),
            makeInfoRow('拍一拍', '双击头像触发'),
            makeInfoRow('个性签名', stateData.selfProfile.signature, () => {
                const input = el('input', 'yuzi-wx-dialog-input', { value: stateData.selfProfile.signature || '', placeholder: '填写个性签名' });
                openDialog({
                    title: '个性签名',
                    bodyEl: input,
                    confirmText: '保存',
                    onConfirm: async () => {
                        const res = await facade.intent.updateCurrentProfile?.({ profile: { signature: asText(input.value) } });
                        if (!res?.ok) throw new Error(res?.error?.message || '保存失败');
                        await render();
                    },
                });
            }),
        );
        body.append(group);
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
            const stateData = await fetchWeChatState();
            if (!isActive(token)) return;
            const themeMode = getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light';
            root.setAttribute('data-yuzi-phone-theme', themeMode);

            const current = topPage();
            let content;
            if (current?.type === 'chat') content = await renderChatPage(token, current, stateData);
            else if (current?.type === 'profile') content = renderProfilePage(current, stateData);
            else if (current?.type === 'chat-info') content = renderChatInfoPage(current, stateData);
            else if (current?.type === 'groups') content = renderGroupsPage(stateData);
            else if (current?.type === 'services') content = await renderServicesPage(stateData);
            else if (current?.type === 'moments') content = renderMomentsPage(stateData);
            else if (current?.type === 'favorites') content = renderFavoritesPage();
            else if (current?.type === 'stickers') content = await renderStickersPage();
            else if (current?.type === 'settings') content = renderSettingsPage(stateData);
            else if (current?.type === 'me-edit') content = renderMeEditPage(stateData);
            else if (activeTab === 'contacts') content = renderContactsTab(stateData);
            else if (activeTab === 'discover') content = renderDiscoverTab(stateData);
            else if (activeTab === 'me') content = renderMeTab(stateData);
            else content = renderChatsTab(stateData);

            if (!isActive(token)) return;
            const nextDepth = pageStack.length;
            const nextKey = currentSceneKey();

            // Clean any still-animating outgoing layer before committing new scene
            if (transitionTimer) {
                clearTimeout(transitionTimer);
                transitionTimer = null;
            }
            viewport.querySelectorAll('.yuzi-wx-scene.is-leaving').forEach((n) => n.remove());

            const oldScene = viewport.querySelector('.yuzi-wx-scene');
            if (oldScene && lastSceneKey) {
                const prevScrollEl = oldScene.querySelector('.yuzi-wx-body');
                if (prevScrollEl) sceneScrollTops.set(lastSceneKey, prevScrollEl.scrollTop);
            }

            const nextScene = el('div', 'yuzi-wx-scene', { 'data-wx-scene-key': nextKey });
            nextScene.append(content);

            // Real iOS WeChat navigation rule:
            // - Bottom 4-Tab switches (depth 0 -> 0) & in-place updates: INSTANT (0ms)
            // - Push into chat / profile / info / services / settings: Parallax slide right->left
            // - Pop back via '<' or left-edge swipe: Parallax slide left->right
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
                snap.className = 'yuzi-wx-scene';
                snap.setAttribute('aria-hidden', 'true');
                underlayStack.push(snap);
            } else if (nextDepth < lastNavDepth) {
                while (underlayStack.length > nextDepth) underlayStack.pop();
            }

            if (transitionMode === 'none') {
                viewport.replaceChildren(nextScene);
                if (current?.type === 'chat') {
                    const streamEl = nextScene.querySelector('.yuzi-wx-stream');
                    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight;
                } else if (nextKey === lastSceneKey && sceneScrollTops.has(nextKey)) {
                    const bodyEl = nextScene.querySelector('.yuzi-wx-body');
                    if (bodyEl) bodyEl.scrollTop = sceneScrollTops.get(nextKey);
                }
            } else {
                oldScene.classList.remove('is-push-in', 'is-pop-in');
                oldScene.classList.add('is-leaving', transitionMode === 'push' ? 'is-push-out' : 'is-pop-out');
                oldScene.setAttribute('aria-hidden', 'true');
                nextScene.classList.add(transitionMode === 'push' ? 'is-push-in' : 'is-pop-in');
                // Prepend keeps DOM queries targeting incoming scene immediately while CSS z-index stacks visually
                viewport.prepend(nextScene);

                if (current?.type === 'chat') {
                    const streamEl = nextScene.querySelector('.yuzi-wx-stream');
                    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight;
                } else if (transitionMode === 'pop' && sceneScrollTops.has(nextKey)) {
                    const bodyEl = nextScene.querySelector('.yuzi-wx-body');
                    if (bodyEl) bodyEl.scrollTop = sceneScrollTops.get(nextKey);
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
            if (!container) throw new TypeError('WeChat App mount requires a container');
            root = el('div', 'yuzi-wx-app', { 'data-yuzi-wx-app': '1' });
            viewport = el('div', 'yuzi-wx-viewport');
            // True iOS interactive finger-tracking left-edge swipe-back gesture!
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
                if (pageStack.length === 0 || e.button !== 0 || activeModal) return;
                const rect = viewport.getBoundingClientRect();
                if (e.clientX - rect.left <= 28 && rect.width > 0) {
                    const topScene = viewport.querySelector('.yuzi-wx-scene:not(.is-leaving)');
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
                        drag.underlay.className = 'yuzi-wx-scene is-drag-under';
                        viewport.append(drag.underlay);
                    }
                    drag.topScene.classList.add('is-drag-top');
                }
                drag.dx = dx;
                const progress = Math.min(1, dx / drag.width);
                drag.topScene.style.transform = `translate3d(${dx}px, 0, 0)`;
                if (drag.underlay) {
                    drag.underlay.style.transform = `translate3d(${(-28 * (1 - progress)).toFixed(2)}%, 0, 0)`;
                    drag.underlay.style.setProperty('--yuzi-wx-drag-scrim', (0.14 * (1 - progress)).toFixed(3));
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
                        state.underlay.style.setProperty('--yuzi-wx-drag-scrim', '0');
                    }
                    transitionTimer = setTimeout(() => {
                        state.underlay?.remove();
                        transitionTimer = null;
                        closeModals();
                        stopAudio();
                        activeDrawer = '';
                        skipNextTransition = true;
                        pageStack.pop();
                        void render();
                    }, 225);
                } else {
                    state.topScene.style.transform = 'translate3d(0, 0, 0)';
                    if (state.underlay) {
                        state.underlay.style.transform = 'translate3d(-28%, 0, 0)';
                        state.underlay.style.setProperty('--yuzi-wx-drag-scrim', '0.14');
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
            container.replaceChildren(root);
            unsubscribePacing?.();
            unsubscribePacing = subscribePacingUpdates(() => {
                if (!disposed && isCurrent() && isVisible()) void render();
            });
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = subscribePendingChatOpenTarget((target) => {
                if (disposed || target?.platform !== WECHAT_PLATFORM_ID || !target?.conversationId) return false;
                void openChat(target.conversationId);
                return true;
            });
            const pendingCid = consumePendingChatOpenTarget(WECHAT_PLATFORM_ID);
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
                await pages.load(current.conversationId, { retain: true });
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
            unsubscribePacing?.();
            unsubscribePacing = null;
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = null;
            settleReady(false);
            clearTimeout(toastTimer);
            clearTimeout(letterToastTimer);
            clearTimeout(transitionTimer);
            voiceController.destroy();
            imageGenController.destroy();
            closeModals();
            composerAutoHeight.dispose();
            releaseLeases();
            root?.remove();
            root = null;
            viewport = null;
        },
    });
}
