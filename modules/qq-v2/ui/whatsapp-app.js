import { WHATSAPP_PLATFORM_ID } from '../platforms.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import { getConvPrefs, getConversationPresence, listCallRecords, patchConvPrefs } from '../storage/ux-state-store.js';
import {
    deleteSocialPost, getGlobalUxSettings, getMessageReactions, isMessageBookmarked,
    listBookmarks, listSocialPosts, toggleMessageBookmark, toggleMessageReaction,
    toggleSocialPostLike, updateGlobalUxSettings, updateSocialPostImage,
} from './client-store.js';
import {
    getLatestNonSelfMessageSequence, getPresenceUiForPlatform, getSelfMessageReceiptState, isPacingTyping,
} from './pacing-engine.js';
import { formatPlatformMoney } from './currency-utils.js';
import { formatCallDuration, openCallTranscriptModal, parseCallBubbleMessage } from './call-overlay.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { buildImageGenButton, hasPlatformAvatarOverride, resolvePlatformAvatarAssetId } from './media-kit.js';
import { buildPlatformMessageActions, openPlatformReactionContextOverlay } from './platform-dialogs-kit.js';
import {
    asArray, asObject, asText, btn, createPlatformDialogUi, el, formatStoryListTime,
    formatStoryTimeDivider, hashSeed, parseStoryTime, pickPaletteColor, svgIcon,
} from './platform-shell-kit.js';
import {
    buildSelfEntity, createPlatformAppEngine, createPlatformIcons, iconBtn, makeCellRow,
    makeSwitchRow, openWallpaperPresetSheet, renderSwipeableChatList, textEl,
} from './platform-app-engine.js';
import {
    buildAttachTileGrid, buildCallBubbleNode, buildInlineStickerDrawer, buildInlineTransferActions,
    buildLocationCardNode, buildMediaBubbleNode, buildStickerBubbleNode, buildVoiceTranscriptBtn,
    computeMessageCluster, createBatchSendButton, createPlatformChatRoom, createStopGenButton,
} from './platform-chat-room.js';
import { showSocialPostToStory } from './show-to-story.js';
import {
    filterActiveSocialFriends, openComposeSocialPostModal, refreshPlatformSocialFeed,
    syncSocialFeedWorldbookNow,
} from './social-feed.js';

const generatingStatusPostIds = new Set();
const SELF_ID = '__self__';
const WA_UI = createPlatformDialogUi('wa', {
    actionSheetClass: 'yuzi-wa-sheet-card',
    actionSheetCancelCardClass: 'yuzi-wa-sheet-card',
    actionSheetTitleClass: 'yuzi-wa-sheet-title',
    actionSheetBtnClass: 'yuzi-wa-sheet-btn',
    actionSheetCancelBtnClass: 'is-cancel',
    modalBackdropClass: 'yuzi-wa-dialog-backdrop',
    dialogPrimaryClass: 'is-primary',
    pickLocalLabel: '从相册上传图片',
    pickLibraryLabel: '从图片资料库选择',
    clearBgLabel: '恢复默认',
    clearBgToast: '已恢复默认',
});
const AVATAR_PALETTE = ['#1DAA61', '#00A884', '#0284C7', '#7F66FF', '#FF7A59', '#E11D48', '#D97706', '#2563EB', '#0F766E'];
const GROUP_NAME_COLORS = ['#C084FC', '#2DD4BF', '#FB923C', '#38BDF8', '#F472B6', '#34D399', '#FBBF24'];
const WA_REACTIONS = Object.freeze(['👍', '❤️', '😂', '😮', '😢', '🙏']);
const WA_ABOUT_PRESETS = Object.freeze(['有空', '忙碌', '在开会', '在东京旅途中', '仅限紧急通话', 'Hey there! I am using WhatsApp.']);
const WA_WALLPAPER_PRESETS = Object.freeze([
    { id: 'doodle', label: '经典涂鸦（默认）', cls: '' },
    { id: 'blue', label: '浅海淡蓝', cls: 'is-wp-blue' },
    { id: 'rose', label: '柔雾樱粉', cls: 'is-wp-rose' },
    { id: 'midnight', label: '深蓝夜幕', cls: 'is-wp-midnight' },
]);
const WA_LIST_TIME_OPTS = Object.freeze({ yesterdayLabel: '', dateStyle: 'iso-md', fallbackToTimeWhenNoCurrent: true });
const WA_DATE_DIVIDER_OPTS = Object.freeze({ dateOnly: true, todayLabel: '今天', yesterdayLabel: '', dateStyle: 'iso' });

