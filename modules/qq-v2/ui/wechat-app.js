import { WECHAT_PLATFORM_ID } from '../platforms.js';
import { openPlatformStickerSheet } from './platform-chat-core.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { getConvPrefs } from '../storage/ux-state-store.js';
import { isMessageBookmarked, listBookmarks, toggleMessageBookmark } from './client-store.js';
import { getPresenceUiForPlatform, prepareOutgoingSend } from './pacing-engine.js';
import { parseCallBubbleMessage } from './call-overlay.js';
import { buildSocialFeedStreamNode } from './social-feed.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import {
    hasPlatformAvatarOverride, hasPlatformCoverOverride,
    resolvePlatformAvatarAssetId, resolvePlatformCoverAssetId,
} from './media-kit.js';
import { formatPlatformMoney } from './currency-utils.js';
import {
    asArray, asObject, asText, btn, createPlatformDialogUi, createPlatformHandleId,
    createPlatformMediaAttrs, el, estimateVoiceDurationSeconds, formatStoryListTime,
    formatStoryTimeDivider, shouldShowStoryTimeDivider, svgIcon as baseSvgIcon,
} from './platform-shell-kit.js';
import {
    buildSelfEntity, createPlatformAppEngine, createPlatformIcons, iconBtn, makeCellRow,
    makeSwitchRow, openAnchoredMessageMenu, renderPlatformBookmarksPage, renderSwipeableChatList,
    textEl,
} from './platform-app-engine.js';
import {
    buildCallBubbleNode, buildLocationCardNode, buildMediaBubbleNode, buildStickerBubbleNode,
    buildVoiceTranscriptBtn, createBatchSendButton, createPlatformChatRoom, createStopGenButton,
    openTransferDetailSheet,
} from './platform-chat-room.js';

