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
    openPlatformMessageActionSheet,
    openPlatformStickerSheet,
    openPlatformWorldbookSheet,
    stripCallIdSuffix,
} from './platform-chat-core.js';
import {
    composerAction,
    createComposerAutoHeightController,
    shouldSubmitComposerKey,
} from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import {
    getPhoneSettings,
    subscribePhoneSettingsUpdates,
} from '../../settings.js';
import { bindPhoneScrollGuards } from '../../phone-core/scroll-guards.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import {
    getConvPrefs,
    getConversationPresence,
    patchConvPrefs,
} from '../storage/ux-state-store.js';
import {
    getMessageReactions,
    toggleMessageReaction,
} from './client-store.js';
import {
    getSelfMessageReceiptState,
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
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import {
    showSettingsActionSheet,
    showSettingsSheet,
} from '../../settings-app/ui/settings-layer.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';
import { escapeHtml } from '../../utils/dom-escape.js';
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
} from './currency-utils.js';

const KT_GIFT_PRESETS = Object.freeze([
    { emoji: '☕', name: '星巴克冰美式兑换券', brand: 'Starbucks Gifticon', note: '提提神，别太累啦' },
    { emoji: '🍰', name: '圣水洞草莓提拉米苏礼券', brand: 'Seoul Bakery', note: '甜一点，心情会变好' },
    { emoji: '💐', name: '法式香槟玫瑰花束', brand: 'Kakao Flower', note: '送给今天的你' },
    { emoji: '🧴', name: 'Jo Malone 护手霜礼盒', brand: 'Beauty Gift', note: '随手给你挑的小礼物' },
    { emoji: '🍨', name: '哈根达斯双球兑换券', brand: 'Sweet Coupon', note: '降温解暑必备' },
    { emoji: '🎂', name: '限定纪念日奶油蛋糕', brand: 'Cake Shop', note: '值得庆祝的日子！' },
]);

const EDITABLE_MESSAGE_TYPES = new Set(['text', 'voice', 'image', 'video', 'sticker', 'transfer']);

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

