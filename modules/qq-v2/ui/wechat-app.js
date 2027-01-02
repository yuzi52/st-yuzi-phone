import { WECHAT_PLATFORM_ID } from '../platforms.js';
import { formatMessageSnippet } from './platform-chat-core.js';
import { getPhoneSettings } from '../../settings.js';
import { getConvPrefs } from '../storage/ux-state-store.js';
import { listBookmarks } from './client-store.js';
import { getPresenceUiForPlatform, prepareOutgoingSend } from './pacing-engine.js';
import { resolvePlatformCoverAssetId } from './media-kit.js';
import {
    asArray, asText, btn, createPlatformDialogUi, createPlatformHandleId,
    createPlatformMediaAttrs, el, formatStoryListTime, formatStoryTimeDivider,
    shouldShowStoryTimeDivider, svgIcon as baseSvgIcon,
} from './platform-shell-kit.js';
import {
    buildActionTiles, buildSelfEntity, createPlatformAppEngine, createPlatformIcons,
    createPlatformSettingsRows, filterChatConversations, frag, getGroupMemberCount, iconBtn,
    makeCellRow, makeGroupSection, renderCommSettingsPage, renderPlatformBookmarksPage,
    renderSwipeableChatList, textEl,
} from './platform-app-engine.js';
import {
    appendSpecialMessageRow, createPlatformChatRoom, getVoiceBubbleState, openTransferDetailSheet,
    renderCommonMessageBody, resolveMessageSender, resolveTransferView, syncCountBadge,
} from './platform-chat-room.js';
import { groupContactsForDirectory } from './conversation-model.js';

const WX_UI = createPlatformDialogUi('wx', {
    actionSheetAttr: 'data-wx-action-sheet',
    actionSheetGapClass: 'yuzi-wx-action-sheet-gap',
    sheetDismissMs: 190,
});
const WX_MEDIA_ATTRS = createPlatformMediaAttrs('wx');
const wxContactSortName = (contact) => contact?.formalName || contact?.title || '';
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
const wxGroup = (...rows) => makeGroupSection('yuzi-wx-cell-group', ...rows);
const wxIdFor = (name, id = '') => createPlatformHandleId('wxid', name, id, 'user', 8);

const formatWxPreview = (msg) => formatMessageSnippet(msg, {
    includeMediaDetail: true,
    formatTransfer: (tr) => `[微信转账] ${asText(tr.note) || '请收款'}`,
});

function extractGroupMentions(conv, text) {
    if (conv?.kind !== 'group') return { mentionIds: [], mentionAll: false };
    const raw = String(text ?? '');
    return {
        mentionAll: /@全体成员(?=\s|$)/u.test(raw),
        mentionIds: asArray(conv.group?.members)
            .filter((m) => asText(m?.formalName) && raw.includes(`@${asText(m.formalName)}`))
            .map((m) => m.personId),
    };
}