const WX_UI = createPlatformDialogUi('wx', {
    actionSheetAttr: 'data-wx-action-sheet',
    actionSheetGapClass: 'yuzi-wx-action-sheet-gap',
    sheetDismissMs: 190,
});
const WX_MEDIA_ATTRS = createPlatformMediaAttrs('wx');
const CONTACT_SECTION_KEYS = Object.freeze([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']);
const CONTACT_PINYIN_BOUNDARIES = Object.freeze([
    ['A', '\u963f'], ['B', '\u516b'], ['C', '\u64e6'], ['D', '\u642d'], ['E', '\u86fe'], ['F', '\u53d1'],
    ['G', '\u5676'], ['H', '\u54c8'], ['J', '\u51fb'], ['K', '\u5496'], ['L', '\u62c9'], ['M', '\u5988'],
    ['N', '\u62ff'], ['O', '\u54e6'], ['P', '\u556a'], ['Q', '\u671f'], ['R', '\u7136'], ['S', '\u6492'],
    ['T', '\u584c'], ['W', '\u6316'], ['X', '\u6614'], ['Y', '\u538b'], ['Z', '\u531d'],
]);
const CONTACT_COLLATOR = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base' });
const AVATAR_PALETTE = ['#576B95', '#07C160', '#FA9D3B', '#2782D7', '#6467F0', '#E67E22', '#2E8B57', '#C0392B'];
const WX_STATUS_PRESETS = Object.freeze(['喝咖啡', '搬砖中', '摸鱼', '听歌', '干饭', '外出中', '发呆', '想静静', '美滋滋']);
const WX_TIME_DIVIDER_THRESHOLD_MS = 5 * 60 * 1000;

const svgIcon = (paths, opts = {}) => baseSvgIcon(paths, { strokeWidth: '1.65', ...opts });
const WX_ICONS = createPlatformIcons({
    tabChat: (a) => svgIcon(a
        ? [{ d: 'M12 3.8c-5.1 0-9.2 3.25-9.2 7.25 0 2.25 1.3 4.25 3.35 5.55l-.85 3.1 3.15-1.6c1.1.32 2.3.5 3.55.5 5.1 0 9.2-3.25 9.2-7.55S17.1 3.8 12 3.8Z', fill: 'currentColor', stroke: 'none' }]
        : [{ d: 'M12 4.2c-4.8 0-8.6 3.05-8.6 6.85 0 2.15 1.25 4.05 3.2 5.3l-.75 2.85 2.95-1.5c1 .3 2.08.45 3.2.45 4.8 0 8.6-3.05 8.6-7.1S16.8 4.2 12 4.2Z' }]),
    tabContacts: (a) => svgIcon(a
        ? [{ tag: 'rect', x: '4.2', y: '3.6', width: '15.6', height: '16.8', rx: '2.4', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '12', cy: '9.4', r: '2.4', fill: 'var(--yuzi-wx-tabbar-bg)', stroke: 'none' }, { d: 'M8 16.4c.65-1.95 2.15-2.95 4-2.95s3.35 1 4 2.95', stroke: 'var(--yuzi-wx-tabbar-bg)', 'stroke-width': '1.8' }]
        : [{ tag: 'rect', x: '4.6', y: '4', width: '14.8', height: '16', rx: '2.1' }, { tag: 'circle', cx: '12', cy: '9.5', r: '2.2' }, { d: 'M8.2 16.2c.65-1.85 2-2.75 3.8-2.75s3.15.9 3.8 2.75' }]),
    tabDiscover: (a) => svgIcon(a
        ? [{ tag: 'circle', cx: '12', cy: '12', r: '8.7', fill: 'currentColor', stroke: 'none' }, { d: 'M15.4 8.6 13.3 13.3 8.6 15.4 10.7 10.7 15.4 8.6Z', fill: 'var(--yuzi-wx-tabbar-bg)', stroke: 'none' }]
        : [{ tag: 'circle', cx: '12', cy: '12', r: '8.3' }, { d: 'M15.2 8.8 13.3 13.3 8.8 15.2 10.7 10.7 15.2 8.8Z' }]),
    tabMe: (a) => svgIcon(a
        ? [{ tag: 'circle', cx: '12', cy: '7.5', r: '3.8', fill: 'currentColor', stroke: 'none' }, { d: 'M4.5 19.6c.8-3.8 3.6-6.1 7.5-6.1s6.7 2.3 7.5 6.1H4.5Z', fill: 'currentColor', stroke: 'none' }]
        : [{ tag: 'circle', cx: '12', cy: '7.8', r: '3.5' }, { d: 'M5 19.3c.8-3.4 3.4-5.4 7-5.4s6.2 2 7 5.4' }]),
    plusCircle: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.6' }, { d: 'M12 8.1v7.8M8.1 12h7.8' }]),
    back: () => svgIcon([{ d: 'M15.2 5 8.2 12l7 7' }], { strokeWidth: '1.9' }),
    chevronRight: () => svgIcon([{ d: 'm9.2 6.2 5.8 5.8-5.8 5.8' }], { strokeWidth: '1.6' }),
    bellOff: () => svgIcon([{ d: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0' }, { tag: 'line', x1: '2', y1: '2', x2: '22', y2: '22' }], { strokeWidth: '2' }),
    voiceBtn: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '9' }, { d: 'M8.8 10.6a2.3 2.3 0 0 1 0 2.8M11.1 8.8a5 5 0 0 1 0 6.4M13.6 7a7.4 7.4 0 0 1 0 10' }], { strokeWidth: '1.5' }),
    keyboardBtn: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '9' }, { tag: 'rect', x: '7.4', y: '9', width: '9.2', height: '6', rx: '1.1' }, { d: 'M9.5 11h.4M12 11h.4M14.5 11h.4M9.5 13h5' }], { strokeWidth: '1.45' }),
    emojiBtn: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '9' }, { tag: 'circle', cx: '9.1', cy: '10', r: '1', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '14.9', cy: '10', r: '1', fill: 'currentColor', stroke: 'none' }, { d: 'M8.6 14.3a3.9 3.9 0 0 0 6.8 0' }], { strokeWidth: '1.5' }),
    voiceWave: () => svgIcon([{ d: 'M5.8 10.4a2.4 2.4 0 0 1 0 3.2M9 8a5.6 5.6 0 0 1 0 8M12.4 5.6a8.8 8.8 0 0 1 0 12.8' }], { strokeWidth: '1.9' }),
    transferArrows: () => svgIcon([{ d: 'M7 9.5h10l-2.6-2.6M17 14.5H7l2.6 2.6' }], { strokeWidth: '2' }),
    group: () => svgIcon([{ tag: 'circle', cx: '9', cy: '8.5', r: '2.8' }, { tag: 'circle', cx: '15.8', cy: '9.2', r: '2.2' }, { d: 'M3.5 18.5c.6-2.6 2.7-4.2 5.5-4.2s4.9 1.6 5.5 4.2M15 14.6c2.1.3 3.8 1.6 4.4 3.9' }]),
    tag: () => svgIcon([{ d: 'M4 11.5V5.5A1.5 1.5 0 0 1 5.5 4h6l8 8-6.5 6.5-9-7Z' }, { tag: 'circle', cx: '8.2', cy: '8.2', r: '1.2', fill: 'currentColor', stroke: 'none' }]),
    officialAccount: () => svgIcon([{ tag: 'circle', cx: '12', cy: '8.5', r: '3' }, { d: 'M6 18.5c.8-2.8 3-4.3 6-4.3s5.2 1.5 6 4.3' }]),
    album: () => svgIcon([{ tag: 'rect', x: '3.5', y: '5.5', width: '17', height: '13', rx: '2', stroke: '#2782D7' }, { tag: 'circle', cx: '8.2', cy: '9.6', r: '1.3', stroke: '#2782D7' }, { d: 'm4.5 16.5 4.5-4.4 3.2 3.1 2.4-2.3 4.8 4.6', stroke: '#2782D7' }]),
    redPacket: () => svgIcon([{ tag: 'rect', x: '5', y: '3.5', width: '14', height: '17', rx: '2' }, { d: 'M5 9.5c3 2.4 11 2.4 14 0' }, { tag: 'circle', cx: '12', cy: '11.5', r: '1.6' }]),
    scan: () => svgIcon([{ d: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M5 12h14', stroke: '#2782D7' }]),
    shake: () => svgIcon([{ tag: 'rect', x: '7.5', y: '4.5', width: '9', height: '15', rx: '1.8', stroke: '#2782D7' }, { d: 'M4.5 9.2c-.8 1.7-.8 3.9 0 5.6M19.5 9.2c.8 1.7.8 3.9 0 5.6', stroke: '#2782D7' }], { strokeWidth: '1.75' }),
    channels: () => svgIcon([{ d: 'M8.5 8.5c-2.2 0-3.5 1.6-3.5 3.5s1.3 3.5 3.5 3.5c2 0 3.5-2 3.5-3.5s1.5-3.5 3.5-3.5c2.2 0 3.5 1.6 3.5 3.5s-1.3 3.5-3.5 3.5c-2 0-3.5-2-3.5-3.5s-1.5-3.5-3.5-3.5Z', stroke: '#FA9D3B' }], { strokeWidth: '1.9' }),
    searchDiscover: () => svgIcon([{ tag: 'circle', cx: '11', cy: '11', r: '6.2', stroke: '#FA5151' }, { d: 'm19 19-3.6-3.6M11 8v6M8 11h6', stroke: '#FA5151' }], { strokeWidth: '1.8' }),
    miniProgram: () => svgIcon([{ d: 'M14.5 8.5a3.5 3.5 0 1 0-2.5 5.95V9.55a3.5 3.5 0 1 1-2.5 5.95', stroke: '#6467F0' }, { tag: 'circle', cx: '12', cy: '12', r: '8.5', stroke: '#6467F0' }], { strokeWidth: '1.75' }),
    favorites: () => svgIcon([{ d: 'm12 3.8 7.5 4.2v8L12 20.2 4.5 16V8L12 3.8Z', stroke: '#FA9D3B' }, { d: 'm4.5 8 7.5 4.2L19.5 8M12 12.2v8', stroke: '#10AEFF' }]),
    favoritesPlain: () => svgIcon([{ d: 'm12 3.8 7.5 4.2v8L12 20.2 4.5 16V8L12 3.8Z' }, { d: 'm4.5 8 7.5 4.2L19.5 8M12 12.2v8' }]),
    cards: () => svgIcon([{ tag: 'rect', x: '3.5', y: '6', width: '17', height: '12', rx: '2', stroke: '#2782D7' }, { d: 'M3.5 10.5h17', stroke: '#2782D7' }]),
    moments: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.5', stroke: '#07C160' }, { d: 'M12 3.5v8.5', stroke: '#FA5151' }, { d: 'M19.4 7.7 12 12', stroke: '#FA9D3B' }, { d: 'M19.4 16.3 12 12', stroke: '#F7C948' }, { d: 'M12 20.5V12', stroke: '#1485EE' }, { d: 'M4.6 16.3 12 12', stroke: '#6467F0' }, { d: 'M4.6 7.7 12 12', stroke: '#07C160' }], { strokeWidth: '1.8' }),
    pay: () => svgIcon([{ d: 'M12 3 4.5 6.5v5.3c0 4.6 3.2 8.2 7.5 9.2 4.3-1 7.5-4.6 7.5-9.2V6.5L12 3z', stroke: '#07C160' }, { d: 'm9 12 2.1 2.1L15.4 9.8', stroke: '#07C160' }], { strokeWidth: '1.9' }),
    gear: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '3.2', stroke: '#2782D7' }, { d: 'M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5', stroke: '#2782D7' }], { strokeWidth: '1.8' }),
    yellowEmoji: () => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.5', stroke: '#FA9D3B' }, { tag: 'circle', cx: '9.2', cy: '10', r: '1', fill: '#FA9D3B', stroke: 'none' }, { tag: 'circle', cx: '14.8', cy: '10', r: '1', fill: '#FA9D3B', stroke: 'none' }, { d: 'M8.6 14.3a3.9 3.9 0 0 0 6.8 0', stroke: '#FA9D3B' }]),
    qr: () => svgIcon([{ tag: 'rect', x: '4', y: '4', width: '6', height: '6', rx: '1' }, { tag: 'rect', x: '14', y: '4', width: '6', height: '6', rx: '1' }, { tag: 'rect', x: '4', y: '14', width: '6', height: '6', rx: '1' }, { d: 'M14 14h2v2h-2zM18 14h2v2h-2zM16 18h4v2h-4z' }], { strokeWidth: '1.5' }),
    quote: () => svgIcon([{ d: 'M5 7h14M5 12h10M5 17h12' }]),
    spark: () => svgIcon([{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3z', stroke: '#FA9D3B' }]),
}, '1.65');

const WX_TABS = Object.freeze([
    { id: 'chats', label: '微信', icon: WX_ICONS.tabChat, badge: 'unread' },
    { id: 'contacts', label: '通讯录', icon: WX_ICONS.tabContacts, badge: 0 },
    { id: 'discover', label: '发现', icon: WX_ICONS.tabDiscover, badge: 0 },
    { id: 'me', label: '我', icon: WX_ICONS.tabMe, badge: 0 },
]);
const WX_CELL_BASE = Object.freeze({
    cellClass: 'yuzi-wx-cell', labelClass: 'yuzi-wx-cell-label', valueClass: 'yuzi-wx-cell-value',
    arrowClass: 'yuzi-wx-cell-arrow', iconWrapClass: 'yuzi-wx-cell-icon', chevronIcon: WX_ICONS.chevronRight,
});
const wxCell = (opts) => makeCellRow({ ...WX_CELL_BASE, iconClass: 'is-sm-icon', extraClass: 'is-flush', ...opts });
const wxInertPlain = (label, icon) => wxCell({ label, icon, extraClass: 'is-plain', inert: true });

const wxIdFor = (name, id = '') => createPlatformHandleId('wxid', name, id, 'user', 8);

function formatBookmarkPreview(msg, stripFn) {
    if (!msg) return '';
    const t = asText(msg.type);
    if (t === 'voice') return `[语音] ${parseQQVoiceText(asText(msg.content)).displayText}`;
    if (t === 'image') return `[图片] ${asText(msg.content)}`;
    if (t === 'video') return `[视频] ${asText(msg.content)}`;
    if (t === 'sticker') return `[表情] ${asText(msg.content)}`;
    if (t === 'transfer') return `[微信转账] ${asText(msg.transfer?.note) || '请收款'}`;
    const raw = asText(msg.content), ci = parseCallBubbleMessage(raw);
    return ci ? `[${ci.label} · ${ci.detail}]` : (typeof stripFn === 'function' ? stripFn(raw) : raw);
}

const voiceSeconds = (msg) => estimateVoiceDurationSeconds(msg, parseQQVoiceText(asText(msg?.content)).displayText, { max: 60 });

function extractGroupMentions(conv, text) {
    if (conv?.kind !== 'group') return { mentionIds: [], mentionAll: false };
    const raw = String(text ?? '');
    return {
        mentionAll: /@全体成员(?=\s|$)/u.test(raw),
        mentionIds: asArray(conv.group?.members).filter((m) => asText(m?.formalName) && raw.includes(`@${asText(m.formalName)}`)).map((m) => m.personId),
    };
}

function groupContacts(list) {
    const bucket = (name) => {
        const first = Array.from(asText(name))[0] || '';
        const latin = first.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toUpperCase();
        if (/^[A-Z]$/.test(latin)) return latin;
        if (!/[\u3400-\u9fff]/.test(first)) return '#';
        let b = '#';
        for (const [l, bound] of CONTACT_PINYIN_BOUNDARIES) {
            if (CONTACT_COLLATOR.compare(first, bound) < 0) break;
            b = l;
        }
        return b;
    };
    const map = new Map();
    for (const it of list) {
        const k = bucket(it.formalName || it.title);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(it);
    }
    return CONTACT_SECTION_KEYS.filter((k) => map.has(k)).map((letter) => ({
        letter,
        contacts: map.get(letter).sort((a, b) => CONTACT_COLLATOR.compare(a.formalName || a.title, b.formalName || b.title)),
    }));
}

export function createWeChatApp(opts = {}) {
    let searchActive = false, searchQuery = '', plusMenuOpen = false, voiceInputMode = false;
    let activeDrawer = '', plusDrawerPage = 0, animateDrawerNext = false, selfStatus = '', letterToastTimer = null;
    const drafts = new Map(), quoteDrafts = new Map(), expandedTranscripts = new Set();
    const listenedVoiceIds = new Set(), localUnreadOverrides = new Map();

    const effectiveUnread = (conv) => {
        const base = Number(conv.unreadCount) || 0;
        if (localUnreadOverrides.get(conv.conversationId) === true) return Math.max(1, base);
        if (localUnreadOverrides.get(conv.conversationId) === false) return 0;
        return base;
    };

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: WECHAT_PLATFORM_ID, platformLabel: '微信', prefix: 'wx',
        rootMode: 'child', rootAttr: 'data-yuzi-wx-app', stackingMode: 'prepend',
        ui: WX_UI, toastDurationMs: 1800, palette: AVATAR_PALETTE, paletteSeed: 'W', initialFallback: '微',
        avatar: { cls: 'yuzi-wx-avatar', mosaicCls: 'is-group-grid', mosaicCellCls: 'yuzi-wx-avatar-grid-cell', mosaicRequiresTwo: false },
        mediaAttrs: WX_MEDIA_ATTRS, mediaAllowViewFull: true, mediaCoverLabel: '朋友圈封面', callAvatarSize: 'is-lg',
        computeUnreadTotal: (convs, ctx) => convs.reduce((sum, c) => (getConvPrefs(ctx.getScopeId(), c.conversationId).muted ? sum : sum + effectiveUnread(c)), 0),
        onCloseOverlays: () => { plusMenuOpen = false; },
        onBeforePop: () => { activeDrawer = ''; },
        onTabSwitch: () => { searchActive = false; searchQuery = ''; },
        onOpenChat: (cid) => {
            activeDrawer = '';
            plusDrawerPage = 0;
            voiceInputMode = false;
            localUnreadOverrides.delete(cid);
        },
        onDestroy: () => { clearTimeout(letterToastTimer); plusMenuOpen = false; },

        setup(ctx) {
            const { facade, session, mediaCache, voiceController, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(WX_TABS, u, { badgeClass: 'yuzi-wx-badge', labelClass: 'yuzi-wx-tab-label' });
            const openFriendAvatar = (conv) => ctx.openProfileMediaSheet({
                title: `更换「${conv.remark || conv.formalName || conv.title}」的头像`, owner: 'private',
                conversationId: conv.conversationId, fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar',
                currentAssetId: resolvePlatformAvatarAssetId(conv, WECHAT_PLATFORM_ID), currentUrl: conv.avatarUrl,
                hasOverride: hasPlatformAvatarOverride(conv, WECHAT_PLATFORM_ID),
            });
            const openCreateGroup = (convs) => ctx.openCreateGroup(convs, {
                title: '发起群聊', minFriendsError: '发起群聊至少需要 2 位微信好友',
                listClass: 'yuzi-wx-picker-list', itemClass: 'yuzi-wx-picker-row', avatarRenderer: (f) => renderAvatar(f, 'is-sm'),
            });
            const openTransfer = (conv, title = '微信转账', defaultNote = '微信转账') => ctx.openTransfer(conv, {
                title, defaultNote, amountPlaceholder: '输入金额（如 520）',
                notePlaceholder: title === '发红包' ? '恭喜发财，大吉大利' : '添加转账说明（选填）',
                confirmText: title === '发红包' ? '塞钱进红包' : '转账',
                onSent: async () => {
                    activeDrawer = '';
                    await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                },
            });
            const openSendVoice = (conv) => ctx.promptSendText(conv, {
                title: '按住说话 · 发送语音', placeholder: '输入你想说的话（将发送为微信语音气泡）', multiline: true,
                sendFn: (v) => session.sendVoice(conv.conversationId, v, { isGroup: conv.kind === 'group' }),
                onSent: () => { activeDrawer = ''; },
            });
            const openSendLocation = (conv) => ctx.promptSendText(conv, {
                title: '发送位置', placeholder: '输入位置名称（如：涩谷十字路口 · 东京都）',
                sendFn: (v) => session.sendText(conv.conversationId, `[位置] ${v}`, { isGroup: conv.kind === 'group' }),
                onSent: () => { activeDrawer = ''; },
            });
            const openSendMedia = (conv, kind) => {
                const isVideo = kind === 'video', isGroup = conv.kind === 'group', wrap = el('div');
                const input = el('textarea', 'yuzi-wx-dialog-input', { rows: '3', placeholder: isVideo ? '描述这段拍摄视频的内容…' : '描述这张照片/图片的内容…' });
                wrap.append(input);
                let pickedAssetId = '';
                if (!isVideo && typeof facade.intent.saveMedia === 'function') {
                    const pickBtn = btn('从本地相册附加图片（选填）', 'yuzi-wx-link-btn');
                    pickBtn.style.marginTop = '8px';
                    pickBtn.addEventListener('click', () => pickImageFiles(async ([sel]) => {
                        if (!sel?.file || ctx.isDisposed()) return;
                        try {
                            const saved = await facade.intent.saveMedia({ media: { kind: 'chat-image', conversationId: conv.conversationId, mimeType: sel.file.type || 'image/png', blob: sel.file } });
                            if (!saved?.ok || !saved.media?.assetId) throw new Error(saved?.error?.message || '图片保存失败');
                            pickedAssetId = saved.media.assetId;
                            pickBtn.textContent = '已附加本地图片（可重新选择）';
                        } catch (err) { ctx.reportError(err); }
                    }, { multiple: false, maxSizeMB: 8, onError: (m) => showToast(m || '图片读取失败') }));
                    wrap.append(pickBtn);
                }
                modalKit.openDialog({
                    title: isVideo ? '拍摄发送视频' : '相册发送图片', bodyEl: wrap, confirmText: '发送',
                    onConfirm: async () => {
                        const content = asText(input.value);
                        if (!content && !pickedAssetId) { showToast('请输入画面描述'); return true; }
                        const res = isVideo ? await session.sendVideo(conv.conversationId, content, { isGroup }) : await session.sendImage(conv.conversationId, content, { assetId: pickedAssetId, isGroup });
                        if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                        activeDrawer = '';
                        await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                        return false;
                    },
                });
            };

            const renderSubHeader = (titleText, { rightBtn = null, backUnread = 0, white = false } = {}) => {
                const header = el('header', `yuzi-wx-header${white ? ' is-white-header' : ''}`);
                const left = el('div', 'yuzi-wx-header-left');
                const backBtn = iconBtn(WX_ICONS.back(), 'yuzi-wx-header-btn', '返回', () => ctx.popPage(), { 'data-wx-back': '1' });
                if (backUnread > 0) backBtn.append(textEl('span', 'yuzi-wx-back-unread', backUnread > 99 ? '99+' : String(backUnread)));
                left.append(backBtn);
                const right = el('div', 'yuzi-wx-header-right');
                if (rightBtn) right.append(rightBtn);
                header.append(left, textEl('h1', 'yuzi-wx-header-title', titleText), right);
                return header;
            };

            const renderSearchBar = (onChange) => {
                const bar = el('div', 'yuzi-wx-search-bar');
                if (!searchActive) {
                    const pill = btn('', 'yuzi-wx-search-pill', { 'data-wx-search-open': '1' });
                    pill.append(WX_ICONS.search(), textEl('span', '', '搜索'));
                    pill.addEventListener('click', () => {
                        searchActive = true;
                        void ctx.render();
                    });
                    bar.append(pill);
                    return bar;
                }
                const field = el('div', 'yuzi-wx-search-field');
                const input = el('input', 'yuzi-wx-search-input', { type: 'search', placeholder: '搜索', value: searchQuery, 'data-wx-search-input': '1' });
                input.addEventListener('input', () => { searchQuery = input.value;
                onChange?.(); });
                field.append(WX_ICONS.search(), input);
                const cancel = btn('取消', 'yuzi-wx-search-cancel');
                cancel.addEventListener('click', () => {
                    searchActive = false;
                    searchQuery = '';
                    void ctx.render();
                });
                bar.append(field, cancel);
                setTimeout(() => input.focus(), 10);
                return bar;
            };

            const togglePlusPopover = (stateData) => {
                if (plusMenuOpen) { ctx.closeOverlays(); return; }
                if (!ctx.getRoot()) return;
                ctx.closeOverlays();
                plusMenuOpen = true;
                const layer = el('div', 'yuzi-wx-layer');
                layer.style.cssText = 'position:absolute;inset:0;z-index:28;';
                const backdrop = el('div', 'yuzi-wx-plus-backdrop'), menu = el('div', 'yuzi-wx-plus-menu', { role: 'menu' });
                let dispose = () => {};
                [
                    ['发起群聊', WX_ICONS.group, () => openCreateGroup(stateData.conversations)],
                    ['添加朋友', WX_ICONS.addUser, () => ctx.openAddFriend({ title: '添加微信朋友' })],
                    ['扫一扫', WX_ICONS.scan, () => ctx.openAddFriend({ title: '扫一扫 · 添加微信好友' })],
                ].forEach(([label, icon, fn]) => {
                    const it = btn('', 'yuzi-wx-plus-menu-item', { role: 'menuitem' });
                    it.append(icon(), textEl('span', '', label));
                    it.addEventListener('click', () => { dispose(); void fn(); });
                    menu.append(it);
                });
                backdrop.addEventListener('click', () => dispose());
                layer.append(backdrop, menu);
                dispose = ctx.mountTrackedOverlay(layer, { fallbackHost: ctx.getRoot(), onClose: () => { plusMenuOpen = false; } });
                const lr = layer.getBoundingClientRect(), hr = ctx.getRoot().querySelector('.yuzi-wx-header')?.getBoundingClientRect();
                if (hr?.height > 0 && lr.height > 0) menu.style.top = `${Math.round((hr.bottom - lr.top) / (layer.offsetHeight > 0 ? lr.height / layer.offsetHeight : 1) + 2)}px`;
            };

            // ---------- TABS ----------
            function renderChatsTab(stateData) {
                const frag = document.createDocumentFragment();
                const header = el('header', 'yuzi-wx-header is-borderless');
                const right = el('div', 'yuzi-wx-header-right');
                right.append(iconBtn(WX_ICONS.plusCircle(), 'yuzi-wx-header-btn', '更多功能', () => togglePlusPopover(stateData), { 'data-wx-plus-menu': '1' }));
                header.append(el('div', 'yuzi-wx-header-left'), textEl('h1', 'yuzi-wx-header-title', stateData.totalUnread > 0 ? `微信(${stateData.totalUnread > 99 ? '99+' : stateData.totalUnread})` : '微信'), right);

                const body = ctx.createScrollBody('is-surface');
                const listEl = el('div', 'yuzi-wx-chat-list');
                const paintRows = () => {
                    const q = searchQuery.trim().toLowerCase();
                    const rows = stateData.conversations
                        .filter((c) => (c.kind === 'group' ? c.hiddenFromMessages !== true : c.status !== 'contact'))
                        .filter((c) => !q || asText(c.title).toLowerCase().includes(q) || asText(c.formalName).toLowerCase().includes(q) || session.formatCleanPreview(c, ctx.getScopeId()).toLowerCase().includes(q));
                    renderSwipeableChatList(listEl, {
                        rows, emptyClass: 'yuzi-wx-empty',
                        emptyText: q ? `未找到与“${searchQuery}”相关的微信聊天` : '暂无微信聊天\n点右上角「⊕」添加微信朋友或发起群聊',
                        wrapClass: 'yuzi-wx-swipe-item', itemAttrs: (c) => ({ 'data-wx-conversation-id': c.conversationId }),
                        maxLeft: 152, swipedClsLeft: 'is-swiped',
                        renderActions: (conv, clearSwipe) => {
                            const unread = effectiveUnread(conv), acts = el('div', 'yuzi-wx-swipe-actions');
                            const markBtn = btn(unread > 0 ? '标为已读' : '标为未读', 'yuzi-wx-swipe-btn is-read');
                            markBtn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                localUnreadOverrides.set(conv.conversationId, unread === 0);
                                clearSwipe();
                                void ctx.render();
                            });
                            const delBtn = btn('删除', 'yuzi-wx-swipe-btn is-delete');
                            delBtn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                clearSwipe();
                                ctx.confirmDeleteConv(conv, { title: `删除与“${conv.title}”的聊天？`, confirmText: '删除' });
                            });
                            acts.append(markBtn, delBtn);
                            return [acts];
                        },
                        renderRow: (conv) => {
                            const unread = effectiveUnread(conv), prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const row = btn('', `yuzi-wx-chat-row${prefs.pinned ? ' is-pinned' : ''}`);
                            if (prefs.pinned) row.style.background = 'rgba(0, 0, 0, 0.03)';
                            const avWrap = el('div', 'yuzi-wx-avatar-wrap');
                            avWrap.append(renderAvatar(conv));
                            if (unread > 0) {
                                const badge = textEl('span', `yuzi-wx-badge${prefs.muted ? ' is-muted-dot' : ''}`, prefs.muted ? '' : (unread > 99 ? '99+' : String(unread)));
                                if (prefs.muted) badge.style.cssText = 'min-width:9px;width:9px;height:9px;padding:0;background:#9CA3AF;';
                                avWrap.append(badge);
                            }
                            const main = el('div', 'yuzi-wx-chat-row-main'), top = el('div', 'yuzi-wx-chat-row-top'), bot = el('div', 'yuzi-wx-chat-row-bottom');
                            top.append(textEl('span', 'yuzi-wx-chat-row-name', conv.title || conv.formalName || '未命名'), textEl('span', 'yuzi-wx-chat-row-time', formatStoryListTime(conv.lastMessage?.storyTime, stateData.context.storyTime)));
                            const clean = session.formatCleanPreview(conv, ctx.getScopeId());
                            bot.append(textEl('div', 'yuzi-wx-chat-row-preview', clean || (!conv.lastMessage ? (conv.kind === 'group' ? `${asArray(conv.group?.members).length + 1} 人群聊` : '已添加为微信好友') : '')));
                            if (prefs.muted) {
                                const m = el('span', 'yuzi-wx-muted-icon', { title: '消息免打扰', 'aria-label': '消息免打扰' });
                                m.append(WX_ICONS.bellOff());
                                bot.append(m);
                            }
                            main.append(top, bot); row.append(avWrap, main);
                            return row;
                        },
                        onRowClick: (conv, row) => {
                            row.classList.add('is-tapped');
                            void ctx.openChat(conv.conversationId);
                        },
                    });
                };
                body.append(renderSearchBar(paintRows), listEl);
                paintRows();
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            function renderContactsTab(stateData) {
                const frag = document.createDocumentFragment();
                const header = el('header', 'yuzi-wx-header is-borderless');
                const right = el('div', 'yuzi-wx-header-right');
                right.append(iconBtn(WX_ICONS.addUser(), 'yuzi-wx-header-btn', '添加朋友', () => ctx.openAddFriend({ title: '添加微信朋友' })));
                header.append(el('div', 'yuzi-wx-header-left'), textEl('h1', 'yuzi-wx-header-title', '通讯录'), right);

                const shellWrap = el('div', 'yuzi-wx-contacts-shell'), body = ctx.createScrollBody();
                const friends = stateData.conversations.filter((c) => c.kind === 'private' && ['active', 'contact'].includes(c.status));
                const groups = stateData.conversations.filter((c) => c.kind === 'group' && c.status !== 'dissolved');
                const listArea = el('div'), sectionNodes = new Map();

                const paint = () => {
                    listArea.replaceChildren(); sectionNodes.clear();
                    const q = searchQuery.trim().toLowerCase();
                    if (!q) {
                        const topG = el('section', 'yuzi-wx-cell-group');
                        const mkTop = (label, cls, icon, onClick, val = '') => wxCell({ label, icon, iconClass: cls, extraClass: '', value: val || null, arrow: false, inert: !onClick, onClick });
                        topG.append(
                            mkTop('新的朋友', 'is-orange', WX_ICONS.addUser, () => ctx.openAddFriend({ title: '添加微信朋友' })),
                            mkTop('群聊', 'is-green', WX_ICONS.group, () => ctx.pushPage({ type: 'groups' }), groups.length ? String(groups.length) : ''),
                            mkTop('标签', 'is-blue', WX_ICONS.tag, null),
                            mkTop('公众号', 'is-teal', WX_ICONS.officialAccount, null),
                        );
                        listArea.append(topG);
                    }
                    const filtered = q ? friends.filter((f) => asText(f.remark || f.formalName || f.title).toLowerCase().includes(q)) : friends;
                    groupContacts(filtered).forEach(({ letter, contacts }) => {
                        const lh = textEl('div', 'yuzi-wx-section-letter', letter, { 'data-wx-letter': letter });
                        sectionNodes.set(letter, lh); listArea.append(lh);
                        const g = el('section', 'yuzi-wx-cell-group');
                        contacts.forEach((c) => {
                            const r = btn('', 'yuzi-wx-cell');
                            r.append(renderAvatar(c, 'is-sm'), textEl('span', 'yuzi-wx-cell-label', c.remark || c.formalName || c.title));
                            r.addEventListener('click', () => {
                                r.classList.add('is-tapped');
                                ctx.pushPage({ type: 'profile', conversationId: c.conversationId });
                            });
                            g.append(r);
                        });
                        listArea.append(g);
                    });
                    listArea.append(textEl('div', 'yuzi-wx-contacts-footer', `${filtered.length} 个朋友`));
                };
                body.append(renderSearchBar(paint), listArea); paint(); shellWrap.append(body);

                const sections = groupContacts(friends);
                if (sections.length) {
                    const bar = el('aside', 'yuzi-wx-index-bar', { 'aria-label': '字母索引' });
                    ['↑', ...sections.map((s) => s.letter)].forEach((letter) => {
                        const lb = btn(letter, 'yuzi-wx-index-letter', { 'data-wx-jump-letter': letter });
                        lb.addEventListener('click', () => {
                            if (letter === '↑') body.scrollTo({ top: 0, behavior: 'smooth' });
                            else sectionNodes.get(letter)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            bar.querySelectorAll('.is-active').forEach((n) => n.classList.remove('is-active'));
                            lb.classList.add('is-active');
                            shellWrap.querySelector('.yuzi-wx-letter-toast')?.remove();
                            clearTimeout(letterToastTimer);
                            const toast = textEl('div', 'yuzi-wx-letter-toast', letter);
                            shellWrap.append(toast);
                            letterToastTimer = setTimeout(() => toast.remove(), 600);
                        });
                        bar.append(lb);
                    });
                    shellWrap.append(bar);
                }
                frag.append(header, shellWrap, tabBar(stateData.totalUnread));
                return frag;
            }

            function renderDiscoverTab(stateData) {
                const frag = document.createDocumentFragment();
                const header = el('header', 'yuzi-wx-header');
                header.append(el('div', 'yuzi-wx-header-left'), textEl('h1', 'yuzi-wx-header-title', '发现'), el('div', 'yuzi-wx-header-right'));
                const body = ctx.createScrollBody();
                const grp = (...rows) => {
                    const g = el('section', 'yuzi-wx-cell-group');
                    g.append(...rows);
                    return g;
                };
                body.append(
                    grp(wxCell({ label: '朋友圈', icon: WX_ICONS.moments, extraClass: 'is-plain', attrs: { 'data-wx-open-moments': '1' }, tapFeedback: true, onClick: () => ctx.pushPage({ type: 'moments' }) })),
                    grp(wxInertPlain('视频号', WX_ICONS.channels)),
                    grp(wxInertPlain('扫一扫', WX_ICONS.scan), wxInertPlain('摇一摇', WX_ICONS.shake)),
                    grp(wxInertPlain('看一看', WX_ICONS.spark), wxInertPlain('搜一搜', WX_ICONS.searchDiscover)),
                    grp(wxInertPlain('小程序', WX_ICONS.miniProgram)),
                );
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            function renderMeTab(stateData) {
                const frag = document.createDocumentFragment();
                const header = el('header', 'yuzi-wx-header is-white-header is-me-header');
                header.append(el('div', 'yuzi-wx-header-left'), el('div'), el('div', 'yuzi-wx-header-right'));
                const body = ctx.createScrollBody(), { selfName, entity: selfEntity } = buildSelfEntity(stateData);

                const meBlock = el('section', 'yuzi-wx-me-block'), meCard = btn('', 'yuzi-wx-me-card');
                const info = el('div', 'yuzi-wx-me-info'), wxid = el('p', 'yuzi-wx-me-wxid'), qrWrap = el('span');
                qrWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
                const qr = WX_ICONS.qr();
                qr.style.cssText = 'width:18px;height:18px;flex-shrink:0;';
                const ch = WX_ICONS.chevronRight();
                ch.style.cssText = 'width:16px;height:16px;flex-shrink:0;';
                qrWrap.append(qr, ch);
                wxid.append(textEl('span', '', `微信号：${wxIdFor(selfName, 'self')}`), qrWrap);
                info.append(textEl('h2', 'yuzi-wx-me-name', selfName), wxid);
                meCard.append(renderAvatar(selfEntity, 'is-lg'), info);
                meCard.addEventListener('click', () => ctx.pushPage({ type: 'me-edit' }));

                const statusRow = el('div', 'yuzi-wx-status-row');
                const statusBtn = btn(selfStatus ? `● ${selfStatus}` : '+ 状态', `yuzi-wx-status-pill${selfStatus ? ' is-set' : ''}`, { 'data-wx-status-btn': '1' });
                statusBtn.addEventListener('click', () => {
                    const grid = el('div', 'yuzi-wx-status-grid'); let picked = selfStatus;
                    WX_STATUS_PRESETS.forEach((st) => {
                        const b = btn(st, `yuzi-wx-status-choice${picked === st ? ' is-active' : ''}`);
                        b.addEventListener('click', () => {
                            picked = picked === st ? '' : st;
                            grid.querySelectorAll('.yuzi-wx-status-choice').forEach((n) => n.classList.toggle('is-active', n.textContent === picked));
                        });
                        grid.append(b);
                    });
                    modalKit.openDialog({
                        title: '设置我的微信状态',
                        bodyEl: grid,
                        confirmText: '就这样',
                        onConfirm: async () => {
                            selfStatus = picked;
                            showToast(selfStatus ? `状态已设为「${selfStatus}」` : '已结束状态');
                            await ctx.render();
                        },
                    });
                });
                statusRow.append(statusBtn); meBlock.append(meCard, statusRow);

                const row = (label, icon, onClick, value = '') => wxCell({ label, icon, extraClass: 'is-plain', value: value || null, tapFeedback: true, onClick });
                const favCount = listBookmarks(ctx.getScopeId(), WECHAT_PLATFORM_ID).length;
                const grp = (...rows) => {
                    const g = el('section', 'yuzi-wx-cell-group');
                    g.append(...rows);
                    return g;
                };
                body.append(
                    meBlock,
                    grp(wxInertPlain('服务', WX_ICONS.pay)),
                    grp(
                        row('收藏', WX_ICONS.favorites, () => ctx.pushPage({ type: 'favorites' }), favCount ? String(favCount) : ''),
                        row('朋友圈', WX_ICONS.album, () => ctx.pushPage({ type: 'moments' })),
                        wxInertPlain('卡包', WX_ICONS.cards),
                        row('表情', WX_ICONS.yellowEmoji, () => void openPlatformStickerSheet({ facade, container: ctx.getRoot(), onSendSticker: () => showToast('请在聊天界面中点击发送表情'), onChanged: () => {
                            mediaCache.invalidateStickers();
                            void ctx.render();
                        }, onToast: showToast })),
                    ),
                    grp(row('设置', WX_ICONS.gear, () => ctx.pushPage({ type: 'settings' }))),
                );
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            // ---------- CHAT ROOM ----------
            function renderChatPage(token, pageInfo, stateData) {
                const renderedVoiceMode = voiceInputMode;
                return createPlatformChatRoom(ctx, token, pageInfo, stateData, {
                    roomClass: 'yuzi-wx-chat-room', streamClass: 'yuzi-wx-stream',
                    loadOlderAttrVal: 'cid', deferredAttrVal: 'cid',
                    renderFallbackChatsTab: renderChatsTab,
                    canPatch: () => voiceInputMode === renderedVoiceMode,

                    createHeader: (api) => {
                        const moreBtn = iconBtn(WX_ICONS.moreDots(), 'yuzi-wx-header-btn', '聊天信息', () => ctx.pushPage({ type: 'chat-info', conversationId: api.cid }), { 'data-wx-chat-info': api.cid });
                        const headerEl = renderSubHeader('', { rightBtn: moreBtn });
                        const titleEl = headerEl.querySelector('.yuzi-wx-header-title'), backBtn = headerEl.querySelector('[data-wx-back="1"]');
                        return {
                            el: headerEl,
                            sync: () => {
                                const { conv, isGroup, isTyping, convPresence, stateData: sd } = api.view;
                                const wxPres = !isGroup ? getPresenceUiForPlatform('wechat', convPresence, { isTyping }) : null;
                                if (titleEl) titleEl.textContent = wxPres?.titleOverride || (isGroup ? `${conv.title}(${asArray(conv.group?.members).length + 1})` : (conv.remark || conv.formalName || conv.title));
                                const otherUnread = sd.conversations.filter((c) => c.conversationId !== api.cid && !getConvPrefs(ctx.getScopeId(), c.conversationId).muted).reduce((s, c) => s + effectiveUnread(c), 0);
                                let pill = backBtn?.querySelector('.yuzi-wx-back-unread');
                                if (otherUnread > 0 && backBtn) {
                                    if (!pill) {
                                        pill = el('span', 'yuzi-wx-back-unread');
                                        backBtn.append(pill);
                                    }
                                    pill.textContent = otherUnread > 99 ? '99+' : String(otherUnread);
                                } else pill?.remove();
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, stateData: sd, selfName, resolvePersonName } = api.view;
                        const selfIdentity = buildSelfEntity(sd).entity;
                        const triggerTickle = (targetName, avEl) => {
                            if (avEl) {
                                avEl.classList.remove('is-tickled');
                                void avEl.offsetWidth;
                                avEl.classList.add('is-tickled');
                            }
                            const tipText = `你拍了拍${targetName}`;
                            if (api.stream.isConnected) {
                                api.stream.append(textEl('div', 'yuzi-wx-system-tip', tipText));
                                api.stream.scrollTop = api.stream.scrollHeight;
                            }
                            const prep = !isGroup ? prepareOutgoingSend(ctx.getScopeId(), api.cid, { isPoke: true }) : { silent: false };
                            void session.sendText(api.cid, `[拍一拍] ${tipText}`, { isGroup, ...(prep.silent ? { silent: true } : {}) }).then((r) => (r?.ok ? ctx.reloadChat(api.cid, { retain: true, scrollBottom: true }) : undefined)).catch(() => {});
                        };

                        let prev = null;
                        visibleMsgs.forEach((msg) => {
                            if (shouldShowStoryTimeDivider(prev, msg, WX_TIME_DIVIDER_THRESHOLD_MS)) {
                                api.stream.append(textEl('div', 'yuzi-wx-time-pill', formatStoryTimeDivider(msg.storyTime, sd.context.storyTime)));
                            }
                            const rawContent = asText(msg.content);
                            if (msg.senderType === 'system' || msg.type === 'system') {
                                api.stream.append(textEl('div', 'yuzi-wx-system-tip', session.stripCallIdSuffix(rawContent)));
                                prev = msg;
                                return;
                            }
                            if (msg.type === 'recalled') {
                                const who = msg.senderType === 'self' ? '你' : (asText(msg.senderName || conv.remark || conv.formalName || conv.title) || '对方');
                                api.stream.append(textEl('div', 'yuzi-wx-system-tip', `${who}撤回了一条消息`));
                                prev = msg;
                                return;
                            }
                            if (msg.type === 'text' && rawContent.startsWith('[拍一拍] ')) {
                                api.stream.append(textEl('div', 'yuzi-wx-system-tip', rawContent.slice(6).trim()));
                                prev = msg;
                                return;
                            }

                            const isSelf = msg.senderType === 'self';
                            const row = el('div', `yuzi-wx-msg-row${isSelf ? ' is-self' : ''}`, { 'data-wx-msg-id': msg.messageId });
                            const senderPerson = isSelf ? selfIdentity : isGroup ? (asArray(conv.group?.members).find((m) => m.personId === msg.senderId) || { formalName: msg.senderName || '群成员', avatarAssetId: msg.senderAvatarAssetId }) : conv;
                            const avNode = renderAvatar(senderPerson, 'is-chat');
                            avNode.style.cursor = 'pointer';
                            let clickTimer = null;
                            avNode.addEventListener('click', () => {
                                if (clickTimer) {
                                    clearTimeout(clickTimer);
                                    clickTimer = null;
                                    triggerTickle(isSelf ? '自己' : `“${senderPerson.remark || senderPerson.formalName || senderPerson.title || '对方'}”`, avNode);
                                    return;
                                }
                                clickTimer = setTimeout(() => {
                                    clickTimer = null;
                                    if (!isSelf && !isGroup) ctx.pushPage({ type: 'profile', conversationId: api.cid });
                                }, 240);
                            });
                            row.append(avNode);

                            const col = el('div', 'yuzi-wx-msg-col');
                            if (isGroup && !isSelf) col.append(textEl('span', 'yuzi-wx-msg-sender', asText(msg.senderName || senderPerson?.formalName) || '群成员'));

                            const bindMenu = (target) => api.bindLongPress(target, () => openAnchoredMessageMenu(ctx, {
                                conversation: conv, message: msg, anchorEl: target, visibleMessages: visibleMsgs, selfName, resolvePersonName,
                                onQuote: async (m) => {
                                    quoteDrafts.set(api.cid, m);
                                    await ctx.render();
                                },
                                isTranscriptExpanded: expandedTranscripts.has(msg.messageId),
                                onToggleTranscript: async (m) => {
                                    expandedTranscripts.has(m.messageId) ? expandedTranscripts.delete(m.messageId) : expandedTranscripts.add(m.messageId);
                                    await ctx.render();
                                },
                                isBookmarked: isMessageBookmarked(ctx.getScopeId(), msg.messageId, WECHAT_PLATFORM_ID),
                                onBookmarkToggle: (m) => {
                                    const res = toggleMessageBookmark(ctx.getScopeId(), {
                                        platform: WECHAT_PLATFORM_ID, conversationId: api.cid, conversationTitle: conv.remark || conv.formalName || conv.title,
                                        messageId: m.messageId, senderName: m.senderType === 'self' ? '我' : (m.senderName || conv.remark || conv.formalName || conv.title),
                                        content: formatBookmarkPreview(m, session.stripCallIdSuffix), storyTime: m.storyTime,
                                    });
                                    showToast(res.saved ? '已收藏' : '已取消收藏');
                                },
                                icons: { quote: WX_ICONS.quote, copy: WX_ICONS.copy, transcript: WX_ICONS.quote, bookmark: WX_ICONS.favorites, edit: WX_ICONS.edit, recall: WX_ICONS.undo, showStory: WX_ICONS.spark, multiStory: WX_ICONS.select, delete: WX_ICONS.trash },
                                labels: { deleteConfirmTitle: '删除这条消息？' },
                                classes: { layer: 'yuzi-wx-layer', backdrop: 'yuzi-wx-msg-menu-backdrop', menu: 'yuzi-wx-msg-menu', menuAttr: 'data-wx-msg-menu', item: 'yuzi-wx-msg-menu-btn', autoGridCols: true },
                                headerSelector: '.yuzi-wx-header', composerSelector: '.yuzi-wx-composer-wrap', arrowVar: '--yuzi-wx-menu-arrow-x',
                            }));

                            const callInfo = msg.type === 'text' ? parseCallBubbleMessage(rawContent) : null;
                            if (msg.type === 'transfer') {
                                const tr = asObject(msg.transfer), settled = tr.status && tr.status !== 'pending';
                                const card = btn('', `yuzi-wx-transfer-card${settled ? ' is-settled' : ''}`, { 'data-wx-transfer': msg.messageId });
                                const tb = el('div', 'yuzi-wx-transfer-body'), ti = el('div', 'yuzi-wx-transfer-icon'), tc = el('div', 'yuzi-wx-transfer-copy');
                                ti.append(tr.status === 'accepted' ? WX_ICONS.check() : WX_ICONS.transferArrows());
                                tc.append(textEl('div', 'yuzi-wx-transfer-amount', formatPlatformMoney(tr.amount, tr.currency, '人民币')),
                                    textEl('div', 'yuzi-wx-transfer-note', tr.status === 'accepted' ? (isSelf ? '已被接收' : '已收款') : (tr.status === 'returned' || tr.status === 'rejected') ? '已退还' : (asText(tr.note) || '请收款')));
                                tb.append(ti, tc);
                                card.append(tb, textEl('div', 'yuzi-wx-transfer-foot', '微信转账'));
                                card.addEventListener('click', () => openTransferDetailSheet(ctx, conv, msg, {
                                    sheetClass: 'yuzi-wx-transfer-sheet', headerClass: 'yuzi-wx-header is-white-header', bodyClass: 'yuzi-wx-transfer-sheet-body',
                                    closeIcon: WX_ICONS.close, closeBtnClass: 'yuzi-wx-header-btn', defaultCurrency: '人民币', defaultNote: '微信转账',
                                    moneyClass: 'yuzi-wx-transfer-big-money', noteStyle: 'font-size:13.5px;color:var(--yuzi-wx-text-secondary);',
                                    acceptBtnClass: 'yuzi-wx-primary-btn', returnBtnClass: 'yuzi-wx-link-btn',
                                    renderStatusVisual: (status, stLabel) => {
                                        const circle = el('div', `yuzi-wx-transfer-status-circle is-${status}`);
                                        circle.append(status === 'accepted' ? WX_ICONS.check() : WX_ICONS.transferArrows());
                                        const stTitle = textEl('div', '', stLabel);
                                        stTitle.style.cssText = 'font-size:16px;font-weight:500;';
                                        return [circle, stTitle];
                                    },
                                }));
                                bindMenu(card); col.append(card);
                            } else if (msg.type === 'voice') {
                                const secs = voiceSeconds(msg), playing = voiceController.isPlaying(msg.messageId), loading = voiceController.isLoading(msg.messageId);
                                const wrap = el('div', 'yuzi-wx-voice-wrap');
                                const bubble = btn('', `yuzi-wx-bubble yuzi-wx-voice-bubble${playing ? ' is-playing' : ''}${loading ? ' is-voice-loading' : ''}`, { 'data-wx-voice-play': msg.messageId });
                                bubble.style.minWidth = `${Math.min(205, 76 + secs * 3)}px`;
                                const wave = WX_ICONS.voiceWave();
                                wave.classList.add('yuzi-wx-voice-wave');
                                bubble.append(wave, textEl('span', '', loading ? '合成中…' : `${secs}"`));
                                bubble.addEventListener('click', () => {
                                    listenedVoiceIds.add(msg.messageId);
                                    void voiceController.togglePlay({ conversationId: api.cid, message: msg, onFallbackTranscript: () => {
                                        expandedTranscripts.add(msg.messageId);
                                        void ctx.render();
                                    } });
                                });
                                bindMenu(bubble);
                                wrap.append(bubble, buildVoiceTranscriptBtn(expandedTranscripts.has(msg.messageId), () => {
                                    expandedTranscripts.has(msg.messageId) ? expandedTranscripts.delete(msg.messageId) : expandedTranscripts.add(msg.messageId);
                                    void ctx.render();
                                }));
                                if (!isSelf && !listenedVoiceIds.has(msg.messageId)) wrap.append(el('span', 'yuzi-wx-voice-unread-dot', { 'aria-label': '未读语音' }));
                                col.append(wrap);
                                if (expandedTranscripts.has(msg.messageId)) col.append(textEl('div', 'yuzi-wx-voice-transcript', parseQQVoiceText(msg.content).displayText));
                            } else if (msg.type === 'sticker') {
                                const s = buildStickerBubbleNode(ctx, msg, { wrapClass: 'yuzi-wx-sticker-wrap', imgClass: 'yuzi-wx-sticker-img', fallbackClass: 'yuzi-wx-bubble', attrName: 'data-wx-sticker-id' });
                                bindMenu(s); col.append(s);
                            } else if (msg.type === 'image' || msg.type === 'video') {
                                const isVid = msg.type === 'video';
                                const { wrap, card } = buildMediaBubbleNode(ctx, conv, msg, {
                                    cardClass: 'yuzi-wx-media-card', fallbackClass: 'yuzi-wx-media-fallback',
                                    fallbackText: isVid ? `▶ [视频] ${rawContent || '点击查看视频描述'}` : `[图片] ${rawContent || '点击查看'}`,
                                    cardAttrs: { [isVid ? 'data-wx-video-msg' : 'data-wx-image-msg']: msg.messageId },
                                    imggenAttr: isVid ? '' : 'data-wx-imggen', isVideo: isVid,
                                });
                                bindMenu(card); col.append(wrap);
                            } else if (rawContent.startsWith('[位置] ')) {
                                const loc = buildLocationCardNode(rawContent.slice(5), { icon: WX_ICONS.location, cardClass: 'yuzi-wx-location-card', infoClass: 'yuzi-wx-location-head', nameClass: 'yuzi-wx-location-name', subClass: 'yuzi-wx-location-sub', mapClass: 'yuzi-wx-location-map' });
                                bindMenu(loc); col.append(loc);
                            } else if (callInfo) {
                                const cb = buildCallBubbleNode(ctx, callInfo, 'data-wx-call-bubble');
                                bindMenu(cb); col.append(cb);
                            } else {
                                const b = textEl('div', 'yuzi-wx-bubble', session.stripCallIdSuffix(rawContent));
                                bindMenu(b); col.append(b);
                            }
                            if (msg.quote?.content) {
                                const who = asText(msg.quote.senderName), body = session.stripCallIdSuffix(msg.quote.content);
                                col.append(textEl('div', 'yuzi-wx-quote-tag', who ? `${who}：${body}` : body));
                            }
                            row.append(col); api.stream.append(row); prev = msg;
                        });
                    },

                    createComposer: (api) => {
                        const composerWrap = el('div', 'yuzi-wx-composer-wrap', { 'data-phone-bottom-bar': '' });
                        const mentionBar = el('div', 'yuzi-wx-mention-bar');
                        mentionBar.hidden = true;
                        if (api.isGroup) composerWrap.append(mentionBar);

                        const row = el('div', 'yuzi-wx-composer-row');
                        const voiceToggle = iconBtn(renderedVoiceMode ? WX_ICONS.keyboardBtn() : WX_ICONS.voiceBtn(), 'yuzi-wx-composer-icon',
                            renderedVoiceMode ? '切换到键盘输入' : '切换到语音输入', () => {
                                voiceInputMode = !voiceInputMode;
                                activeDrawer = '';
                                void ctx.render();
                            }, { 'data-wx-voice-toggle': '1' });
                        row.append(voiceToggle);

                        let inputNode = null, holdBtn = null, quoteBarEl = null, renderedQuoteKey = '', drawerEl = null, renderTilesFn = null;
                        let lastRightSig = '';
                        const setComposerText = (t) => {
                            drafts.set(api.cid, t);
                            if (inputNode) {
                                inputNode.value = t;
                                if (!t) inputNode.style.height = '';
                                ctx.composerAutoHeight.schedule(inputNode);
                            }
                        };
                        const dispatchSend = () => {
                            if (!inputNode || !api.view.canSend) return;
                            const raw = inputNode.value; setComposerText(''); syncRight();
                            if (!asText(raw)) return;
                            void api.submitText(raw, {
                                drafts, quoteMap: quoteDrafts, getExtraSendOpts: (c) => extractGroupMentions(api.view.conv, c),
                            }).catch((err) => {
                                setComposerText(raw);
                                syncRight();
                                ctx.reportError(err);
                            });
                        };

                        if (renderedVoiceMode) {
                            holdBtn = btn('按住 说话', 'yuzi-wx-hold-talk-btn', { 'data-wx-hold-talk': '1' });
                            holdBtn.addEventListener('click', () => openSendVoice(api.view.conv));
                            row.append(holdBtn);
                        } else {
                            inputNode = api.wireTextarea(el('textarea', 'yuzi-wx-input', { rows: '1', 'aria-label': '微信消息输入框', 'data-wx-input': '1' }), {
                                drafts, onSubmit: dispatchSend,
                                onFocus: () => { if (activeDrawer) {
                                    activeDrawer = '';
                                    syncDrawer();
                                } },
                                onInputExtra: () => {
                                    syncRight();
                                    if (!api.isGroup) return;
                                    const m = inputNode.value.slice(0, inputNode.selectionStart).match(/@([^\s@]*)$/u);
                                    if (!m) {
                                        mentionBar.hidden = true;
                                        mentionBar.replaceChildren();
                                        return;
                                    }
                                    const q = m[1].toLowerCase(), list = asArray(api.view.conv.group?.members).filter((mb) => asText(mb.formalName).toLowerCase().includes(q));
                                    mentionBar.replaceChildren(...list.map((mb) => {
                                        const chip = btn(`@${mb.formalName}`, 'yuzi-wx-mention-chip');
                                        chip.addEventListener('click', () => {
                                            const before = inputNode.value.slice(0, inputNode.selectionStart).replace(/@[^\s@]*$/u, `@${mb.formalName} `);
                                            setComposerText(before + inputNode.value.slice(inputNode.selectionStart));
                                            mentionBar.hidden = true;
                                            inputNode.focus();
                                            syncRight();
                                        });
                                        return chip;
                                    }));
                                    mentionBar.hidden = list.length === 0;
                                },
                            });
                            row.append(inputNode);
                        }

                        const emojiBtn = iconBtn(WX_ICONS.emojiBtn(), 'yuzi-wx-composer-icon', '表情', () => {
                            voiceInputMode = false; activeDrawer = '';
                            ctx.openStickerSheet(api.view.conv);
                        }, { 'data-wx-emoji-toggle': '1' });
                        const rightSlot = el('div');
                        rightSlot.style.cssText = 'display:inline-flex;align-items:flex-end;gap:6px;';
                        row.append(emojiBtn, rightSlot);
                        composerWrap.append(row);

                        const batchCtrl = createBatchSendButton(ctx, api, {
                            attrs: { 'data-wx-batch-send': '1' },
                            getQuoteMessageId: () => quoteDrafts.get(api.cid)?.messageId || '',
                            getSendOptions: (_c, s) => ({ isGroup: api.isGroup, ...extractGroupMentions(api.view.conv, s) }),
                            getDraftText: () => (inputNode ? inputNode.value : (drafts.get(api.cid) || '')),
                            onDraftSaved: () => {
                                setComposerText('');
                                quoteDrafts.delete(api.cid);
                                syncQuote();
                            },
                            onAfterDone: () => syncRight(),
                            failToast: '暂时无法请求回复',
                        });
                        const stopBtn = createStopGenButton(ctx, api, { label: '停止', className: 'yuzi-wx-send-btn is-stop', attrs: { 'data-wx-stop': '1' } });

                        const syncRight = () => {
                            const { isRunning, canSend } = api.view;
                            const showSend = !isRunning && !renderedVoiceMode && asText(inputNode?.value).length > 0 && canSend;
                            const showBatch = !isRunning && session.isBatchSendMode() && canSend;
                            const sig = `${+isRunning}:${+showSend}:${+showBatch}:${+batchCtrl.isBusy()}`;
                            if (sig === lastRightSig && rightSlot.childElementCount > 0) return;
                            lastRightSig = sig;
                            rightSlot.replaceChildren();
                            if (isRunning) { rightSlot.append(stopBtn); return; }
                            if (showSend) {
                                const sb = btn('发送', 'yuzi-wx-send-btn', { 'data-wx-send': '1' });
                                sb.addEventListener('click', dispatchSend);
                                rightSlot.append(sb);
                            } else {
                                rightSlot.append(iconBtn(WX_ICONS.plusCircle(), 'yuzi-wx-composer-icon', '更多功能', () => {
                                    const next = activeDrawer === 'plus' ? '' : 'plus';
                                    if (next && !activeDrawer) animateDrawerNext = true;
                                    activeDrawer = next;
                                    void ctx.render();
                                }, { 'data-wx-drawer-toggle': '1' }));
                            }
                            if (showBatch) rightSlot.append(batchCtrl.button);
                        };

                        const syncQuote = () => {
                            const q = quoteDrafts.get(api.cid);
                            if (!q) {
                                quoteBarEl?.remove();
                                quoteBarEl = null;
                                renderedQuoteKey = '';
                                return;
                            }
                            const txt = `${q.senderName || '消息'}：${formatBookmarkPreview(q, session.stripCallIdSuffix)}`;
                            const k = `${asText(q.messageId)}|${txt}`;
                            if (quoteBarEl && renderedQuoteKey === k) return;
                            quoteBarEl?.remove();
                            const bar = el('div', 'yuzi-wx-quote-bar');
                            bar.append(textEl('div', 'yuzi-wx-quote-bar-pill', txt), iconBtn(WX_ICONS.close(), 'yuzi-wx-header-btn', '取消引用', () => {
                                quoteDrafts.delete(api.cid);
                                void ctx.render();
                            }));
                            composerWrap.insertBefore(bar, api.isGroup ? mentionBar : row);
                            quoteBarEl = bar; renderedQuoteKey = k;
                        };

                        const syncDrawer = () => {
                            if (activeDrawer !== 'plus') {
                                drawerEl?.remove();
                                drawerEl = renderTilesFn = null;
                                return;
                            }
                            if (drawerEl && drawerEl.parentNode === composerWrap) {
                                renderTilesFn?.();
                                return;
                            }
                            const drawer = el('div', `yuzi-wx-drawer${animateDrawerNext ? ' is-animating' : ''}`, { 'data-wx-plus-drawer': '1' });
                            animateDrawerNext = false;
                            const grid = el('div', 'yuzi-wx-plus-grid');
                            const tilePages = [
                                [
                                    { label: '相册', icon: WX_ICONS.gallery, onClick: () => openSendMedia(api.view.conv, 'image') },
                                    { label: '拍摄', icon: WX_ICONS.camera, onClick: () => openSendMedia(api.view.conv, 'video') },
                                    { label: '视频通话', icon: WX_ICONS.video, onClick: () => {
                                        activeDrawer = '';
                                        ctx.openCallChoiceSheet(api.view.conv, api.view.stateData, { title: '发起通话' });
                                    } },
                                    { label: '位置', icon: WX_ICONS.location, onClick: () => openSendLocation(api.view.conv) },
                                    { label: '红包', icon: WX_ICONS.redPacket, onClick: () => openTransfer(api.view.conv, '发红包', '恭喜发财，大吉大利') },
                                    { label: '转账', icon: WX_ICONS.transferArrows, onClick: () => openTransfer(api.view.conv) },
                                    { label: '语音输入', icon: WX_ICONS.voiceBtn, onClick: () => openSendVoice(api.view.conv) },
                                    { label: '收藏', icon: WX_ICONS.favoritesPlain, allowReadOnly: true, onClick: () => {
                                        activeDrawer = '';
                                        ctx.pushPage({ type: 'favorites' });
                                    } },
                                ],
                                [
                                    { label: '语音通话', icon: WX_ICONS.phone, onClick: () => {
                                        activeDrawer = '';
                                        ctx.startCall(api.view.conv, 'voice', api.view.stateData);
                                    } },
                                    { label: '表情', icon: WX_ICONS.emojiBtn, onClick: () => {
                                        activeDrawer = '';
                                        ctx.openStickerSheet(api.view.conv);
                                    } },
                                    { label: '请求回复', icon: WX_ICONS.refresh, allowReadOnly: true, onClick: async () => {
                                        activeDrawer = '';
                                        await api.triggerRetry();
                                    } },
                                ],
                            ];
                            renderTilesFn = () => grid.replaceChildren(...(tilePages[plusDrawerPage] || tilePages[0]).map((t) => {
                                const b = btn('', 'yuzi-wx-plus-tile', { 'data-wx-tile': t.label }), box = el('span', 'yuzi-wx-plus-tile-box');
                                box.append(t.icon());
                                b.append(box, textEl('span', '', t.label));
                                b.disabled = !api.view.canSend && !t.allowReadOnly;
                                b.addEventListener('click', t.onClick);
                                return b;
                            }));
                            renderTilesFn();
                            const dots = el('div', 'yuzi-wx-drawer-dots');
                            [0, 1].forEach((idx) => {
                                const d = btn('', `yuzi-wx-drawer-dot${plusDrawerPage === idx ? ' is-active' : ''}`, { 'aria-label': `功能面板第 ${idx + 1} 页` });
                                d.addEventListener('click', () => {
                                    if (plusDrawerPage === idx) return;
                                    plusDrawerPage = idx;
                                    renderTilesFn();
                                    dots.querySelectorAll('.yuzi-wx-drawer-dot').forEach((n, i) => n.classList.toggle('is-active', i === plusDrawerPage));
                                });
                                dots.append(d);
                            });
                            drawer.append(grid, dots);
                            composerWrap.append(drawer);
                            drawerEl = drawer;
                        };

                        return {
                            el: composerWrap, getInput: () => inputNode,
                            sync: () => {
                                const canSend = api.view.canSend;
                                if (inputNode) {
                                    inputNode.disabled = !canSend;
                                    inputNode.setAttribute('placeholder', canSend ? '' : '当前会话只读');
                                }
                                if (holdBtn) holdBtn.disabled = !canSend;
                                emojiBtn.disabled = !canSend;
                                syncRight(); syncQuote(); syncDrawer();
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGES ----------
            function renderProfilePage(pageInfo, stateData) {
                const conv = stateData.conversations.find((c) => c.conversationId === pageInfo.conversationId);
                if (!conv) { ctx.pageStack.pop(); return renderContactsTab(stateData); }
                const frag = document.createDocumentFragment();
                frag.append(renderSubHeader('', { rightBtn: iconBtn(WX_ICONS.moreDots(), 'yuzi-wx-header-btn', '资料设置', () => ctx.pushPage({ type: 'chat-info', conversationId: conv.conversationId })), white: true }));
                const body = ctx.createScrollBody(), block = el('section', 'yuzi-wx-me-block'), card = el('div', 'yuzi-wx-me-card');
                const av = renderAvatar(conv, 'is-lg');
                av.style.cursor = 'pointer';
                av.title = '点击更换或查看头像';
                av.addEventListener('click', () => openFriendAvatar(conv));
                const info = el('div', 'yuzi-wx-me-info');
                info.append(textEl('h2', 'yuzi-wx-me-name', conv.remark || conv.formalName || conv.title), textEl('p', 'yuzi-wx-me-wxid', `微信号：${wxIdFor(conv.formalName, conv.personId)}`));
                if (conv.remark && conv.formalName && conv.remark !== conv.formalName) info.append(textEl('p', 'yuzi-wx-me-wxid', `昵称：${conv.formalName}`));
                if (conv.signature) info.append(textEl('p', 'yuzi-wx-me-wxid', `个性签名：${conv.signature}`));
                card.append(av, info); block.append(card);

                const g1 = el('section', 'yuzi-wx-cell-group');
                g1.append(
                    wxCell({ label: '设置备注和标签', value: conv.remark || '', onClick: () => ctx.openRemarkPrompt(conv) }),
                    wxCell({ label: '更换头像', trailing: renderAvatar(conv, 'is-mini'), attrs: { 'data-wx-edit-friend-avatar': conv.conversationId }, onClick: () => openFriendAvatar(conv) }),
                );
                if (conv.personId) g1.append(wxCell({ label: '联系人音色', value: conv.voice?.name || (conv.voiceId ? '已配置' : '未配置'), attrs: { 'data-wx-contact-voice': conv.personId }, onClick: () => void ctx.openContactVoice(conv.personId, conv.voiceId, conv.voice) }));

                const g2 = el('section', 'yuzi-wx-cell-group');
                const sendBtn = btn('', 'yuzi-wx-profile-action');
                sendBtn.append(WX_ICONS.tabChat(false), textEl('span', '', conv.status === 'readonly' ? '查看聊天记录' : '发消息'));
                sendBtn.addEventListener('click', async () => {
                    if (conv.status === 'contact' && typeof facade.intent.activatePrivateContact === 'function') {
                        const r = await facade.intent.activatePrivateContact({ conversationId: conv.conversationId });
                        if (!r?.ok) { showToast(r?.error?.message || '无法发起聊天'); return; }
                    }
                    ctx.pageStack.pop(); void ctx.openChat(conv.conversationId);
                });
                const callBtn = btn('', 'yuzi-wx-profile-action');
                callBtn.append(WX_ICONS.video(), textEl('span', '', '音视频通话'));
                callBtn.addEventListener('click', () => ctx.openCallChoiceSheet(conv, stateData));
                g2.append(sendBtn, callBtn);
                if (conv.status !== 'readonly') {
                    const rm = btn('删除联系人', 'yuzi-wx-profile-action is-danger');
                    rm.addEventListener('click', () => modalKit.openDialog({
                        title: `将联系人“${conv.formalName}”删除，同时删除与该联系人的聊天记录？`, confirmText: '删除', danger: true,
                        onConfirm: async () => {
                            const r = await facade.intent.removePrivateFriend?.({ conversationId: conv.conversationId });
                            if (!r?.ok) throw new Error(r?.error?.message || '删除失败');
                            session.resetMessages(conv.conversationId);
                            ctx.pageStack.pop();
                            await ctx.render();
                        },
                    }));
                    g2.append(rm);
                }
                body.append(block, g1, g2); frag.append(body);
                return frag;
            }

            function renderChatInfoPage(pageInfo, stateData) {
                const conv = stateData.conversations.find((c) => c.conversationId === pageInfo.conversationId);
                if (!conv) { ctx.pageStack.pop(); return renderChatsTab(stateData); }
                const isGroup = conv.kind === 'group', memberCount = isGroup ? asArray(conv.group?.members).length + (conv.group?.selfExited ? 0 : 1) : 1;
                const frag = document.createDocumentFragment();
                frag.append(renderSubHeader(isGroup ? `聊天信息(${memberCount})` : '聊天信息'));
                const body = ctx.createScrollBody(), grid = el('section', 'yuzi-wx-member-grid');
                const members = isGroup ? [...(conv.group?.selfExited ? [] : [buildSelfEntity(stateData).entity]), ...asArray(conv.group?.members)] : [conv];
                members.forEach((m) => {
                    const tile = btn('', 'yuzi-wx-member-tile');
                    tile.append(renderAvatar(m), textEl('span', 'yuzi-wx-member-tile-name', m.formalName || m.title || '成员'));
                    tile.addEventListener('click', () => (isGroup ? ctx.openGroupManage(conv, stateData) : ctx.pushPage({ type: 'profile', conversationId: conv.conversationId })));
                    grid.append(tile);
                });
                const addTile = btn('', 'yuzi-wx-member-tile'), addBox = el('span', 'yuzi-wx-member-add-box');
                addBox.append(WX_ICONS.plus());
                addTile.append(addBox, textEl('span', 'yuzi-wx-member-tile-name', isGroup ? '群管理' : '拉人建群'));
                addTile.addEventListener('click', () => (isGroup ? ctx.openGroupManage(conv, stateData) : openCreateGroup(stateData.conversations)));
                grid.append(addTile);

                const g1 = el('section', 'yuzi-wx-cell-group');
                if (isGroup) {
                    g1.append(
                        wxCell({ label: '群聊名称', value: conv.group?.name || conv.title, attrs: { 'data-wx-group-name': conv.conversationId }, onClick: () => ctx.openGroupManage(conv, stateData) }),
                        wxCell({ label: '群聊管理', value: `${memberCount} 人`, attrs: { 'data-wx-group-manage': conv.conversationId }, onClick: () => ctx.openGroupManage(conv, stateData) }),
                    );
                } else {
                    g1.append(wxCell({ label: '更换对方头像', trailing: renderAvatar(conv, 'is-mini'), attrs: { 'data-wx-edit-friend-avatar': conv.conversationId }, onClick: () => openFriendAvatar(conv) }));
                    if (conv.personId) g1.append(wxCell({ label: '联系人音色', value: conv.voice?.name || (conv.voiceId ? '已配置' : '未配置'), attrs: { 'data-wx-contact-voice': conv.personId }, onClick: () => void ctx.openContactVoice(conv.personId, conv.voiceId, conv.voice) }));
                }
                const bgId = asText(conv.backgroundAssetId), bgThumb = bgId ? el('span', 'yuzi-wx-bg-thumb') : null;
                if (bgThumb) mediaCache.bindMediaImage(bgThumb, { assetId: bgId, alt: '' });
                const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId), wbOn = stateData.globalSettings?.worldbook?.enabled === true;
                const swBase = { cellClass: 'yuzi-wx-cell is-flush', labelClass: 'yuzi-wx-cell-label', switchClass: 'yuzi-wx-switch', trackClass: 'yuzi-wx-switch-track' };
                g1.append(
                    wxCell({ label: '设置当前聊天背景', value: bgThumb ? null : '默认', trailing: bgThumb, attrs: { 'data-wx-edit-chat-bg': conv.conversationId }, onClick: () => ctx.openProfileMediaSheet({ title: '设置当前聊天背景', owner: isGroup ? 'group' : 'private', conversationId: conv.conversationId, fieldName: 'backgroundAssetId', mediaKind: 'background', library: 'chat-background', currentAssetId: conv.backgroundAssetId }) }),
                    makeSwitchRow({ ...swBase, label: '置顶聊天', checked: prefs.pinned, inputAttrs: { 'data-wx-toggle-pinned': conv.conversationId }, onChange: (v) => ctx.togglePinPref(conv.conversationId, v, false) }),
                    makeSwitchRow({ ...swBase, label: '消息免打扰', checked: prefs.muted, inputAttrs: { 'data-wx-toggle-muted': conv.conversationId }, onChange: (v) => ctx.toggleMutePref(conv.conversationId, v, false) }),
                    wxCell({ label: '单会话世界书配置', value: !wbOn ? '全局未开' : (conv.injection?.enabled === true ? '已开启' : '已关闭'), attrs: { 'data-wx-worldbook-sheet': conv.conversationId }, onClick: () => ctx.openWorldbook(conv, stateData) }),
                    wxCell({ label: '所属通讯软件', value: '微信（可迁移）', onClick: () => ctx.openMigrate(conv) }),
                );
                const g2 = el('section', 'yuzi-wx-cell-group');
                const delBtn = btn(isGroup ? '清空群聊记录' : '清空并删除会话', 'yuzi-wx-profile-action is-danger', { 'data-wx-delete-conv': conv.conversationId });
                delBtn.addEventListener('click', () => ctx.confirmDeleteConv(conv, { resetStack: true }));
                g2.append(delBtn);
                body.append(grid, g1, g2); frag.append(body);
                return frag;
            }

            function renderGroupsPage(stateData) {
                const frag = document.createDocumentFragment();
                frag.append(renderSubHeader('群聊', { rightBtn: iconBtn(WX_ICONS.plusCircle(), 'yuzi-wx-header-btn', '发起群聊', () => openCreateGroup(stateData.conversations)) }));
                const body = ctx.createScrollBody(), groups = stateData.conversations.filter((c) => c.kind === 'group' && c.status !== 'dissolved');
                if (!groups.length) body.append(textEl('div', 'yuzi-wx-empty', '还没有微信群聊\n点右上角「⊕」发起群聊'));
                else {
                    const g = el('section', 'yuzi-wx-cell-group');
                    groups.forEach((c) => {
                        const r = btn('', 'yuzi-wx-cell');
                        r.append(renderAvatar(c, 'is-sm'), textEl('span', 'yuzi-wx-cell-label', `${c.title} (${asArray(c.group?.members).length + 1})`));
                        r.addEventListener('click', () => {
                            ctx.pageStack.pop();
                            r.classList.add('is-tapped');
                            void ctx.openChat(c.conversationId);
                        });
                        g.append(r);
                    });
                    body.append(g);
                }
                frag.append(body); return frag;
            }

            function renderMomentsPage(stateData) {
                const frag = document.createDocumentFragment();
                frag.append(renderSubHeader('朋友圈'));
                const body = ctx.createScrollBody('is-surface'), { selfName, entity: selfProfile } = buildSelfEntity(stateData);
                const coverId = resolvePlatformCoverAssetId(stateData.selfProfile, WECHAT_PLATFORM_ID);
                const cover = el('div', 'yuzi-wx-moments-cover', { 'data-wx-moments-cover': '1', title: '点击更换朋友圈封面' });
                cover.append(textEl('span', 'yuzi-wx-moments-cover-hint', '轻触更换封面'));
                if (coverId) mediaCache.bindBackgroundImage(cover, coverId, { onLoaded: () => cover.classList.add('has-cover-img') });
                cover.addEventListener('click', () => ctx.openProfileMediaSheet({
                    title: '更换朋友圈封面', owner: 'current', fieldName: 'profileBackgroundAssetId',
                    mediaKind: 'profile-background', library: 'profile-background', currentAssetId: coverId,
                    hasOverride: hasPlatformCoverOverride(stateData.selfProfile, WECHAT_PLATFORM_ID),
                }));
                const me = el('div', 'yuzi-wx-moments-me');
                me.append(textEl('span', 'yuzi-wx-moments-me-name', selfName), renderAvatar(selfProfile, 'is-lg'));
                cover.append(me);
                body.append(cover, buildSocialFeedStreamNode({
                    platform: WECHAT_PLATFORM_ID, scopeId: ctx.getScopeId(), facade, friends: stateData.conversations,
                    selfProfile, selfName, storyTime: stateData.context.storyTime, mediaCache, hostEl: ctx.getRoot(),
                    getSettings: ctx.getSettings, onMutated: () => ctx.scheduleRefresh(), onToast: showToast,
                    onPreviewImage: (src, caption) => ctx.openMediaViewer({ url: src, title: caption || '图片预览', kind: 'image' }),
                    onOpenSettings: () => openSettingsEntry('comm_worldbook', { returnOnBack: true }),
                }));
                frag.append(body); return frag;
            }

            function renderMeEditPage(stateData) {
                const frag = document.createDocumentFragment();
                frag.append(renderSubHeader('个人信息'));
                const body = ctx.createScrollBody(), { selfName, entity: selfEntity } = buildSelfEntity(stateData);
                const g = el('section', 'yuzi-wx-cell-group');
                const avRow = wxCell({
                    label: '头像', trailing: renderAvatar(selfEntity, 'is-me-edit'), attrs: { 'data-wx-edit-self-avatar': '1' },
                    onClick: () => ctx.openProfileMediaSheet({
                        title: '更换我的头像', owner: 'current', fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar',
                        currentAssetId: resolvePlatformAvatarAssetId(stateData.selfProfile, WECHAT_PLATFORM_ID),
                        currentUrl: stateData.context.user?.avatar, hasOverride: hasPlatformAvatarOverride(stateData.selfProfile, WECHAT_PLATFORM_ID),
                    }),
                });
                avRow.style.paddingTop = avRow.style.paddingBottom = '10px';
                g.append(
                    avRow,
                    wxCell({ label: '名字', value: selfName, arrow: false }),
                    wxCell({ label: '微信号', value: wxIdFor(selfName, 'self'), arrow: false }),
                    wxCell({ label: '拍一拍', value: '双击头像触发', arrow: false }),
                    wxCell({
                        label: '个性签名', value: stateData.selfProfile.signature || '未设置',
                        onClick: () => modalKit.openPromptDialog({
                            title: '个性签名', placeholder: '填写个性签名', initialValue: stateData.selfProfile.signature || '', confirmText: '保存',
                            onConfirm: async (signature) => {
                                const r = await facade.intent.updateCurrentProfile?.({ profile: { signature } });
                                if (!r?.ok) throw new Error(r?.error?.message || '保存失败');
                                await ctx.render();
                            },
                        }),
                    }),
                );
                body.append(g); frag.append(body); return frag;
            }

            return {
                renderTab: (_tok, tab, sd) => (tab === 'contacts' ? renderContactsTab(sd) : tab === 'discover' ? renderDiscoverTab(sd) : tab === 'me' ? renderMeTab(sd) : renderChatsTab(sd)),
                renderPage: (tok, page, sd) => {
                    if (page.type === 'chat') return renderChatPage(tok, page, sd);
                    if (page.type === 'profile') return renderProfilePage(page, sd);
                    if (page.type === 'chat-info') return renderChatInfoPage(page, sd);
                    if (page.type === 'groups') return renderGroupsPage(sd);
                    if (page.type === 'moments') return renderMomentsPage(sd);
                    if (page.type === 'favorites') return renderPlatformBookmarksPage(ctx, { header: renderSubHeader('收藏'), emptyClass: 'yuzi-wx-empty', emptyText: '暂无收藏内容\n聊天中长按或右键任意消息选择「收藏」即可保存', itemAttr: 'data-wx-bookmark-id', delClass: 'yuzi-ux-post-act is-danger' });
                    if (page.type === 'settings') {
                        const frag = document.createDocumentFragment();
                        frag.append(renderSubHeader('设置'));
                        const b = ctx.createScrollBody(), g = el('section', 'yuzi-wx-cell-group');
                        g.append(wxCell({ label: '前往 QQ、微信设置', attrs: { 'data-wx-open-comm-settings': '1' }, onClick: () => openSettingsEntry('comm') }));
                        b.append(g, textEl('div', 'yuzi-wx-contacts-footer', 'AI 接口、发送键模式、拟真节奏、世界书、图片与表情库已统一收拢至手机「设置 → QQ、微信设置」，五端共用、改一处即同步。'));
                        frag.append(b); return frag;
                    }
                    if (page.type === 'me-edit') return renderMeEditPage(sd);
                    return renderChatsTab(sd);
                },
            };
        },
    });
}