const WA_ICONS = createPlatformIcons({
    tabUpdates: (a) => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.5', 'stroke-dasharray': a ? 'none' : '8 3.5', 'stroke-width': a ? '2.4' : '1.85' }, { tag: 'circle', cx: '12', cy: '12', r: '4.2', fill: a ? 'currentColor' : 'none', stroke: a ? 'none' : 'currentColor' }]),
    tabCalls: (a) => svgIcon([{ d: 'M6.6 4.5h2.6l1.2 3.7-1.7 1.3a11.5 11.5 0 0 0 5.8 5.8l1.3-1.7 3.7 1.2v2.6a1.5 1.5 0 0 1-1.6 1.5A14.4 14.4 0 0 1 5.1 6.1 1.5 1.5 0 0 1 6.6 4.5Z', fill: a ? 'currentColor' : 'none' }]),
    tabCommunities: (a) => svgIcon([{ tag: 'circle', cx: '12', cy: '8.2', r: '2.8', fill: a ? 'currentColor' : 'none' }, { tag: 'circle', cx: '6.2', cy: '10.2', r: '2.1', fill: a ? 'currentColor' : 'none' }, { tag: 'circle', cx: '17.8', cy: '10.2', r: '2.1', fill: a ? 'currentColor' : 'none' }, { d: 'M7.5 19.2c.6-2.8 2.2-4.4 4.5-4.4s3.9 1.6 4.5 4.4M2.8 18.8c.4-2 1.6-3.2 3.4-3.2M21.2 18.8c-.4-2-1.6-3.2-3.4-3.2' }]),
    tabChats: (a) => svgIcon(a
        ? [{ d: 'M9.5 4.2C5.4 4.2 2.2 7 2.2 10.4c0 1.8.9 3.4 2.4 4.5l-.6 2.5 2.7-1.3c.9.25 1.8.38 2.8.38 4.1 0 7.3-2.8 7.3-6.2S13.6 4.2 9.5 4.2Z', fill: 'currentColor', stroke: 'none' }, { d: 'M16.2 9.2c3.2.2 5.6 2.3 5.6 5.1 0 1.4-.7 2.7-1.9 3.6l.5 2.1-2.2-1.1c-.7.2-1.5.3-2.3.3-2.6 0-4.8-1.2-5.6-3 3.9-.2 6.8-2.9 6.8-6.4 0-.2 0-.4-.1-.6Z', fill: 'currentColor', stroke: 'none' }]
        : [{ d: 'M9.8 4.6C5.9 4.6 2.8 7.2 2.8 10.4c0 1.7.9 3.2 2.3 4.2l-.6 2.3 2.5-1.2c.9.22 1.8.35 2.8.35 3.9 0 7-2.6 7-5.8s-3.1-5.65-7-5.65ZM16.6 10.4c2.6.5 4.6 2.3 4.6 4.6 0 1.3-.6 2.4-1.7 3.2l.4 1.8-1.9-.9c-.6.16-1.3.25-2 .25-2.1 0-3.9-.9-4.8-2.2' }]),
    tabSettings: (a) => svgIcon([{ tag: 'circle', cx: '12', cy: '12', r: '8.5', 'stroke-width': a ? '2.2' : '1.85' }, { tag: 'circle', cx: '12', cy: '12', r: '3', fill: a ? 'currentColor' : 'none' }, { d: 'M12 3.8v3M12 17.2v3M3.8 12h3M17.2 12h3' }]),
    cameraSolid: () => svgIcon([{ d: 'M4 8.2h2.8l1.3-2h7.8l1.3 2H20a1.8 1.8 0 0 1 1.8 1.8v7.8A1.8 1.8 0 0 1 20 19.6H4a1.8 1.8 0 0 1-1.8-1.8V10A1.8 1.8 0 0 1 4 8.2Z', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '12', cy: '13.6', r: '3.2', fill: 'var(--yuzi-wa-bg)', stroke: 'none' }]),
    stickerFold: () => svgIcon([{ d: 'M6.5 4.2h11a2.3 2.3 0 0 1 2.3 2.3v7.2l-6.1 6.1H6.5a2.3 2.3 0 0 1-2.3-2.3V6.5a2.3 2.3 0 0 1 2.3-2.3ZM13.7 19.8v-4.2a1.8 1.8 0 0 1 1.8-1.8h4.3' }]),
    pause: () => svgIcon([{ tag: 'rect', x: '6.5', y: '5.5', width: '3.6', height: '13', rx: '1', fill: 'currentColor', stroke: 'none' }, { tag: 'rect', x: '13.9', y: '5.5', width: '3.6', height: '13', rx: '1', fill: 'currentColor', stroke: 'none' }]),
    doubleCheck: () => svgIcon([{ d: 'M1.8 7.2 5.2 10.6 11.8 3.2M6.4 7.2 9.8 10.6 16.4 3.2' }], { viewBox: '0 0 18 13', strokeWidth: '1.75' }),
    singleCheck: () => svgIcon([{ d: 'M3.5 7.2 7.2 10.6 14.2 3.2' }], { viewBox: '0 0 18 13', strokeWidth: '1.75' }),
    lock: () => svgIcon([{ tag: 'rect', x: '5', y: '10.5', width: '14', height: '9.5', rx: '2' }, { d: 'M8 10.5V7.5a4 4 0 0 1 8 0v3' }]),
    user: () => svgIcon([{ tag: 'circle', cx: '12', cy: '8.2', r: '3.4' }, { d: 'M5 19.6c.9-3.2 3.4-5 7-5s6.1 1.8 7 5' }]),
    tailLeft: () => svgIcon([{ d: 'M10 0v14H1.6C4.8 11.4 7.6 6.8 10 0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 10 14' }),
    tailRight: () => svgIcon([{ d: 'M0 0v14h8.4C5.2 11.4 2.4 6.8 0 0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 10 14' }),
});

const WA_TABS = Object.freeze([
    { id: 'updates', label: '动态', icon: WA_ICONS.tabUpdates, inert: false },
    { id: 'calls', label: '通话', icon: WA_ICONS.tabCalls, inert: false },
    { id: 'communities', label: '社群', icon: WA_ICONS.tabCommunities, inert: true },
    { id: 'chats', label: '对话', icon: WA_ICONS.tabChats, badge: 'unread', inert: false },
    { id: 'settings', label: '设置', icon: WA_ICONS.tabSettings, inert: false },
]);
const WA_ACTION_ICONS = Object.freeze({
    quote: WA_ICONS.reply, copy: WA_ICONS.copy, bookmark: () => WA_ICONS.star(false),
    unbookmark: () => WA_ICONS.star(true), edit: WA_ICONS.edit, recall: WA_ICONS.undo,
    showStory: WA_ICONS.spark, multiStory: WA_ICONS.copy, delete: WA_ICONS.trash,
});
const WA_ACTION_LABELS = Object.freeze({
    quote: '回复', copy: '复制', copiedToast: '已复制到剪贴板', bookmark: '标星消息', unbookmark: '取消星标',
    edit: '编辑', editTransfer: '编辑转账备注', recall: '撤回', recalledToast: '已撤回消息',
    showStory: '给正文角色看', multiStory: '多选给正文看', delete: '删除', deleteConfirmTitle: '确定删除这条消息吗？',
});

const waCell = (opts) => makeCellRow({
    cellClass: 'yuzi-wa-cell', labelClass: 'yuzi-wa-cell-label', valueClass: 'yuzi-wa-cell-value',
    arrowClass: 'yuzi-wa-cell-arrow', iconWrapClass: 'yuzi-wa-cell-icon', chevronIcon: WA_ICONS.chevronRight,
    ...opts,
});

function renderReceiptTicks(ticks) {
    const isRead = ticks !== 'single-gray' && ticks !== 'double-gray';
    const chk = el('span', isRead ? 'yuzi-wa-checks is-read' : 'yuzi-wa-checks yuzi-wa-ticks is-gray');
    chk.append(ticks === 'single-gray' ? WA_ICONS.singleCheck() : WA_ICONS.doubleCheck());
    return chk;
}

function fakePhoneFor(name) {
    const h = hashSeed(name, 'WA'), prefixes = ['+44 7700', '+81 80', '+1 (415)', '+65 9123', '+852 9412'];
    return `${prefixes[h % prefixes.length]} ${1000 + ((h >> 4) % 8999)} ${1000 + ((h >> 12) % 8999)}`;
}

function formatListTime(st, cur) {
    const f = formatStoryListTime(st, cur, WA_LIST_TIME_OPTS);
    if (f) return f;
    const m = asText(st).match(/(\d{1,2}:\d{2})/);
    return m ? m[1] : asText(st).slice(-5);
}

function formatBubbleTime(st) {
    const ts = parseStoryTime(st);
    if (ts !== null) {
        const d = new Date(ts);
        return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    }
    const m = asText(st).match(/(\d{1,2}:\d{2})/);
    return m ? m[1] : asText(st).slice(-5);
}

function generateWaveformHeights(seedText, count = 24) {
    let s = hashSeed(seedText, 'WA') || 1337;
    return Array.from({ length: count }, () => {
        s = Math.imul(s ^ (s >>> 13), 1597334677) >>> 0;
        return 22 + (s % 74);
    });
}

function messagePreviewText(msg, stripFn) {
    if (!msg) return '';
    const map = { recalled: '撤回了一条消息', voice: '[语音]', image: '[图片]', video: '[视频]', sticker: '[表情]' };
    if (map[msg.type]) return map[msg.type];
    if (msg.type === 'transfer') return `[转账] ${asText(msg.transfer?.note) || asText(msg.transfer?.amount)}`.trim();
    const ci = parseCallBubbleMessage(msg.content);
    return ci ? `[${ci.label} · ${ci.detail}]` : parseQQVoiceText(stripFn(msg.content)).displayText;
}

export function createWhatsAppApp(opts = {}) {
    let activeFilter = 'all', searchQuery = '', selfAbout = 'Hey there! I am using WhatsApp.', openDrawer = '';
    const viewedStatusIds = new Set(), voiceTranscriptIds = new Set(), drafts = new Map(), replyTargetByConv = new Map();

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: WHATSAPP_PLATFORM_ID, platformLabel: 'WhatsApp', prefix: 'wa',
        rootMode: 'container', stackingMode: 'append', hasReset: true, silentRenderErrors: true,
        ui: WA_UI, toastDurationMs: 2000, palette: AVATAR_PALETTE, paletteSeed: 'WA', initialFallback: '?',
        avatar: { tag: 'span', cls: 'yuzi-wa-avatar', mosaicCls: 'is-mosaic', mosaicCellCls: 'yuzi-wa-mosaic-cell', mosaicCountClasses: true, mosaicRequiresTwo: true, checkOwnAssetForGroup: true },
        searchInputSelector: '.yuzi-wa-search-input', callAvatarSize: 'is-profile',
        onBeforePop: () => { openDrawer = ''; },
        onTabSwitch: () => { searchQuery = ''; openDrawer = ''; },
        onOpenChat: () => { openDrawer = ''; },
        onReset: () => {
            activeFilter = 'all';
            searchQuery = '';
            openDrawer = '';
        },

        setup(ctx) {
            const { facade, session, voiceController, imageGenController, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(WA_TABS, u);
            const createBody = (grouped = false) => ctx.createScrollBody(grouped ? 'is-grouped' : '', grouped ? '8px 16px 28px' : '0');
            const buildTabHeader = (title, { grouped = false, left = el('div'), right = el('div') } = {}) => {
                const top = el('div', grouped ? 'yuzi-wa-top-bar is-grouped' : 'yuzi-wa-top-bar');
                top.append(left, right);
                const tw = el('div', grouped ? 'yuzi-wa-large-title-wrap is-grouped' : 'yuzi-wa-large-title-wrap');
                tw.append(textEl('h1', 'yuzi-wa-large-title', title));
                return [top, tw];
            };
            const buildSubHeader = (title, rightEl = el('div')) => {
                const h = el('header', 'yuzi-wa-sub-header');
                h.append(iconBtn(WA_ICONS.back(), 'yuzi-wa-back-btn', '返回', () => ctx.popPage(), { 'data-wa-back': '1' }), textEl('h1', 'yuzi-wa-sub-title', title), rightEl);
                return h;
            };
            const openMediaPicker = (mediaOpts) => ctx.openProfileMediaSheet({
                ...mediaOpts,
                onAfterApply: ({ fieldName, assetId, conversationId }) => {
                    if (fieldName === 'backgroundAssetId' && !assetId) patchConvPrefs(ctx.getScopeId(), conversationId, { waWallpaperId: '' });
                },
            });
            const openCreateGroup = (sd) => ctx.openCreateGroup(sd.allFriends, {
                title: '新建 WhatsApp 群组', minFriendsError: '至少需要 2 位 WhatsApp 好友才能建群',
                namePlaceholder: '输入群组名称（如 Weekend Trip）', confirmText: '创建群组',
                listClass: 'phone-ios-group is-scrollable', itemClass: 'yuzi-wa-cell', checkClass: 'yuzi-ux-checkbox',
                avatarRenderer: (f) => renderAvatar(f, 'is-msg'),
            });
            const openNewChat = (sd) => modalKit.openActionSheet({
                title: '新建 WhatsApp 对话',
                items: [
                    { label: '新建联系人私聊', onSelect: () => ctx.openAddFriend({ title: '新建 WhatsApp 联系人', placeholder: '输入联系人姓名（如 Emma Wilson）' }) },
                    { label: '新建 WhatsApp 群组', onSelect: () => openCreateGroup(sd) },
                ],
            });
            const openTransfer = (conv, { title = 'WhatsApp Pay 转账', onSent } = {}) => ctx.openTransfer(conv, {
                title, defaultNote: 'WhatsApp Pay', amountPlaceholder: '输入金额（如 100）', notePlaceholder: '备注（选填）',
                confirmText: '确认转账', emptyGroupText: '当前群组暂无可选收款成员', recipientFirst: true, recipientAttr: 'data-wa-transfer-recipient',
                onSent: async () => {
                    openDrawer = '';
                    if (onSent) await onSent(); else await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                },
            });

            // ---------- TAB: 对话 ----------
            function renderChatsTab(stateData) {
                const frag = document.createDocumentFragment();
                const moreBtn = iconBtn(WA_ICONS.moreDots(), 'yuzi-wa-circle-icon-btn', '更多选项', () => modalKit.openActionSheet({
                    title: 'WhatsApp 菜单',
                    items: [
                        { label: '新建对话 / 群组', onSelect: () => openNewChat(stateData) },
                        { label: '查看星标消息', onSelect: () => ctx.pushPage({ type: 'starred' }) },
                        { label: '设置', onSelect: () => ctx.switchTab('settings') },
                    ],
                }));
                const right = el('div', 'yuzi-wa-top-right');
                right.append(
                    iconBtn(WA_ICONS.cameraSolid(), 'yuzi-wa-icon-btn', '相机', () => {
                        if (!stateData.conversations.length) { showToast('请先添加联系人'); return; }
                        modalKit.openActionSheet({
                            title: '快捷拍摄发图 · 选择对话',
                            items: stateData.conversations.slice(0, 10).map((c) => ({
                                label: c.title,
                                onSelect: () => ctx.promptSendText(c, {
                                    title: `发送照片给 ${c.title}`,
                                    placeholder: '描述你拍下的画面…',
                                    sendFn: (d) => session.sendImage(c.conversationId, d, { isGroup: c.kind === 'group' }),
                                    onSent: () => {
                                        showToast(`已发送照片给 ${c.title}`);
                                        void ctx.openChat(c.conversationId);
                                    },
                                }),
                            })),
                        });
                    }, { 'data-wa-quick-camera': '1' }),
                    iconBtn(WA_ICONS.plus(), 'yuzi-wa-new-chat-btn', '新建对话', () => openNewChat(stateData), { 'data-wa-new-chat': '1' }),
                );
                const [topBar, titleWrap] = buildTabHeader('对话', { left: moreBtn, right });

                const searchWrap = el('div', 'yuzi-wa-search-wrap'), searchBox = el('div', 'yuzi-wa-search-box');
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
                searchBox.append(WA_ICONS.search(), searchInput, clearBtn);
                searchWrap.append(searchBox);

                const unreadCount = stateData.conversations.filter((c) => (Number(c.unreadCount) || 0) > 0).length;
                const filterBar = el('div', 'yuzi-wa-filter-bar');
                [['all', '全部'], ['unread', unreadCount ? `未读 ${unreadCount}` : '未读'], ['favs', '收藏'], ['groups', '群组']].forEach(([id, label]) => {
                    const p = btn(label, `yuzi-wa-filter-pill${activeFilter === id ? ' is-active' : ''}`, { 'data-wa-filter': id });
                    p.addEventListener('click', () => { activeFilter = id;
                    void ctx.render(); });
                    filterBar.append(p);
                });

                const body = createBody(false);
                const paintList = () => {
                    const q = asText(searchQuery).toLowerCase();
                    let list = [...stateData.conversations];
                    if (activeFilter === 'unread') list = list.filter((c) => (Number(c.unreadCount) || 0) > 0);
                    else if (activeFilter === 'favs') list = list.filter((c) => getConvPrefs(ctx.getScopeId(), c.conversationId).favorite);
                    else if (activeFilter === 'groups') list = list.filter((c) => c.kind === 'group');
                    if (q) list = list.filter((c) => asText(c.title).toLowerCase().includes(q) || session.formatCleanPreview(c, ctx.getScopeId()).toLowerCase().includes(q));

                    renderSwipeableChatList(body, {
                        rows: list, emptyClass: 'yuzi-wa-empty',
                        emptyText: q ? `没有找到“${searchQuery}”相关的对话` : activeFilter === 'favs' ? '暂无收藏对话\n进入联系人资料页即可加入收藏' : '暂无 WhatsApp 对话\n点击右上角绿色「+」新建联系人或群组',
                        wrapClass: 'yuzi-wa-swipe-wrap', maxLeft: 148, maxRight: 74, bindOnInner: true,
                        renderActions: (conv, clearSwipe) => {
                            const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const leftA = el('div', 'yuzi-wa-swipe-actions-left'), rightA = el('div', 'yuzi-wa-swipe-actions-right');
                            const pinB = btn('', 'yuzi-wa-swipe-btn is-pin');
                            pinB.append(WA_ICONS.pin(), document.createTextNode(prefs.pinned ? '取消置顶' : '置顶'));
                            pinB.addEventListener('click', () => {
                                clearSwipe();
                                ctx.togglePinPref(conv.conversationId, !prefs.pinned);
                            });
                            leftA.append(pinB);
                            const muteB = btn('', 'yuzi-wa-swipe-btn is-mute');
                            muteB.append(WA_ICONS.bellOff(), document.createTextNode(prefs.muted ? '取消静音' : '静音'));
                            muteB.addEventListener('click', () => {
                                clearSwipe();
                                ctx.toggleMutePref(conv.conversationId, !prefs.muted);
                            });
                            const delB = btn('', 'yuzi-wa-swipe-btn is-delete');
                            delB.append(WA_ICONS.trash(), document.createTextNode('删除'));
                            delB.addEventListener('click', () => {
                                clearSwipe();
                                ctx.confirmDeleteConv(conv);
                            });
                            rightA.append(muteB, delB);
                            return [leftA, rightA];
                        },
                        renderRow: (conv) => {
                            const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId), unread = Number(conv.unreadCount) || 0, isGroup = conv.kind === 'group';
                            const row = btn('', 'yuzi-wa-chat-row', { 'data-wa-chat': conv.conversationId });
                            const main = el('div', 'yuzi-wa-chat-row-body'), top = el('div', 'yuzi-wa-chat-row-top'), bot = el('div', 'yuzi-wa-chat-row-bottom');
                            top.append(textEl('span', 'yuzi-wa-chat-row-name', conv.title), textEl('span', `yuzi-wa-chat-row-time${unread > 0 ? ' is-unread' : ''}`, formatListTime(conv.lastMessage?.storyTime, stateData.context.storyTime)));
                            const typing = conv.request?.phase === 'running' || (!isGroup && isPacingTyping(ctx.getScopeId(), conv.conversationId));
                            const prev = el('span', `yuzi-wa-chat-row-preview${typing ? ' is-typing' : ''}`);
                            if (typing) prev.textContent = '正在输入…';
                            else {
                                const clean = session.formatCleanPreview(conv, ctx.getScopeId());
                                if (conv.lastMessage?.senderType === 'self' && conv.lastMessage?.type !== 'recalled' && clean) {
                                    const pres = !isGroup ? getConversationPresence(ctx.getScopeId(), conv.conversationId) : null;
                                    prev.append(renderReceiptTicks(isGroup ? 'double-blue' : getSelfMessageReceiptState(WHATSAPP_PLATFORM_ID, conv.lastMessage, pres, []).ticks));
                                }
                                prev.append(textEl('span', 'yuzi-wa-chat-row-preview-text', clean || '点击开始对话'));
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
                            if (unread > 0) badges.append(textEl('span', 'yuzi-wa-unread-badge', unread > 99 ? '99+' : String(unread)));
                            bot.append(prev, badges);
                            main.append(top, bot);
                            row.append(renderAvatar(conv), main);
                            return row;
                        },
                        onRowClick: (conv, row) => {
                            row.style.transform = '';
                            void ctx.openChat(conv.conversationId);
                        },
                    });
                    if (list.length) {
                        const foot = el('div', 'yuzi-wa-e2e-footer-note');
                        foot.append(WA_ICONS.lock(), document.createTextNode('你的个人消息已进行'), textEl('strong', '', '端到端加密'));
                        body.append(foot);
                    }
                };
                paintList();
                frag.append(topBar, titleWrap, searchWrap, filterBar, body, tabBar(stateData.unreadTotal));
                return frag;
            }

            // ---------- TAB: 动态 + Status Story Viewer ----------
            function openStatusStoryViewer(post, stateData) {
                if (!post?.postId) return;
                ctx.closeOverlays(); viewedStatusIds.add(post.postId);
                let cur = { ...post, likes: [...asArray(post.likes)], comments: [...asArray(post.comments)] };
                const { selfName, entity: selfObj } = buildSelfEntity(stateData);
                const author = cur.isSelf ? selfObj : (stateData.conversations.find((c) => c.conversationId === cur.conversationId) || stateData.allFriends.find((f) => f.conversationId === cur.conversationId) || { conversationId: cur.conversationId || '', title: cur.authorName, formalName: cur.authorName, avatarAssetId: cur.authorAvatarAssetId || '' });
                const grads = ['linear-gradient(155deg, #134E5E 0%, #3E8E7E 55%, #71B280 100%)', 'linear-gradient(155deg, #1F1C2C 0%, #5B4B8A 55%, #928DAB 100%)', 'linear-gradient(155deg, #0F2027 0%, #2C5364 100%)', 'linear-gradient(155deg, #1E3A5F 0%, #3A6073 100%)'];
                const overlay = el('div', 'yuzi-wa-story-overlay', { 'data-wa-story-viewer': cur.postId, role: 'dialog', 'aria-modal': 'true', 'aria-label': `${cur.authorName || '动态'} 的动态` });
                overlay.style.background = grads[hashSeed(cur.authorName || cur.postId, 'WA') % grads.length];
                let closeViewer = () => {};

                const prog = el('div', 'yuzi-wa-story-progress'), bar = el('div', 'yuzi-wa-story-bar');
                bar.append(el('div', 'yuzi-wa-story-bar-fill'));
                prog.append(bar);
                const head = el('div', 'yuzi-wa-story-head'), meta = el('div');
                meta.style.cssText = 'flex:1;min-width:0;';
                const nm = textEl('div', '', cur.isSelf ? `${cur.authorName || selfName}（我）` : (cur.authorName || '好友'));
                nm.style.cssText = 'font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
                const tm = textEl('div', '', formatListTime(cur.storyTime, stateData?.context?.storyTime) || '刚刚');
                tm.style.cssText = 'font-size:12px;opacity:.82;';
                meta.append(nm, tm);
                const closeB = iconBtn(WA_ICONS.close(), 'yuzi-wa-icon-btn', '关闭动态', () => {
                    closeViewer();
                    void ctx.render();
                }, { 'data-wa-story-close': '1' });
                closeB.style.color = '#FFFFFF';
                head.append(renderAvatar(author, 'is-nav'), meta, closeB);

                const body = el('div', 'yuzi-wa-story-body');
                if (asText(cur.generatedImagePath)) {
                    const img = el('img', 'yuzi-ux-post-photo-img', { src: cur.generatedImagePath, alt: asText(cur.imageDesc) || '动态配图' });
                    img.style.cssText = 'max-block-size:260px;max-inline-size:100%;';
                    img.addEventListener('click', () => ctx.openMediaViewer({ url: cur.generatedImagePath, title: asText(cur.imageDesc) || asText(cur.text) || '动态配图', kind: 'image' }));
                    body.append(img);
                    if (asText(cur.text)) {
                        const cap = textEl('div', 'yuzi-wa-story-caption', cur.text);
                        cap.style.fontSize = '16px';
                        body.append(cap);
                    }
                } else {
                    const cap = el('div', 'yuzi-wa-story-caption');
                    if (asText(cur.text)) cap.append(textEl('div', '', asText(cur.text)));
                    if (asText(cur.imageDesc)) {
                        const row = el('div', 'yuzi-wa-story-desc-row'), ico = el('span', 'yuzi-wa-story-desc-ico', { 'aria-hidden': 'true' });
                        ico.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-6 6-3-3-4 4"/></svg>';
                        row.append(ico, textEl('span', '', asText(cur.imageDesc)));
                        cap.append(row);
                    }
                    if (!cap.childNodes.length) cap.textContent = '（无文字动态）';
                    body.append(cap);
                }
                if (asText(cur.location)) body.append(textEl('div', 'yuzi-wa-story-loc-tag', `📍 ${asText(cur.location)}`));

                if (asText(cur.imageDesc) && imageGenController.isEnabled() && typeof facade?.intent?.generateSocialPostImage === 'function') {
                    const pid = cur.postId;
                    const genBtn = buildImageGenButton({
                        hasImage: Boolean(asText(cur.generatedImagePath)), loading: generatingStatusPostIds.has(pid),
                        label: asText(cur.generatedImagePath) ? '🔄 重新生成配图' : '✨ 生成动态配图', attrs: { 'data-wa-status-imggen': pid },
                        onClick: async () => {
                            if (generatingStatusPostIds.has(pid)) return;
                            generatingStatusPostIds.add(pid);
                            genBtn.disabled = true;
                            genBtn.classList.add('is-loading');
                            genBtn.textContent = '⏳ 生成中…';
                            try {
                                const res = await facade.intent.generateSocialPostImage({
                                    postId: pid, authorName: cur.authorName, isSelf: cur.isSelf === true, description: cur.imageDesc,
                                });
                                const path = asText(res?.result?.path || res?.path);
                                if (!res?.ok || !path) {
                                    showToast(res?.error?.message || '动态配图生成失败', true);
                                    return;
                                }
                                const stored = listSocialPosts(ctx.getScopeId(), WHATSAPP_PLATFORM_ID).find((p) => p.postId === pid);
                                if (asText(stored?.generatedImagePath) !== path) updateSocialPostImage(ctx.getScopeId(), pid, path);
                                cur = { ...cur, generatedImagePath: path };
                                showToast('动态配图生成完成');
                                openStatusStoryViewer(cur, stateData);
                                ctx.scheduleRefresh();
                            } catch (e) {
                                showToast(e?.message || '动态配图生成失败', true);
                            } finally {
                                generatingStatusPostIds.delete(pid);
                                if (genBtn.isConnected) {
                                    genBtn.disabled = false;
                                    genBtn.classList.remove('is-loading');
                                    genBtn.textContent = asText(cur.generatedImagePath) ? '🔄 重新生成配图' : '✨ 生成动态配图';
                                }
                            }
                        },
                    });
                    body.append(genBtn);
                }

                const acts = el('div', 'yuzi-wa-story-actions'), likeB = btn('', 'yuzi-wa-story-act-btn', { 'data-wa-story-like': cur.postId });
                const syncLike = () => {
                    const ls = asArray(cur.likes), liked = ls.includes(selfName) || ls.includes('我');
                    likeB.textContent = `${liked ? '♥ 已赞' : '♡ 赞'}${ls.length ? ` (${ls.length})` : ''}`;
                };
                syncLike();
                likeB.addEventListener('click', async () => {
                    likeB.disabled = true;
                    try {
                        const t = toggleSocialPostLike(ctx.getScopeId(), cur.postId, selfName, ['我']);
                        cur = t?.post ? { ...cur, likes: [...asArray(t.post.likes)] } : (listSocialPosts(ctx.getScopeId(), WHATSAPP_PLATFORM_ID).find((p) => p.postId === cur.postId) || cur);
                        syncLike();
                        await syncSocialFeedWorldbookNow(ctx.getScopeId(), facade);
                        ctx.scheduleRefresh();
                    } finally { if (likeB.isConnected) likeB.disabled = false; }
                });
                const showB = btn('👁 给正文看', 'yuzi-wa-story-act-btn', { 'data-wa-story-show': cur.postId });
                showB.addEventListener('click', () => void showSocialPostToStory({ platform: WHATSAPP_PLATFORM_ID, post: cur, onToast: showToast }));
                acts.append(likeB, showB);
                if (cur.isSelf) {
                    const delB = btn('删除', 'yuzi-wa-story-act-btn is-danger', { 'data-wa-story-delete': cur.postId });
                    delB.addEventListener('click', async () => {
                        deleteSocialPost(ctx.getScopeId(), cur.postId);
                        await syncSocialFeedWorldbookNow(ctx.getScopeId(), facade);
                        closeViewer();
                        showToast('已删除动态');
                        await ctx.render();
                    });
                    acts.append(delB);
                }
                overlay.append(prog, head, body, acts);

                if (!cur.isSelf && asText(cur.conversationId)) {
                    const rBar = el('div', 'yuzi-wa-story-reply-bar'), rInp = el('input', 'yuzi-wa-story-reply-input', { type: 'text', placeholder: `回复 ${cur.authorName || '对方'} 的动态…`, 'data-wa-story-reply-input': '1' });
                    let sending = false;
                    const sendR = async () => {
                        const txt = asText(rInp.value); if (sending || !txt) return;
                        sending = true; sBtn.disabled = rInp.disabled = true;
                        try {
                            const snip = asText(cur.text).slice(0, 28) || asText(cur.imageDesc).slice(0, 28) || '动态';
                            const r = await session.sendText(cur.conversationId, `回复你的动态「${snip}」：${txt}`, { isGroup: false });
                            if (!r?.ok) {
                                showToast(r?.error?.message || '回复动态失败', true);
                                sending = false;
                                sBtn.disabled = rInp.disabled = false;
                                return;
                            }
                            closeViewer(); showToast('已回复动态'); await ctx.render();
                        } catch (e) {
                            sending = false;
                            sBtn.disabled = rInp.disabled = false;
                            ctx.reportError(e, true);
                        }
                    };
                    const sBtn = iconBtn(WA_ICONS.sendPlane(), 'yuzi-wa-send-circle', '发送动态回复', () => void sendR(), { 'data-wa-story-reply-send': '1' });
                    rInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') {
                        e.preventDefault();
                        void sendR();
                    } });
                    rBar.append(rInp, sBtn); overlay.append(rBar);
                }
                closeViewer = ctx.mountTrackedOverlay(overlay, { statusBarTone: 'light', closeOnEscape: true });
            }

            function renderUpdatesTab(stateData) {
                const frag = document.createDocumentFragment(), [topBar, titleWrap] = buildTabHeader('动态'), body = createBody(false);
                const { selfName, entity: selfObj } = buildSelfEntity(stateData), activeFriends = filterActiveSocialFriends(stateData.conversations, WHATSAPP_PLATFORM_ID);
                if (!getGlobalUxSettings().socialFeedEnabled) {
                    const off = el('div', 'yuzi-ux-feed-disabled', { 'data-wa-feed-disabled': '1' }), en = btn('开启社交动态', 'yuzi-ux-btn is-primary', { 'data-ux-enable-feed': '1' });
                    en.addEventListener('click', async () => {
                        en.disabled = true;
                        updateGlobalUxSettings({ socialFeedEnabled: true });
                        await syncSocialFeedWorldbookNow(ctx.getScopeId(), facade);
                        await ctx.render();
                    });
                    off.append(textEl('p', '', '社交动态默认关闭（0 token 消耗），开启后可刷好友动态或发布你的 WhatsApp 动态。'), en);
                    body.append(off);
                    frag.append(topBar, titleWrap, body, tabBar(stateData.unreadTotal));
                    return frag;
                }
                const myRow = btn('', 'yuzi-wa-status-row', { 'data-wa-my-status': '1' }), myRing = el('span', 'yuzi-wa-status-ring'), myCopy = el('div', 'yuzi-wa-chat-row-body');
                myRing.append(renderAvatar(selfObj, 'is-status'), textEl('span', 'yuzi-wa-status-add-badge', '+'));
                myCopy.append(textEl('div', 'yuzi-wa-chat-row-name', '我的动态'), textEl('div', 'yuzi-wa-chat-row-preview', '点击发布新的 WhatsApp 动态'));
                myRow.append(myRing, myCopy);
                myRow.addEventListener('click', () => openComposeSocialPostModal({ hostEl: ctx.getRoot(), scopeId: ctx.getScopeId(), platform: WHATSAPP_PLATFORM_ID, selfName, selfProfile: selfObj, friends: activeFriends, facade, storyTime: stateData.context.storyTime, onToast: showToast, onPublished: () => void ctx.render() }));

                const tools = el('div', 'yuzi-ux-feed-toolbar');
                tools.style.padding = '8px 16px 6px';
                const refB = btn('↻ 刷新好友动态', 'yuzi-ux-chip-btn', { 'data-wa-status-refresh': '1' });
                refB.addEventListener('click', async () => {
                    if (refB.disabled) return;
                    refB.disabled = true; refB.textContent = '刷新中…';
                    try {
                        const r = await refreshPlatformSocialFeed({ scopeId: ctx.getScopeId(), platform: WHATSAPP_PLATFORM_ID, friends: activeFriends, facade, storyTime: stateData.context.storyTime });
                        showToast(!r?.ok ? (r?.error || r?.message || '刷新失败') : (asArray(r.posts).length > 0 ? `已刷新 ${asArray(r.posts).length} 条好友动态` : '刷新完成'), !r?.ok);
                        await ctx.render();
                    } finally { if (refB.isConnected) {
                        refB.disabled = false;
                        refB.textContent = '↻ 刷新好友动态';
                    } }
                });
                const cfgB = btn('⚙ 同步设置', 'yuzi-ux-chip-btn', { 'data-wa-status-settings': '1' });
                cfgB.addEventListener('click', () => openSettingsEntry('comm_worldbook', { returnOnBack: true }));
                tools.append(refB, cfgB); body.append(myRow, tools);

                const posts = listSocialPosts(ctx.getScopeId(), WHATSAPP_PLATFORM_ID);
                if (posts.length) {
                    const sub = textEl('div', 'yuzi-wa-section-sub', '最近更新');
                    sub.style.marginTop = '8px';
                    body.append(sub);
                    posts.forEach((post) => {
                        const matched = post.isSelf ? selfObj : (stateData.conversations.find((c) => c.conversationId === post.conversationId) || stateData.allFriends.find((f) => f.conversationId === post.conversationId) || { conversationId: post.conversationId || '', title: post.authorName, formalName: post.authorName, avatarAssetId: post.authorAvatarAssetId || '' });
                        const row = btn('', 'yuzi-wa-status-row', { 'data-wa-status-item': post.postId }), ring = el('span', `yuzi-wa-status-ring${viewedStatusIds.has(post.postId) ? ' is-viewed' : ''}`), cp = el('div', 'yuzi-wa-chat-row-body');
                        ring.append(renderAvatar(matched, 'is-status'));
                        const ts = formatListTime(post.storyTime, stateData.context.storyTime), snip = asText(post.text).slice(0, 36) || (asText(post.imageDesc) ? `[配图] ${asText(post.imageDesc).slice(0, 28)}` : '点击查看动态');
                        cp.append(textEl('div', 'yuzi-wa-chat-row-name', post.isSelf ? `${post.authorName || selfName}（我）` : post.authorName), textEl('div', 'yuzi-wa-chat-row-preview', ts ? `${ts} · ${snip}` : snip));
                        row.append(ring, cp);
                        row.addEventListener('click', () => openStatusStoryViewer(post, stateData));
                        body.append(row);
                    });
                } else body.append(textEl('div', 'yuzi-wa-empty', '暂无好友动态，点上方「刷新好友动态」或发布你的动态', { 'data-wa-status-empty': '1' }));
                frag.append(topBar, titleWrap, body, tabBar(stateData.unreadTotal));
                return frag;
            }

            // ---------- TAB: 通话 & 设置 ----------
            function renderCallsTab(stateData) {
                const frag = document.createDocumentFragment(), [topBar, titleWrap] = buildTabHeader('通话'), body = createBody(false);
                const friends = stateData.conversations.filter((c) => c.kind !== 'group'), calls = listCallRecords(ctx.getScopeId(), WHATSAPP_PLATFORM_ID);
                const sec = textEl('div', 'yuzi-wa-section-sub', '最近通话');
                sec.style.marginTop = '8px';
                body.append(sec);
                if (!calls.length) body.append(textEl('div', 'yuzi-wa-empty', '暂无通话记录\n在私聊对话顶部点击语音或视频图标即可发起加密通话'));
                else calls.forEach((rec) => {
                    const matched = friends.find((f) => f.conversationId === rec.conversationId) || null, entity = matched || { conversationId: rec.conversationId, title: rec.contactName, formalName: rec.contactName };
                    const missed = rec.status !== 'answered', lbl = rec.mode === 'video' ? '视频通话' : '语音通话';
                    const row = el('div', 'yuzi-wa-call-row'); row.style.cursor = 'pointer';
                    const meta = el('div', 'yuzi-wa-call-meta'), nm = textEl('div', 'yuzi-wa-chat-row-name', rec.contactName || entity.title);
                    if (missed) nm.style.color = 'var(--yuzi-wa-danger)';
                    meta.append(nm, textEl('div', `yuzi-wa-call-sub${missed ? ' is-missed' : ''}`, `${lbl} · ${missed ? '未接听' : formatCallDuration(rec.durationSec)}`));
                    const redial = iconBtn(rec.mode === 'video' ? WA_ICONS.video() : WA_ICONS.phone(), 'yuzi-wa-icon-btn', rec.mode === 'video' ? '重拨视频通话' : '重拨语音通话', (e) => {
                        e.stopPropagation();
                        if (!matched) { showToast('该联系人对话已不存在'); return; }
                        ctx.startCall(matched, rec.mode, stateData);
                    });
                    redial.style.color = 'var(--yuzi-wa-green)';
                    row.append(renderAvatar(entity), meta, textEl('span', 'yuzi-wa-chat-row-time', formatListTime(rec.storyTime, stateData.context.storyTime) || (missed ? '未接' : formatCallDuration(rec.durationSec))), redial);
                    row.addEventListener('click', () => openCallTranscriptModal({ hostEl: ctx.getRoot(), scopeId: ctx.getScopeId(), callId: rec.callId, fallbackLabel: `${lbl} · ${rec.contactName || ''}` }));
                    body.append(row);
                });
                frag.append(topBar, titleWrap, body, tabBar(stateData.unreadTotal));
                return frag;
            }

            function renderSettingsTab(stateData) {
                const frag = document.createDocumentFragment(), [topBar, titleWrap] = buildTabHeader('设置', { grouped: true }), body = createBody(true);
                const { selfName, entity: selfObj } = buildSelfEntity(stateData);
                const selfG = el('section', 'yuzi-wa-card-group'), selfC = btn('', 'yuzi-wa-cell', { 'data-wa-edit-self': '1' });
                selfC.style.padding = '12px 14px';
                const cp = el('div', 'yuzi-wa-chat-row-body'), nm = textEl('div', 'yuzi-wa-chat-row-name', selfName);
                nm.style.fontSize = '18px';
                cp.append(nm, textEl('div', 'yuzi-wa-chat-row-preview', selfAbout));
                const arr = el('span', 'yuzi-wa-cell-arrow');
                arr.append(WA_ICONS.chevronRight());
                selfC.append(renderAvatar(selfObj, 'is-settings'), cp, arr);
                selfC.addEventListener('click', () => ctx.pushPage({ type: 'profile' }));
                selfG.append(selfC);

                const mkIconRow = (label, bg, icon, value, onClick, attrs = {}) => {
                    const ic = el('span', 'yuzi-wa-cell-icon');
                    ic.style.background = bg;
                    ic.append(icon);
                    return waCell({ label, leading: ic, value: value || null, attrs, onClick });
                };
                const starCount = listBookmarks(ctx.getScopeId(), WHATSAPP_PLATFORM_ID).length;
                const g1 = el('section', 'yuzi-wa-card-group'), g2 = el('section', 'yuzi-wa-card-group');
                g1.append(
                    mkIconRow('星标消息', '#F59E0B', WA_ICONS.star(false), starCount ? String(starCount) : '', () => ctx.pushPage({ type: 'starred' })),
                    mkIconRow('编辑关于签名', '#1DAA61', WA_ICONS.edit(), '', () => modalKit.openActionSheet({
                        title: '选择“关于”状态',
                        items: [
                            ...WA_ABOUT_PRESETS.map((pr) => ({ label: pr, onSelect: () => {
                                selfAbout = pr;
                                showToast('已更新关于状态');
                                void ctx.render();
                            } })),
                            { label: '自定义签名…', onSelect: () => modalKit.openPromptDialog({ title: '编辑“关于”', placeholder: '输入关于状态', initialValue: selfAbout, confirmText: '保存', onConfirm: (v) => { if (v) {
                                selfAbout = v;
                                showToast('已更新关于状态');
                                void ctx.render();
                            } } }) },
                        ],
                    })),
                );
                g2.append(mkIconRow('前往 QQ、微信设置', '#00A884', WA_ICONS.spark(), '', () => openSettingsEntry('comm'), { 'data-wa-open-comm-settings': '1' }));
                const note = textEl('div', 'yuzi-wa-empty', 'AI 接口、主动消息、拟真节奏、世界书、音色与图片表情库已统一收拢至手机「设置 → QQ、微信设置」，五端共用、改一处即同步。');
                note.style.padding = '10px 8px'; body.append(selfG, g1, g2, note);
                frag.append(topBar, titleWrap, body, tabBar(stateData.unreadTotal));
                return frag;
            }

            // ---------- CHAT ROOM ----------
            function renderChatPage(token, pageInfo, stateData) {
                return createPlatformChatRoom(ctx, token, pageInfo, stateData, {
                    layout: 'composer-outside', bgMode: 'img-layer', allowRemoteConvFallback: true, deferredRequiresPacingFlag: false,
                    roomClass: 'yuzi-wa-chat-canvas', customBgImgClass: 'yuzi-wa-chat-custom-bg', customBgHasClass: 'has-custom-bg',
                    streamClass: 'yuzi-wa-message-stream', streamStyle: 'background:transparent;color:var(--yuzi-wa-text);padding:10px 12px 14px;',
                    loadOlderLabel: '加载更早消息',
                    formatDeferredText: (st) => `对方当前${st}，消息已暂存未读`,
                    resolveBgPresetClass: (v) => (WA_WALLPAPER_PRESETS.find((p) => p.id === (getConvPrefs(ctx.getScopeId(), v.cid).waWallpaperId || 'doodle'))?.cls || ''),
                    needsStickers: (v) => openDrawer === 'sticker' && v.canSend,
                    renderFallbackChatsTab: renderChatsTab,

                    createHeader: (api) => {
                        const header = el('header', 'yuzi-wa-chat-header');
                        const backBtn = iconBtn(WA_ICONS.back(), 'yuzi-wa-back-btn', '返回对话列表', () => ctx.popPage(), { 'data-wa-back': '1' });
                        let backCountEl = null;
                        const titleBtn = btn('', 'yuzi-wa-chat-title-trigger', { 'data-wa-open-info': api.cid });
                        const avatarSigOf = (c) => `${c.title}:${resolvePlatformAvatarAssetId(c, WHATSAPP_PLATFORM_ID)}:${asText(c.avatarUrl)}:${asArray(c.group?.members).length}`;
                        let avEl = renderAvatar(api.view.conv, 'is-nav'), avSig = avatarSigOf(api.view.conv);
                        const copy = el('div', 'yuzi-wa-chat-title-copy'), nameEl = el('span', 'yuzi-wa-chat-title-name'), subEl = el('span', 'yuzi-wa-chat-title-sub');
                        copy.append(nameEl, subEl); titleBtn.append(avEl, copy);
                        titleBtn.addEventListener('click', () => ctx.pushPage({ type: 'info', conversationId: api.cid }));
                        const acts = el('div', 'yuzi-wa-chat-header-actions');
                        if (!api.isGroup) {
                            acts.append(
                                iconBtn(WA_ICONS.video(), 'yuzi-wa-icon-btn', '视频通话', () => ctx.startCall(api.view.conv, 'video', api.view.stateData), { 'data-wa-call-video': '1' }),
                                iconBtn(WA_ICONS.phone(), 'yuzi-wa-icon-btn', '语音通话', () => ctx.startCall(api.view.conv, 'voice', api.view.stateData), { 'data-wa-call-voice': '1' }),
                            );
                        } else {
                            acts.append(iconBtn(WA_ICONS.moreDots(), 'yuzi-wa-icon-btn', '群聊管理', () => ctx.openGroupManage(api.view.conv, api.view.stateData), { 'data-wa-group-manage': '1' }));
                        }
                        header.append(backBtn, titleBtn, acts);
                        return {
                            el: header,
                            sync: () => {
                                const { conv, isGroup, isTyping, convPresence, stateData: sd } = api.view;
                                const other = Math.max(0, sd.unreadTotal - (Number(conv.unreadCount) || 0));
                                if (other > 0) {
                                    if (!backCountEl) {
                                        backCountEl = el('span', 'yuzi-wa-back-count');
                                        backBtn.append(backCountEl);
                                    }
                                    backCountEl.textContent = String(other);
                                } else {
                                    backCountEl?.remove();
                                    backCountEl = null;
                                }
                                const nextSig = avatarSigOf(conv);
                                if (nextSig !== avSig) {
                                    avSig = nextSig;
                                    const nAv = renderAvatar(conv, 'is-nav');
                                    if (avEl.parentNode === titleBtn) {
                                        titleBtn.insertBefore(nAv, avEl);
                                        avEl.remove();
                                    }
                                    avEl = nAv;
                                }
                                nameEl.textContent = conv.title;
                                subEl.classList.toggle('is-typing', Boolean(isTyping));
                                if (isGroup) {
                                    const names = asArray(conv.group?.members).map((m) => m.formalName).filter(Boolean);
                                    subEl.textContent = isTyping ? '有人正在输入…' : (names.length ? `${names.join('、')}、你` : '群组信息');
                                } else {
                                    subEl.textContent = getPresenceUiForPlatform(WHATSAPP_PLATFORM_ID, convPresence, { isTyping })?.headerSub || '在线';
                                }
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, convPresence, stateData: sd, selfName, memberMap, resolvePersonName } = api.view;
                        api.stream.append(textEl('div', 'yuzi-wa-e2e-banner', '🔒 消息和通话均已进行端到端加密。此对话外的任何人都无法读取或收听。'));
                        if (!visibleMsgs.length) {
                            api.stream.append(textEl('div', 'yuzi-wa-date-pill', '今天'));
                            return;
                        }

                        const latestNpcSeq = isGroup ? Number.NEGATIVE_INFINITY : getLatestNonSelfMessageSequence(visibleMsgs);
                        const makeReceipt = (msg) => renderReceiptTicks(isGroup ? 'double-blue' : getSelfMessageReceiptState(WHATSAPP_PLATFORM_ID, msg, convPresence, latestNpcSeq).ticks);
                        const openCtxMenu = (msg) => {
                            const own = msg.senderType === 'self' || msg.senderId === SELF_ID;
                            const isSys = msg.senderType === 'system' || msg.type === 'system', isRec = msg.type === 'recalled';
                            const actions = buildPlatformMessageActions({
                                facade, session, platform: WHATSAPP_PLATFORM_ID, scopeId: ctx.getScopeId(),
                                conversation: conv, message: msg, visibleMessages: visibleMsgs, selfName, resolvePersonName,
                                getRoot: ctx.getRoot, showToast, reportError: ctx.reportError, modalKit,
                                onReload: () => ctx.reloadChat(api.cid, { retain: true }),
                                onQuote: () => {
                                    replyTargetByConv.set(api.cid, msg);
                                    void ctx.render();
                                },
                                isBookmarked: isMessageBookmarked(ctx.getScopeId(), msg.messageId, WHATSAPP_PLATFORM_ID),
                                onBookmarkToggle: () => {
                                    const res = toggleMessageBookmark(ctx.getScopeId(), { platform: WHATSAPP_PLATFORM_ID, conversationId: api.cid, conversationTitle: conv.title, messageId: msg.messageId, senderName: own ? selfName : (msg.senderName || conv.title), content: messagePreviewText(msg, session.stripCallIdSuffix), storyTime: msg.storyTime });
                                    showToast(res.saved ? '已添加星标 ⭐' : '已取消星标');
                                    void ctx.render();
                                },
                                icons: WA_ACTION_ICONS, labels: WA_ACTION_LABELS, confirmDelete: true,
                            });
                            openPlatformReactionContextOverlay({
                                overlayClass: 'yuzi-wa-overlay', overlayAttr: 'data-wa-msg-overlay', layerClass: 'yuzi-wa-layer',
                                getRoot: ctx.getRoot, reactBarClass: 'yuzi-wa-react-bar', reactBtnClass: 'yuzi-wa-react-emoji',
                                reactAttr: 'data-wa-react', activeReactBg: 'var(--yuzi-wa-pill-active-bg)',
                                menuClass: 'yuzi-wa-context-menu', itemClass: 'yuzi-wa-context-item',
                                reactions: (!isSys && !isRec) ? WA_REACTIONS : [], activeReactions: (!isSys && !isRec) ? getMessageReactions(ctx.getScopeId(), msg.messageId) : [],
                                actions, onToggleReaction: (em) => {
                                    toggleMessageReaction(ctx.getScopeId(), msg.messageId, em);
                                    void ctx.render();
                                },
                                closeOverlays: ctx.closeOverlays, mountOverlay: ctx.mountTrackedOverlay, reportError: ctx.reportError,
                            });
                        };

                        let lastDate = '';
                        visibleMsgs.forEach((msg, idx) => {
                            const dateLabel = formatStoryTimeDivider(msg.storyTime, sd.context.storyTime, WA_DATE_DIVIDER_OPTS) || '今天';
                            if (dateLabel !== lastDate) {
                                lastDate = dateLabel;
                                api.stream.append(textEl('div', 'yuzi-wa-date-pill', dateLabel));
                            }
                            if (msg.senderType === 'system' || msg.type === 'system') {
                                api.stream.append(textEl('div', 'yuzi-wa-system-pill', asText(msg.content)));
                                return;
                            }
                            const own = msg.senderType === 'self' || msg.senderId === SELF_ID;
                            if (msg.type === 'recalled') {
                                api.stream.append(textEl('div', 'yuzi-wa-system-pill', own ? '你撤回了一条消息' : `${asText(msg.senderName) || conv.title} 撤回了一条消息`));
                                return;
                            }

                            const { samePrev, isTail } = computeMessageCluster(visibleMsgs, idx, { checkSameDay: true });
                            const reacts = getMessageReactions(ctx.getScopeId(), msg.messageId);
                            const row = el('article', ['yuzi-wa-msg-row', own ? 'is-self' : 'is-other', isGroup && !own ? 'is-group-incoming' : '', samePrev ? 'is-cont' : '', isTail ? 'is-tail' : '', reacts.length ? 'has-reactions' : ''].filter(Boolean).join(' '), { 'data-wa-msg': msg.messageId });
                            if (isGroup && !own) {
                                const avSlot = el('div', 'yuzi-wa-msg-avatar-slot');
                                if (isTail) avSlot.append(renderAvatar(memberMap.get(msg.senderId) || { formalName: msg.senderName }, 'is-msg'));
                                row.append(avSlot);
                            }

                            const wrap = el('div', 'yuzi-wa-bubble-wrap');
                            const makeMeta = (overlay = false) => {
                                const m = el('span', overlay ? 'yuzi-wa-sticker-meta' : 'yuzi-wa-bubble-meta');
                                if (isMessageBookmarked(ctx.getScopeId(), msg.messageId, WHATSAPP_PLATFORM_ID)) m.append(textEl('span', 'yuzi-wa-star-mini', '★'));
                                m.append(textEl('span', '', formatBubbleTime(msg.storyTime)));
                                if (own) m.append(makeReceipt(msg));
                                return m;
                            };

                            if (msg.type === 'sticker') {
                                const st = buildStickerBubbleNode(ctx, msg, { wrapClass: 'yuzi-wa-sticker-wrap', imgClass: 'yuzi-wa-sticker-img', fallbackClass: 'yuzi-wa-bubble', attrName: 'data-wa-custom-sticker', extraNodes: [makeMeta(true)] });
                                api.bindLongPress(st, () => openCtxMenu(msg)); wrap.append(st);
                            } else {
                                const kindCls = msg.type === 'voice' ? ' yuzi-wa-voice-bubble' : msg.type === 'transfer' ? ' yuzi-wa-pay-card' : (msg.type === 'image' || msg.type === 'video') ? ' yuzi-wa-media-card' : '';
                                const bubble = el('div', `yuzi-wa-bubble${kindCls}`);
                                if (isGroup && !own && !samePrev) {
                                    const lb = asText(msg.senderName) || '群成员', sn = textEl('span', 'yuzi-wa-sender-name', lb);
                                    sn.style.color = pickPaletteColor(lb, GROUP_NAME_COLORS, 'WA');
                                    bubble.append(sn);
                                }
                                if (msg.quote) {
                                    const qb = el('div', 'yuzi-wa-inline-quote');
                                    qb.append(textEl('div', 'yuzi-wa-inline-quote-author', asText(msg.quote.senderName) || '回复'), textEl('div', 'yuzi-wa-inline-quote-text', parseQQVoiceText(session.stripCallIdSuffix(msg.quote.content)).displayText));
                                    bubble.append(qb);
                                }
                                const raw = asText(msg.content), callInfo = !['voice', 'transfer', 'image', 'video'].includes(msg.type) ? parseCallBubbleMessage(raw) : null;
                                if (msg.type === 'voice') {
                                    const txt = parseQQVoiceText(raw).displayText, showTr = voiceTranscriptIds.has(msg.messageId);
                                    const playing = voiceController.isPlaying(msg.messageId), loading = voiceController.isLoading(msg.messageId);
                                    const vRow = el('div', `yuzi-wa-voice-row${loading ? ' is-voice-loading' : ''}`);
                                    const playB = iconBtn(playing ? WA_ICONS.pause() : WA_ICONS.play(), 'yuzi-wa-voice-play', playing ? '暂停语音' : '播放语音', (e) => {
                                        e.stopPropagation();
                                        void voiceController.togglePlay({ conversationId: api.cid, message: msg, onFallbackTranscript: () => {
                                            voiceTranscriptIds.add(msg.messageId);
                                            void ctx.render();
                                        } });
                                    }, { 'data-wa-voice-play': msg.messageId }); playB.disabled = loading;
                                    const mid = el('div', 'yuzi-wa-voice-mid'), wave = el('div', 'yuzi-wa-waveform');
                                    wave.append(el('span', 'yuzi-wa-wave-dot'));
                                    generateWaveformHeights(msg.messageId || txt, 24).forEach((pct, i) => {
                                        const b = el('span', `yuzi-wa-wave-bar${playing && i < 11 ? ' is-played' : ''}`);
                                        b.style.blockSize = `${pct}%`;
                                        wave.append(b);
                                    });
                                    const foot = el('div', 'yuzi-wa-voice-foot'), tmR = el('span');
                                    tmR.style.cssText = 'display:inline-flex;align-items:center;gap:4px;';
                                    tmR.append(buildVoiceTranscriptBtn(showTr, () => {
                                        showTr ? voiceTranscriptIds.delete(msg.messageId) : voiceTranscriptIds.add(msg.messageId);
                                        void ctx.render();
                                    }), document.createTextNode(formatBubbleTime(msg.storyTime)));
                                    if (own) tmR.append(makeReceipt(msg));
                                    foot.append(textEl('span', '', loading ? '合成中…' : `0:${String(Math.max(2, Math.min(59, Math.ceil(txt.length / 4)))).padStart(2, '0')}`), tmR);
                                    mid.append(wave, foot);
                                    const avW = el('div', 'yuzi-wa-voice-avatar-wrap'), mb = el('span', 'yuzi-wa-voice-mic-badge');
                                    mb.append(WA_ICONS.mic());
                                    avW.append(renderAvatar(own ? buildSelfEntity(sd).entity : (isGroup ? (memberMap.get(msg.senderId) || { formalName: msg.senderName }) : conv), 'is-voice'), mb);
                                    vRow.append(playB, mid, avW); bubble.append(vRow);
                                    if (showTr && txt) bubble.append(textEl('div', 'yuzi-wa-voice-transcript', txt));
                                } else if (msg.type === 'transfer') {
                                    const tr = asObject(msg.transfer), status = asText(tr.status) || 'pending', recId = asText(tr.recipientId);
                                    const recName = isGroup && recId ? (recId === SELF_ID ? selfName : (asText(memberMap.get(recId)?.formalName) || recId)) : '';
                                    const hd = el('div', 'yuzi-wa-pay-head'), ic = el('span', 'yuzi-wa-pay-icon'), aw = el('div');
                                    ic.append(WA_ICONS.wallet());
                                    aw.append(textEl('div', 'yuzi-wa-pay-amount', formatPlatformMoney(tr.amount, tr.currency, '美元')), textEl('div', 'yuzi-wa-pay-note', recName ? `致 ${recName} · ${asText(tr.note) || 'WhatsApp Pay'}` : (asText(tr.note) || 'WhatsApp Pay')));
                                    hd.append(ic, aw);
                                    bubble.append(hd, textEl('div', 'yuzi-wa-pay-status', status === 'accepted' ? '已完成收款' : (status === 'returned' || status === 'rejected') ? '已退还' : '待确认收款'));
                                    if (!own && status === 'pending' && (!isGroup || !recId || recId === SELF_ID)) {
                                        bubble.append(buildInlineTransferActions(ctx, conv, msg, { rowClass: 'yuzi-wa-pay-actions', btnClass: 'yuzi-wa-pay-btn', acceptClass: 'is-accept', returnClass: 'is-decline', acceptAttr: 'data-wa-pay-accept', returnAttr: 'data-wa-pay-return' }));
                                    }
                                    bubble.append(makeMeta());
                                } else if (msg.type === 'image' || msg.type === 'video') {
                                    const isVid = msg.type === 'video';
                                    const { wrap: mWrap } = buildMediaBubbleNode(ctx, conv, msg, {
                                        cardClass: '', fallbackClass: 'yuzi-wa-media-box', imggenAttr: isVid ? '' : 'data-wa-imggen', isVideo: isVid,
                                        customEmptyBox: () => {
                                            const b = el('div', 'yuzi-wa-media-box', { 'data-wa-media-open': msg.type });
                                            b.append(isVid ? WA_ICONS.video() : WA_ICONS.gallery(), textEl('span', '', isVid ? '视频消息 · 点击查看' : '高清照片 · 点击查看'));
                                            return b;
                                        },
                                    });
                                    bubble.append(mWrap, textEl('div', 'yuzi-wa-media-caption', raw || (isVid ? '[视频]' : '[照片]')), makeMeta());
                                } else if (raw.startsWith('[位置] ')) {
                                    bubble.append(buildLocationCardNode(raw.slice(5), { icon: WA_ICONS.location, cardClass: 'yuzi-wa-location-card', infoClass: 'yuzi-wa-location-info', nameClass: 'yuzi-wa-location-name', subClass: 'yuzi-wa-location-sub', mapClass: 'yuzi-wa-location-map', subText: '实时位置共享', mapFirst: true, attrs: { 'data-wa-location-card': '1' } }), makeMeta());
                                } else if (callInfo) {
                                    bubble.append(buildCallBubbleNode(ctx, callInfo, 'data-wa-call-bubble'), makeMeta());
                                } else {
                                    bubble.append(textEl('span', 'yuzi-wa-text-body', parseQQVoiceText(session.stripCallIdSuffix(raw)).displayText), el('span', 'yuzi-wa-meta-spacer'), makeMeta());
                                }
                                if (isTail) {
                                    const tail = el('span', 'yuzi-wa-bubble-tail');
                                    tail.append(own ? WA_ICONS.tailRight() : WA_ICONS.tailLeft());
                                    bubble.append(tail);
                                }
                                api.bindLongPress(bubble, () => openCtxMenu(msg));
                                wrap.append(bubble);
                            }
                            if (reacts.length) wrap.append(textEl('span', 'yuzi-wa-reaction-pill', reacts.join(' ')));
                            row.append(wrap); api.stream.append(row);
                        });
                    },

                    createComposer: (api) => {
                        let replyBannerEl = null, replyNameEl = null, replyTextEl = null, drawerEl = null, drawerSig = '', lastRightMode = '';
                        const promptSend = (title, placeholder, confirmText, sendFn) => ctx.promptSendText(api.view.conv, { title, placeholder, confirmText, sendFn, onSent: () => { openDrawer = ''; } });

                        const composerWrap = el('div', 'yuzi-wa-composer-wrap', { 'data-phone-bottom-bar': '' });
                        composerWrap.style.cssText = 'flex:0 0 auto;display:flex;flex-direction:column;';
                        const composer = el('form', 'yuzi-wa-composer', { 'data-wa-composer': api.cid });
                        composer.addEventListener('submit', (e) => e.preventDefault());

                        const plusBtn = iconBtn(WA_ICONS.plus(), 'yuzi-wa-composer-icon', '附件', () => {
                            if (!api.view.canSend) return;
                            openDrawer = openDrawer === 'attach' ? '' : 'attach';
                            void ctx.render();
                        }, { 'data-wa-attach-btn': '1' });
                        const inputPill = el('div', 'yuzi-wa-input-pill');
                        const setDraft = (val = '', quoted = null) => {
                            val ? drafts.set(api.cid, val) : drafts.delete(api.cid);
                            quoted ? replyTargetByConv.set(api.cid, quoted) : replyTargetByConv.delete(api.cid);
                            input.value = val;
                            syncReply();
                            ctx.composerAutoHeight.schedule(input);
                            syncRight();
                        };
                        const doSend = async () => {
                            if (!api.view.canSend || !asText(input.value)) return;
                            const raw = input.value, quoted = replyTargetByConv.get(api.cid);
                            openDrawer = ''; setDraft('', null);
                            try { await api.submitText(raw, { quoteMessageId: quoted?.messageId || '' }); }
                            catch (err) { setDraft(raw, quoted); ctx.reportError(err); }
                        };
                        const input = api.wireTextarea(el('textarea', 'yuzi-wa-composer-input', { rows: '1', 'data-wa-input': '1' }), { drafts, onInputExtra: () => syncRight(), onSubmit: () => void doSend() });
                        const stickerBtn = iconBtn(WA_ICONS.stickerFold(), 'yuzi-wa-sticker-toggle', '表情包', () => {
                            if (!api.view.canSend) return;
                            openDrawer = openDrawer === 'sticker' ? '' : 'sticker';
                            void ctx.render();
                        }, { 'data-wa-sticker-btn': '1' });
                        inputPill.append(input, stickerBtn);

                        const rightSlot = el('div');
                        rightSlot.style.cssText = 'display:flex;align-items:center;gap:4px;flex:0 0 auto;';
                        const camBtn = iconBtn(WA_ICONS.camera(), 'yuzi-wa-composer-icon', '发送照片', () => { if (api.view.canSend) promptSend('发送照片描述', '描述你拍下的画面…', '发送', (v) => session.sendImage(api.cid, v, { isGroup: api.isGroup })); });
                        const micBtn = iconBtn(WA_ICONS.mic(), 'yuzi-wa-composer-icon', '发送语音', () => { if (api.view.canSend) promptSend('发送语音消息', '输入语音内容台词…', '发送语音', (v) => session.sendVoice(api.cid, v, { isGroup: api.isGroup })); });
                        const sendBtn = iconBtn(WA_ICONS.sendPlane(), 'yuzi-wa-send-circle', '发送', () => void doSend(), { 'data-wa-send-btn': '1' });
                        const stopBtn = createStopGenButton(ctx, api, { label: '', icon: WA_ICONS.stopSquare, className: 'yuzi-wa-send-circle is-stop', attrs: { 'aria-label': '停止生成', 'data-wa-stop-btn': '1' } });
                        const batchCtrl = createBatchSendButton(ctx, api, {
                            label: '发送', icon: WA_ICONS.sendPlane, attrs: { 'aria-label': '发送并请求回复', 'data-wa-batch-send': '1' },
                            getQuoteMessageId: () => replyTargetByConv.get(api.cid)?.messageId || '',
                            getDraftText: () => input.value,
                            onDraftSaved: () => setDraft('', null),
                            onBeforeSubmit: () => { openDrawer = ''; },
                        });
                        const batchBtn = batchCtrl.button;

                        const syncRight = () => {
                            const mode = api.view.isRunning ? 'stop' : api.view.batchMode ? 'batch' : asText(input.value).length > 0 ? 'send' : 'media';
                            if (mode === lastRightMode) return;
                            lastRightMode = mode; rightSlot.replaceChildren();
                            if (mode === 'stop') {
                                stopBtn.disabled = false;
                                rightSlot.append(stopBtn);
                            }
                            else if (mode === 'batch') rightSlot.append(batchBtn);
                            else if (mode === 'send') rightSlot.append(sendBtn);
                            else rightSlot.append(camBtn, micBtn);
                        };
                        const syncReply = () => {
                            const rt = replyTargetByConv.get(api.cid) || null;
                            if (rt) {
                                if (!replyBannerEl) {
                                    replyBannerEl = el('div', 'yuzi-wa-reply-banner');
                                    const rb = el('div', 'yuzi-wa-reply-banner-body');
                                    replyNameEl = el('div', 'yuzi-wa-reply-banner-name');
                                    replyTextEl = el('div', 'yuzi-wa-reply-banner-text');
                                    rb.append(replyNameEl, replyTextEl);
                                    replyBannerEl.append(rb, iconBtn(WA_ICONS.close(), 'yuzi-wa-icon-btn', '取消回复', () => {
                                        replyTargetByConv.delete(api.cid);
                                        syncReply();
                                    }));
                                    api.room.append(replyBannerEl);
                                }
                                replyNameEl.textContent = rt.senderType === 'self' ? '你' : (asText(rt.senderName) || api.view.conv.title);
                                replyTextEl.textContent = messagePreviewText(rt, session.stripCallIdSuffix);
                            } else if (replyBannerEl) {
                                replyBannerEl.remove();
                                replyBannerEl = replyNameEl = replyTextEl = null;
                            }
                        };

                        composer.append(plusBtn, inputPill, rightSlot);
                        composerWrap.append(composer);
                        return {
                            el: composerWrap, getInput: () => input, getDeferredAnchor: () => replyBannerEl,
                            sync: (stickers) => {
                                const enabled = api.view.canSend;
                                input.disabled = !enabled;
                                input.setAttribute('placeholder', !enabled ? (api.view.conv.muted ? '你已被禁言' : '当前群聊已结束，仅可查看历史消息') : (api.view.batchMode ? '回车暂存消息，点右侧发送请求回复' : '发消息'));
                                plusBtn.disabled = stickerBtn.disabled = camBtn.disabled = micBtn.disabled = sendBtn.disabled = !enabled;
                                batchBtn.disabled = !enabled || batchCtrl.isBusy();
                                syncReply(); syncRight();

                                const kind = enabled && (openDrawer === 'attach' || openDrawer === 'sticker') ? openDrawer : '';
                                composerWrap.style.background = kind ? 'var(--yuzi-wa-surface)' : 'var(--yuzi-wa-composer-bg)';
                                const sig = kind === 'sticker' ? `sticker:${asArray(stickers).map((s) => `${asText(s?.stickerId)}:${asText(s?.description)}`).join('|')}` : kind;
                                if (sig === drawerSig) return;
                                drawerSig = sig; drawerEl?.remove(); drawerEl = null;
                                if (kind === 'attach') {
                                    drawerEl = el('div', 'yuzi-wa-drawer', { 'data-wa-attach-drawer': '1' });
                                    drawerEl.append(buildAttachTileGrid({
                                        gridClass: 'yuzi-wa-attach-grid', itemClass: 'yuzi-wa-attach-item', iconWrapClass: 'yuzi-wa-attach-circle',
                                        tiles: [
                                            { label: '照片', bg: '#007AFF', icon: WA_ICONS.gallery, onClick: () => promptSend('发送照片', '描述照片画面…', '发送', (v) => session.sendImage(api.cid, v, { isGroup: api.isGroup })) },
                                            { label: '视频', bg: '#AF52DE', icon: WA_ICONS.video, onClick: () => promptSend('发送视频消息', '描述视频画面内容…', '发送', (v) => session.sendVideo(api.cid, v, { isGroup: api.isGroup })) },
                                            { label: '语音', bg: '#FF5E3A', icon: WA_ICONS.mic, onClick: () => promptSend('发送语音消息', '输入要说的话…', '发送', (v) => session.sendVoice(api.cid, v, { isGroup: api.isGroup })) },
                                            { label: '付款', bg: '#1DAA61', icon: WA_ICONS.wallet, onClick: () => openTransfer(api.view.conv) },
                                            { label: '位置', bg: '#00A884', icon: WA_ICONS.location, onClick: () => promptSend('发送位置', '输入位置名称（如：涩谷十字路口 · 东京）', '发送', (v) => session.sendText(api.cid, `[位置] ${v}`, { isGroup: api.isGroup })) },
                                            { label: '表情包', bg: '#F59E0B', icon: WA_ICONS.stickerFold, onClick: () => {
                                                openDrawer = '';
                                                ctx.openStickerSheet(api.view.conv);
                                            } },
                                        ],
                                    }));
                                    composerWrap.append(drawerEl);
                                } else if (kind === 'sticker') {
                                    drawerEl = buildInlineStickerDrawer(ctx, api.view.conv, stickers, {
                                        drawerClass: 'yuzi-wa-drawer', drawerAttrs: { 'data-wa-sticker-drawer': '1' },
                                        gridClass: 'yuzi-pf-sticker-grid', gridAttrs: { 'data-wa-custom-sticker-grid': '1' },
                                        cellClass: 'yuzi-pf-sticker-cell', sendAttr: 'data-wa-send-custom-sticker',
                                        manageBtnStyle: 'font-size:13px;font-weight:600;color:var(--yuzi-wa-green);', manageBtnAttr: 'data-wa-sticker-manage-btn',
                                        addTileAttr: 'data-wa-open-sticker-sheet', addTileIcon: WA_ICONS.plus, addTileFirst: true,
                                        onOpenManage: () => {
                                            openDrawer = '';
                                            ctx.openStickerSheet(api.view.conv);
                                        },
                                        onSent: async () => {
                                            openDrawer = '';
                                            await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                        },
                                    });
                                    composerWrap.append(drawerEl);
                                }
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGES: Info / Self Profile / Starred ----------
            function renderInfoPage(page, stateData) {
                const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId);
                if (!conv) { ctx.pageStack.pop(); return renderChatsTab(stateData); }
                const isGroup = conv.kind === 'group', frag = document.createDocumentFragment();
                const editBtn = btn(isGroup ? '管理' : '编辑', 'yuzi-wa-sub-right', { 'data-wa-info-edit': '1' });
                editBtn.addEventListener('click', () => (isGroup ? ctx.openGroupManage(conv, stateData) : ctx.openRemarkPrompt(conv, { title: '修改联系人备注', placeholder: '输入名称' })));
                const body = createBody(true), hero = el('div', 'yuzi-wa-info-hero');
                const avBtn = btn('', 'yuzi-wa-avatar-edit-wrap', { 'aria-label': '更换头像', 'data-wa-edit-contact-avatar': conv.conversationId }), cam = el('span', 'yuzi-wa-avatar-cam-badge');
                cam.append(WA_ICONS.camera());
                avBtn.append(renderAvatar(conv, 'is-profile'), cam);
                avBtn.addEventListener('click', () => openMediaPicker({ title: `更换“${conv.title}”的头像`, owner: isGroup ? 'group' : 'private', conversationId: conv.conversationId, fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar', currentAssetId: resolvePlatformAvatarAssetId(conv, WHATSAPP_PLATFORM_ID), hasOverride: !isGroup && hasPlatformAvatarOverride(conv, WHATSAPP_PLATFORM_ID) }));
                const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId), memberCount = isGroup ? asArray(conv.group?.memberIds).length + (conv.group?.selfExited ? 0 : 1) : 0;
                const ph = el('p', 'yuzi-wa-info-phone', { 'data-wa-phone-edit': conv.conversationId });
                if (isGroup) ph.textContent = `群组 · ${memberCount} 位成员`;
                else {
                    ph.textContent = `${prefs.customPhone === '__hidden__' ? '点击设置手机号' : (prefs.customPhone || fakePhoneFor(conv.title))} ✎`;
                    ph.style.cursor = 'pointer';
                    ph.addEventListener('click', () => modalKit.openActionSheet({
                        title: '联系人手机号',
                        items: [
                            {
                                label: '自定义手机号',
                                onSelect: () => modalKit.openPromptDialog({
                                    title: `编辑 ${conv.title} 的手机号`,
                                    placeholder: '如：+81 90-1234-5678',
                                    initialValue: prefs.customPhone && prefs.customPhone !== '__hidden__' ? prefs.customPhone : fakePhoneFor(conv.title),
                                    confirmText: '保存',
                                    onConfirm: (v) => {
                                        patchConvPrefs(ctx.getScopeId(), conv.conversationId, { customPhone: v });
                                        showToast('手机号已更新');
                                        void ctx.render();
                                    },
                                }),
                            },
                            {
                                label: prefs.customPhone === '__hidden__' ? '恢复显示手机号' : '隐藏手机号',
                                onSelect: () => {
                                    patchConvPrefs(ctx.getScopeId(), conv.conversationId, { customPhone: prefs.customPhone === '__hidden__' ? '' : '__hidden__' });
                                    void ctx.render();
                                },
                            },
                        ],
                    }));
                }
                hero.append(avBtn, textEl('h2', 'yuzi-wa-info-name', conv.title), ph);

                const toggleFav = () => {
                    const n = !prefs.favorite;
                    patchConvPrefs(ctx.getScopeId(), conv.conversationId, { favorite: n });
                    showToast(n ? '已加入收藏对话' : '已取消收藏');
                    void ctx.render();
                };
                const tiles = el('div', 'yuzi-wa-info-actions');
                (isGroup
                    ? [['群管理', WA_ICONS.user(), () => ctx.openGroupManage(conv, stateData)], ['群转账', WA_ICONS.wallet(), () => openTransfer(conv, { title: `在“${conv.title}”发起群转账`, onSent: () => ctx.popPage() })], [prefs.muted ? '已静音' : '免打扰', prefs.muted ? WA_ICONS.bellOff() : WA_ICONS.bell(), () => ctx.toggleMutePref(conv.conversationId, !prefs.muted)], [prefs.favorite ? '已收藏' : '收藏', WA_ICONS.star(prefs.favorite), toggleFav]]
                    : [['语音', WA_ICONS.phone(), () => ctx.startCall(conv, 'voice', stateData)], ['视频', WA_ICONS.video(), () => ctx.startCall(conv, 'video', stateData)], ['付款', WA_ICONS.wallet(), () => openTransfer(conv, { title: `向 ${conv.title} 转账`, onSent: () => ctx.popPage() })], [prefs.favorite ? '已收藏' : '收藏', WA_ICONS.star(prefs.favorite), toggleFav]]
                ).forEach(([lbl, ic, fn]) => {
                    const t = btn('', 'yuzi-wa-info-action-tile');
                    t.append(ic, document.createTextNode(lbl));
                    t.addEventListener('click', fn);
                    tiles.append(t);
                });
                body.append(hero, tiles);

                if (!isGroup) {
                    const ac = el('section', 'yuzi-wa-card-group'), cell = el('div', 'yuzi-wa-cell');
                    cell.style.cssText = 'flex-direction:column;align-items:flex-start;gap:2px;';
                    const sub = textEl('div', '', '关于');
                    sub.style.cssText = 'font-size:12px;color:var(--yuzi-wa-text-secondary);';
                    cell.append(textEl('div', '', asText(conv.signature) || 'Available'), sub);
                    ac.append(cell);
                    body.append(ac);
                }

                const g1 = el('section', 'yuzi-wa-card-group'), swBase = { cellClass: 'yuzi-wa-cell', labelClass: 'yuzi-wa-cell-label', switchClass: 'yuzi-wa-switch', trackClass: 'yuzi-wa-switch-track' };
                if (!isGroup && asText(conv.personId)) g1.append(waCell({ label: '联系人音色（Fish Audio）', value: asText(conv.voice?.name) || (asText(conv.voiceId) ? '已绑定音色' : '未配置'), attrs: { 'data-wa-contact-voice': '1' }, onClick: () => void ctx.openContactVoice(conv.personId, conv.voiceId || '', conv.voice || null) }));
                if (isGroup) g1.append(waCell({ label: '群聊管理（改名/成员/禁言/退群）', value: `${memberCount} 人`, attrs: { 'data-wa-info-group-manage': '1' }, onClick: () => ctx.openGroupManage(conv, stateData) }));
                const curWp = WA_WALLPAPER_PRESETS.find((p) => p.id === (prefs.waWallpaperId || 'doodle'))?.label || '经典涂鸦';
                const stars = listBookmarks(ctx.getScopeId(), WHATSAPP_PLATFORM_ID).length, wbOn = stateData.globalSettings?.worldbook?.enabled === true;
                g1.append(
                    makeSwitchRow({ ...swBase, label: '消息免打扰', checked: prefs.muted, attrs: { 'data-wa-toggle-mute': '1' }, onChange: (m) => ctx.toggleMutePref(conv.conversationId, m) }),
                    makeSwitchRow({ ...swBase, label: '置顶聊天', checked: prefs.pinned, attrs: { 'data-wa-toggle-pin': '1' }, onChange: (p) => ctx.togglePinPref(conv.conversationId, p) }),
                    waCell({
                        label: '壁纸与背景', value: asText(conv.backgroundAssetId) ? '自定义照片' : curWp,
                        onClick: () => openWallpaperPresetSheet(ctx, conv, { title: '选择对话壁纸', presets: WA_WALLPAPER_PRESETS, prefKey: 'waWallpaperId', uploadTitle: '上传对话壁纸', uploadLabel: '从相册 / 图库上传自定义壁纸', openMediaPicker }),
                    }),
                    waCell({ label: '星标消息', value: stars ? `${stars} 条` : '无', onClick: () => ctx.pushPage({ type: 'starred' }) }),
                    waCell({ label: '单会话世界书配置', value: !wbOn ? '全局未开' : (conv.injection?.enabled ? '已开启' : '已关闭'), attrs: { 'data-wa-worldbook-config': '1' }, onClick: () => ctx.openWorldbook(conv, stateData) }),
                    waCell({ label: '所属通讯软件', value: 'WhatsApp（可迁移）', onClick: () => ctx.openMigrate(conv) }),
                );
                const g2 = el('section', 'yuzi-wa-card-group');
                g2.append(waCell({ label: isGroup ? '清空群聊记录' : '清空并删除对话', arrow: false, danger: true, onClick: () => ctx.confirmDeleteConv(conv, { resetStack: true }) }));
                body.append(g1, g2);
                frag.append(buildSubHeader(isGroup ? '群组信息' : '联系人信息', editBtn), body);
                return frag;
            }

            return {
                renderTab: (_tok, tab, sd) => (tab === 'updates' ? renderUpdatesTab(sd) : tab === 'calls' ? renderCallsTab(sd) : tab === 'settings' ? renderSettingsTab(sd) : renderChatsTab(sd)),
                renderPage: (tok, page, sd) => {
                    if (page.type === 'chat') return renderChatPage(tok, page, sd);
                    if (page.type === 'info') return renderInfoPage(page, sd);
                    if (page.type === 'profile') {
                        const frag = document.createDocumentFragment(), body = createBody(true), { selfName, entity: selfObj } = buildSelfEntity(sd);
                        const hero = el('div', 'yuzi-wa-info-hero'), avB = btn('', 'yuzi-wa-avatar-edit-wrap', { 'data-wa-edit-self-avatar': '1' }), cam = el('span', 'yuzi-wa-avatar-cam-badge');
                        cam.append(WA_ICONS.camera());
                        avB.append(renderAvatar(selfObj, 'is-profile'), cam);
                        avB.addEventListener('click', () => openMediaPicker({ title: '更换我的 WhatsApp 头像', owner: 'current', fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar', currentAssetId: resolvePlatformAvatarAssetId(sd.selfProfile, WHATSAPP_PLATFORM_ID), hasOverride: hasPlatformAvatarOverride(sd.selfProfile, WHATSAPP_PLATFORM_ID) }));
                        hero.append(avB);
                        const g = el('section', 'yuzi-wa-card-group');
                        g.append(waCell({ label: '姓名', value: selfName, arrow: false }), waCell({ label: '关于', value: selfAbout, onClick: () => modalKit.openPromptDialog({ title: '编辑“关于”', placeholder: '输入关于状态', initialValue: selfAbout, confirmText: '保存', onConfirm: (v) => {
                            if (v) selfAbout = v;
                            void ctx.render();
                        } }) }));
                        body.append(hero, g);
                        frag.append(buildSubHeader('个人资料'), body);
                        return frag;
                    }
                    if (page.type === 'starred') {
                        const frag = document.createDocumentFragment();
                        const body = createBody(true);
                        const stars = listBookmarks(ctx.getScopeId(), WHATSAPP_PLATFORM_ID);
                        if (!stars.length) {
                            body.append(textEl('div', 'yuzi-wa-empty', '暂无星标消息\n长按或右键任意消息选择「标星消息」即可收藏'));
                        } else {
                            const g = el('section', 'yuzi-wa-card-group');
                            stars.forEach((it) => {
                                const r = btn('', 'yuzi-wa-cell');
                                const cp = el('div', 'yuzi-wa-chat-row-body');
                                cp.append(
                                    textEl('div', 'yuzi-wa-chat-row-name', `★ ${it.senderName} · ${it.conversationTitle}`),
                                    textEl('div', 'yuzi-wa-chat-row-preview', it.content),
                                );
                                r.append(cp);
                                if (it.conversationId) r.addEventListener('click', () => void ctx.openChat(it.conversationId));
                                g.append(r);
                            });
                            body.append(g);
                        }
                        frag.append(buildSubHeader('星标消息'), body);
                        return frag;
                    }
                    return renderChatsTab(sd);
                },
            };
        },
    });
}