function isVisibleConversation(conversation) {
    if (!conversation || conversation.assistantCharacterId) return false;
    if (normalizeMessagingPlatform(conversation.platform) !== KAKAOTALK_PLATFORM_ID) return false;
    if (conversation.kind === 'group') return conversation.hiddenFromMessages !== true;
    return conversation.kind === 'private'
        && conversation.status !== 'contact'
        && conversation.hiddenFromMessages !== true;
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
    video: () => svgIcon([
        { tag: 'rect', x: '3.5', y: '6.5', width: '12.5', height: '11', rx: '2.2' },
        { d: 'm16 10.2 4.5-2.6v8.8L16 13.8Z' },
    ]),
    menu: () => svgIcon([{ d: 'M4.5 7h15M4.5 12h15M4.5 17h15' }]),
    newChat: () => svgIcon([{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5Z' }, { d: 'M12 8.4v5.2M9.4 11h5.2' }]),
    addUser: () => svgIcon([{ tag: 'circle', cx: '9.5', cy: '8', r: '3.2' }, { d: 'M3.5 19.5c.7-3 3-4.8 6-4.8s5.3 1.8 6 4.8' }, { d: 'M18.5 8v5M16 10.5h5' }]),
    gear: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '3' }, { d: 'M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5' }]),
    plus: () => svgIcon([{ d: 'M12 5v14M5 12h14' }], { strokeWidth: '2.2' }),
    smiley: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.8' }, { tag: 'circle', cx: '9.2', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '14.8', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { d: 'M8.5 14.3a3.9 3.9 0 0 0 7 0' }]),
    sendUp: () => svgIcon([{ d: 'M12 18.5V6M6.5 11.5 12 6l5.5 5.5' }], { strokeWidth: '2.3' }),
    stop: () => svgIcon([{ tag: 'rect', x: '7', y: '7', width: '10', height: '10', rx: '2', fill: 'currentColor', stroke: 'none' }]),
    close: () => svgIcon([{ d: 'M6 6l12 12M18 6 6 18' }], { strokeWidth: '2.1' }),
    pin: () => svgIcon([{ d: 'M14.5 4.5 19.5 9.5l-2 2-2.2-.6-3.8 3.8.6 2.3-1.4 1.4-3.5-3.5L4 18l3.1-3.2-3.5-3.5 1.4-1.4 2.3.6 3.8-3.8-.6-2.2 2-2Z' }]),
    bellOff: () => svgIcon([{ d: 'M6.5 10a5.5 5.5 0 0 1 9.4-3.9M17.5 10c0 3 .8 4.6 1.4 5.4M4.8 15.8h10.8M10 19a2 2 0 0 0 4 0M4 4l16 16' }]),
    play: () => svgIcon([{ d: 'm8 6 10 6-10 6V6Z', fill: 'currentColor', stroke: 'none' }]),
    gallery: () => svgIcon([{ tag: 'rect', x: '3.5', y: '5.2', width: '17', height: '13.6', rx: '2.2' }, { tag: 'circle', cx: '8.4', cy: '9.6', r: '1.3' }, { d: 'm4.6 16.6 4.4-4.2 3.1 3 2.4-2.2 4.9 4.4' }]),
    mic: () => svgIcon([{ tag: 'rect', x: '9', y: '4', width: '6', height: '10', rx: '3' }, { d: 'M6 11.5a6 6 0 0 0 12 0M12 17.5v3M9 20.5h6' }]),
    wallet: () => svgIcon([{ tag: 'rect', x: '3.5', y: '6', width: '17', height: '12.5', rx: '2.4' }, { d: 'M15 10.2h5.5v4.2H15a2.1 2.1 0 0 1 0-4.2Z' }]),
    gift: () => svgIcon([{ tag: 'rect', x: '4', y: '10', width: '16', height: '10', rx: '2' }, { d: 'M12 10v10M4 10h16M7.5 10C6 10 5.5 7 8 7c2 0 4 3 4 3s2-3 4-3c2.5 0 2 3 .5 3' }]),
    calendar: () => svgIcon([
        { tag: 'rect', x: '4', y: '5.5', width: '16', height: '14.5', rx: '2.2' },
        { d: 'M8 3.5v3.5M16 3.5v3.5M4 10h16' },
    ]),
    chat: () => svgIcon([{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5Z' }]),
    edit: () => svgIcon([{ d: 'M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4L16.5 4.5Z' }]),
    reply: () => svgIcon([{ d: 'M9 7 4 12l5 5M4 12h10.5a5 5 0 0 1 5 5v1' }]),
    recall: () => svgIcon([{ d: 'M9 7 4 12l5 5' }, { d: 'M4 12h10a5.5 5.5 0 1 1-2.5 10.4' }]),
    copy: () => svgIcon([{ tag: 'rect', x: '8', y: '8', width: '11', height: '12', rx: '1.6' }, { d: 'M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15' }]),
    shareStory: () => svgIcon([
        { tag: 'rect', x: '6', y: '3.5', width: '12', height: '17', rx: '2.2' },
        { d: 'M10 17h4M9.5 8.5h5M9.5 11.5h3.5' },
    ]),
    multiSelect: () => svgIcon([
        { d: 'M4.5 7.5 6.3 9.3 9.5 6M12.5 7.5h7M4.5 12.5 6.3 14.3 9.5 11M12.5 12.5h7M4.5 17.5 6.3 19.3 9.5 16M12.5 17.5h7' },
    ]),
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

function extractDatePillLabel(storyTime) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(asText(storyTime));
    if (!m) return '';
    return `${m[1]}年 ${Number(m[2])}月 ${Number(m[3])}日`;
}

function parseMinutes(storyTime) {
    const m = asText(storyTime).match(/(\d{4}-\d{2}-\d{2})?\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const base = m[1] ? Math.floor(Date.parse(`${m[1]}T00:00:00Z`) / 60000) : 0;
    return base + Number(m[2]) * 60 + Number(m[3]);
}

function cleanMessageCopyText(msg) {
    if (!msg) return '';
    const gift = parseKtGiftMessage(msg.content);
    if (gift) return `[礼物] ${gift.title}${gift.note ? ` · ${gift.note}` : ''}`;
    if (msg.type === 'voice') return parseQQVoiceText(asText(msg.content)).displayText || asText(msg.content);
    if (msg.type === 'transfer') {
        const tf = asObject(msg.transfer);
        const amt = formatPlatformMoney(tf.amount, tf.currency, '韩元');
        const note = asText(tf.note);
        return [amt ? `KakaoPay 转账 ${amt}` : 'KakaoPay 转账', note].filter(Boolean).join(' · ');
    }
    return stripCallIdSuffix(asText(msg.content));
}

function formatMessageInlinePreview(msg) {
    if (!msg) return '';
    if (msg.type === 'recalled') return '撤回了一条消息';
    const gift = parseKtGiftMessage(msg.content);
    if (gift) return `[礼物] ${gift.title}`;
    const callInfo = parseCallBubbleMessage(msg.content);
    if (callInfo) return `[${callInfo.label} · ${callInfo.detail}]`;
    if (msg.type === 'voice') return '[语音]';
    if (msg.type === 'image') return '[照片]';
    if (msg.type === 'video') return '[视频]';
    if (msg.type === 'sticker') return '[表情包]';
    if (msg.type === 'transfer') return `[KakaoPay] ${formatPlatformMoney(msg.transfer?.amount, msg.transfer?.currency, '韩元')}`;
    return parseQQVoiceText(stripCallIdSuffix(asText(msg.content))).displayText;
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

    // Only interactive tabs can be active ('openchat' & 'shop' are pure 1:1 inert decor)
    let activeTab = 'chats'; // 'friends' | 'chats' | 'more'
    let chatFolder = 'all'; // 'all' | 'unread' | 'group'
    let searchQuery = '';
    const pageStack = []; // { type: 'chat' | 'room-menu', conversationId }
    let lastDepth = 0;
    let skipNextTransition = false;
    let transitionTimer = null;
    let renderScheduleTimer = null;
    const underlayCache = [];

    let activeScopeId = '';
    let unsubscribeNotifOpen = null;
    let unsubscribeSettings = null;
    let inChatSearchOpen = false;
    let inChatSearchQuery = '';
    const expandedVoiceIds = new Set();
    const drafts = new Map();
    const replyTargetByConv = new Map();
    let localSelfStatusFallback = '서울의 밤을 걷는 중 ✨';
    let openDrawer = ''; // '' | 'attach' | 'emoticon'
    let toastTimer = null;
    let toastNode = null;
    const activeLayerDisposers = new Set();
    const activeLayerElements = new Set();
    let openSwipeRow = null;
    let activeCallHandle = null;
    let pendingScrollRestore = null; // { conversationId, mode: 'anchor' | 'bottom' | 'keep', prevScrollHeight, prevScrollTop }

    const mediaCache = createPlatformMediaCache(facade);
    const activeChatCleanups = [];

    const composerAutoHeight = createComposerAutoHeightController();

    const topPage = () => pageStack[pageStack.length - 1] || null;
    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;
    const report = (err) => { try { onError(err); } catch {} };
    const getThemeMode = () => (getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light');

    function syncThemeMode() {
        if (!root || disposed) return;
        const themeMode = getThemeMode();
        root.setAttribute('data-yuzi-phone-theme', themeMode);
        for (const layerEl of activeLayerElements) {
            layerEl.setAttribute('data-yuzi-phone-theme', themeMode);
        }
    }

    function createScrollBody(extraClass = '') {
        const className = extraClass ? `yuzi-kt-body ${extraClass} phone-app-body` : 'yuzi-kt-body phone-app-body';
        const node = el('main', className);
        node.style.padding = extraClass.includes('is-grouped') ? '10px 16px 28px' : '0';
        node.style.color = 'var(--yuzi-kt-text)';
        return node;
    }

    function clearChatBindings() {
        while (activeChatCleanups.length) {
            const fn = activeChatCleanups.pop();
            try { fn?.(); } catch {}
        }
    }

    function scheduleRender() {
        if (disposed || !viewport || !isCurrent()) return;
        if (!isVisible()) {
            onDeferredRender();
            return;
        }
        if (renderScheduleTimer !== null) return;
        renderScheduleTimer = setTimeout(() => {
            renderScheduleTimer = null;
            if (!disposed && isCurrent() && isVisible()) void render();
        }, 16);
    }

    const session = createPlatformSessionController({
        facade,
        platform: KAKAOTALK_PLATFORM_ID,
        onRefresh: (event) => {
            if (disposed) return;
            if (event?.source === 'facade' && event?.reason === 'conversation-opened') return;
            scheduleRender();
        },
    });

    function showToast(message, isError = false) {
        const text = asText(message);
        if (disposed || !text) return;
        if (typeof shell?.showToast === 'function') {
            shell.showToast(text, Boolean(isError));
            return;
        }
        if (!root) return;
        toastNode?.remove();
        clearTimeout(toastTimer);
        toastNode = el('div', 'yuzi-kt-toast');
        toastNode.textContent = text;
        root.append(toastNode);
        toastTimer = setTimeout(() => { toastNode?.remove(); toastNode = null; }, 2200);
    }

    function trackOverlay(disposeFn) {
        if (typeof disposeFn !== 'function') return () => {};
        let released = false;
        const wrapped = () => {
            if (released) return;
            released = true;
            activeLayerDisposers.delete(wrapped);
            try {
                disposeFn();
            } catch { /* ignore overlay dispose errors */ }
        };
        activeLayerDisposers.add(wrapped);
        return wrapped;
    }

    function mountKakaoOverlay(element, { statusBarTone = '', closeOnEscape = true, onClose = null } = {}) {
        if (!element) return () => {};
        element.setAttribute('data-yuzi-phone-theme', getThemeMode());
        activeLayerElements.add(element);
        let untrack = () => {};
        const dispose = mountPlatformTemporaryOverlay(element, {
            layerClass: 'yuzi-kt-layer',
            fallbackHost: root,
            statusBarTone,
            closeOnEscape,
            onClose: () => {
                activeLayerElements.delete(element);
                untrack();
                onClose?.();
            },
        });
        const tracked = trackOverlay(dispose);
        untrack = () => {
            activeLayerDisposers.delete(tracked);
        };
        return tracked;
    }

    function hasActiveOverlay() {
        if (activeLayerElements.size > 0) return true;
        return Boolean(
            root?.querySelector?.('.yuzi-kt-layer')
            || (typeof document !== 'undefined' && document.querySelector?.('.yuzi-kt-layer')),
        );
    }

    function closeOverlays() {
        for (const dispose of [...activeLayerDisposers]) {
            dispose();
        }
        activeLayerDisposers.clear();
        activeLayerElements.clear();
        root?.removeAttribute('data-kt-cover-open');
    }

    function formatKakaoPreview(conv) {
        const raw = session.formatCleanPreview(conv, activeScopeId);
        if (!raw) return '';
        const cleaned = raw
            .replace(/\[礼物\]\s*[^|]+\|([^|]+)(?:\|.*)?$/u, '[礼物] $1');
        return cleaned.trim();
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
                mediaCache.bindMediaImage(cell, {
                    assetId: resolvePlatformAvatarAssetId(m, KAKAOTALK_PLATFORM_ID),
                    directUrl: asText(m?.avatarUrl),
                    alt: '',
                });
                box.append(cell);
            });
            return box;
        }
        const label = asText(entity?.title || entity?.formalName) || '?';
        const node = el('span', `yuzi-kt-avatar${sizeClass ? ` ${sizeClass}` : ''}`);
        node.style.background = avatarColorFor(label);
        node.textContent = initialChar(label);
        mediaCache.bindMediaImage(node, {
            assetId: resolvePlatformAvatarAssetId(entity, KAKAOTALK_PLATFORM_ID),
            directUrl: asText(entity?.avatarUrl),
            alt: '',
        });
        return node;
    }

    function pushPage(next) {
        closeOverlays();
        openDrawer = '';
        if (next?.type === 'chat') {
            inChatSearchOpen = false;
            inChatSearchQuery = '';
            pendingScrollRestore = { conversationId: next.conversationId, mode: 'bottom' };
        }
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
        inChatSearchOpen = false;
        inChatSearchQuery = '';
        pageStack.pop();
        void render();
    }

    function startPlatformCall(conv, mode, stateData) {
        if (!conv?.conversationId) return;
        if (conv.kind === 'group') {
            showToast('群聊暂不支持 1:1 通话');
            return;
        }
        closeOverlays();
        activeCallHandle?.dispose?.();
        activeCallHandle = openPlatformCall({
            facade,
            scopeId: activeScopeId,
            platform: KAKAOTALK_PLATFORM_ID,
            conversation: conv,
            hostEl: root,
            mode: mode === 'video' ? 'video' : 'voice',
            selfName: asText(stateData?.context?.user?.name) || '我',
            storyTime: asText(stateData?.context?.storyTime),
            renderAvatar: (target) => renderAvatar(target, 'is-profile'),
            onFinished: () => {
                activeCallHandle = null;
                void render();
            },
            onToast: showToast,
        });
    }

    function openCallChoiceSheet(conv, stateData) {
        if (!conv?.conversationId) return;
        if (conv.kind === 'group') {
            showToast('群聊暂不支持 1:1 通话');
            return;
        }
        closeOverlays();
        showSettingsActionSheet({
            title: `与 ${conv.title} 通话`,
            actions: [
                {
                    label: 'Voice Talk 语音通话',
                    onSelect: () => startPlatformCall(conv, 'voice', stateData),
                },
                {
                    label: 'Face Talk 视频通话',
                    onSelect: () => startPlatformCall(conv, 'video', stateData),
                },
            ],
        });
    }

    function openActionSheet({ title = '', items = [] }) {
        closeOverlays();
        const backdrop = el('div', 'yuzi-kt-sheet-backdrop');
        const mainCard = el('div', 'yuzi-kt-sheet-card');
        let close = () => {};
        if (title) {
            const hd = el('div', 'yuzi-kt-sheet-title');
            hd.textContent = title;
            mainCard.append(hd);
        }
        items.forEach((item) => {
            const b = btn(item.label, `yuzi-kt-sheet-btn${item.danger ? ' is-danger' : ''}`);
            b.addEventListener('click', () => {
                close();
                void Promise.resolve(item.onSelect?.()).catch(report);
            });
            mainCard.append(b);
        });
        const cancelCard = el('div', 'yuzi-kt-sheet-card');
        const cBtn = btn('取消', 'yuzi-kt-sheet-btn');
        cBtn.addEventListener('click', () => close());
        cancelCard.append(cBtn);
        backdrop.append(mainCard, cancelCard);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
        close = mountKakaoOverlay(backdrop, { closeOnEscape: true });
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
        let close = () => {};
        const actions = el('div', 'yuzi-kt-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-kt-dialog-btn');
        cancelBtn.addEventListener('click', () => close());
        const okBtn = btn(confirmText, `yuzi-kt-dialog-btn ${danger ? 'is-danger' : 'is-primary'}`);
        const submit = () => {
            const val = input ? asText(input.value) : true;
            close();
            void Promise.resolve(onConfirm?.(val)).catch(report);
        };
        okBtn.addEventListener('click', submit);
        if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        actions.append(cancelBtn, okBtn);
        dlg.append(body, actions);
        backdrop.append(dlg);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
        close = mountKakaoOverlay(backdrop, { closeOnEscape: true });
        input?.focus();
    }

    function openTransferDialog(conv, { title = 'KakaoPay 转账', onSent } = {}) {
        const isGroup = conv?.kind === 'group';
        const groupMembers = isGroup ? asArray(conv?.group?.members).filter((m) => asText(m?.personId)) : [];
        if (isGroup && !groupMembers.length) {
            showToast('该群聊暂无其他收款成员', true);
            return;
        }
        closeOverlays();
        const backdrop = el('div', 'yuzi-kt-dialog-backdrop');
        const dlg = el('div', 'yuzi-kt-dialog');
        const body = el('div', 'yuzi-kt-dialog-body');
        const h = el('h3', 'yuzi-kt-dialog-title');
        h.textContent = title;
        body.append(h);

        let recipientSelect = null;
        if (isGroup) {
            recipientSelect = el('select', 'yuzi-kt-dialog-input', {
                'aria-label': '选择收款人',
                'data-kt-transfer-recipient': '1',
            });
            groupMembers.forEach((member) => {
                const opt = document.createElement('option');
                opt.value = member.personId;
                opt.textContent = `收款人：${asText(member.formalName) || member.personId}`;
                recipientSelect.append(opt);
            });
            body.append(recipientSelect);
        }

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
        body.append(amountInput, currencyPicker.element, noteInput);

        let close = () => {};
        const actions = el('div', 'yuzi-kt-dialog-actions');
        const cancelBtn = btn('取消', 'yuzi-kt-dialog-btn');
        cancelBtn.addEventListener('click', () => close());
        const okBtn = btn('发送', 'yuzi-kt-dialog-btn is-primary');
        const submit = async () => {
            const val = asText(amountInput.value);
            if (!val || Number(val) <= 0) { showToast('请输入有效金额', true); return; }
            const recipientId = isGroup ? asText(recipientSelect?.value) : '';
            if (isGroup && !recipientId) { showToast('请选择群聊收款人', true); return; }
            const currency = currencyPicker.getCurrency();
            const note = asText(noteInput.value) || 'KakaoPay 转账';
            close();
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
                    return;
                }
                pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                await onSent?.();
            } catch (err) {
                report(err);
                showToast('转账发送失败', true);
            }
        };
        okBtn.addEventListener('click', () => { void submit(); });
        amountInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void submit(); });
        actions.append(cancelBtn, okBtn);
        dlg.append(body, actions);
        backdrop.append(dlg);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
        close = mountKakaoOverlay(backdrop, { closeOnEscape: true });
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

    async function openMediaPicker({ title, owner, conversationId = '', fieldName, mediaKind, library, currentAssetId = '', hasOverride = false }) {
        const applyAsset = async (assetId, scope = 'shared') => {
            const profile = buildScopedProfileAssetPatch({
                fieldName,
                assetId: asText(assetId),
                platform: KAKAOTALK_PLATFORM_ID,
                scope,
            });
            let res = null;
            if (owner === 'current') res = await facade.intent.updateCurrentProfile?.({ profile });
            else if (owner === 'private') res = await facade.intent.updatePrivateProfile?.({ conversationId, profile });
            else if (owner === 'group') res = await facade.intent.updateGroupProfile?.({ conversationId, profile });
            if (res && res.ok === false) {
                showToast(res?.error?.message || '更新失败');
                return;
            }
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
            closeOverlays();
            const closePicker = await openPlatformMediaLibraryPicker({
                facade,
                mediaCache,
                library,
                title: '从图片资料选择',
                layerClass: 'yuzi-kt-layer',
                dialogClass: 'yuzi-kt-dialog',
                gridClass: 'yuzi-kt-library-grid',
                itemClass: 'yuzi-kt-library-item',
                cancelClass: 'yuzi-kt-dialog-btn',
                selectedAssetId: currentAssetId,
                fallbackHost: root,
                onSelect: (assetId) => Promise.resolve(pickScopeAndApply(assetId)).catch(report),
                onToast: showToast,
            });
            if (typeof closePicker === 'function') {
                if (disposed) {
                    closePicker();
                    return;
                }
                trackOverlay(closePicker);
            }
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
                            showToast(err?.message || '上传失败');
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

    function openEditRemarkDialog(conv) {
        if (!conv?.conversationId || conv.kind === 'group') return;
        openPromptDialog({
            title: `修改「${conv.formalName || conv.title}」的备注`,
            placeholder: '留空则恢复使用原名',
            initialValue: asText(conv.remark),
            confirmText: '保存',
            onConfirm: async (val) => {
                const res = await facade.intent.updatePrivateProfile?.({
                    conversationId: conv.conversationId,
                    profile: { remark: val },
                });
                if (!res?.ok) {
                    showToast(res?.error?.message || '备注保存失败');
                    return;
                }
                showToast(val ? `备注已更新为「${val}」` : '已清除备注');
                await render();
            },
        });
    }

    // ---------- Iconic KakaoTalk Full-Screen Profile Card ----------
    function openFullProfileSheet({ isSelf = false, conv = null, stateData }) {
        closeOverlays();
        const name = isSelf ? (asText(stateData.context.user?.name) || '我') : conv.title;
        const selfSig = asText(stateData.selfProfile?.signature) || localSelfStatusFallback;
        const statusMsg = isSelf ? selfSig : (asText(conv.signature) || '오늘도 좋은 하루 보내세요 💛');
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
            mediaCache.bindBackgroundImage(sheet, coverAssetId);
        }

        let close = () => {};
        const top = el('div', 'yuzi-kt-profile-top');
        const closeBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '关闭资料卡', 'data-kt-profile-close': '1' });
        closeBtn.style.color = '#FFFFFF';
        closeBtn.append(KT_ICONS.close());
        closeBtn.addEventListener('click', () => close());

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
        const metaParts = [statusMsg];
        if (!isSelf && conv.remark && conv.formalName && conv.remark !== conv.formalName) {
            metaParts.unshift(`原名：${conv.formalName}`);
        }
        if (!isSelf && (conv.voice?.name || conv.voiceId)) {
            metaParts.push(`音色：${conv.voice?.name || '已绑定'}`);
        }
        st.textContent = metaParts.join(' · ');

        const acts = el('div', 'yuzi-kt-profile-actions');
        acts.style.rowGap = '14px';
        const makeAct = (label, icon, onClick, attrs = {}) => {
            const b = btn('', 'yuzi-kt-profile-act', attrs);
            b.append(icon, document.createTextNode(label));
            b.addEventListener('click', onClick);
            return b;
        };
        if (isSelf) {
            acts.append(
                makeAct('编辑状态', KT_ICONS.edit(), () => openPromptDialog({
                    title: '编辑状态消息',
                    placeholder: '输入状态消息…',
                    initialValue: selfSig,
                    confirmText: '保存',
                    onConfirm: async (val) => {
                        localSelfStatusFallback = val || localSelfStatusFallback;
                        const res = await facade.intent.updateCurrentProfile?.({ profile: { signature: val } });
                        if (res && res.ok === false) {
                            showToast(res?.error?.message || '状态保存失败');
                            return;
                        }
                        showToast('个人状态已更新');
                        await render();
                    },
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
                makeAct('更换封面', KT_ICONS.calendar(), () => openMediaPicker({
                    title: '更换我的个人主页封面',
                    owner: 'current',
                    fieldName: 'profileBackgroundAssetId',
                    mediaKind: 'profile-background',
                    library: 'profile-background',
                    currentAssetId: coverAssetId,
                    hasOverride: hasPlatformCoverOverride(stateData.selfProfile, KAKAOTALK_PLATFORM_ID),
                })),
            );
        } else {
            acts.append(
                makeAct('1:1 聊天', KT_ICONS.chat(), async () => {
                    closeOverlays();
                    if (conv.status === 'contact') {
                        await facade.intent.activatePrivateContact?.({ conversationId: conv.conversationId });
                    }
                    pushPage({ type: 'chat', conversationId: conv.conversationId });
                }),
                makeAct('语音/视频', KT_ICONS.phone(), () => openCallChoiceSheet(conv, stateData)),
                makeAct('改备注', KT_ICONS.edit(), () => openEditRemarkDialog(conv), { 'data-kt-profile-remark': '1' }),
                makeAct('绑定音色', KT_ICONS.mic(), () => {
                    closeOverlays();
                    void openPlatformContactVoicePicker({
                        facade,
                        personId: conv.personId,
                        currentVoiceId: conv.voiceId,
                        currentVoice: conv.voice,
                        onUpdated: () => render(),
                        onToast: showToast,
                    });
                }, { 'data-kt-profile-voice': '1' }),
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
                makeAct('送礼物', KT_ICONS.gift(), () => openGiftPickerSheet(conv)),
            );
        }

        bottom.append(avBtn, nm, st, acts);
        sheet.append(top, bottom);
        root?.setAttribute('data-kt-cover-open', '1');
        close = mountKakaoOverlay(sheet, {
            statusBarTone: 'light',
            closeOnEscape: true,
            onClose: () => {
                root?.removeAttribute('data-kt-cover-open');
            },
        });
    }

    // ---------- Long-Press / Right-Click Message Overlay (NEVER bound to single click!) ----------
    function openMessageOverlay(conv, msg, { visibleMessages = [], selfName = '我', resolvePersonName = null } = {}) {
        closeOverlays();
        const msgType = asText(msg?.type) || 'text';
        const isSystem = msg?.senderType === 'system' || msg?.senderId === '__system__' || msgType === 'system';
        const isRecalled = msgType === 'recalled';
        const isSelf = msg?.senderType === 'self' || msg?.senderId === '__self__';
        const isEditable = !isSystem && !isRecalled && EDITABLE_MESSAGE_TYPES.has(msgType);

        if (isRecalled || isSystem) {
            openPlatformMessageActionSheet({
                facade,
                scopeId: activeScopeId,
                platform: KAKAOTALK_PLATFORM_ID,
                conversation: conv,
                message: msg,
                allMessages: visibleMessages,
                selfName,
                resolvePersonName,
                container: root,
                onUpdated: () => render(),
                onToast: showToast,
            });
            return;
        }

        let close = () => {};
        const overlay = el('div', 'yuzi-kt-overlay', { 'data-kt-msg-overlay': '1' });
        const existingReacts = new Set(getMessageReactions(activeScopeId, msg.messageId));
        const reactBar = el('div', 'yuzi-kt-react-bar');
        KT_REACTIONS.forEach((em) => {
            const rb = btn(em, 'yuzi-kt-react-btn', { 'data-kt-react': em });
            if (existingReacts.has(em)) {
                rb.style.background = 'rgba(254, 229, 0, 0.34)';
            }
            rb.addEventListener('click', () => {
                toggleMessageReaction(activeScopeId, msg.messageId, em);
                close();
                void render();
            });
            reactBar.append(rb);
        });

        const menu = el('div', 'yuzi-kt-ctx-menu');
        const actions = [
            {
                label: '回复',
                icon: KT_ICONS.reply(),
                onSelect: () => {
                    replyTargetByConv.set(conv.conversationId, msg);
                    void render();
                },
            },
            {
                label: '复制',
                icon: KT_ICONS.copy(),
                onSelect: async () => {
                    const text = cleanMessageCopyText(msg);
                    if (!text) {
                        showToast('该消息无可复制文字');
                        return;
                    }
                    const ok = await copyTextToClipboard(text);
                    showToast(ok ? '已复制' : '复制失败', !ok);
                },
            },
        ];

        if (isEditable) {
            actions.push({
                label: msgType === 'transfer' ? '编辑转账备注' : '编辑',
                icon: KT_ICONS.edit(),
                onSelect: () => {
                    openPlatformEditMessageSheet({
                        facade,
                        conversation: conv,
                        message: msg,
                        container: root,
                        onUpdated: () => render(),
                        onToast: showToast,
                    });
                },
            });
        }

        if (isSelf) {
            actions.push({
                label: '撤回',
                icon: KT_ICONS.recall(),
                onSelect: async () => {
                    const res = await session.recallMessage(conv.conversationId, msg.messageId);
                    if (!res?.ok) {
                        showToast(res?.error?.message || '撤回失败');
                        return;
                    }
                    showToast('已撤回消息');
                    await render();
                },
            });
        }

        actions.push(
            {
                label: '给正文角色看',
                icon: KT_ICONS.shareStory(),
                onSelect: () => showChatMessagesToStory({
                    platform: KAKAOTALK_PLATFORM_ID,
                    conversation: conv,
                    messages: [msg],
                    selfName,
                    scopeId: activeScopeId,
                    resolvePersonName,
                    onToast: showToast,
                }),
            },
            {
                label: '多选给正文看',
                icon: KT_ICONS.multiSelect(),
                onSelect: () => openShowToStoryMultiPicker({
                    platform: KAKAOTALK_PLATFORM_ID,
                    conversation: conv,
                    allMessages: visibleMessages,
                    initialMessageId: msg.messageId,
                    selfName,
                    scopeId: activeScopeId,
                    resolvePersonName,
                    container: root,
                    onToast: showToast,
                }),
            },
            {
                label: '删除',
                icon: KT_ICONS.trash(),
                danger: true,
                onSelect: () => {
                    if (!root) return;
                    showConfirmDialog(
                        root,
                        '删除消息',
                        '确定删除这条消息吗？删除后无法恢复。',
                        async () => {
                            const res = await session.deleteMessages(conv.conversationId, [msg.messageId]);
                            if (!res?.ok) {
                                showToast(res?.error?.message || '删除消息失败');
                                return;
                            }
                            showToast('已删除消息');
                            await render();
                        },
                        '删除',
                        '取消',
                    );
                },
            },
        );

        actions.forEach((act) => {
            const it = btn('', `yuzi-kt-ctx-item${act.danger ? ' is-danger' : ''}`);
            const lb = el('span');
            lb.textContent = act.label;
            it.append(lb, act.icon);
            it.addEventListener('click', () => {
                close();
                void Promise.resolve(act.onSelect()).catch(report);
            });
            menu.append(it);
        });

        overlay.append(reactBar, menu);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
        close = mountKakaoOverlay(overlay, { closeOnEscape: true });
    }

    async function fetchKakaoState() {
        const state = await session.loadState();
        if (state.scopeId) activeScopeId = state.scopeId;
        const conversations = asArray(state.conversations).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === KAKAOTALK_PLATFORM_ID && !c.assistantCharacterId,
        );
        const allFriends = asArray(state.allFriends).filter(
            (c) => normalizeMessagingPlatform(c?.platform) === KAKAOTALK_PLATFORM_ID && !c.assistantCharacterId,
        );
        const unreadTotal = conversations
            .filter(isVisibleConversation)
            .reduce((sum, c) => sum + (Number(c.unreadCount) || 0), 0);
        return {
            context: state.context,
            conversations,
            allFriends,
            unreadTotal,
            selfProfile: state.currentProfile,
            globalSettings: state.globalSettings,
        };
    }

    function openAddPrivateFriendDialog() {
        openPromptDialog({
            title: '添加 KakaoTalk 好友',
            placeholder: '输入好友姓名（如 金智恩 / 민지）',
            confirmText: '添加',
            onConfirm: async (name) => {
                if (!name) return;
                const res = await addOrMigratePrivateContact({
                    facade,
                    name,
                    targetPlatform: KAKAOTALK_PLATFORM_ID,
                    container: root,
                    onToast: showToast,
                });
                if (res?.cancelled) return;
                if (!res?.ok) {
                    showToast(res?.error?.message || '添加失败', true);
                    return;
                }
                showToast(res.migrated ? `已将“${name}”迁移到KakaoTalk` : `已添加“${name}”`);
                await render();
            },
        });
    }

    function openCreateGroupDialog(stateData) {
        const friends = asArray(stateData.allFriends).filter((c) => (
            normalizeMessagingPlatform(c?.platform) === KAKAOTALK_PLATFORM_ID
            && c.kind === 'private'
            && !c.assistantCharacterId
            && asText(c.personId)
        ));
        if (friends.length < 2) {
            showToast('至少需要 2 位 KakaoTalk 好友才能建群');
            return;
        }
        closeOverlays();
        const selectedIds = new Set();

        const rowsHtml = friends.map((friend, idx) => {
            const sub = friend.remark && friend.formalName && friend.remark !== friend.formalName
                ? `<span class="phone-ios-row-sub">${escapeHtml(friend.formalName)}</span>`
                : '';
            return `
                <label class="phone-ios-row is-tappable" data-kt-grp-row="${idx}">
                    <input type="checkbox" class="yuzi-ux-checkbox" data-kt-grp-member="${idx}" />
                    <span class="phone-ios-row-label">
                        <span>${escapeHtml(friend.title || friend.formalName || friend.personId)}</span>
                        ${sub}
                    </span>
                </label>
            `;
        }).join('');

        const bodyHtml = `
            <h3 class="phone-ios-group-header">群聊名称</h3>
            <div class="phone-ios-group">
                <label class="phone-ios-row is-block">
                    <input type="text" class="phone-ios-field" data-kt-grp-name="1" maxlength="120" placeholder="输入群聊名称（如：首尔周末小队）" />
                </label>
            </div>
            <h3 class="phone-ios-group-header" data-kt-grp-count="1">勾选群成员（已选 0 人，至少选择 2 位好友）</h3>
            <div class="phone-ios-group is-scrollable">
                ${rowsHtml}
            </div>
            <div class="phone-ios-group">
                <button type="button" class="phone-ios-row is-action" data-kt-grp-submit="1" disabled>创建群聊</button>
            </div>
        `;

        const sheet = showSettingsSheet({
            title: '新建 KakaoTalk 群聊',
            subtitle: '可勾选任意 2 位及以上的本平台好友',
            doneText: '取消',
            className: 'phone-settings-page',
            bodyHtml,
            container: root,
        });
        if (!sheet) return;

        const nameInput = sheet.overlay.querySelector('[data-kt-grp-name="1"]');
        const countEl = sheet.overlay.querySelector('[data-kt-grp-count="1"]');
        const submitBtn = sheet.overlay.querySelector('[data-kt-grp-submit="1"]');
        const checkboxes = [...sheet.overlay.querySelectorAll('[data-kt-grp-member]')];
        let submitting = false;

        const syncForm = () => {
            if (countEl) {
                countEl.textContent = `勾选群成员（已选 ${selectedIds.size} 人，至少选择 2 位好友）`;
            }
            if (submitBtn) {
                const readyToSubmit = !submitting && asText(nameInput?.value).length > 0 && selectedIds.size >= 2;
                submitBtn.disabled = !readyToSubmit;
                submitBtn.textContent = submitting
                    ? '创建中…'
                    : (selectedIds.size >= 2 ? `创建群聊（${selectedIds.size} 位好友）` : '创建群聊');
            }
        };

        checkboxes.forEach((cb) => {
            sheet.bind(cb, 'change', () => {
                const friend = friends[Number(cb.getAttribute('data-kt-grp-member'))];
                if (!friend?.personId) return;
                if (cb.checked) selectedIds.add(friend.personId);
                else selectedIds.delete(friend.personId);
                syncForm();
            });
        });

        sheet.bind(nameInput, 'input', syncForm);
        sheet.bind(submitBtn, 'click', async () => {
            const name = asText(nameInput?.value);
            if (!name) { showToast('请输入群聊名称'); return; }
            if (selectedIds.size < 2) { showToast('请至少勾选 2 位好友'); return; }
            submitting = true;
            syncForm();
            try {
                const res = await facade.intent.createGroupConversation?.({
                    name,
                    memberIds: [...selectedIds],
                    platform: KAKAOTALK_PLATFORM_ID,
                });
                if (!res?.ok) {
                    submitting = false;
                    syncForm();
                    showToast(res?.error?.message || '创建群聊失败');
                    return;
                }
                sheet.close();
                showToast(`已创建群聊“${name}”`);
                const createdCid = asText(res.result?.conversation?.conversationId);
                if (createdCid) {
                    activeTab = 'chats';
                    pageStack.length = 0;
                    pushPage({ type: 'chat', conversationId: createdCid });
                } else {
                    await render();
                }
            } catch (err) {
                submitting = false;
                syncForm();
                report(err);
                showToast('创建群聊失败');
            }
        });

        syncForm();
        setTimeout(() => nameInput?.focus?.(), 60);
    }

    function openGiftPickerSheet(conv) {
        const isGroup = conv?.kind === 'group';
        const sendGift = async (emoji, title, note) => {
            const res = await session.sendText(conv.conversationId, `[礼物] ${emoji}|${title}|${note}`, { isGroup });
            if (!res?.ok) {
                showToast(res?.error?.message || '礼物送出失败');
                return;
            }
            showToast(`已送出「${title}」`);
            pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
            if (topPage()?.conversationId !== conv.conversationId) {
                pushPage({ type: 'chat', conversationId: conv.conversationId });
            } else {
                await render();
            }
        };

        openActionSheet({
            title: `给 ${conv.title} 送一份 Kakao 礼物券`,
            items: [
                ...KT_GIFT_PRESETS.map((g) => ({
                    label: `${g.emoji} ${g.name}`,
                    onSelect: () => sendGift(g.emoji, g.name, g.note),
                })),
                {
                    label: '🎁 自定义礼物券名称…',
                    onSelect: () => openPromptDialog({
                        title: `自定义送给 ${conv.title} 的礼物`,
                        placeholder: '如：银座限定香水礼盒',
                        confirmText: '送出礼物',
                        onConfirm: (val) => {
                            if (!val) return;
                            return sendGift('🎁', val, '心意满满的一份礼物');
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
                { label: '创建群聊（勾选好友）', onSelect: () => openCreateGroupDialog(stateData) },
            ],
        });
    }

    function renderBottomTabBar(unreadTotal) {
        const bar = el('nav', 'yuzi-kt-tabbar', { 'data-phone-bottom-bar': '', 'aria-label': 'KakaoTalk 导航' });
        const tabs = [
            { id: 'friends', label: '好友', icon: KT_ICONS.tabFriends, inert: false },
            { id: 'chats', label: '聊天', icon: KT_ICONS.tabChats, badge: unreadTotal, inert: false },
            // 开放聊天 & 购物：纯静态 1:1 装饰，点击无任何反应
            { id: 'openchat', label: '开放聊天', icon: KT_ICONS.tabOpenChat, inert: true },
            { id: 'shop', label: '购物', icon: KT_ICONS.tabShop, inert: true },
            { id: 'more', label: '更多', icon: KT_ICONS.tabMore, inert: false },
        ];
        tabs.forEach((tItem) => {
            const active = !tItem.inert && activeTab === tItem.id;
            const cls = `yuzi-kt-tab-btn${active ? ' is-active' : ''}${tItem.inert ? ' is-inert-decor' : ''}`;
            const b = btn('', cls, {
                'data-kt-tab': tItem.id,
                ...(tItem.inert ? { 'aria-disabled': 'true', tabindex: '-1' } : {}),
            });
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

        const body = createScrollBody();
        const selfName = asText(stateData.context.user?.name) || '我';
        const selfSig = asText(stateData.selfProfile?.signature) || localSelfStatusFallback;

        // My Profile row (opens full-screen Kakao profile!)
        const myRow = btn('', 'yuzi-kt-friend-row', { 'data-kt-self-profile': '1' });
        const myMain = el('div', 'yuzi-kt-row-main');
        const myNm = el('div', 'yuzi-kt-row-name');
        myNm.style.fontSize = '16.5px';
        myNm.textContent = selfName;
        const mySt = el('div', 'yuzi-kt-row-preview');
        mySt.textContent = selfSig;
        myMain.append(myNm, mySt);
        const myMusic = el('span', 'yuzi-kt-music-pill');
        myMusic.innerHTML = `<span>▶</span> ${escapeHtml(KT_MUSIC_PRESETS[0].split(' - ')[0])}`;
        myRow.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-self'), myMain, myMusic);
        myRow.addEventListener('click', () => openFullProfileSheet({ isSelf: true, stateData }));
        body.append(myRow, el('div', 'yuzi-kt-divider'));

        const friends = stateData.allFriends;
        const sec = el('div', 'yuzi-kt-sec-label');
        sec.textContent = `好友 ${friends.length}`;
        body.append(sec);

        if (!friends.length) {
            const empty = el('div', 'yuzi-kt-empty');
            empty.textContent = '暂无 KakaoTalk 好友\n点击右上角添加好友';
            body.append(empty);
        } else {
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
                pill.innerHTML = `<span>▶</span> ${escapeHtml(track.split(' - ')[0])}`;
                row.append(renderAvatar(f, 'is-friend'), main, pill);
                row.addEventListener('click', () => openFullProfileSheet({ isSelf: false, conv: f, stateData }));
                body.append(row);
            });
        }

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

        const visibleConvs = stateData.conversations.filter(isVisibleConversation);
        const unreadRooms = visibleConvs.filter((c) => (Number(c.unreadCount) || 0) > 0).length;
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

        const body = createScrollBody();
        const paintList = () => {
            body.replaceChildren();
            const q = asText(searchQuery).toLowerCase();
            let list = [...visibleConvs];
            if (chatFolder === 'unread') list = list.filter((c) => (Number(c.unreadCount) || 0) > 0);
            else if (chatFolder === 'group') list = list.filter((c) => c.kind === 'group');
            if (q) {
                list = list.filter((c) => (
                    asText(c.title).toLowerCase().includes(q)
                    || formatKakaoPreview(c).toLowerCase().includes(q)
                ));
            }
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
                    showToast(prefs.muted ? '已开启消息提醒' : '已开启消息免打扰');
                    void render();
                });
                const delBtn = btn('退出', 'yuzi-kt-swipe-btn is-delete');
                delBtn.addEventListener('click', () => {
                    if (!root) return;
                    showConfirmDialog(
                        root,
                        `退出“${conv.title}”聊天室？`,
                        conv.kind === 'group'
                            ? '将清空本群聊聊天记录（群聊关系保留）。确定继续吗？'
                            : '将清空聊天记录并从列表移除（好友关系保留）。确定继续吗？',
                        async () => {
                            const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                            if (!res?.ok) {
                                showToast(res?.error?.message || '退出聊天室失败');
                                return;
                            }
                            showToast('已退出聊天室');
                            await render();
                        },
                        '退出',
                        '取消',
                    );
                });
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
                    cnt.textContent = String(asArray(conv.group?.members).length + (conv.group?.selfExited ? 0 : 1));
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
                    mi.setAttribute('data-kt-muted-icon', '1');
                    tGrp.append(mi);
                }
                const tm = el('span', 'yuzi-kt-row-time');
                tm.textContent = formatKoreanTime(conv.lastMessage?.storyTime);
                top.append(tGrp, tm);

                const bottom = el('div', 'yuzi-kt-row-bottom');
                const pv = el('span', 'yuzi-kt-row-preview');
                pv.textContent = conv.request?.phase === 'running'
                    ? '正在输入…'
                    : (formatKakaoPreview(conv) || '开始聊天');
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

    // ---------- TAB 5: 更多 (More — Pure Static 1:1 Decor for Kakao Pay & Shop Grid + Real Profile & Settings) ----------
    function renderMoreTab(stateData) {
        const frag = document.createDocumentFragment();
        const header = el('header', 'yuzi-kt-header');
        const h1 = el('h1', 'yuzi-kt-big-title');
        h1.textContent = '更多';
        header.append(h1, el('div'));

        const body = createScrollBody();
        const selfName = asText(stateData.context.user?.name) || '我';
        const selfSig = asText(stateData.selfProfile?.signature) || localSelfStatusFallback;

        // Functional self profile header row
        const myRow = btn('', 'yuzi-kt-friend-row', { 'data-kt-more-profile': '1' });
        const myMain = el('div', 'yuzi-kt-row-main');
        const myNm = el('div', 'yuzi-kt-row-name');
        myNm.textContent = selfName;
        const mySt = el('div', 'yuzi-kt-row-preview');
        mySt.textContent = selfSig;
        myMain.append(myNm, mySt);
        const editBadge = el('span', 'yuzi-kt-cell-val');
        editBadge.textContent = '编辑资料 ›';
        myRow.append(renderAvatar({
            formalName: selfName,
            ...stateData.selfProfile,
            avatarUrl: stateData.context.user?.avatar,
        }, 'is-friend'), myMain, editBadge);
        myRow.addEventListener('click', () => openFullProfileSheet({ isSelf: true, stateData }));

        // Pure static 1:1 decor Kakao Pay banner (inert — zero click handlers)
        const pay = el('section', 'yuzi-kt-pay-banner is-inert-decor', {
            'data-kt-pay-decor': '1',
            'aria-disabled': 'true',
        });
        const pTop = el('div', 'yuzi-kt-pay-top');
        const logo = el('span', 'yuzi-kt-pay-logo');
        logo.textContent = '💬 pay';
        const bal = el('span', 'yuzi-kt-pay-bal');
        bal.textContent = '₩ 128,500';
        pTop.append(logo, bal);
        const links = el('div', 'yuzi-kt-pay-links');
        ['转账', '付款', '资产'].forEach((label) => {
            const sp = el('span', 'is-inert-decor');
            sp.textContent = label;
            links.append(sp);
        });
        pay.append(pTop, links);

        // Pure static 1:1 decor quick service grid (inert — zero click handlers)
        const grid = el('div', 'yuzi-kt-more-grid');
        [
            { label: '送礼商店', icon: KT_ICONS.gift() },
            { label: '表情商店', icon: KT_ICONS.smiley() },
            { label: '购物', icon: KT_ICONS.tabShop(false) },
            { label: '日历', icon: KT_ICONS.calendar() },
        ].forEach((tile) => {
            const tileEl = el('div', 'yuzi-kt-more-tile is-inert-decor', {
                'aria-disabled': 'true',
                'data-kt-more-decor-tile': tile.label,
            });
            tileEl.append(tile.icon, document.createTextNode(tile.label));
            grid.append(tileEl);
        });

        // Real settings entry & profile editing
        const setWrap = el('div', '');
        setWrap.style.padding = '0 16px 24px';
        const card = el('section', 'yuzi-kt-card-group');
        card.style.border = '1px solid var(--yuzi-kt-separator)';

        const profBtn = btn('', 'yuzi-kt-cell', { 'data-kt-more-edit-profile': '1' });
        const profLb = el('span', 'yuzi-kt-cell-label');
        profLb.textContent = '编辑个人资料与封面 ›';
        profBtn.append(profLb);
        profBtn.addEventListener('click', () => openFullProfileSheet({ isSelf: true, stateData }));

        const commBtn = btn('', 'yuzi-kt-cell', { 'data-kt-open-comm-settings': '1' });
        const commLb = el('span', 'yuzi-kt-cell-label');
        commLb.textContent = '前往 QQ、微信设置 ›';
        commBtn.append(commLb);
        commBtn.addEventListener('click', () => openSettingsEntry('comm'));

        card.append(profBtn, commBtn);
        setWrap.append(card);

        body.append(myRow, pay, grid, setWrap);
        frag.append(header, body, renderBottomTabBar(stateData.unreadTotal));
        return frag;
    }

    // ---------- CHAT ROOM (1:1 iOS 26 KakaoTalk!) ----------
    async function renderChatPage(token, page, stateData) {
        let conv = stateData.conversations.find((c) => c.conversationId === page.conversationId) || null;
        if (!conv) {
            const fetched = (await facade.query.conversation?.({ conversationId: page.conversationId }))?.conversation;
            if (fetched && !fetched.assistantCharacterId && normalizeMessagingPlatform(fetched.platform) === KAKAOTALK_PLATFORM_ID) {
                conv = fetched;
            }
        }
        if (!conv) { pageStack.pop(); return renderChatsTab(stateData); }

        const loadedPage = await session.loadMessages(conv.conversationId, { retain: true });
        if (!isActive(token)) return document.createDocumentFragment();
        const pageData = loadedPage || session.getPage(conv.conversationId);
        const visibleMessages = session.getVisibleMessages(conv.conversationId);
        const isGroup = conv.kind === 'group';
        const selfName = asText(stateData.context.user?.name) || '我';
        const memberMap = new Map(asArray(conv.group?.members).map((m) => [m.personId, m]));
        const resolvePersonName = (personId) => {
            const pid = asText(personId);
            if (!pid) return '';
            const member = memberMap.get(pid);
            if (member?.formalName) return member.formalName;
            if (!isGroup && conv.personId === pid) return conv.title;
            return '';
        };

        const bgPreset = KT_BG_PRESETS.find((p) => p.id === (getConvPrefs(activeScopeId, conv.conversationId).ktBgId || 'slate')) || KT_BG_PRESETS[0];
        const canvas = el('div', `yuzi-kt-chat-canvas${bgPreset.cls ? ` ${bgPreset.cls}` : ''}`);
        if (asText(conv.backgroundAssetId)) {
            const bgImg = el('img', 'yuzi-kt-chat-custom-bg', { alt: '' });
            mediaCache.bindBackgroundImage(bgImg, asText(conv.backgroundAssetId));
            canvas.append(bgImg);
        }

        // iOS 26 Liquid Glass Floating Pill Header (Search / Call [Voice+Video] / Menu)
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
            cnt.textContent = String(asArray(conv.group?.members).length + (conv.group?.selfExited ? 0 : 1));
            titleWrap.append(cnt);
        }

        const pill = el('div', 'yuzi-kt-glass-pill');
        const searchBtn = btn('', 'yuzi-kt-glass-pill-btn', { 'aria-label': '搜索聊天记录', 'data-kt-search-toggle': '1' });
        searchBtn.append(KT_ICONS.search());
        searchBtn.addEventListener('click', () => {
            inChatSearchOpen = !inChatSearchOpen;
            if (!inChatSearchOpen) inChatSearchQuery = '';
            void render();
        });
        const callBtn = btn('', 'yuzi-kt-glass-pill-btn', { 'aria-label': '语音 / 视频通话', 'data-kt-call-btn': '1' });
        callBtn.append(KT_ICONS.phone());
        callBtn.addEventListener('click', () => openCallChoiceSheet(conv, stateData));
        const menuBtn = btn('', 'yuzi-kt-glass-pill-btn', { 'aria-label': '聊天室菜单', 'data-kt-room-menu': conv.conversationId });
        menuBtn.append(KT_ICONS.menu());
        menuBtn.addEventListener('click', () => pushPage({ type: 'room-menu', conversationId: conv.conversationId }));
        pill.append(searchBtn, callBtn, menuBtn);
        header.append(backBtn, titleWrap, pill);

        // Message Stream
        const stream = el('section', 'yuzi-kt-stream phone-app-body', { 'data-kt-stream': conv.conversationId });
        stream.style.padding = '6px 12px 12px';
        stream.style.color = 'var(--yuzi-kt-text)';
        stream.style.background = 'transparent';

        // True upward historical pagination trigger
        if (pageData?.hasMore) {
            const loadOlderBtn = btn('加载更早消息…', 'yuzi-pf-load-older', { 'data-kt-load-older': '1' });
            loadOlderBtn.addEventListener('click', async () => {
                if (loadOlderBtn.disabled) return;
                loadOlderBtn.disabled = true;
                loadOlderBtn.classList.add('is-loading');
                loadOlderBtn.textContent = '加载中…';
                const prevScrollHeight = stream.scrollHeight;
                const prevScrollTop = stream.scrollTop;
                try {
                    const nextPage = await session.loadMessages(conv.conversationId, { prepend: true });
                    if (!disposed && nextPage) {
                        pendingScrollRestore = {
                            conversationId: conv.conversationId,
                            mode: 'anchor',
                            prevScrollHeight,
                            prevScrollTop,
                        };
                        await render();
                    }
                } catch (err) {
                    report(err);
                    loadOlderBtn.disabled = false;
                    loadOlderBtn.classList.remove('is-loading');
                    loadOlderBtn.textContent = '加载更早消息…';
                }
            });
            stream.append(loadOlderBtn);
        }

        // Bind upward infinite scroll on stream top
        const unbindScroll = session.bindInfiniteScrollTop(stream, conv.conversationId, (_nextPage, info) => {
            pendingScrollRestore = {
                conversationId: conv.conversationId,
                mode: 'anchor',
                prevScrollHeight: info.prevScrollHeight,
                prevScrollTop: info.prevScrollTop,
            };
            return render();
        });
        activeChatCleanups.push(unbindScroll);

        const convPresence = !isGroup ? getConversationPresence(activeScopeId, conv.conversationId) : null;
        const searchKw = inChatSearchOpen ? asText(inChatSearchQuery).toLowerCase() : '';
        const filteredMessages = searchKw
            ? visibleMessages.filter((m) => cleanMessageCopyText(m).toLowerCase().includes(searchKw))
            : visibleMessages;

        let lastDateLabel = '';
        if (!filteredMessages.length) {
            const fallbackDate = extractDatePillLabel(stateData.context.storyTime);
            if (fallbackDate) {
                const datePill = el('div', 'yuzi-kt-date-pill');
                datePill.textContent = fallbackDate;
                stream.append(datePill);
            }
        }

        const bindMsgMenu = (target, msg) => {
            const cleanup = bindBubbleLongPress(target, () => {
                openMessageOverlay(conv, msg, { visibleMessages, selfName, resolvePersonName });
            }, { delayMs: 420, moveTolerance: 8 });
            activeChatCleanups.push(cleanup);
        };

        filteredMessages.forEach((msg, idx) => {
            const msgDateLabel = extractDatePillLabel(msg.storyTime);
            if (msgDateLabel && msgDateLabel !== lastDateLabel) {
                lastDateLabel = msgDateLabel;
                const datePill = el('div', 'yuzi-kt-date-pill');
                datePill.textContent = msgDateLabel;
                stream.append(datePill);
            }

            if (msg.senderType === 'system' || msg.type === 'system') {
                const sys = el('div', 'yuzi-kt-date-pill');
                sys.textContent = stripCallIdSuffix(asText(msg.content));
                stream.append(sys);
                return;
            }

            if (msg.type === 'recalled') {
                const rec = el('div', 'yuzi-kt-date-pill', { 'data-kt-msg': msg.messageId });
                rec.textContent = msg.senderType === 'self'
                    ? '你撤回了一条消息'
                    : `${asText(msg.senderName) || conv.title} 撤回了一条消息`;
                bindMsgMenu(rec, msg);
                stream.append(rec);
                return;
            }

            const own = msg.senderType === 'self';
            const prev = filteredMessages[idx - 1];
            const next = filteredMessages[idx + 1];
            const prevMin = parseMinutes(prev?.storyTime);
            const curMin = parseMinutes(msg.storyTime);
            const nextMin = parseMinutes(next?.storyTime);
            const samePrev = Boolean(prev && prev.senderType !== 'system' && prev.type !== 'recalled'
                && prev.senderId === msg.senderId
                && prevMin !== null && curMin !== null && Math.abs(curMin - prevMin) <= 3);
            const sameNext = Boolean(next && next.senderType !== 'system' && next.type !== 'recalled'
                && next.senderId === msg.senderId
                && nextMin !== null && curMin !== null && Math.abs(nextMin - curMin) <= 3);
            const isFirst = !samePrev;
            const showTime = !sameNext;

            // Iconic KakaoTalk yellow unread "1": stays lit while offline/unread, vanishes on read!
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

            let contentNode;
            if (msg.type === 'sticker') {
                const stkBox = el('div', 'yuzi-kt-sticker-wrap', { 'data-kt-sticker-msg': msg.stickerId || msg.messageId });
                const labelFallback = el('div', 'yuzi-kt-bubble');
                labelFallback.textContent = asText(msg.content) || '[表情]';
                stkBox.append(labelFallback);
                if (asText(msg.stickerId)) {
                    mediaCache.bindStickerImage(stkBox, {
                        stickerId: msg.stickerId,
                        imgClass: 'yuzi-kt-emoticon-img',
                        alt: asText(msg.content) || '表情',
                    });
                }
                contentNode = stkBox;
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
                const recipientName = tr.recipientId && tr.recipientId !== '__self__'
                    ? resolvePersonName(tr.recipientId)
                    : '';
                const statusLabel = status === 'accepted'
                    ? '已收款'
                    : (status === 'returned' || status === 'rejected')
                        ? '已退回'
                        : '待领取';
                const card = el('div', 'yuzi-kt-pay-msg');
                const hd = el('div', 'yuzi-kt-pay-msg-head');
                hd.innerHTML = '<span>💬 kakao pay</span><span>转账</span>';
                const bd = el('div', 'yuzi-kt-pay-msg-body');
                const amt = el('div', 'yuzi-kt-pay-msg-amount');
                amt.textContent = formatPlatformMoney(tr.amount, tr.currency, '韩元');
                const note = el('div', 'yuzi-kt-pay-msg-note');
                const noteParts = [
                    recipientName ? `转给 ${recipientName}` : '',
                    asText(tr.note) || 'KakaoPay 转账',
                    statusLabel,
                ].filter(Boolean);
                note.textContent = noteParts.join(' · ');
                bd.append(amt, note);

                const canRespondTransfer = !own
                    && status === 'pending'
                    && (!isGroup || !tr.recipientId || tr.recipientId === '__self__');
                if (canRespondTransfer) {
                    const aRow = el('div', 'yuzi-kt-pay-msg-actions');
                    const acc = btn('领取', 'yuzi-kt-pay-msg-btn is-primary', { 'data-kt-pay-accept': msg.messageId });
                    acc.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        acc.disabled = true;
                        const res = await session.handleTransfer(conv.conversationId, msg.messageId, 'accept');
                        if (!res?.ok) {
                            acc.disabled = false;
                            showToast(res?.error?.message || '收款失败');
                            return;
                        }
                        showToast('KakaoPay 已收款');
                        await render();
                    });
                    const dec = btn('退还', 'yuzi-kt-pay-msg-btn', { 'data-kt-pay-return': msg.messageId });
                    dec.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        dec.disabled = true;
                        const res = await session.handleTransfer(conv.conversationId, msg.messageId, 'return');
                        if (!res?.ok) {
                            dec.disabled = false;
                            showToast(res?.error?.message || '退还转账失败');
                            return;
                        }
                        showToast('已退还转账');
                        await render();
                    });
                    aRow.append(acc, dec);
                    bd.append(aRow);
                }
                card.append(hd, bd);
                contentNode = card;
            } else if (msg.type === 'image' || msg.type === 'video') {
                const isVideo = msg.type === 'video';
                const directPath = asText(msg.generatedImagePath);
                let resolvedUrl = directPath;
                const mWrap = el('div', `yuzi-ux-media-wrap${!isVideo && (directPath || msg.assetId) ? ' has-image' : ''}`);
                const mCard = el('div', `yuzi-kt-media-card${!isVideo && (directPath || msg.assetId) ? ' has-image' : ''}`);
                mCard.style.cursor = 'pointer';

                const openViewer = () => {
                    openPlatformMediaViewer({
                        type: isVideo ? 'video' : 'image',
                        message: msg,
                        url: resolvedUrl,
                        imageGenController,
                        conversationId: conv.conversationId,
                        container: root,
                        onRegenerated: () => render(),
                        onToast: showToast,
                    });
                };

                if (!isVideo && (directPath || asText(msg.assetId))) {
                    const ph = el('div', '');
                    ph.textContent = `🖼 ${asText(msg.content) || '照片'}`;
                    mCard.append(ph);
                    mediaCache.bindMediaImage(mCard, {
                        assetId: directPath ? '' : asText(msg.assetId),
                        directUrl: directPath,
                        alt: asText(msg.content) || '照片',
                        onLoaded: (_img, url) => { resolvedUrl = url; },
                    });
                } else {
                    const ph = el('div', '');
                    ph.textContent = `${isVideo ? '🎬 ' : '🖼 '}${asText(msg.content) || (isVideo ? '视频消息' : '照片')}`;
                    mCard.append(ph);
                }
                mCard.addEventListener('click', openViewer);
                mWrap.append(mCard);

                if (!isVideo && imageGenController.isEnabled()) {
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
                    qb.textContent = parseQQVoiceText(stripCallIdSuffix(asText(msg.quote.content))).displayText;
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
                    pBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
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
                    tx.textContent = parseQQVoiceText(stripCallIdSuffix(asText(msg.content))).displayText;
                    bubble.append(tx);
                }
                if (isFirst) {
                    const tail = el('span', 'yuzi-kt-tail');
                    tail.append(own ? KT_ICONS.tailRight() : KT_ICONS.tailLeft());
                    bubble.append(tail);
                }
                contentNode = bubble;
            }

            // ONLY long-press (420ms) or desktop right-click triggers menu — NEVER single click!
            bindMsgMenu(contentNode, msg);

            // Outside metadata column (iconic Kakao yellow unread `1` + time!)
            const metaCol = el('div', 'yuzi-kt-meta-col');
            if (showUnreadNum) {
                const un = el('span', 'yuzi-kt-unread-num', { 'data-kt-unread-num': '1' });
                un.textContent = isGroup ? String(Math.max(1, asArray(conv.group?.members).length)) : '1';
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
        } else {
            canvas.append(header, stream);
        }

        // B2 Offline / Deferred bar with "立即请求回复"
        if (!isGroup && convPresence?.deferred) {
            const defBar = el('div', 'yuzi-pf-deferred-bar', { 'data-kt-deferred-bar': '1' });
            const defText = el('span', 'yuzi-pf-deferred-text');
            const statusText = asText(convPresence.deferred.statusText || convPresence.statusText) || '忙碌中';
            defText.textContent = `对方当前${statusText}，消息已暂存未读`;
            const wakeBtn = btn('立即请求回复', 'yuzi-pf-deferred-wake', { 'data-kt-deferred-wake': '1' });
            wakeBtn.addEventListener('click', async () => {
                if (wakeBtn.disabled) return;
                wakeBtn.disabled = true;
                wakeBtn.textContent = '请求中…';
                const res = await session.retryRequest(conv.conversationId);
                if (!res?.ok) {
                    showToast(res?.error?.message || '当前无法请求回复');
                } else {
                    showToast('已立即请求对方回复');
                }
                await render();
            });
            defBar.append(defText, wakeBtn);
            canvas.append(defBar);
        }

        const replyTarget = replyTargetByConv.get(conv.conversationId) || null;
        if (replyTarget) {
            const rb = el('div', 'yuzi-kt-reply-bar');
            const tx = el('span');
            tx.textContent = `回复 ${replyTarget.senderType === 'self' ? '我' : (asText(replyTarget.senderName) || conv.title)}：${formatMessageInlinePreview(replyTarget).slice(0, 26)}`;
            const cl = btn('', 'yuzi-kt-icon-btn');
            cl.append(KT_ICONS.close());
            cl.addEventListener('click', () => { replyTargetByConv.delete(conv.conversationId); void render(); });
            rb.append(tx, cl);
            canvas.append(rb);
        }

        // iOS 26 Floating Glass Input Capsule (with Batch Send Mode + Stop Generation support!)
        const batchMode = session.isBatchSendMode();
        const reqPhase = asText(conv.request?.phase) || 'idle';
        const pendingBatchCount = Math.max(0, Math.trunc(Number(conv.request?.pendingUserMessageCount) || 0));
        const activeComposerAction = composerAction({ enabled: batchMode, phase: reqPhase });
        const inputDisabled = conv.readOnly === true || conv.muted === true;

        const compWrap = el('form', 'yuzi-kt-composer-wrap', {
            'data-kt-composer': conv.conversationId,
            'data-phone-bottom-bar': '',
        });
        compWrap.addEventListener('submit', (e) => e.preventDefault());
        const capsule = el('div', 'yuzi-kt-composer-capsule');

        const plusBtn = btn('', 'yuzi-kt-cap-btn is-plus', { 'aria-label': '附件', 'data-kt-attach-btn': '1' });
        plusBtn.append(KT_ICONS.plus());
        plusBtn.disabled = inputDisabled;
        plusBtn.addEventListener('click', () => {
            if (inputDisabled) return;
            openDrawer = openDrawer === 'attach' ? '' : 'attach';
            void render();
        });

        const input = el('textarea', 'yuzi-kt-input', {
            rows: '1',
            placeholder: conv.muted
                ? '你在本群已被禁言'
                : conv.readOnly
                    ? '该会话当前为只读状态'
                    : (batchMode ? '输入消息（回车暂存，点发送键请求回复）' : '输入消息'),
            'data-kt-input': '1',
        });
        input.value = drafts.get(conv.conversationId) || '';
        input.disabled = inputDisabled;

        const emoBtn = btn('', 'yuzi-kt-cap-btn', { 'aria-label': '表情包', 'data-kt-emo-btn': '1' });
        emoBtn.append(KT_ICONS.smiley());
        emoBtn.disabled = inputDisabled;
        emoBtn.addEventListener('click', () => {
            if (inputDisabled) return;
            openDrawer = openDrawer === 'emoticon' ? '' : 'emoticon';
            void render();
        });

        const rightActionSlot = el('div', '');
        rightActionSlot.style.cssText = 'display:flex;align-items:center;gap:4px;flex:0 0 auto;';

        const sharpBtn = btn('#', 'yuzi-kt-cap-btn is-sharp', { 'aria-label': '聊天记录搜索', 'data-kt-sharp-search': '1' });
        sharpBtn.addEventListener('click', () => {
            inChatSearchOpen = !inChatSearchOpen;
            if (!inChatSearchOpen) inChatSearchQuery = '';
            void render();
        });

        const sendBtn = btn('', 'yuzi-kt-send-btn', {
            'aria-label': batchMode ? '暂存消息' : '发送',
            'data-kt-send-btn': '1',
        });
        sendBtn.append(KT_ICONS.sendUp());

        const stopBtn = btn('', 'yuzi-pf-batch-send-btn', { 'aria-label': '停止生成', 'data-kt-stop-btn': '1' });
        stopBtn.append(KT_ICONS.stop(), document.createTextNode('停止'));
        stopBtn.addEventListener('click', async () => {
            stopBtn.disabled = true;
            const res = await session.stopGeneration(conv.conversationId);
            if (!res?.ok) showToast(res?.error?.message || '停止失败');
            await render();
        });

        const batchSubmitter = session.createBatchSubmitter(conv.conversationId, {
            getQuoteMessageId: () => asText(replyTargetByConv.get(conv.conversationId)?.messageId),
            getSendOptions: () => ({ isGroup }),
            onDraftSaved: () => {
                drafts.delete(conv.conversationId);
                replyTargetByConv.delete(conv.conversationId);
                openDrawer = '';
                input.value = '';
            },
        });

        const batchSendBtn = btn(
            pendingBatchCount > 0 ? `请求回复(${pendingBatchCount})` : '请求回复',
            'yuzi-pf-batch-send-btn',
            { 'aria-label': '请求回复', 'data-kt-batch-send-btn': '1' },
        );
        batchSendBtn.disabled = inputDisabled;
        batchSendBtn.addEventListener('click', async () => {
            if (inputDisabled || batchSendBtn.disabled) return;
            batchSendBtn.disabled = true;
            try {
                const res = await batchSubmitter(input.value);
                if (res?.ok === false && res?.status !== 'busy') {
                    showToast(res?.error?.message || '暂无可发送的待回复消息');
                }
                pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                await render();
            } finally {
                if (batchSendBtn.isConnected) batchSendBtn.disabled = inputDisabled;
            }
        });

        const doSend = async () => {
            if (inputDisabled) return;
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
                input.value = rawText;
                showToast(res?.error?.message || '发送失败');
                return;
            }
            pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
            await render();
        };
        sendBtn.addEventListener('click', () => { void doSend(); });

        const syncSend = () => {
            const hasDraft = asText(input.value).length > 0;
            if (activeComposerAction === 'stop') {
                rightActionSlot.replaceChildren(stopBtn);
                return;
            }
            if (activeComposerAction === 'send') {
                if (hasDraft) rightActionSlot.replaceChildren(sendBtn, batchSendBtn);
                else rightActionSlot.replaceChildren(batchSendBtn);
                return;
            }
            rightActionSlot.replaceChildren(hasDraft ? sendBtn : sharpBtn);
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

        // Custom Sticker Sheet & Inline Sticker Drawer
        const openCustomStickerSheet = () => {
            openDrawer = '';
            void openPlatformStickerSheet({
                facade,
                conversationId: conv.conversationId,
                container: root,
                onSendSticker: async (sticker) => {
                    const res = await session.sendSticker(conv.conversationId, sticker.stickerId, {
                        description: sticker.description,
                        isGroup,
                    });
                    if (!res?.ok) {
                        showToast(res?.error?.message || '发送表情失败');
                        return;
                    }
                    pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                    await render();
                },
                onChanged: () => {
                    mediaCache.invalidateStickers();
                    void render();
                },
                onToast: showToast,
            });
        };

        if (openDrawer === 'emoticon') {
            const drawer = el('div', 'yuzi-kt-drawer', { 'data-kt-emo-drawer': '1' });
            const drawerHead = el('div', '');
            drawerHead.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding:0 2px;';
            const headTitle = el('span', '');
            headTitle.style.cssText = 'font-size:13px;font-weight:700;color:var(--yuzi-kt-text-secondary);';
            headTitle.textContent = '表情包';
            const manageBtn = btn('上传 / 管理', '', { 'data-kt-manage-stickers': '1' });
            manageBtn.style.cssText = 'font-size:12.5px;font-weight:700;color:var(--yuzi-kt-text);padding:4px 10px;border-radius:999px;background:var(--yuzi-kt-pill-bg);';
            manageBtn.addEventListener('click', openCustomStickerSheet);
            drawerHead.append(headTitle, manageBtn);

            const stkGrid = el('div', 'yuzi-pf-sticker-grid', { 'data-kt-custom-sticker-grid': '1' });
            const addTile = btn('', 'yuzi-pf-sticker-cell yuzi-pf-sticker-add', { 'data-kt-open-sticker-sheet': '1' });
            addTile.append(KT_ICONS.plus(), document.createTextNode('上传 / 管理'));
            addTile.addEventListener('click', openCustomStickerSheet);
            stkGrid.append(addTile);

            const stickerRes = await facade.query.stickers?.();
            if (!isActive(token)) return document.createDocumentFragment();
            const customStickers = asArray(stickerRes?.stickers);
            if (!customStickers.length) {
                const emptyTip = el('div', 'yuzi-pf-sticker-empty');
                emptyTip.textContent = '暂无自定义表情，点击「上传 / 管理」添加';
                stkGrid.append(emptyTip);
            } else {
                customStickers.forEach((stk) => {
                    const desc = asText(stk.description) || '表情';
                    const cell = btn('', 'yuzi-pf-sticker-cell', {
                        title: desc,
                        'data-kt-send-sticker': stk.stickerId,
                    });
                    const lb = el('span', 'yuzi-pf-sticker-label');
                    lb.textContent = desc;
                    cell.append(lb);
                    mediaCache.bindStickerImage(cell, {
                        stickerId: stk.stickerId,
                        imgClass: 'yuzi-pf-sticker-img',
                        alt: desc,
                    });

                    cell.addEventListener('click', async () => {
                        openDrawer = '';
                        const res = await session.sendSticker(conv.conversationId, stk.stickerId, {
                            description: stk.description,
                            isGroup,
                        });
                        if (!res?.ok) {
                            showToast(res?.error?.message || '发送表情失败');
                            return;
                        }
                        pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                        await render();
                    });
                    stkGrid.append(cell);
                });
            }
            drawer.append(el('div', 'yuzi-kt-drawer-grabber'), drawerHead, stkGrid);
            canvas.append(drawer);
        } else if (openDrawer === 'attach') {
            const drawer = el('div', 'yuzi-kt-drawer');
            const grid = el('div', 'yuzi-kt-attach-grid');
            const attachItems = [
                {
                    label: '照片',
                    bg: '#34C759',
                    icon: KT_ICONS.gallery(),
                    onClick: () => openActionSheet({
                        title: '发送照片',
                        items: [
                            {
                                label: '输入图片画面描述（支持 AI 生图）',
                                onSelect: () => openPromptDialog({
                                    title: '发送照片',
                                    placeholder: '输入画面描述…',
                                    confirmText: '发送',
                                    onConfirm: async (v) => {
                                        if (!v) return;
                                        openDrawer = '';
                                        const res = await session.sendImage(conv.conversationId, v, { isGroup });
                                        if (!res?.ok) { showToast(res?.error?.message || '发送照片失败'); return; }
                                        pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                                        await render();
                                    },
                                }),
                            },
                            {
                                label: '从本地相册上传照片',
                                onSelect: () => {
                                    pickImageFiles(async ([selected]) => {
                                        const file = selected?.file;
                                        if (!file || disposed) return;
                                        try {
                                            const saved = await facade.intent.saveMedia?.({
                                                media: {
                                                    kind: 'image',
                                                    conversationId: conv.conversationId,
                                                    blob: file,
                                                    mimeType: file.type || 'image/png',
                                                },
                                            });
                                            if (!saved?.ok || !saved.media?.assetId) {
                                                showToast(saved?.error?.message || '照片上传失败');
                                                return;
                                            }
                                            openDrawer = '';
                                            const res = await session.sendImage(conv.conversationId, '[照片]', {
                                                assetId: saved.media.assetId,
                                                isGroup,
                                            });
                                            if (!res?.ok) { showToast(res?.error?.message || '发送照片失败'); return; }
                                            pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                                            await render();
                                        } catch (err) {
                                            report(err);
                                            showToast('照片上传失败');
                                        }
                                    }, {
                                        multiple: false,
                                        maxSizeMB: 8,
                                        onError: (msg) => showToast(msg || '读取图片失败'),
                                    });
                                },
                            },
                        ],
                    }),
                },
                {
                    label: '视频',
                    bg: '#5856D6',
                    icon: KT_ICONS.video(),
                    onClick: () => openPromptDialog({
                        title: '发送视频消息',
                        placeholder: '输入视频画面描述…',
                        confirmText: '发送',
                        onConfirm: async (v) => {
                            if (!v) return;
                            openDrawer = '';
                            const res = await session.sendVideo(conv.conversationId, v, { isGroup });
                            if (!res?.ok) { showToast(res?.error?.message || '发送视频失败'); return; }
                            pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                            await render();
                        },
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
                        onConfirm: async (v) => {
                            if (!v) return;
                            openDrawer = '';
                            const res = await session.sendVoice(conv.conversationId, v, { isGroup });
                            if (!res?.ok) { showToast(res?.error?.message || '发送语音失败'); return; }
                            pendingScrollRestore = { conversationId: conv.conversationId, mode: 'bottom' };
                            await render();
                        },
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
                {
                    label: '表情包',
                    bg: '#00B8D9',
                    icon: KT_ICONS.smiley(),
                    onClick: openCustomStickerSheet,
                },
            ];
            if (!isGroup) {
                attachItems.push({
                    label: '语音/视频',
                    bg: '#2563EB',
                    icon: KT_ICONS.phone(),
                    onClick: () => {
                        openDrawer = '';
                        openCallChoiceSheet(conv, stateData);
                    },
                });
            }
            attachItems.forEach((tItem) => {
                const it = btn('', 'yuzi-kt-attach-item', { 'data-kt-attach-item': tItem.label });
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
        return frag;
    }

    // ---------- CHAT ROOM MENU PAGE ----------
    function renderRoomMenuPage(page, stateData) {
        const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId);
        if (!conv) { pageStack.pop(); return renderChatsTab(stateData); }
        const isGroup = conv.kind === 'group';
        const prefs = getConvPrefs(activeScopeId, conv.conversationId);
        const globalWbEnabled = stateData.globalSettings?.worldbook?.enabled === true;
        const wbStatusLabel = !globalWbEnabled
            ? '全局未开'
            : (conv.injection?.enabled === true ? '已开启' : '已关闭');
        const frag = document.createDocumentFragment();

        const header = el('header', 'yuzi-kt-sub-header');
        const backBtn = btn('', 'yuzi-kt-icon-btn', { 'aria-label': '返回', 'data-kt-back': '1' });
        backBtn.append(KT_ICONS.back());
        backBtn.addEventListener('click', popPage);
        const hTitle = el('h1', 'yuzi-kt-sub-title');
        hTitle.textContent = isGroup ? '群聊设置' : '聊天室设置';
        header.append(backBtn, hTitle, el('div'));

        const body = createScrollBody('is-grouped');
        const g1 = el('section', 'yuzi-kt-card-group');
        const makeRow = (label, val, onClick, danger = false, attrs = {}) => {
            const r = btn('', 'yuzi-kt-cell', attrs);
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

        const makeToggleRow = (label, checked, onChange, attrs = {}) => {
            const row = el('label', 'yuzi-kt-cell', attrs);
            const lb = el('span', 'yuzi-kt-cell-label');
            lb.textContent = label;
            const sw = el('span', 'yuzi-kt-switch');
            const inp = el('input', '', { type: 'checkbox' });
            inp.checked = checked === true;
            inp.addEventListener('change', () => onChange(inp.checked));
            sw.append(inp, el('span', 'yuzi-kt-switch-track'));
            row.append(lb, sw);
            return row;
        };

        if (!isGroup) {
            g1.append(
                makeRow('好友备注', asText(conv.remark) || '未设置', () => openEditRemarkDialog(conv), false, { 'data-kt-room-remark': '1' }),
                makeRow(
                    '联系人音色（Fish Audio）',
                    conv.voice?.name || (conv.voiceId ? '已绑定' : '未配置'),
                    () => {
                        void openPlatformContactVoicePicker({
                            facade,
                            personId: conv.personId,
                            currentVoiceId: conv.voiceId,
                            currentVoice: conv.voice,
                            onUpdated: () => render(),
                            onToast: showToast,
                        });
                    },
                    false,
                    { 'data-kt-room-voice': '1' },
                ),
            );
        } else {
            const memberCount = asArray(conv.group?.members).length + (conv.group?.selfExited ? 0 : 1);
            g1.append(
                makeRow('群聊管理', `${memberCount} 人 ›`, () => {
                    openPlatformGroupManageSheet({
                        facade,
                        conversation: conv,
                        samePlatformFriends: stateData.allFriends,
                        container: root,
                        onUpdated: () => render(),
                        onLeft: () => {
                            pageStack.length = 0;
                            void render();
                        },
                        onToast: showToast,
                    });
                }, false, { 'data-kt-room-group-manage': '1' }),
            );
        }

        g1.append(
            makeToggleRow('消息免打扰', prefs.muted, (muted) => {
                patchConvPrefs(activeScopeId, conv.conversationId, { muted });
                void facade.intent.syncLiveStatusWorldbook?.({});
                showToast(muted ? '已开启消息免打扰' : '已关闭消息免打扰');
            }, { 'data-kt-room-mute': '1' }),
            makeToggleRow('置顶聊天', prefs.pinned, (pinned) => {
                patchConvPrefs(activeScopeId, conv.conversationId, { pinned });
                showToast(pinned ? '已置顶聊天' : '已取消置顶');
            }, { 'data-kt-room-pin': '1' }),
        );

        const g2 = el('section', 'yuzi-kt-card-group');
        const curBg = KT_BG_PRESETS.find((p) => p.id === (prefs.ktBgId || 'slate'))?.label || '经典雾霾蓝';
        g2.append(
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
            makeRow(isGroup ? '更换群头像' : '更换对方头像', '点击选择', () => openMediaPicker({
                title: `更换“${conv.title}”的头像`,
                owner: isGroup ? 'group' : 'private',
                conversationId: conv.conversationId,
                fieldName: 'avatarAssetId',
                mediaKind: 'avatar',
                library: 'avatar',
                currentAssetId: resolvePlatformAvatarAssetId(conv, KAKAOTALK_PLATFORM_ID),
                hasOverride: !isGroup && hasPlatformAvatarOverride(conv, KAKAOTALK_PLATFORM_ID),
            })),
            makeRow('单会话世界书配置', `${wbStatusLabel} ›`, () => {
                openPlatformWorldbookSheet({
                    facade,
                    conversation: conv,
                    globalWorldbookEnabled: globalWbEnabled,
                    container: root,
                    onUpdated: () => render(),
                    onToast: showToast,
                });
            }, false, { 'data-kt-room-worldbook': '1' }),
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

        const g3 = el('section', 'yuzi-kt-card-group');
        g3.append(makeRow(isGroup ? '清空群聊记录' : '清空并离开聊天室', '', () => {
            if (!root) return;
            showConfirmDialog(
                root,
                isGroup ? '清空群聊记录' : `确定离开“${conv.title}”？`,
                isGroup
                    ? '将清空本群全部聊天记录，群聊关系仍会保留。确定继续吗？'
                    : '将清空本会话全部聊天记录并从消息列表移除（好友关系仍保留）。确定继续吗？',
                async () => {
                    const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                    if (!res?.ok) {
                        showToast(res?.error?.message || '操作失败');
                        return;
                    }
                    pageStack.length = 0;
                    showToast(isGroup ? '已清空群聊记录' : '已离开聊天室');
                    await render();
                },
                isGroup ? '清空' : '离开',
                '取消',
            );
        }, true));

        body.append(g1, g2, g3);
        frag.append(header, body);
        return frag;
    }

    // ---------- Render & Parallax Scene Mounting ----------
    async function render() {
        if (disposed || !viewport || !isCurrent()) { settleReady(false); return; }
        if (!isVisible()) { onDeferredRender(); return; }
        syncRuntimeOpenedConversation(true);
        const token = ++renderEpoch;

        // Capture existing chat scroll & focus state before DOM replacement
        const prevTop = topPage();
        let capturedScroll = null;
        let capturedFocus = null;
        if (prevTop?.type === 'chat') {
            const prevStream = viewport.querySelector(`[data-kt-stream="${CSS.escape(prevTop.conversationId)}"]`);
            if (prevStream) {
                const distFromBottom = prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight;
                capturedScroll = {
                    conversationId: prevTop.conversationId,
                    scrollTop: prevStream.scrollTop,
                    nearBottom: distFromBottom <= 80,
                };
            }
            const activeEl = document.activeElement;
            if (activeEl && viewport.contains(activeEl)) {
                if (activeEl.matches('[data-kt-input="1"]')) {
                    capturedFocus = {
                        selector: '[data-kt-input="1"]',
                        start: activeEl.selectionStart,
                        end: activeEl.selectionEnd,
                    };
                } else if (activeEl.matches('[data-kt-inchat-search="1"] input')) {
                    capturedFocus = {
                        selector: '[data-kt-inchat-search="1"] input',
                        start: activeEl.selectionStart,
                        end: activeEl.selectionEnd,
                    };
                }
            }
        }

        try {
            const stateData = await fetchKakaoState();
            if (!isActive(token)) return;
            syncThemeMode();

            clearChatBindings();
            const current = topPage();
            let content;
            if (current?.type === 'chat') content = await renderChatPage(token, current, stateData);
            else if (current?.type === 'room-menu') content = renderRoomMenuPage(current, stateData);
            else if (activeTab === 'friends') content = renderFriendsTab(stateData);
            else if (activeTab === 'more') content = renderMoreTab(stateData);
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
            bindPhoneScrollGuards(nextScene);

            // Restore scroll position & composer focus cleanly
            if (current?.type === 'chat') {
                const restore = pendingScrollRestore;
                pendingScrollRestore = null;
                requestAnimationFrame(() => {
                    if (disposed || !nextScene.isConnected) return;
                    const streamEl = nextScene.querySelector(`[data-kt-stream="${CSS.escape(current.conversationId)}"]`);
                    if (streamEl) {
                        if (restore && restore.conversationId === current.conversationId && restore.mode === 'anchor') {
                            const delta = streamEl.scrollHeight - restore.prevScrollHeight;
                            streamEl.scrollTop = Math.max(0, restore.prevScrollTop + Math.max(0, delta));
                        } else if (restore && restore.conversationId === current.conversationId && restore.mode === 'bottom') {
                            streamEl.scrollTop = streamEl.scrollHeight;
                        } else if (capturedScroll && capturedScroll.conversationId === current.conversationId && !capturedScroll.nearBottom) {
                            streamEl.scrollTop = capturedScroll.scrollTop;
                        } else {
                            streamEl.scrollTop = streamEl.scrollHeight;
                        }
                    }
                    const inputEl = nextScene.querySelector('[data-kt-input="1"]');
                    if (inputEl) composerAutoHeight.schedule(inputEl);
                    if (capturedFocus) {
                        const targetInput = nextScene.querySelector(capturedFocus.selector);
                        if (targetInput && !targetInput.disabled) {
                            targetInput.focus({ preventScroll: true });
                            if (typeof capturedFocus.start === 'number' && typeof targetInput.setSelectionRange === 'function') {
                                try { targetInput.setSelectionRange(capturedFocus.start, capturedFocus.end); } catch {}
                            }
                        }
                    }
                });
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
            if (!pageStack.length || e.button !== 0 || hasActiveOverlay()) return;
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
            syncThemeMode();
            unsubscribeSettings?.();
            unsubscribeSettings = subscribePhoneSettingsUpdates((detail) => {
                if (disposed || !root) return;
                if (!detail?.key || detail.key === 'phoneThemeMode') {
                    syncThemeMode();
                }
            });
            if (typeof window !== 'undefined') {
                window.removeEventListener('yuzi-phone-resize-start', closeOverlays);
                window.addEventListener('yuzi-phone-resize-start', closeOverlays);
            }
            viewport = el('div', 'yuzi-kt-viewport');
            bindInteractiveEdgeSwipeBack(viewport);
            root.replaceChildren(viewport);

            const openDirectChat = (cid) => {
                if (!cid || disposed) return;
                activeTab = 'chats';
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
        handleChange: () => true,
        refresh: () => render(),
        resume() {
            syncRuntimeOpenedConversation(true);
        },
        suspend() {
            syncRuntimeOpenedConversation(false);
            clearTimeout(renderScheduleTimer);
            renderScheduleTimer = null;
            activeCallHandle?.dispose?.();
            activeCallHandle = null;
            voiceController.stop();
            clearChatBindings();
            renderEpoch += 1;
            composerAutoHeight.cancel();
            closeOverlays();
        },
        reset() {
            syncRuntimeOpenedConversation(false);
            activeTab = 'chats';
            chatFolder = 'all';
            searchQuery = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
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
            unsubscribeNotifOpen?.();
            unsubscribeNotifOpen = null;
            unsubscribeSettings?.();
            unsubscribeSettings = null;
            if (typeof window !== 'undefined') {
                window.removeEventListener('yuzi-phone-resize-start', closeOverlays);
            }
            settleReady(false);
            clearTimeout(transitionTimer);
            clearTimeout(toastTimer);
            toastNode?.remove();
            toastNode = null;
            clearTimeout(renderScheduleTimer);
            renderScheduleTimer = null;
            activeCallHandle?.dispose?.();
            activeCallHandle = null;
            voiceController.destroy();
            imageGenController.destroy();
            clearChatBindings();
            closeOverlays();
            composerAutoHeight.dispose();
            session.dispose();
            mediaCache.dispose();
            root?.removeAttribute('data-yuzi-phone-theme');
            root?.classList.remove('yuzi-kt-app');
            root?.replaceChildren();
            root = null;
            viewport = null;
        },
    });
}