export function createWeChatApp(opts = {}) {
    let searchActive = false;
    let searchQuery = '';
    let plusMenuOpen = false;
    let voiceInputMode = false;
    let plusDrawerPage = 0;
    let selfStatus = '';
    let letterToastTimer = null;
    const listenedVoiceIds = new Set();

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: WECHAT_PLATFORM_ID, platformLabel: '微信', prefix: 'wx', icons: WX_ICONS,
        rootMode: 'child', rootAttr: 'data-yuzi-wx-app', stackingMode: 'prepend',
        ui: WX_UI, toastDurationMs: 1800, palette: AVATAR_PALETTE, paletteSeed: 'W', initialFallback: '微',
        avatar: { cls: 'yuzi-wx-avatar', mosaicCls: 'is-group-grid', mosaicCellCls: 'yuzi-wx-avatar-grid-cell', mosaicRequiresTwo: false },
        mediaAttrs: WX_MEDIA_ATTRS, mediaAllowViewFull: true, mediaCoverLabel: '朋友圈封面', callAvatarSize: 'is-lg',
        computeUnreadTotal: (convs, ctx) => convs.reduce((sum, c) => (
            getConvPrefs(ctx.getScopeId(), c.conversationId).muted ? sum : sum + ctx.getEffectiveUnread(c)
        ), 0),
        onCloseOverlays: () => { plusMenuOpen = false; },
        onTabSwitch: () => {
            searchActive = false;
            searchQuery = '';
        },
        onOpenChat: () => {
            plusDrawerPage = 0;
            voiceInputMode = false;
        },
        onDestroy: () => {
            clearTimeout(letterToastTimer);
            plusMenuOpen = false;
        },

        setup(ctx) {
            const { facade, session, mediaCache, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(WX_TABS, u, { badgeClass: 'yuzi-wx-badge', labelClass: 'yuzi-wx-tab-label' });
            const settingsRows = createPlatformSettingsRows(ctx, {
                cell: wxCell,
                switchBase: {
                    cellClass: 'yuzi-wx-cell is-flush',
                    labelClass: 'yuzi-wx-cell-label',
                    switchClass: 'yuzi-wx-switch',
                    trackClass: 'yuzi-wx-switch-track',
                },
            });
            const wxHeader = (titleText, { leftEl = null, rightEl = null, extraClass = '' } = {}) => {
                const header = el('header', `yuzi-wx-header${extraClass ? ` ${extraClass}` : ''}`);
                const left = el('div', 'yuzi-wx-header-left');
                const right = el('div', 'yuzi-wx-header-right');
                if (leftEl) left.append(leftEl);
                if (rightEl) right.append(rightEl);
                header.append(left, titleText !== null ? textEl('h1', 'yuzi-wx-header-title', titleText) : el('div'), right);
                return header;
            };
            const renderSubHeader = (titleText, { rightBtn = null, backUnread = 0, white = false } = {}) => {
                const backBtn = iconBtn(WX_ICONS.back(), 'yuzi-wx-header-btn', '返回', () => ctx.popPage(), { 'data-wx-back': '1' });
                syncCountBadge(backBtn, backUnread, { className: 'yuzi-wx-back-unread' });
                return wxHeader(titleText, { leftEl: backBtn, rightEl: rightBtn, extraClass: white ? 'is-white-header' : '' });
            };
            const openFriendAvatar = (conv) => ctx.pickProfileMedia('avatar', { conv });
            const openCreateGroup = (convs) => ctx.openCreateGroup(convs, {
                title: '发起群聊', minFriendsError: '发起群聊至少需要 2 位微信好友',
                avatarRenderer: (f) => renderAvatar(f, 'is-sm'),
            });
            const openTransfer = (conv, title = '微信转账', defaultNote = '微信转账') => ctx.openTransfer(conv, {
                title, defaultNote, amountPlaceholder: '输入金额（如 520）',
                notePlaceholder: title === '发红包' ? '恭喜发财，大吉大利' : '添加转账说明（选填）',
                confirmText: title === '发红包' ? '塞钱进红包' : '转账',
            });
            const openSendVoice = (conv) => ctx.promptSendMedia(conv, 'voice', {
                title: '按住说话 · 发送语音', placeholder: '输入你想说的话（将发送为微信语音气泡）', multiline: true,
            });
            const openSendMedia = (conv, kind) => {
                const isVideo = kind === 'video';
                const isGroup = conv.kind === 'group';
                const wrap = el('div');
                const input = el('textarea', 'yuzi-wx-dialog-input', {
                    rows: '3',
                    placeholder: isVideo ? '描述这段拍摄视频的内容…' : '描述这张照片/图片的内容…',
                });
                wrap.append(input);
                let pickedAssetId = '';
                if (!isVideo && typeof facade.intent.saveMedia === 'function') {
                    const pickBtn = btn('从本地相册附加图片（选填）', 'yuzi-wx-link-btn');
                    pickBtn.style.marginTop = '8px';
                    pickBtn.addEventListener('click', () => ctx.pickAndSaveChatImage(conv, {
                        mediaKind: 'chat-image',
                        onSaved: (assetId) => {
                            pickedAssetId = assetId;
                            pickBtn.textContent = '已附加本地图片（可重新选择）';
                        },
                    }));
                    wrap.append(pickBtn);
                }
                modalKit.openDialog({
                    title: isVideo ? '拍摄发送视频' : '相册发送图片',
                    bodyEl: wrap,
                    confirmText: '发送',
                    onConfirm: async () => {
                        const content = asText(input.value);
                        if (!content && !pickedAssetId) {
                            showToast('请输入画面描述');
                            return true;
                        }
                        const res = isVideo
                            ? await session.sendVideo(conv.conversationId, content, { isGroup })
                            : await session.sendImage(conv.conversationId, content, { assetId: pickedAssetId, isGroup });
                        if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
                        ctx.setDrawer('');
                        await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                        return false;
                    },
                });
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
                const input = el('input', 'yuzi-wx-search-input', {
                    type: 'search',
                    placeholder: '搜索',
                    value: searchQuery,
                    'data-wx-search-input': '1',
                });
                input.addEventListener('input', () => {
                    searchQuery = input.value;
                    onChange?.();
                });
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
                const header = wxHeader(
                    stateData.totalUnread > 0 ? `微信(${stateData.totalUnread > 99 ? '99+' : stateData.totalUnread})` : '微信',
                    { rightEl: iconBtn(WX_ICONS.plusCircle(), 'yuzi-wx-header-btn', '更多功能', () => togglePlusPopover(stateData), { 'data-wx-plus-menu': '1' }), extraClass: 'is-borderless' },
                );
                const body = ctx.createScrollBody('is-surface'), listEl = el('div', 'yuzi-wx-chat-list');
                const paintRows = () => {
                    const rows = filterChatConversations(stateData.conversations, {
                        scopeId: ctx.getScopeId(), query: searchQuery, matchFormalName: true,
                        include: (c) => (c.kind === 'group' ? c.hiddenFromMessages !== true : c.status !== 'contact'),
                        getPreview: (c) => session.formatCleanPreview(c, ctx.getScopeId()),
                    });
                    renderSwipeableChatList(listEl, {
                        rows, emptyClass: 'yuzi-wx-empty',
                        emptyText: searchQuery.trim() ? `未找到与“${searchQuery}”相关的微信聊天` : '暂无微信聊天\n点右上角「⊕」添加微信朋友或发起群聊',
                        wrapClass: 'yuzi-wx-swipe-item', itemAttrs: (c) => ({ 'data-wx-conversation-id': c.conversationId }),
                        maxLeft: 152, swipedClsLeft: 'is-swiped',
                        renderActions: (conv, group) => [group('yuzi-wx-swipe-actions', [
                            { label: ctx.getEffectiveUnread(conv) > 0 ? '标为已读' : '标为未读', className: 'yuzi-wx-swipe-btn is-read', onClick: () => { ctx.toggleLocalUnread(conv); void ctx.render(); } },
                            { label: '删除', className: 'yuzi-wx-swipe-btn is-delete', onClick: () => ctx.confirmDeleteConv(conv, { title: `删除与“${conv.title}”的聊天？`, confirmText: '删除' }) },
                        ])],
                        renderRow: (conv) => {
                            const unread = ctx.getEffectiveUnread(conv), prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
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
                            bot.append(textEl('div', 'yuzi-wx-chat-row-preview', clean || (!conv.lastMessage ? (conv.kind === 'group' ? `${getGroupMemberCount(conv, { ignoreSelfExited: true })} 人群聊` : '已添加为微信好友') : '')));
                            if (prefs.muted) {
                                const m = el('span', 'yuzi-wx-muted-icon', { title: '消息免打扰', 'aria-label': '消息免打扰' });
                                m.append(WX_ICONS.bellOff());
                                bot.append(m);
                            }
                            main.append(top, bot);
                            row.append(avWrap, main);
                            return row;
                        },
                        onRowClick: (conv, row) => { row.classList.add('is-tapped'); void ctx.openChat(conv.conversationId); },
                    });
                };
                body.append(renderSearchBar(paintRows), listEl);
                paintRows();
                return frag(header, body, tabBar(stateData.totalUnread));
            }

            function renderContactsTab(stateData) {
                const header = wxHeader('通讯录', {
                    rightEl: iconBtn(WX_ICONS.addUser(), 'yuzi-wx-header-btn', '添加朋友', () => ctx.openAddFriend({ title: '添加微信朋友' })),
                    extraClass: 'is-borderless',
                });
                const shellWrap = el('div', 'yuzi-wx-contacts-shell'), body = ctx.createScrollBody();
                const friends = stateData.conversations.filter((c) => c.kind === 'private' && ['active', 'contact'].includes(c.status));
                const groups = stateData.conversations.filter((c) => c.kind === 'group' && c.status !== 'dissolved');
                const listArea = el('div'), sectionNodes = new Map();
                const allSections = groupContactsForDirectory(friends, { getName: wxContactSortName });

                const paint = () => {
                    listArea.replaceChildren();
                    sectionNodes.clear();
                    const q = searchQuery.trim().toLowerCase();
                    if (!q) {
                        const mkTop = (label, cls, icon, onClick, val = '') => wxCell({ label, icon, iconClass: cls, extraClass: '', value: val || null, arrow: false, inert: !onClick, onClick });
                        listArea.append(wxGroup(
                            mkTop('新的朋友', 'is-orange', WX_ICONS.addUser, () => ctx.openAddFriend({ title: '添加微信朋友' })),
                            mkTop('群聊', 'is-green', WX_ICONS.group, () => ctx.pushPage({ type: 'groups' }), groups.length ? String(groups.length) : ''),
                            mkTop('标签', 'is-blue', WX_ICONS.tag, null),
                            mkTop('公众号', 'is-teal', WX_ICONS.officialAccount, null),
                        ));
                    }
                    const visibleSections = !q
                        ? allSections
                        : allSections
                            .map((sec) => ({
                                letter: sec.letter,
                                contacts: sec.contacts.filter((f) => asText(f.remark || f.formalName || f.title).toLowerCase().includes(q)),
                            }))
                            .filter((sec) => sec.contacts.length > 0);
                    let filteredCount = 0;
                    visibleSections.forEach(({ letter, contacts }) => {
                        filteredCount += contacts.length;
                        const lh = textEl('div', 'yuzi-wx-section-letter', letter, { 'data-wx-letter': letter });
                        sectionNodes.set(letter, lh);
                        listArea.append(lh, wxGroup(contacts.map((c) => {
                            const r = btn('', 'yuzi-wx-cell');
                            r.append(renderAvatar(c, 'is-sm'), textEl('span', 'yuzi-wx-cell-label', c.remark || c.formalName || c.title));
                            r.addEventListener('click', () => { r.classList.add('is-tapped'); ctx.pushPage({ type: 'profile', conversationId: c.conversationId }); });
                            return r;
                        })));
                    });
                    listArea.append(textEl('div', 'yuzi-wx-contacts-footer', `${filteredCount} 个朋友`));
                };
                body.append(renderSearchBar(paint), listArea);
                paint();
                shellWrap.append(body);

                const indexLetters = allSections.map((s) => s.letter);
                if (indexLetters.length) {
                    const bar = el('aside', 'yuzi-wx-index-bar', { 'aria-label': '字母索引' });
                    ['↑', ...indexLetters].forEach((letter) => {
                        const lb = btn(letter, 'yuzi-wx-index-letter', { 'data-wx-jump-letter': letter });
                        lb.addEventListener('click', () => {
                            if (letter === '↑') {
                                body.scrollTo({ top: 0, behavior: 'smooth' });
                            } else {
                                const target = sectionNodes.get(letter);
                                if (!target) return;
                                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }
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
                return frag(header, shellWrap, tabBar(stateData.totalUnread));
            }

            function renderDiscoverTab(stateData) {
                const body = ctx.createScrollBody();
                body.append(
                    wxGroup(wxCell({ label: '朋友圈', icon: WX_ICONS.moments, extraClass: 'is-plain', attrs: { 'data-wx-open-moments': '1' }, tapFeedback: true, onClick: () => ctx.pushPage({ type: 'moments' }) })),
                    wxGroup(wxInertPlain('视频号', WX_ICONS.channels)),
                    wxGroup(wxInertPlain('扫一扫', WX_ICONS.scan), wxInertPlain('摇一摇', WX_ICONS.shake)),
                    wxGroup(wxInertPlain('看一看', WX_ICONS.spark), wxInertPlain('搜一搜', WX_ICONS.searchDiscover)),
                    wxGroup(wxInertPlain('小程序', WX_ICONS.miniProgram)),
                );
                return frag(wxHeader('发现'), body, tabBar(stateData.totalUnread));
            }

            function renderMeTab(stateData) {
                const body = ctx.createScrollBody();
                const { selfName, entity: selfEntity } = buildSelfEntity(stateData);
                const meBlock = el('section', 'yuzi-wx-me-block'), meCard = btn('', 'yuzi-wx-me-card');
                const info = el('div', 'yuzi-wx-me-info'), wxid = el('p', 'yuzi-wx-me-wxid'), qrWrap = el('span');
                qrWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
                const qr = WX_ICONS.qr(), ch = WX_ICONS.chevronRight();
                qr.style.cssText = 'width:18px;height:18px;flex-shrink:0;';
                ch.style.cssText = 'width:16px;height:16px;flex-shrink:0;';
                qrWrap.append(qr, ch);
                wxid.append(textEl('span', '', `微信号：${wxIdFor(selfName, 'self')}`), qrWrap);
                info.append(textEl('h2', 'yuzi-wx-me-name', selfName), wxid);
                meCard.append(renderAvatar(selfEntity, 'is-lg'), info);
                meCard.addEventListener('click', () => ctx.pushPage({ type: 'me-edit' }));

                const statusRow = el('div', 'yuzi-wx-status-row');
                const statusBtn = btn(selfStatus ? `● ${selfStatus}` : '+ 状态', `yuzi-wx-status-pill${selfStatus ? ' is-set' : ''}`, { 'data-wx-status-btn': '1' });
                statusBtn.addEventListener('click', () => ctx.openStatusDialog({
                    title: '设置我的微信状态', initialValue: selfStatus, confirmText: '就这样',
                    presets: WX_STATUS_PRESETS, chipsWrapClass: 'yuzi-wx-status-grid', chipClass: 'yuzi-wx-status-choice', toggleOnly: true,
                    onSave: async (picked) => {
                        selfStatus = picked;
                        showToast(selfStatus ? `状态已设为「${selfStatus}」` : '已结束状态');
                        await ctx.render();
                    },
                }));
                statusRow.append(statusBtn);
                meBlock.append(meCard, statusRow);

                const row = (label, icon, onClick, value = '') => wxCell({ label, icon, extraClass: 'is-plain', value: value || null, tapFeedback: true, onClick });
                const favCount = listBookmarks(ctx.getScopeId(), WECHAT_PLATFORM_ID).length;
                body.append(
                    meBlock,
                    wxGroup(wxInertPlain('服务', WX_ICONS.pay)),
                    wxGroup(
                        row('收藏', WX_ICONS.favorites, () => ctx.pushPage({ type: 'favorites' }), favCount ? String(favCount) : ''),
                        row('朋友圈', WX_ICONS.album, () => ctx.pushPage({ type: 'moments' })),
                        wxInertPlain('卡包', WX_ICONS.cards),
                        row('表情', WX_ICONS.yellowEmoji, () => void ctx.openStickerManager()),
                    ),
                    wxGroup(row('设置', WX_ICONS.gear, () => ctx.pushPage({ type: 'settings' }))),
                );
                return frag(wxHeader(null, { extraClass: 'is-white-header is-me-header' }), body, tabBar(stateData.totalUnread));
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
                        const headerEl = renderSubHeader('', {
                            rightBtn: iconBtn(WX_ICONS.moreDots(), 'yuzi-wx-header-btn', '聊天信息', () => ctx.pushPage({ type: 'chat-info', conversationId: api.cid }), { 'data-wx-chat-info': api.cid }),
                        });
                        const titleEl = headerEl.querySelector('.yuzi-wx-header-title'), backBtn = headerEl.querySelector('[data-wx-back="1"]');
                        return {
                            el: headerEl,
                            sync: () => {
                                const { conv, isGroup, isTyping, convPresence, stateData: sd } = api.view;
                                const wxPres = !isGroup ? getPresenceUiForPlatform('wechat', convPresence, { isTyping }) : null;
                                if (titleEl) {
                                    titleEl.textContent = wxPres?.titleOverride || (
                                        isGroup
                                            ? `${conv.title}(${getGroupMemberCount(conv, { ignoreSelfExited: true })})`
                                            : (conv.remark || conv.formalName || conv.title)
                                    );
                                }
                                syncCountBadge(backBtn, ctx.getOtherUnreadCount(sd, api.cid), { className: 'yuzi-wx-back-unread' });
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, stateData: sd, selfEntity } = api.view;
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
                            void session.sendText(api.cid, `[拍一拍] ${tipText}`, { isGroup, ...(prep.silent ? { silent: true } : {}) })
                                .then((r) => (r?.ok ? ctx.reloadChat(api.cid, { retain: true, scrollBottom: true }) : undefined))
                                .catch(() => {});
                        };

                        let prev = null;
                        visibleMsgs.forEach((msg) => {
                            if (shouldShowStoryTimeDivider(prev, msg, WX_TIME_DIVIDER_THRESHOLD_MS)) {
                                api.stream.append(textEl('div', 'yuzi-wx-time-pill', formatStoryTimeDivider(msg.storyTime, sd.context.storyTime)));
                            }
                            const rawContent = asText(msg.content);
                            if (appendSpecialMessageRow(api, msg, { className: 'yuzi-wx-system-tip', otherFallback: conv.remark || conv.formalName || conv.title || '对方' })) {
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
                            const senderPerson = isSelf ? selfEntity : resolveMessageSender(api.view, msg, '群成员');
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
                                clickTimer = setTimeout(() => { clickTimer = null; if (!isSelf && !isGroup) ctx.pushPage({ type: 'profile', conversationId: api.cid }); }, 240);
                            });
                            row.append(avNode);

                            const col = el('div', 'yuzi-wx-msg-col');
                            if (isGroup && !isSelf) col.append(textEl('span', 'yuzi-wx-msg-sender', asText(msg.senderName || senderPerson?.formalName) || '群成员'));

                            const bindMenu = (target) => api.bindMessageMenu(target, msg, {
                                withTranscript: true, bookmark: { formatContent: formatWxPreview },
                                iconOverrides: { quote: WX_ICONS.quote, bookmark: WX_ICONS.favorites },
                                labels: { deleteConfirmTitle: '删除这条消息？' },
                                classes: { backdrop: 'yuzi-wx-msg-menu-backdrop', menuAttr: 'data-wx-msg-menu', autoGridCols: true },
                                arrowVar: '--yuzi-wx-menu-arrow-x',
                            });

                            const common = renderCommonMessageBody(ctx, api, msg, {
                                stickerAttr: 'data-wx-sticker-id',
                                mediaFallbackClass: 'yuzi-wx-media-fallback',
                                mediaFallbackText: (isVid, raw) => (isVid ? `▶ [视频] ${raw || '点击查看视频描述'}` : `[图片] ${raw || '点击查看'}`),
                                mediaCardAttrs: (isVid) => ({ [isVid ? 'data-wx-video-msg' : 'data-wx-image-msg']: msg.messageId }),
                                locationInfoClass: 'yuzi-wx-location-head',
                            });
                            if (common) {
                                bindMenu(common.menuTarget);
                                col.append(common.node);
                            } else if (msg.type === 'transfer') {
                                const tv = resolveTransferView(msg, api.view, {
                                    defaultCurrency: '人民币', defaultNote: '请收款',
                                    statusLabels: { accepted: isSelf ? '已被接收' : '已收款', returned: '已退还' },
                                });
                                const card = btn('', `yuzi-wx-transfer-card${tv.settled ? ' is-settled' : ''}`, { 'data-wx-transfer': msg.messageId });
                                const tb = el('div', 'yuzi-wx-transfer-body'), ti = el('div', 'yuzi-wx-transfer-icon'), tc = el('div', 'yuzi-wx-transfer-copy');
                                ti.append(tv.status === 'accepted' ? WX_ICONS.check() : WX_ICONS.transfer());
                                tc.append(textEl('div', 'yuzi-wx-transfer-amount', tv.amountText), textEl('div', 'yuzi-wx-transfer-note', tv.settled ? tv.statusLabel : tv.noteText));
                                tb.append(ti, tc);
                                card.append(tb, textEl('div', 'yuzi-wx-transfer-foot', '微信转账'));
                                card.addEventListener('click', () => openTransferDetailSheet(ctx, conv, msg, {
                                    headerClass: 'yuzi-wx-header is-white-header', closeBtnClass: 'yuzi-wx-header-btn',
                                    defaultCurrency: '人民币', defaultNote: '微信转账',
                                    moneyClass: 'yuzi-wx-transfer-big-money', noteStyle: 'font-size:13.5px;color:var(--yuzi-wx-text-secondary);',
                                    returnBtnClass: 'yuzi-wx-link-btn',
                                    renderStatusVisual: (status, stLabel) => {
                                        const circle = el('div', `yuzi-wx-transfer-status-circle is-${status}`);
                                        circle.append(status === 'accepted' ? WX_ICONS.check() : WX_ICONS.transfer());
                                        const stTitle = textEl('div', '', stLabel);
                                        stTitle.style.cssText = 'font-size:16px;font-weight:500;';
                                        return [circle, stTitle];
                                    },
                                }));
                                bindMenu(card);
                                col.append(card);
                            } else if (msg.type === 'voice') {
                                const voice = getVoiceBubbleState(ctx, api, msg, { maxSeconds: 60, onBeforePlay: () => listenedVoiceIds.add(msg.messageId) });
                                const wrap = el('div', 'yuzi-wx-voice-wrap');
                                const bubble = btn('', `yuzi-wx-bubble yuzi-wx-voice-bubble${voice.isPlaying ? ' is-playing' : ''}${voice.isLoading ? ' is-voice-loading' : ''}`, { 'data-wx-voice-play': msg.messageId });
                                bubble.style.minWidth = `${Math.min(205, 76 + voice.seconds * 3)}px`;
                                const wave = WX_ICONS.voiceWave();
                                wave.classList.add('yuzi-wx-voice-wave');
                                bubble.append(wave, textEl('span', '', voice.isLoading ? '合成中…' : `${voice.seconds}"`));
                                bubble.addEventListener('click', () => { void voice.triggerPlay(); });
                                bindMenu(bubble);
                                wrap.append(bubble, voice.transcriptBtn);
                                if (!isSelf && !listenedVoiceIds.has(msg.messageId)) wrap.append(el('span', 'yuzi-wx-voice-unread-dot', { 'aria-label': '未读语音' }));
                                col.append(wrap);
                                const transcriptNode = voice.renderTranscript('yuzi-wx-voice-transcript');
                                if (transcriptNode) col.append(transcriptNode);
                            } else {
                                const b = textEl('div', 'yuzi-wx-bubble', session.stripCallIdSuffix(rawContent));
                                bindMenu(b);
                                col.append(b);
                            }
                            if (msg.quote?.content) {
                                const who = asText(msg.quote.senderName), body = session.stripCallIdSuffix(msg.quote.content);
                                col.append(textEl('div', 'yuzi-wx-quote-tag', who ? `${who}：${body}` : body));
                            }
                            row.append(col);
                            api.stream.append(row);
                            prev = msg;
                        });
                    },

                    createComposer: (api) => {
                        const composerWrap = el('div', 'yuzi-wx-composer-wrap', { 'data-phone-bottom-bar': '' });
                        const mentionBar = el('div', 'yuzi-wx-mention-bar');
                        mentionBar.hidden = true;
                        if (api.isGroup) composerWrap.append(mentionBar);

                        const row = el('div', 'yuzi-wx-composer-row');
                        row.append(iconBtn(renderedVoiceMode ? WX_ICONS.keyboardBtn() : WX_ICONS.voiceBtn(), 'yuzi-wx-composer-icon',
                            renderedVoiceMode ? '切换到键盘输入' : '切换到语音输入', () => {
                                voiceInputMode = !voiceInputMode;
                                ctx.setDrawer('');
                                void ctx.render();
                            }, { 'data-wx-voice-toggle': '1' }));

                        let inputNode = null;
                        let holdBtn = null;
                        let lastRightSig = '';
                        const setComposerText = (t) => {
                            ctx.drafts.set(api.cid, t);
                            if (inputNode) {
                                inputNode.value = t;
                                if (!t) inputNode.style.height = '';
                                ctx.composerAutoHeight.schedule(inputNode);
                            }
                        };
                        const quoteCtrl = api.createQuoteBar({
                            mountParent: composerWrap, getInsertBefore: () => (api.isGroup ? mentionBar : row),
                            barClass: 'yuzi-wx-quote-bar', pillClass: 'yuzi-wx-quote-bar-pill', closeBtnClass: 'yuzi-wx-header-btn',
                            formatText: (q) => `${q.senderName || '消息'}：${formatWxPreview(q)}`,
                        });
                        const dispatchSend = api.createSendDispatcher({
                            getInput: () => inputNode,
                            quoteCtrl,
                            getExtraSendOpts: (c) => extractGroupMentions(api.view.conv, c),
                            onClear: ({ empty }) => {
                                if (empty) setComposerText('');
                                syncRight();
                            },
                            onRestore: () => syncRight(),
                        });

                        if (renderedVoiceMode) {
                            holdBtn = btn('按住 说话', 'yuzi-wx-hold-talk-btn', { 'data-wx-hold-talk': '1' });
                            holdBtn.addEventListener('click', () => openSendVoice(api.view.conv));
                            row.append(holdBtn);
                        } else {
                            inputNode = api.wireTextarea(el('textarea', 'yuzi-wx-input', { rows: '1', 'aria-label': '微信消息输入框', 'data-wx-input': '1' }), {
                                drafts: ctx.drafts,
                                onSubmit: dispatchSend,
                                onFocus: () => {
                                    if (ctx.getDrawer()) ctx.setDrawer('');
                                },
                                onInputExtra: () => {
                                    syncRight();
                                    if (!api.isGroup) return;
                                    const m = inputNode.value.slice(0, inputNode.selectionStart).match(/@([^\s@]*)$/u);
                                    if (!m) {
                                        mentionBar.hidden = true;
                                        mentionBar.replaceChildren();
                                        return;
                                    }
                                    const q = m[1].toLowerCase();
                                    const list = asArray(api.view.conv.group?.members).filter((mb) => asText(mb.formalName).toLowerCase().includes(q));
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
                            voiceInputMode = false;
                            ctx.setDrawer('');
                            ctx.openStickerSheet(api.view.conv);
                        }, { 'data-wx-emoji-toggle': '1' });
                        const rightSlot = el('div');
                        rightSlot.style.cssText = 'display:inline-flex;align-items:flex-end;gap:6px;';
                        row.append(emojiBtn, rightSlot);
                        composerWrap.append(row);

                        const batchCtrl = api.createBatchButton({
                            getSendOptions: (_c, s) => ({ isGroup: api.isGroup, ...extractGroupMentions(api.view.conv, s) }),
                            getInput: () => inputNode,
                            getDraftText: () => (inputNode ? inputNode.value : (ctx.drafts.get(api.cid) || '')),
                            quoteCtrl,
                            onDraftSaved: () => syncRight(),
                            onAfterDone: () => syncRight(),
                            failToast: '暂时无法请求回复',
                        });
                        const stopBtn = api.createStopButton({ label: '停止', className: 'yuzi-wx-send-btn is-stop', attrs: { 'data-wx-stop': '1' } });

                        const syncRight = () => {
                            const { isRunning, canSend } = api.view;
                            const showSend = !isRunning && !renderedVoiceMode && asText(inputNode?.value).length > 0 && canSend;
                            const showBatch = !isRunning && session.isBatchSendMode() && canSend;
                            const sig = `${+isRunning}:${+showSend}:${+showBatch}:${+batchCtrl.isBusy()}`;
                            if (sig === lastRightSig && rightSlot.childElementCount > 0) return;
                            lastRightSig = sig;
                            rightSlot.replaceChildren();
                            if (isRunning) {
                                rightSlot.append(stopBtn);
                                return;
                            }
                            if (showSend) {
                                const sb = btn('发送', 'yuzi-wx-send-btn', { 'data-wx-send': '1' });
                                sb.addEventListener('click', dispatchSend);
                                rightSlot.append(sb);
                            } else {
                                rightSlot.append(iconBtn(WX_ICONS.plusCircle(), 'yuzi-wx-composer-icon', '更多功能', () => ctx.toggleDrawer('plus'), { 'data-wx-drawer-toggle': '1' }));
                            }
                            if (showBatch) rightSlot.append(batchCtrl.button);
                        };

                        const drawerCtrl = api.createDrawer({
                            getKind: () => (ctx.getDrawer() === 'plus' ? 'plus' : ''),
                            getVersion: () => +api.view.canSend,
                            mountEl: composerWrap,
                            renderDrawer: () => {
                                const drawer = el('div', `yuzi-wx-drawer${ctx.consumeDrawerAnimate() ? ' is-animating' : ''}`, { 'data-wx-plus-drawer': '1' });
                                const tilePages = [
                                    [
                                        { label: '相册', icon: WX_ICONS.gallery, onClick: () => openSendMedia(api.view.conv, 'image') },
                                        { label: '拍摄', icon: WX_ICONS.camera, onClick: () => openSendMedia(api.view.conv, 'video') },
                                        { label: '视频通话', icon: WX_ICONS.video, closeDrawer: true, onClick: () => ctx.openCallChoiceSheet(api.view.conv, api.view.stateData, { title: '发起通话' }) },
                                        { label: '位置', icon: WX_ICONS.location, onClick: () => ctx.promptSendMedia(api.view.conv, 'location', { title: '发送位置', placeholder: '输入位置名称（如：涩谷十字路口 · 东京都）' }) },
                                        { label: '红包', icon: WX_ICONS.redPacket, onClick: () => openTransfer(api.view.conv, '发红包', '恭喜发财，大吉大利') },
                                        { label: '转账', icon: WX_ICONS.transfer, onClick: () => openTransfer(api.view.conv) },
                                        { label: '语音输入', icon: WX_ICONS.voiceBtn, onClick: () => openSendVoice(api.view.conv) },
                                        { label: '收藏', icon: WX_ICONS.favoritesPlain, allowReadOnly: true, closeDrawer: true, onClick: () => ctx.pushPage({ type: 'favorites' }) },
                                    ],
                                    [
                                        { label: '语音通话', icon: WX_ICONS.phone, closeDrawer: true, onClick: () => ctx.startCall(api.view.conv, 'voice', api.view.stateData) },
                                        { label: '表情', icon: WX_ICONS.emojiBtn, closeDrawer: true, onClick: () => ctx.openStickerSheet(api.view.conv) },
                                        { label: '请求回复', icon: WX_ICONS.refresh, allowReadOnly: true, closeDrawer: true, onClick: () => void api.triggerRetry() },
                                    ],
                                ];
                                let gridNode = null;
                                const renderTiles = () => {
                                    const nextGrid = buildActionTiles(
                                        'yuzi-wx-plus-grid',
                                        'yuzi-wx-plus-tile',
                                        (tilePages[plusDrawerPage] || tilePages[0]).map((t) => ({ ...t, disabled: !api.view.canSend && !t.allowReadOnly })),
                                        { ctx, iconWrapClass: 'yuzi-wx-plus-tile-box', attrName: 'data-wx-tile' },
                                    );
                                    if (gridNode) gridNode.replaceWith(nextGrid);
                                    else drawer.prepend(nextGrid);
                                    gridNode = nextGrid;
                                };
                                renderTiles();
                                const dots = el('div', 'yuzi-wx-drawer-dots');
                                [0, 1].forEach((idx) => {
                                    const d = btn('', `yuzi-wx-drawer-dot${plusDrawerPage === idx ? ' is-active' : ''}`, { 'aria-label': `功能面板第 ${idx + 1} 页` });
                                    d.addEventListener('click', () => {
                                        if (plusDrawerPage === idx) return;
                                        plusDrawerPage = idx;
                                        renderTiles();
                                        dots.querySelectorAll('.yuzi-wx-drawer-dot').forEach((n, i) => n.classList.toggle('is-active', i === plusDrawerPage));
                                    });
                                    dots.append(d);
                                });
                                drawer.append(dots);
                                return drawer;
                            },
                        });

                        return {
                            el: composerWrap,
                            getInput: () => inputNode,
                            sync: () => {
                                const canSend = api.view.canSend;
                                if (inputNode) {
                                    inputNode.disabled = !canSend;
                                    inputNode.setAttribute('placeholder', canSend ? '' : '当前会话只读');
                                }
                                if (holdBtn) holdBtn.disabled = !canSend;
                                emojiBtn.disabled = !canSend;
                                syncRight();
                                quoteCtrl.sync();
                                drawerCtrl.sync();
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGES ----------
            function renderProfilePage(pageInfo, stateData) {
                const conv = ctx.findConvOrPop(stateData, pageInfo.conversationId);
                if (!conv) return renderContactsTab(stateData);
                const header = renderSubHeader('', { rightBtn: iconBtn(WX_ICONS.moreDots(), 'yuzi-wx-header-btn', '资料设置', () => ctx.pushPage({ type: 'chat-info', conversationId: conv.conversationId })), white: true });
                const body = ctx.createScrollBody(), block = el('section', 'yuzi-wx-me-block'), card = el('div', 'yuzi-wx-me-card');
                const av = renderAvatar(conv, 'is-lg');
                av.style.cursor = 'pointer';
                av.title = '点击更换或查看头像';
                av.addEventListener('click', () => openFriendAvatar(conv));
                const info = el('div', 'yuzi-wx-me-info');
                info.append(textEl('h2', 'yuzi-wx-me-name', conv.remark || conv.formalName || conv.title), textEl('p', 'yuzi-wx-me-wxid', `微信号：${wxIdFor(conv.formalName, conv.personId)}`));
                if (conv.remark && conv.formalName && conv.remark !== conv.formalName) info.append(textEl('p', 'yuzi-wx-me-wxid', `昵称：${conv.formalName}`));
                if (conv.signature) info.append(textEl('p', 'yuzi-wx-me-wxid', `个性签名：${conv.signature}`));
                card.append(av, info);
                block.append(card);

                const g1 = wxGroup(
                    wxCell({ label: '设置备注和标签', value: conv.remark || '', onClick: () => ctx.openRemarkPrompt(conv) }),
                    wxCell({ label: '更换头像', trailing: renderAvatar(conv, 'is-mini'), attrs: { 'data-wx-edit-friend-avatar': conv.conversationId }, onClick: () => openFriendAvatar(conv) }),
                    settingsRows.contactVoice(conv, { attrs: { 'data-wx-contact-voice': conv.personId } }),
                );
                const sendBtn = btn('', 'yuzi-wx-profile-action');
                sendBtn.append(WX_ICONS.tabChat(false), textEl('span', '', conv.status === 'readonly' ? '查看聊天记录' : '发消息'));
                sendBtn.addEventListener('click', async () => {
                    if (conv.status === 'contact' && typeof facade.intent.activatePrivateContact === 'function') {
                        const r = await facade.intent.activatePrivateContact({ conversationId: conv.conversationId });
                        if (!r?.ok) { showToast(r?.error?.message || '无法发起聊天'); return; }
                    }
                    ctx.pageStack.pop();
                    void ctx.openChat(conv.conversationId);
                });
                const callBtn = btn('', 'yuzi-wx-profile-action');
                callBtn.append(WX_ICONS.video(), textEl('span', '', '音视频通话'));
                callBtn.addEventListener('click', () => ctx.openCallChoiceSheet(conv, stateData));
                let rmBtn = null;
                if (conv.status !== 'readonly') {
                    rmBtn = btn('删除联系人', 'yuzi-wx-profile-action is-danger');
                    rmBtn.addEventListener('click', () => modalKit.openDialog({
                        title: `将联系人“${conv.formalName}”删除，同时删除与该联系人的聊天记录？`, confirmText: '删除', danger: true,
                        onConfirm: async () => {
                            const r = await facade.intent.removePrivateFriend?.({ conversationId: conv.conversationId });
                            if (!r?.ok) throw new Error(r?.error?.message || '删除失败');
                            session.resetMessages(conv.conversationId);
                            ctx.pageStack.pop();
                            await ctx.render();
                        },
                    }));
                }
                body.append(block, g1, wxGroup(sendBtn, callBtn, rmBtn));
                return frag(header, body);
            }

            function renderChatInfoPage(pageInfo, stateData) {
                const conv = ctx.findConvOrPop(stateData, pageInfo.conversationId);
                if (!conv) return renderChatsTab(stateData);
                const isGroup = conv.kind === 'group', memberCount = isGroup ? getGroupMemberCount(conv) : 1;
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

                const bgThumb = ctx.createBgThumb(conv, 'yuzi-wx-bg-thumb');
                const g1 = wxGroup(
                    isGroup && wxCell({ label: '群聊名称', value: conv.group?.name || conv.title, attrs: { 'data-wx-group-name': conv.conversationId }, onClick: () => ctx.openGroupManage(conv, stateData) }),
                    isGroup && settingsRows.groupManage(conv, stateData, { attrs: { 'data-wx-group-manage': conv.conversationId } }),
                    !isGroup && wxCell({ label: '更换对方头像', trailing: renderAvatar(conv, 'is-mini'), attrs: { 'data-wx-edit-friend-avatar': conv.conversationId }, onClick: () => openFriendAvatar(conv) }),
                    !isGroup && settingsRows.contactVoice(conv, { attrs: { 'data-wx-contact-voice': conv.personId } }),
                    wxCell({ label: '设置当前聊天背景', value: bgThumb ? null : '默认', trailing: bgThumb, attrs: { 'data-wx-edit-chat-bg': conv.conversationId }, onClick: () => ctx.pickProfileMedia('background', { conv }) }),
                    ...settingsRows.pinMuteSwitches(conv, { rerender: false, pinInputAttrs: { 'data-wx-toggle-pinned': conv.conversationId }, muteInputAttrs: { 'data-wx-toggle-muted': conv.conversationId } }),
                    settingsRows.worldbook(conv, stateData, { attrs: { 'data-wx-worldbook-sheet': conv.conversationId } }),
                    settingsRows.migrate(conv),
                );
                const delBtn = btn(isGroup ? '清空群聊记录' : '清空并删除会话', 'yuzi-wx-profile-action is-danger', { 'data-wx-delete-conv': conv.conversationId });
                delBtn.addEventListener('click', () => ctx.confirmDeleteConv(conv, { resetStack: true }));
                body.append(grid, g1, wxGroup(delBtn));
                return frag(renderSubHeader(isGroup ? `聊天信息(${memberCount})` : '聊天信息'), body);
            }

            function renderGroupsPage(stateData) {
                const body = ctx.createScrollBody(), groups = stateData.conversations.filter((c) => c.kind === 'group' && c.status !== 'dissolved');
                if (!groups.length) body.append(textEl('div', 'yuzi-wx-empty', '还没有微信群聊\n点右上角「⊕」发起群聊'));
                else {
                    body.append(wxGroup(groups.map((c) => {
                        const r = btn('', 'yuzi-wx-cell');
                        r.append(renderAvatar(c, 'is-sm'), textEl('span', 'yuzi-wx-cell-label', `${c.title} (${getGroupMemberCount(c, { ignoreSelfExited: true })})`));
                        r.addEventListener('click', () => {
                            ctx.pageStack.pop();
                            r.classList.add('is-tapped');
                            void ctx.openChat(c.conversationId);
                        });
                        return r;
                    })));
                }
                return frag(renderSubHeader('群聊', { rightBtn: iconBtn(WX_ICONS.plusCircle(), 'yuzi-wx-header-btn', '发起群聊', () => openCreateGroup(stateData.conversations)) }), body);
            }

            function renderMomentsPage(stateData) {
                const body = ctx.createScrollBody('is-surface'), { selfName, entity: selfProfile } = buildSelfEntity(stateData);
                const coverId = resolvePlatformCoverAssetId(stateData.selfProfile, WECHAT_PLATFORM_ID);
                const cover = el('div', 'yuzi-wx-moments-cover', { 'data-wx-moments-cover': '1', title: '点击更换朋友圈封面' });
                cover.append(textEl('span', 'yuzi-wx-moments-cover-hint', '轻触更换封面'));
                if (coverId) mediaCache.bindBackgroundImage(cover, coverId, { onLoaded: () => cover.classList.add('has-cover-img') });
                cover.addEventListener('click', () => ctx.pickProfileMedia('cover', { stateData, isSelf: true, title: '更换朋友圈封面' }));
                const me = el('div', 'yuzi-wx-moments-me');
                me.append(textEl('span', 'yuzi-wx-moments-me-name', selfName), renderAvatar(selfProfile, 'is-lg'));
                cover.append(me);
                body.append(cover, ctx.buildSocialFeed(stateData));
                return frag(renderSubHeader('朋友圈'), body);
            }

            function renderMeEditPage(stateData) {
                const body = ctx.createScrollBody(), { selfName, entity: selfEntity } = buildSelfEntity(stateData);
                const avRow = wxCell({
                    label: '头像', trailing: renderAvatar(selfEntity, 'is-me-edit'), attrs: { 'data-wx-edit-self-avatar': '1' },
                    onClick: () => ctx.pickProfileMedia('avatar', { stateData, isSelf: true, title: '更换我的头像' }),
                });
                avRow.style.paddingTop = avRow.style.paddingBottom = '10px';
                body.append(wxGroup(
                    avRow,
                    wxCell({ label: '名字', value: selfName, arrow: false }),
                    wxCell({ label: '微信号', value: wxIdFor(selfName, 'self'), arrow: false }),
                    wxCell({ label: '拍一拍', value: '双击头像触发', arrow: false }),
                    wxCell({
                        label: '个性签名', value: stateData.selfProfile.signature || '未设置',
                        onClick: () => ctx.openStatusDialog({
                            title: '个性签名', placeholder: '填写个性签名', initialValue: stateData.selfProfile.signature || '',
                            onSave: (signature) => ctx.saveCurrentSignature(signature),
                        }),
                    }),
                ));
                return frag(renderSubHeader('个人信息'), body);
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
                    if (page.type === 'settings') return renderCommSettingsPage(ctx, {
                        header: renderSubHeader('设置'), groupClass: 'yuzi-wx-cell-group', cell: wxCell,
                        commAttrs: { 'data-wx-open-comm-settings': '1' }, footerClass: 'yuzi-wx-contacts-footer',
                        footerText: 'AI 接口、发送键模式、拟真节奏、世界书、图片与表情库已统一收拢至手机「设置 → QQ、微信设置」，五端共用、改一处即同步。',
                    });
                    if (page.type === 'me-edit') return renderMeEditPage(sd);
                    return renderChatsTab(sd);
                },
            };
        },
    });
}
