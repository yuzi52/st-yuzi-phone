import { LINE_PLATFORM_ID } from '../platforms.js';
import { formatMessageSnippet, stripCallIdSuffix } from './platform-chat-core.js';
import { getPhoneSettings } from '../../settings.js';
import {
    LINE_THEME_PRESETS, addKeepMemo, getConvPrefs, getLineThemeId, patchConvPrefs, setLineThemeId,
} from './client-store.js';
import { formatPlatformMoney, summarizeTransfersByCurrency } from './currency-utils.js';
import {
    asArray, asText, btn, createPlatformDialogUi, createPlatformHandleId, createPlatformMediaAttrs,
    el, formatStoryListTime, formatStoryTimeDivider, parseStoryTime, shouldShowStoryTimeDivider,
    storyDayStart, svgIcon,
} from './platform-shell-kit.js';
import {
    buildActionTiles, buildFilterPillBar, buildSelfEntity, createPlatformAppEngine,
    createPlatformIcons, createPlatformSettingsRows, filterChatConversations, frag,
    getGroupMemberCount, iconBtn, makeCellRow, makeGroupSection, openPlatformCoverProfileSheet,
    renderCommSettingsPage, renderPlatformBookmarksPage, renderSwipeableChatList, textEl,
} from './platform-app-engine.js';
import {
    appendSpecialMessageRow, buildInlineQuoteNode, buildInlineStickerDrawer,
    buildMessageReactionsNode, createPlatformChatRoom, getVoiceBubbleState, openTransferDetailSheet,
    renderCommonMessageBody, resolveMessageSender, resolveTransferView, syncCountBadge,
} from './platform-chat-room.js';

const AVATAR_PALETTE = ['#06C755', '#4E8DF5', '#FF7A59', '#9B6BFF', '#20B2AA', '#F59E0B', '#EC4899', '#64748B'];
const COVER_GRADIENTS = [
    'linear-gradient(155deg, #2D5A88 0%, #5B89B8 50%, #9EC1E6 100%)',
    'linear-gradient(155deg, #355C7D 0%, #6C5B7B 50%, #C06C84 100%)',
    'linear-gradient(155deg, #134E5E 0%, #4CA1AF 55%, #71B280 100%)',
    'linear-gradient(155deg, #373B44 0%, #4286F4 100%)',
    'linear-gradient(155deg, #614385 0%, #516395 100%)',
];
const LINE_REACTIONS = Object.freeze(['👍', '❤️', '😆', '😮', '😢', '😡']);
const LINE_STATUS_PRESETS = Object.freeze(['工作加油中', '在东京散步', '想吃拉面', '听歌放空', '今天好困', '努力营业中']);
const LN_DIALOG_UI = createPlatformDialogUi('ln', {
    actionSheetAttr: 'data-ln-action-sheet',
    actionSheetGapClass: 'yuzi-ln-action-sheet-gap',
    sheetDismissMs: 190,
    libraryItemClass: (library) => (library !== 'avatar' ? 'yuzi-ln-library-item is-square' : 'yuzi-ln-library-item'),
    viewFullLabel: '查看原图',
    clearBgLabel: '恢复经典天蓝背景',
    clearBgToast: '已恢复默认背景',
});
const LN_MEDIA_ATTRS = createPlatformMediaAttrs('ln');

const LN_ICONS = createPlatformIcons({
    tabHome: (a) => svgIcon(a
        ? [{ d: 'M3.5 10.6 12 3.8l8.5 6.8V20a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a1 1 0 0 0-1-1h-3a1 1 0 0 0-1 1v5.5H5A1.5 1.5 0 0 1 3.5 20v-9.4Z', fill: 'currentColor', stroke: 'none' }]
        : [{ d: 'M4 10.5 12 4l8 6.5V19.5a1.5 1.5 0 0 1-1.5 1.5h-4.2v-5.2a.8.8 0 0 0-.8-.8h-3a.8.8 0 0 0-.8.8V21H5.5A1.5 1.5 0 0 1 4 19.5v-9Z' }]),
    tabChats: (a) => svgIcon(a
        ? [{ d: 'M12 3.8c-5 0-9 3.25-9 7.25 0 2.3 1.35 4.35 3.45 5.65l-.75 3.1 3.2-1.6c1 .28 2.02.45 3.1.45 5 0 9-3.25 9-7.6S17 3.8 12 3.8Z', fill: 'currentColor', stroke: 'none' }]
        : [{ d: 'M12 4.2c-4.7 0-8.5 3-8.5 6.8 0 2.15 1.25 4.1 3.25 5.3l-.7 2.85 3-1.5c.95.28 1.95.42 2.95.42 4.7 0 8.5-3.05 8.5-7.07S16.7 4.2 12 4.2Z' }]),
    tabVoom: (a) => svgIcon(a
        ? [{ tag: 'rect', x: '4', y: '4', width: '16', height: '16', rx: '4', fill: 'currentColor', stroke: 'none' }, { d: 'm10 8.8 5.5 3.2-5.5 3.2V8.8Z', fill: 'var(--yuzi-ln-tabbar-bg)', stroke: 'none' }]
        : [{ tag: 'rect', x: '4.2', y: '4.2', width: '15.6', height: '15.6', rx: '3.6' }, { d: 'm10.2 9 4.8 3-4.8 3V9Z', fill: 'currentColor', stroke: 'none' }]),
    tabWallet: (a) => svgIcon(a
        ? [{ tag: 'rect', x: '3.5', y: '5.5', width: '17', height: '13', rx: '3', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '16.2', cy: '12', r: '1.6', fill: 'var(--yuzi-ln-tabbar-bg)', stroke: 'none' }]
        : [{ tag: 'rect', x: '3.8', y: '5.8', width: '16.4', height: '12.4', rx: '2.6' }, { d: 'M14.5 9.8h5.7v4.4h-5.7a2.2 2.2 0 0 1 0-4.4Z' }]),
    chevronDown: () => svgIcon([{ d: 'm6.5 9.2 5.5 5.6 5.5-5.6' }], { strokeWidth: '1.8' }),
    users: () => svgIcon([{ tag: 'circle', cx: '9', cy: '8.2', r: '3' }, { d: 'M3.5 19c.6-2.9 2.7-4.5 5.5-4.5s4.9 1.6 5.5 4.5' }, { tag: 'circle', cx: '16.5', cy: '9.2', r: '2.3' }, { d: 'M15.8 14.8c2 .3 3.7 1.6 4.4 4.2' }]),
    keep: () => svgIcon([{ d: 'M6.5 4.5h11a1.5 1.5 0 0 1 1.5 1.5v14l-7-4-7 4V6a1.5 1.5 0 0 1 1.5-1.5Z' }]),
});

const LN_TABS = Object.freeze([
    { id: 'home', label: '主页', icon: LN_ICONS.tabHome, badge: 0 },
    { id: 'chats', label: '聊天', icon: LN_ICONS.tabChats, badge: 'unread' },
    { id: 'voom', label: 'VOOM', icon: LN_ICONS.tabVoom, badge: 0 },
    { id: 'wallet', label: '钱包', icon: LN_ICONS.tabWallet, badge: 0 },
]);
const lnCell = (label, opts = {}) => makeCellRow({
    cellClass: 'yuzi-ln-cell', labelClass: 'yuzi-ln-cell-label', valueClass: 'yuzi-ln-cell-value',
    arrowClass: 'yuzi-ln-cell-arrow', chevronIcon: LN_ICONS.chevronRight, label, ...opts,
});
const lnGroup = (...rows) => makeGroupSection('yuzi-ln-cell-group', ...rows);
const lnIconBtn = (icon, label, onClick, attrs = {}, cls = 'yuzi-ln-icon-btn') => iconBtn(icon, cls, label, onClick, attrs);

const lineIdFor = (name, id = '') => createPlatformHandleId('line', name, id, 'line', 7);
const storyDayKey = (v) => {
    const d = storyDayStart(parseStoryTime(v));
    return d === null ? '' : String(d);
};
const formatClock = (v) => formatStoryListTime(v, '', { fallbackToTimeWhenNoCurrent: true });
const formatDateBadge = (v, cur = '') => formatStoryTimeDivider(v, cur, { dateOnly: true, todayLabel: '今天', yesterdayLabel: '昨天', dateStyle: 'zh-md', showWeekday: true }) || asText(v);

const formatLnPreview = (msg) => formatMessageSnippet(msg, {
    stickerUsesContent: true,
    formatTransfer: (tr) => `[LINE Pay] ${asText(tr.note) || '转账消息'}`,
});
const currentThemeLabel = (scopeId) => LINE_THEME_PRESETS.find((t) => t.id === getLineThemeId(scopeId))?.label || '经典 LINE 天蓝';

export function createLineApp(opts = {}) {
    let activeFolder = 'all';
    let searchQuery = '';
    let toolsExpandedWhileTyping = false;
    let selfStatus = '';
    let stickerVersion = 0;
    const collapsedGroups = new Set();

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: LINE_PLATFORM_ID, platformLabel: 'LINE', prefix: 'ln', icons: LN_ICONS,
        rootMode: 'child', rootAttr: 'data-yuzi-ln-app', stackingMode: 'prepend',
        ui: LN_DIALOG_UI, toastDurationMs: 1800, palette: AVATAR_PALETTE, paletteSeed: 'L', initialFallback: 'L',
        avatar: { cls: 'yuzi-ln-avatar', mosaicCls: 'is-group-mosaic', mosaicCellCls: 'yuzi-ln-avatar-mosaic-cell', mosaicRequiresTwo: false },
        coverAttr: 'data-ln-cover-open', refreshDelayMs: 24,
        mediaAttrs: LN_MEDIA_ATTRS, mediaAllowViewFull: true, mediaCoverLabel: '封面背景', callAvatarSize: 'is-profile',
        computeUnreadTotal: (convs, ctx) => convs.reduce((sum, c) => sum + ctx.getEffectiveUnread(c), 0),
        onAfterStateLoaded: (_sd, ctx) => {
            const root = ctx.getRoot();
            if (!root) return;
            root.classList.remove('is-theme-sky', 'is-theme-sakura', 'is-theme-clean', 'is-theme-night');
            root.classList.add(`is-theme-${getLineThemeId(ctx.getScopeId())}`);
        },
        onTabSwitch: () => { searchQuery = ''; },
        onOpenChat: () => { toolsExpandedWhileTyping = false; },

        setup(ctx) {
            const { facade, session, mediaCache, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(LN_TABS, u, { badgeClass: 'yuzi-ln-tab-badge', labelClass: 'yuzi-ln-tab-label' });
            const settingsRows = createPlatformSettingsRows(ctx, { cell: (o) => lnCell(o.label, o) });
            const lnTabHeader = (title, ...rightBtns) => {
                const h = el('header', 'yuzi-ln-header'), right = rightBtns.length ? el('div', 'yuzi-ln-header-right') : el('div');
                if (rightBtns.length) right.append(...rightBtns);
                h.append(textEl('h1', 'yuzi-ln-big-title', title), right);
                return h;
            };
            const openAddFriend = () => ctx.openAddFriend({ title: '添加 LINE 好友', placeholder: '输入好友姓名（与正文角色名一致）' });
            const openCreateGroup = (friends) => ctx.openCreateGroup(friends, {
                title: '建立 LINE 群组', minFriendsError: '创建 LINE 群组至少需要 2 位好友',
                namePlaceholder: '输入群组名称', confirmText: '建立', avatarRenderer: (f) => renderAvatar(f, 'is-mini'),
            });
            const openTransfer = (conv) => ctx.openTransfer(conv, {
                title: 'LINE Pay 转账', defaultNote: 'LINE Pay 转账', step: '1', min: '1',
                amountPlaceholder: '输入转账金额（如 12000）', notePlaceholder: '留言（选填，如：今晚居酒屋 AA）', confirmText: '发送转账',
            });
            const openSendVoice = (conv) => ctx.promptSendMedia(conv, 'voice', { title: '发送语音消息', placeholder: '输入想发送的语音消息内容…', multiline: true });
            const openSendMedia = (conv, kind) => ctx.promptSendMedia(conv, kind, {
                title: kind === 'video' ? '拍摄视频' : '传送照片',
                placeholder: kind === 'video' ? '描述要传送的视频画面…' : '描述要传送的照片内容…', multiline: true,
            });

            const openStatusDialog = (stateData) => ctx.openStatusDialog({
                title: '状态消息', initialValue: selfStatus || asText(stateData?.selfProfile?.signature), placeholder: '写一句你的 LINE 状态消息…',
                presets: LINE_STATUS_PRESETS, chipClass: 'yuzi-ln-home-status-pill', chipsStyle: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;',
                onSave: async (val) => {
                    await ctx.saveCurrentSignature(val, {
                        savedToast: '状态消息已更新',
                        clearedToast: '已清除状态消息',
                        onSaved: (saved) => { selfStatus = saved; },
                    });
                    return false;
                },
            });

            const openCoverProfile = ({ isSelf = false, conv = null, stateData = null }) => openPlatformCoverProfileSheet(ctx, {
                isSelf, conv, stateData, gradients: COVER_GRADIENTS, coverAttr: 'data-ln-cover-open',
                sheetClass: 'yuzi-ln-profile-sheet', sheetAttr: { 'data-ln-profile-sheet': isSelf ? 'self' : conv.conversationId },
                coverClass: 'yuzi-ln-profile-cover',
                buildTopBar: (p) => {
                    const bar = el('div', 'yuzi-ln-profile-cover-bar'), right = el('div', 'yuzi-ln-header-right');
                    if (!isSelf) {
                        const starBtn = btn('', 'yuzi-ln-icon-btn', { 'aria-label': '收藏好友' });
                        const paintStar = () => starBtn.replaceChildren(LN_ICONS.star(getConvPrefs(ctx.getScopeId(), conv.conversationId).favorite));
                        paintStar();
                        starBtn.addEventListener('click', () => {
                            const next = !getConvPrefs(ctx.getScopeId(), conv.conversationId).favorite;
                            patchConvPrefs(ctx.getScopeId(), conv.conversationId, { favorite: next });
                            paintStar();
                            showToast(next ? '已加入收藏好友' : '已取消收藏');
                        });
                        right.append(starBtn, lnIconBtn(LN_ICONS.gear(), '聊天设置', () => {
                            p.close();
                            ctx.pushPage({ type: 'chat-menu', conversationId: conv.conversationId });
                        }));
                    }
                    bar.append(lnIconBtn(LN_ICONS.close(), '关闭资料', p.close, { 'data-ln-profile-close': '1' }), right);
                    const editCover = btn('换封面', 'yuzi-ln-cover-edit-btn', { 'data-ln-edit-cover': '1' });
                    editCover.addEventListener('click', p.openCoverPicker);
                    return [bar, editCover];
                },
                buildBody: (p) => {
                    const lower = el('div', 'yuzi-ln-profile-lower');
                    const avFloat = el('div', 'yuzi-ln-profile-avatar-float', { 'data-ln-profile-avatar': isSelf ? 'self' : conv.conversationId });
                    avFloat.append(renderAvatar(p.avatarSeed, 'is-profile-lg'));
                    const pickAv = () => p.openAvatarPicker((newId) => {
                        const updatedSeed = { ...p.avatarSeed, avatarAssetId: newId, platformAvatars: { ...(p.avatarSeed?.platformAvatars || {}), [LINE_PLATFORM_ID]: newId } };
                        avFloat.replaceChildren(renderAvatar(updatedSeed, 'is-profile-lg'));
                    });
                    avFloat.addEventListener('click', pickAv);
                    lower.append(
                        avFloat,
                        textEl('h2', 'yuzi-ln-profile-name', p.displayName),
                        textEl('p', 'yuzi-ln-profile-status', isSelf ? (selfStatus || stateData?.selfProfile?.signature || '点击下方编辑你的状态消息') : (conv.signature || 'LINE 好友 · 点击头像或封面可更换图片')),
                        textEl('div', 'yuzi-ln-profile-id', `LINE ID: ${lineIdFor(isSelf ? p.selfName : conv.formalName, isSelf ? 'self' : conv.personId)}`),
                    );
                    if (!isSelf && conv?.personId) {
                        let latest = null, curVoiceId = asText(conv.voiceId);
                        const vp = btn(`音色：${curVoiceId ? '已配置' : '未配置'} ›`, 'yuzi-ln-home-status-pill', { 'data-ln-profile-voice': conv.personId });
                        vp.style.cssText = 'margin-top:10px;cursor:pointer;';
                        const syncVp = (person) => {
                            latest = person || latest;
                            curVoiceId = asText(latest?.voiceId || curVoiceId);
                            vp.textContent = `音色：${latest?.voice?.name || (curVoiceId ? '已配置' : '未配置')} ›`;
                        };
                        if (typeof facade.query.person === 'function') {
                            void facade.query.person({ personId: conv.personId }).then((r) => {
                                if (!ctx.isDisposed() && vp.isConnected && r?.ok && r.person) syncVp(r.person);
                            }).catch(() => {});
                        }
                        vp.addEventListener('click', () => void ctx.openContactVoice(
                            conv.personId,
                            curVoiceId,
                            latest?.voice || null,
                            (upd, nid) => {
                                curVoiceId = asText(nid);
                                syncVp(upd || { voiceId: curVoiceId, voice: null });
                                void ctx.render();
                            },
                        ));
                        lower.append(vp);
                    }
                    lower.append(buildActionTiles('yuzi-ln-profile-actions', 'yuzi-ln-profile-act-btn', isSelf ? [
                        { label: '编辑资料', icon: LN_ICONS.edit, close: true, attrs: { 'data-ln-self-edit': '1' }, onClick: () => ctx.pushPage({ type: 'me-edit' }) },
                        { label: '换头像', icon: LN_ICONS.camera, onClick: pickAv },
                        { label: '换封面', icon: LN_ICONS.gallery, onClick: p.openCoverPicker },
                    ] : [
                        { label: '聊天', icon: () => LN_ICONS.tabChats(false), close: true, attrs: { 'data-ln-profile-chat': '1' }, onClick: () => { if (ctx.topPage()?.conversationId !== conv.conversationId) void ctx.openChat(conv.conversationId); } },
                        { label: '语音通话', icon: LN_ICONS.phone, close: true, onClick: () => ctx.startCall(conv, 'voice', stateData) },
                        { label: '视频通话', icon: LN_ICONS.video, close: true, onClick: () => ctx.startCall(conv, 'video', stateData) },
                    ], { onClose: p.close }));
                    return [lower];
                },
            });

            const renderSubHeader = (titleText, rightBtn = null) => {
                const header = el('header', 'yuzi-ln-header is-sub'), left = el('div', 'yuzi-ln-header-left'), right = el('div', 'yuzi-ln-header-right');
                left.append(lnIconBtn(LN_ICONS.back(), '返回', () => ctx.popPage(), { 'data-ln-back': '1' }), textEl('h1', 'yuzi-ln-sub-title', titleText));
                if (rightBtn) right.append(rightBtn);
                header.append(left, right);
                return header;
            };

            const renderSearchBox = (placeholder, onChange) => ctx.buildSearchBox(
                placeholder,
                searchQuery,
                (val) => {
                    searchQuery = val;
                    onChange();
                },
                { inputAttrs: { 'data-ln-search-input': '1' } },
            );

            // ---------- TABS ----------
            function renderHomeTab(stateData) {
                const header = lnTabHeader(
                    '主页',
                    lnIconBtn(LN_ICONS.bell(), '通知', () => ctx.pushPage({ type: 'notifications' }), { 'data-ln-bell': '1' }),
                    lnIconBtn(LN_ICONS.addUser(), '添加好友', openAddFriend, { 'data-ln-add-friend': '1' }),
                    lnIconBtn(LN_ICONS.gear(), 'LINE 设置', () => ctx.pushPage({ type: 'settings' }), { 'data-ln-open-settings': '1' }),
                );
                const body = ctx.createScrollBody(), { selfName, entity: selfEntity } = buildSelfEntity(stateData);
                const meRow = btn('', 'yuzi-ln-home-me', { 'data-ln-home-me': '1' }), meCopy = el('div', 'yuzi-ln-home-me-copy');
                meCopy.append(textEl('h2', 'yuzi-ln-home-me-name', selfName), textEl('span', 'yuzi-ln-home-status-pill', selfStatus || stateData.selfProfile.signature || '+ 设置状态消息'));
                meRow.append(renderAvatar(selfEntity, 'is-home-me'), meCopy);
                meRow.addEventListener('click', () => openCoverProfile({ isSelf: true, stateData }));

                const listsWrap = el('div');
                const paint = () => {
                    listsWrap.replaceChildren();
                    const q = searchQuery.trim().toLowerCase();
                    const friends = stateData.allFriends.filter((c) => !q || asText(c.remark || c.formalName || c.title).toLowerCase().includes(q));
                    const groups = stateData.conversations.filter((c) => c.kind === 'group' && (!q || asText(c.title).toLowerCase().includes(q)));
                    const addAcc = (key, label, items, renderItem) => {
                        const collapsed = collapsedGroups.has(key) && !q;
                        const head = btn('', `yuzi-ln-accordion-head${collapsed ? ' is-collapsed' : ''}`, { 'data-ln-accordion': key });
                        head.append(textEl('span', '', `${label} ${items.length}`), LN_ICONS.chevronDown());
                        head.addEventListener('click', () => {
                            if (collapsedGroups.has(key)) collapsedGroups.delete(key);
                            else collapsedGroups.add(key);
                            paint();
                        });
                        listsWrap.append(head);
                        if (collapsed) return;
                        if (!items.length) {
                            const tip = textEl('div', 'yuzi-ln-friend-status', key === 'groups' ? '暂无群组，可在聊天页右上角发起群组' : '暂无 LINE 好友');
                            tip.style.padding = '4px 16px 12px';
                            listsWrap.append(tip);
                        } else items.forEach((it) => listsWrap.append(renderItem(it)));
                    };
                    addAcc('friends', '好友', friends, (f) => {
                        const r = btn('', 'yuzi-ln-friend-row', { 'data-ln-friend-id': f.conversationId }), inf = el('div', 'yuzi-ln-friend-info');
                        inf.append(textEl('div', 'yuzi-ln-friend-name', f.remark || f.formalName || f.title));
                        if (f.signature) inf.append(textEl('div', 'yuzi-ln-friend-status', f.signature));
                        r.append(renderAvatar(f, 'is-friend'), inf);
                        r.addEventListener('click', () => openCoverProfile({ isSelf: false, conv: f, stateData }));
                        return r;
                    });
                    addAcc('groups', '群组', groups, (g) => {
                        const r = btn('', 'yuzi-ln-friend-row'), inf = el('div', 'yuzi-ln-friend-info');
                        inf.append(textEl('div', 'yuzi-ln-friend-name', `${g.title} (${getGroupMemberCount(g, { ignoreSelfExited: true })})`));
                        r.append(renderAvatar(g, 'is-friend'), inf);
                        r.addEventListener('click', () => {
                            r.classList.add('is-tapped');
                            void ctx.openChat(g.conversationId);
                        });
                        return r;
                    });
                };
                paint();
                const services = el('section', 'yuzi-ln-services-section');
                services.append(textEl('h3', 'yuzi-ln-services-title', '服务'), buildActionTiles('yuzi-ln-services-grid', 'yuzi-ln-service-tile', [
                    { label: '贴图小铺', iconClass: 'is-orange', icon: LN_ICONS.smiley, onClick: () => ctx.pushPage({ type: 'stickers' }) },
                    { label: '主题小铺', iconClass: 'is-purple', icon: LN_ICONS.spark, onClick: () => ctx.pushPage({ type: 'themes' }) },
                    { label: 'Keep 笔记', iconClass: 'is-blue', icon: LN_ICONS.keep, onClick: () => ctx.pushPage({ type: 'keep' }) },
                    { label: 'LINE Pay', iconClass: 'is-green', icon: LN_ICONS.transfer, onClick: () => ctx.switchTab('wallet') },
                ], { iconWrapClass: 'yuzi-ln-service-icon' }));
                body.append(meRow, renderSearchBox('搜索好友、群组', paint), listsWrap, services);
                return frag(header, body, tabBar(stateData.totalUnread));
            }

            function renderChatsTab(stateData) {
                const header = lnTabHeader(
                    '聊天',
                    lnIconBtn(LN_ICONS.newChat(), '发起新聊天', () => ctx.openNewChatSheet(stateData.allFriends, {
                        title: '新聊天', friendLabel: '添加 LINE 好友', friendTitle: '添加 LINE 好友', friendPlaceholder: '输入好友姓名（与正文角色名一致）',
                        groupLabel: '建立 LINE 群组', onCreateGroup: openCreateGroup,
                    }), { 'data-ln-new-chat': '1' }),
                    lnIconBtn(LN_ICONS.moreDots(), '更多选项', () => modalKit.openActionSheet({
                        title: '聊天列表管理',
                        items: [
                            {
                                label: '全部标为已读',
                                onSelect: () => {
                                    ctx.markAllLocalRead(stateData.conversations);
                                    showToast('已全部标为已读');
                                    void ctx.render();
                                },
                            },
                            { label: 'LINE 主题配色', onSelect: () => ctx.pushPage({ type: 'themes' }) },
                        ],
                    })),
                );
                const body = ctx.createScrollBody();
                const listEl = el('div', 'yuzi-ln-chat-list');
                const unreadCount = stateData.conversations.filter((c) => ctx.getEffectiveUnread(c) > 0).length;
                const folderBar = buildFilterPillBar(
                    'yuzi-ln-folder-bar', 'yuzi-ln-folder-pill',
                    [['all', '全部'], ['friends', '好友'], ['groups', '群组'], ['unread', unreadCount > 0 ? `未读 ${unreadCount}` : '未读']],
                    activeFolder,
                    (id, repaint) => {
                        if (activeFolder === id) return;
                        activeFolder = id;
                        repaint(id);
                        paintRows();
                    },
                    { barAttrs: { 'data-ln-folder-bar': '1' }, attrName: 'data-ln-folder' },
                );
                const paintRows = () => {
                    const rows = filterChatConversations(stateData.conversations, {
                        scopeId: ctx.getScopeId(), query: searchQuery, folder: activeFolder, matchFormalName: true,
                        getUnread: ctx.getEffectiveUnread,
                        include: (c) => (c.kind === 'group' ? c.hiddenFromMessages !== true : c.status !== 'contact'),
                        getPreview: (c) => session.formatCleanPreview(c, ctx.getScopeId()),
                    });
                    renderSwipeableChatList(listEl, {
                        rows, emptyClass: 'yuzi-ln-empty',
                        emptyText: searchQuery.trim() ? `未找到与“${searchQuery}”相关的 LINE 聊天` : '暂无 LINE 聊天\n点右上角新建聊天或添加好友',
                        wrapClass: 'yuzi-ln-swipe-item', itemAttrs: (c) => ({ 'data-ln-conversation-id': c.conversationId }),
                        maxLeft: 148, maxRight: 74, bindOnInner: true, swipedClsLeft: 'is-swiped-left', swipedClsRight: 'is-swiped-right',
                        renderActions: (conv, group) => {
                            const unread = ctx.getEffectiveUnread(conv);
                            const { pinned } = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            return [
                                group('yuzi-ln-swipe-left-actions', [{
                                    label: pinned ? '取消置顶' : '置顶', className: 'yuzi-ln-swipe-btn is-pin',
                                    onClick: () => {
                                        patchConvPrefs(ctx.getScopeId(), conv.conversationId, { pinned: !pinned });
                                        void ctx.render();
                                    },
                                }]),
                                group('yuzi-ln-swipe-right-actions', [
                                    {
                                        label: unread > 0 ? '标为已读' : '标为未读', className: 'yuzi-ln-swipe-btn is-read',
                                        onClick: () => {
                                            ctx.toggleLocalUnread(conv);
                                            void ctx.render();
                                        },
                                    },
                                    { label: '删除', className: 'yuzi-ln-swipe-btn is-delete', onClick: () => ctx.confirmDeleteConv(conv, { title: `删除与“${conv.title}”的聊天室？`, confirmText: '删除' }) },
                                ]),
                            ];
                        },
                        renderRow: (conv) => {
                            const unread = ctx.getEffectiveUnread(conv), { pinned, muted } = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const row = btn('', 'yuzi-ln-chat-row'), main = el('div', 'yuzi-ln-chat-row-main'), top = el('div', 'yuzi-ln-chat-row-top'), bot = el('div', 'yuzi-ln-chat-row-bottom'), nw = el('div', 'yuzi-ln-chat-row-name-wrap');
                            nw.append(textEl('span', 'yuzi-ln-chat-row-name', conv.title || conv.formalName || '未命名'));
                            if (conv.kind === 'group') nw.append(textEl('span', 'yuzi-ln-chat-row-count', `(${getGroupMemberCount(conv, { ignoreSelfExited: true })})`));
                            if (muted) {
                                const m = el('span', 'yuzi-ln-muted-icon', { 'aria-label': '已开启消息免打扰', 'data-ln-muted-icon': '1' });
                                m.style.cssText = 'display:inline-flex;align-items:center;color:var(--yuzi-ln-text-muted);opacity:0.85;flex-shrink:0;';
                                const s = LN_ICONS.bellOff();
                                s.style.cssText = 'width:13px;height:13px;';
                                m.append(s);
                                nw.append(m);
                            }
                            if (pinned) nw.append(textEl('span', 'yuzi-ln-pin-mark', '📌'));
                            top.append(nw, textEl('span', 'yuzi-ln-chat-row-time', formatStoryListTime(conv.lastMessage?.storyTime, stateData.context.storyTime)));
                            bot.append(textEl('span', 'yuzi-ln-chat-row-preview', session.formatCleanPreview(conv, ctx.getScopeId()) || (conv.lastMessage ? '' : '已互加 LINE 好友')));
                            if (unread > 0) {
                                const pill = textEl('span', 'yuzi-ln-unread-pill', unread > 99 ? '99+' : String(unread));
                                if (muted) pill.style.background = 'var(--yuzi-ln-text-muted)';
                                bot.append(pill);
                            }
                            main.append(top, bot);
                            row.append(renderAvatar(conv), main);
                            return row;
                        },
                        onRowClick: (conv) => void ctx.openChat(conv.conversationId),
                    });
                };
                body.append(renderSearchBox('搜索', paintRows), folderBar, listEl);
                paintRows();
                return frag(header, body, tabBar(stateData.totalUnread));
            }

            function renderVoomTab(stateData) {
                const body = ctx.createScrollBody('is-grouped');
                body.append(ctx.buildSocialFeed(stateData));
                return frag(lnTabHeader('VOOM'), body, tabBar(stateData.totalUnread));
            }

            async function renderWalletTab(stateData) {
                const body = ctx.createScrollBody('is-grouped'), allT = [], recs = [];
                const pages = await Promise.all(stateData.conversations.map((c) => facade.query.messages?.({ conversationId: c.conversationId, limit: 60 }).then((r) => ({ conv: c, items: asArray(r?.page?.items) })).catch(() => ({ conv: c, items: [] }))));
                pages.forEach(({ conv, items }) => {
                    items.forEach((m) => {
                        if (m.type === 'transfer') {
                            allT.push(m);
                            recs.push({ conv, msg: m });
                        }
                    });
                });
                const sum = summarizeTransfersByCurrency(allT.filter((m) => (m.senderType === 'self' && m.transfer?.status !== 'returned') || (m.senderType !== 'self' && m.transfer?.status === 'accepted')), '日元');

                const card = el('section', 'yuzi-ln-wallet-card', { 'data-ln-wallet-card': '1' }), stats = el('div', 'yuzi-ln-wallet-stats');
                stats.innerHTML = `<div><div style="font-size:12px;opacity:.88">已收款总额</div><div class="yuzi-ln-wallet-num">${sum.receivedText}</div></div><div><div style="font-size:12px;opacity:.88">累计转出</div><div class="yuzi-ln-wallet-num">${sum.sentText}</div></div>`;
                card.append(textEl('div', 'yuzi-ln-wallet-brand', 'LINE Pay'), stats);

                const quick = lnGroup(buildActionTiles('yuzi-ln-services-grid', 'yuzi-ln-service-tile', [
                    { label: '扫码付款', iconClass: 'is-green', icon: LN_ICONS.camera },
                    { label: '好友转账', iconClass: 'is-blue', icon: LN_ICONS.transfer, onClick: () => ctx.switchTab('chats') },
                    { label: 'LINE Points', iconClass: 'is-orange', icon: LN_ICONS.spark },
                    { label: '优惠券', iconClass: 'is-purple', icon: LN_ICONS.keep },
                ], { iconWrapClass: 'yuzi-ln-service-icon', inertTabIndex: true }));
                quick.style.padding = '14px 16px';

                const ledger = lnGroup();
                if (!recs.length) {
                    const e = textEl('div', 'yuzi-ln-empty', '暂无 LINE Pay 转账记录');
                    e.style.padding = '28px 16px';
                    ledger.append(e);
                } else {
                    recs.reverse().forEach(({ conv, msg }) => ledger.append(lnCell(
                        `${conv.title} · ${asText(msg.transfer?.note) || '转账'}`,
                        { value: `${msg.senderType === 'self' ? '-' : '+'}${formatPlatformMoney(msg.transfer?.amount, msg.transfer?.currency || '日元', '日元')}`, arrow: false, onClick: () => void ctx.openChat(conv.conversationId) },
                    )));
                }
                body.append(card, quick, ledger);
                return frag(lnTabHeader('钱包'), body, tabBar(stateData.totalUnread));
            }

            // ---------- CHAT ROOM ----------
            function renderChatPage(token, pageInfo, stateData) {
                return createPlatformChatRoom(ctx, token, pageInfo, stateData, {
                    roomClass: 'yuzi-ln-chat-room', streamClass: 'yuzi-ln-stream',
                    formatDeferredText: (st) => `对方当前：${st} · 消息已暂存`,
                    needsStickers: () => ctx.getDrawer() === 'sticker',
                    renderFallbackChatsTab: renderChatsTab,
                    inChatSearch: {
                        barClass: 'yuzi-ln-inchat-search', boxClass: 'yuzi-ln-search-box', searchIcon: LN_ICONS.search,
                        inputClass: 'yuzi-ln-search-input', placeholder: '搜索本聊天室消息', closeClass: 'yuzi-ln-search-clear',
                    },

                    createHeader: (api) => {
                        const header = el('header', 'yuzi-ln-header is-chat-header');
                        const left = el('div', 'yuzi-ln-header-left');
                        const right = el('div', 'yuzi-ln-header-right');
                        const backBtn = lnIconBtn(LN_ICONS.back(), '返回', () => ctx.popPage(), { 'data-ln-back': '1' });
                        const titleEl = el('h1', 'yuzi-ln-sub-title');
                        left.append(backBtn, titleEl);
                        right.append(
                            lnIconBtn(LN_ICONS.search(), '搜索聊天记录', () => api.toggleSearch(), { 'data-ln-inchat-search-btn': '1' }),
                            lnIconBtn(LN_ICONS.phone(), '通话', () => ctx.openCallChoiceSheet(api.view.conv, api.view.stateData, { voiceLabel: '免费语音通话' }), { 'data-ln-call-btn': '1' }),
                            lnIconBtn(LN_ICONS.menu(), '聊天菜单', () => ctx.pushPage({ type: 'chat-menu', conversationId: api.cid }), { 'data-ln-chat-menu': api.cid }),
                        );
                        header.append(left, right);
                        return {
                            el: header,
                            sync: () => {
                                const { conv, isGroup, isTyping, stateData: sd } = api.view;
                                syncCountBadge(backBtn, ctx.getOtherUnreadCount(sd, api.cid), { className: 'yuzi-ln-back-count' });
                                titleEl.textContent = isTyping
                                    ? '对方正在输入…'
                                    : isGroup
                                        ? `${conv.title} (${getGroupMemberCount(conv, { ignoreSelfExited: true })})`
                                        : (conv.remark || conv.formalName || conv.title);
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, stateData: sd } = api.view;
                        const groupMembers = isGroup ? Math.max(1, asArray(conv.group?.members).length) : 1;
                        let prevDay = '';
                        let prevMsg = null;

                        visibleMsgs.forEach((msg) => {
                            const day = storyDayKey(msg.storyTime);
                            const dateBreak = Boolean(day && day !== prevDay);
                            if (dateBreak) {
                                api.stream.append(textEl('div', 'yuzi-ln-date-pill', formatDateBadge(msg.storyTime, sd.context.storyTime)));
                                prevDay = day;
                            }
                            if (appendSpecialMessageRow(api, msg, { className: 'yuzi-ln-system-tip' })) {
                                prevMsg = null;
                                return;
                            }

                            const isSelf = msg.senderType === 'self';
                            const isBurstCont = Boolean(
                                !dateBreak
                                && prevMsg
                                && !shouldShowStoryTimeDivider(prevMsg, msg, 180001)
                                && prevMsg.senderType === msg.senderType
                                && prevMsg.senderId === msg.senderId
                                && prevMsg.type !== 'system'
                                && prevMsg.type !== 'recalled',
                            );
                            const row = el('div', `yuzi-ln-msg-row${isSelf ? ' is-self' : ''}${isBurstCont ? ' is-burst-cont' : ''}`, { 'data-ln-msg-id': msg.messageId });

                            const senderPerson = resolveMessageSender(api.view, msg, '成员');
                            if (!isSelf && senderPerson) {
                                if (isBurstCont) row.append(el('div', 'yuzi-ln-avatar-spacer'));
                                else {
                                    const av = renderAvatar(senderPerson, 'is-chat');
                                    av.style.cursor = 'pointer';
                                    av.addEventListener('click', () => { if (!isGroup) openCoverProfile({ isSelf: false, conv, stateData: sd }); });
                                    row.append(av);
                                }
                            }

                            const stack = el('div', 'yuzi-ln-msg-stack');
                            if (isGroup && !isSelf && !isBurstCont) stack.append(textEl('span', 'yuzi-ln-msg-sender', asText(msg.senderName || senderPerson?.formalName) || '成员'));

                            const bindMenu = (target) => api.bindMessageMenu(target, msg, {
                                bookmark: { formatContent: formatLnPreview, savedToast: '已存入 Keep 笔记', removedToast: '已移出 Keep 笔记', rerenderOnToggle: true },
                                reactions: LINE_REACTIONS, iconOverrides: { bookmark: LN_ICONS.keep },
                                labels: { quote: '回复', bookmark: '存入 Keep', unbookmark: '移出 Keep', recall: '收回', recalledToast: '已收回消息', multiStory: '多选给正文' },
                                confirmDelete: false,
                                classes: { backdrop: 'yuzi-ln-overlay-backdrop', overlay: 'yuzi-ln-msg-overlay', overlayAttr: 'data-ln-msg-overlay', reactionBar: 'yuzi-ln-reaction-bar', reactionBtn: 'yuzi-ln-reaction-btn', activeReactionBg: 'rgba(6, 199, 85, 0.16)' },
                            });

                            const bubbleLine = el('div', 'yuzi-ln-bubble-line'), raw = asText(msg.content);
                            let node, voiceState = null;
                            const common = renderCommonMessageBody(ctx, api, msg, {
                                stickerWrapClass: 'yuzi-ln-sticker-bubble', stickerAttr: 'data-ln-custom-sticker',
                                stickerKey: asText(msg.stickerAssetId || msg.stickerId), stickerFallbackEmptyAttr: 'data-ln-sticker-fallback',
                                mediaFallbackClass: 'yuzi-ln-media-placeholder',
                                mediaFallbackText: (isVid, r) => `${isVid ? '🎬 ' : '🖼 '}${r || (isVid ? '视频' : '照片')}`,
                                mediaCardAttrs: (isVid) => ({ 'data-ln-media-type': isVid ? 'video' : 'image' }),
                                locationSubText: '位置信息', locationMapFirst: true,
                            });
                            if (common) {
                                bindMenu(common.menuTarget);
                                node = common.node;
                            } else if (msg.type === 'transfer') {
                                const tv = resolveTransferView(msg, api.view, { defaultCurrency: '日元', defaultNote: 'LINE Pay 转账', statusLabels: { accepted: '已收款', returned: '已退还', pending: '转账' } });
                                const card = btn('', `yuzi-ln-pay-bubble${tv.settled ? ' is-settled' : ''}`, { 'data-ln-transfer': msg.messageId });
                                const hd = el('div', 'yuzi-ln-pay-bubble-head'), bd = el('div', 'yuzi-ln-pay-bubble-body');
                                hd.append(textEl('span', '', 'LINE Pay'), textEl('span', '', tv.statusLabel));
                                bd.append(textEl('div', 'yuzi-ln-pay-bubble-amount', tv.amountText), textEl('div', 'yuzi-ln-pay-bubble-note', tv.noteText));
                                card.append(hd, bd, textEl('div', 'yuzi-ln-pay-bubble-foot', tv.settled ? '查看详情' : (tv.canReceiveInline ? '点击确认收款' : '等待对方确认')));
                                card.addEventListener('click', () => openTransferDetailSheet(ctx, conv, msg, {
                                    headerClass: 'yuzi-ln-header is-sub', closeBtnClass: 'yuzi-ln-icon-btn',
                                    title: 'LINE Pay 转账详情', defaultCurrency: '日元', defaultNote: 'LINE Pay 转账',
                                    statusLabels: { accepted: '已完成收款', returned: '已退还', pendingIn: '待你确认收款', pendingOut: '等待对方收款' },
                                    moneyStyle: 'font-size:38px;font-weight:800;margin:18px 0 8px;', noteStyle: 'font-size:14px;color:var(--yuzi-ln-text-secondary);',
                                    acceptLabel: '确认收款', acceptAttr: 'data-ln-accept-transfer', acceptToast: '已收款至 LINE Pay',
                                    returnBtnClass: 'yuzi-ln-search-clear', returnLabel: '退还给对方', returnAttr: 'data-ln-return-transfer',
                                    renderStatusVisual: (status, label) => {
                                        const b = textEl('div', '', label);
                                        b.style.cssText = `padding:5px 14px;border-radius:999px;font-size:13px;font-weight:700;background:${status === 'accepted' ? 'rgba(6,199,85,0.14)' : 'var(--yuzi-ln-pill-bg)'};color:${status === 'accepted' ? 'var(--yuzi-ln-green)' : 'var(--yuzi-ln-text-secondary)'};`;
                                        return [b];
                                    },
                                }));
                                bindMenu(card);
                                node = card;
                            } else if (msg.type === 'voice') {
                                voiceState = getVoiceBubbleState(ctx, api, msg, { maxSeconds: 59 });
                                const vw = el('div');
                                vw.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
                                const vb = btn('', `yuzi-ln-bubble yuzi-ln-voice-bubble${voiceState.isPlaying ? ' is-playing' : ''}${voiceState.isLoading ? ' is-voice-loading' : ''}`, { 'data-ln-voice': msg.messageId });
                                const pc = el('span', 'yuzi-ln-voice-play'), bars = el('span', 'yuzi-ln-voice-bars');
                                pc.append(LN_ICONS.play());
                                bars.innerHTML = '<span></span><span></span><span></span><span></span><span></span>';
                                const dur = textEl('span', '', voiceState.isLoading ? '合成中…' : voiceState.clockLabel);
                                dur.style.fontSize = '12.5px';
                                vb.append(pc, bars, dur);
                                vb.addEventListener('click', () => { void voiceState.triggerPlay(); });
                                bindMenu(vb);
                                vw.append(vb, voiceState.transcriptBtn);
                                node = vw;
                            } else {
                                const b = el('div', 'yuzi-ln-bubble');
                                if (msg.quote?.content) {
                                    b.append(buildInlineQuoteNode(ctx, msg.quote, {
                                        copyWrapClass: 'yuzi-ln-inline-quote-copy', authorClass: 'yuzi-ln-inline-quote-who', textClass: 'yuzi-ln-inline-quote-text',
                                        authorText: asText(msg.quote.senderName) || '回复',
                                        leadingNode: renderAvatar({ formalName: msg.quote.senderName || '对方' }, 'is-quote'), itemTag: 'span',
                                    }));
                                }
                                b.append(textEl('div', '', stripCallIdSuffix(raw)));
                                bindMenu(b);
                                node = b;
                            }

                            const meta = el('div', 'yuzi-ln-msg-meta');
                            if (isSelf) {
                                const rec = isGroup ? { showReadLabel: true, label: `已读 ${groupMembers}` } : api.getSelfReceipt(msg);
                                if (rec.showReadLabel) meta.append(textEl('span', 'yuzi-ln-read-receipt', rec.label || '已读'));
                            }
                            meta.append(textEl('span', '', formatClock(msg.storyTime)));
                            bubbleLine.append(node, meta);
                            stack.append(bubbleLine);
                            const transcriptNode = voiceState?.renderTranscript('yuzi-ln-voice-transcript');
                            if (transcriptNode) stack.append(transcriptNode);
                            const reactNode = buildMessageReactionsNode(ctx, msg.messageId, { chipClass: 'yuzi-ln-reaction-chip is-mine', interactive: true });
                            if (reactNode) stack.append(reactNode);
                            row.append(stack);
                            api.stream.append(row);
                            prevMsg = msg;
                        });
                    },

                    createComposer: (api) => {
                        const composerWrap = el('div', 'yuzi-ln-composer-wrap', { 'data-phone-bottom-bar': '' });
                        let inputNode = null;
                        let composerRow = null;
                        let toolsSlot = null;
                        let rightSlot = null;
                        let lastToolsKey = '';
                        let lastRightKey = '';

                        const quoteCtrl = api.createQuoteBar({
                            mountParent: composerWrap, getInsertBefore: () => composerRow,
                            barClass: 'yuzi-ln-quote-preview', copyClass: 'yuzi-ln-quote-preview-copy',
                            titleClass: 'yuzi-ln-quote-preview-who', textClass: 'yuzi-ln-quote-preview-txt', closeLabel: '',
                            formatTitle: (q) => `回复 ${q.senderName || api.view.conv.title}`, formatText: formatLnPreview,
                        });
                        const drawerCtrl = api.createDrawer({
                            getVersion: () => stickerVersion, mountEl: composerWrap,
                            renderDrawer: (kind, stickersList) => {
                                const dCls = `yuzi-ln-drawer${ctx.consumeDrawerAnimate() ? ' is-animating' : ''}`;
                                if (kind === 'plus') {
                                    const d = el('div', dCls, { 'data-ln-plus-drawer': '1' });
                                    d.append(buildActionTiles('yuzi-ln-plus-grid', 'yuzi-ln-plus-tile', [
                                        { label: '照片', icon: LN_ICONS.gallery, onClick: () => openSendMedia(api.view.conv, 'image') },
                                        { label: '相机', icon: LN_ICONS.camera, onClick: () => openSendMedia(api.view.conv, 'video') },
                                        { label: '通话', icon: LN_ICONS.phone, closeDrawer: true, onClick: () => ctx.openCallChoiceSheet(api.view.conv, api.view.stateData, { voiceLabel: '免费语音通话' }) },
                                        { label: '位置', icon: LN_ICONS.location, onClick: () => ctx.promptSendMedia(api.view.conv, 'location', { title: '分享位置信息', placeholder: '输入位置（如：新宿站东口 / 涩谷 109）', confirmText: '分享' }) },
                                        { label: '转账', icon: LN_ICONS.transfer, onClick: () => openTransfer(api.view.conv) },
                                        { label: '语音消息', icon: LN_ICONS.mic, onClick: () => openSendVoice(api.view.conv) },
                                        { label: 'Keep', icon: LN_ICONS.keep, closeDrawer: true, onClick: () => ctx.pushPage({ type: 'keep' }) },
                                        { label: '请求回复', icon: LN_ICONS.refresh, closeDrawer: true, onClick: () => void api.triggerRetry() },
                                    ], { ctx, iconWrapClass: 'yuzi-ln-plus-circle', attrName: 'data-ln-tile' }));
                                    return d;
                                }
                                if (kind === 'sticker') {
                                    return buildInlineStickerDrawer(ctx, api.view.conv, stickersList, {
                                        drawerClass: dCls, drawerAttrs: { 'data-ln-emoji-drawer': '1', 'data-ln-sticker-drawer': '1' },
                                        gridClass: 'yuzi-ln-sticker-grid', cellClass: 'yuzi-ln-sticker-pick', sendAttr: 'data-ln-send-custom-sticker',
                                        manageBtnClass: 'yuzi-ln-search-clear', manageBtnStyle: 'color:var(--yuzi-ln-green);font-weight:600;',
                                        manageBtnAttr: 'data-ln-open-custom-stickers', addTileAttr: 'data-ln-sticker-manage-tile',
                                        onOpenManage: () => {
                                            ctx.setDrawer('');
                                            ctx.openStickerSheet(api.view.conv, {
                                                onSent: async () => {
                                                    ctx.setDrawer('');
                                                    await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                                },
                                                onChanged: () => {
                                                    stickerVersion += 1;
                                                    void ctx.render();
                                                },
                                            });
                                        },
                                    });
                                }
                                return null;
                            },
                        });

                        const clearInput = () => {
                            ctx.drafts.delete(api.cid);
                            if (inputNode) {
                                inputNode.value = '';
                                ctx.composerAutoHeight.schedule(inputNode);
                            }
                            toolsExpandedWhileTyping = false;
                            syncChrome();
                        };
                        const batchCtrl = api.createBatchButton({
                            getInput: () => inputNode,
                            quoteCtrl,
                            onDraftSaved: () => {
                                toolsExpandedWhileTyping = false;
                                syncChrome();
                            },
                        });
                        const stopBtn = api.createStopButton({
                            label: '', icon: LN_ICONS.stopSquare, className: 'yuzi-ln-send-plane is-stop',
                            attrs: { 'data-ln-stop': '1' },
                        });
                        const submitInput = api.createSendDispatcher({
                            getInput: () => inputNode,
                            quoteCtrl,
                            onClear: ({ empty }) => {
                                if (empty) {
                                    clearInput();
                                } else {
                                    toolsExpandedWhileTyping = false;
                                    syncChrome();
                                }
                            },
                            onRestore: () => syncChrome(),
                        });

                        const syncChrome = () => {
                            if (!inputNode || !toolsSlot || !rightSlot) return;
                            const hasText = asText(inputNode.value).length > 0;
                            const tKey = (hasText && !toolsExpandedWhileTyping) ? 'collapsed' : 'expanded';
                            if (tKey !== lastToolsKey) {
                                lastToolsKey = tKey;
                                toolsSlot.replaceChildren();
                                if (tKey === 'collapsed') {
                                    toolsSlot.append(lnIconBtn(LN_ICONS.chevronRight(), '展开工具栏', () => {
                                        toolsExpandedWhileTyping = true;
                                        syncChrome();
                                    }, { 'data-ln-expand-tools': '1' }, 'yuzi-ln-tool-btn'));
                                } else {
                                    toolsSlot.append(
                                        lnIconBtn(LN_ICONS.plus(), '更多功能', () => ctx.toggleDrawer('plus'), { 'data-ln-drawer-toggle': '1' }, 'yuzi-ln-tool-btn'),
                                        lnIconBtn(LN_ICONS.camera(), '相机', () => openSendMedia(api.view.conv, 'video'), {}, 'yuzi-ln-tool-btn'),
                                        lnIconBtn(LN_ICONS.gallery(), '相册', () => openSendMedia(api.view.conv, 'image'), {}, 'yuzi-ln-tool-btn'),
                                    );
                                }
                            }
                            const { isRunning, batchMode, canSend } = api.view;
                            const rKey = isRunning ? 'stop' : (batchMode && canSend) ? (hasText ? 'batch-text' : 'batch-mic') : (hasText && canSend) ? 'send' : 'mic';
                            if (rKey !== lastRightKey) {
                                lastRightKey = rKey;
                                rightSlot.replaceChildren();
                                const mkMic = () => lnIconBtn(LN_ICONS.mic(), '语音消息', () => openSendVoice(api.view.conv), { 'data-ln-mic': '1' }, 'yuzi-ln-tool-btn');
                                if (rKey === 'stop') {
                                    rightSlot.append(stopBtn);
                                } else if (rKey === 'batch-text' || rKey === 'batch-mic') {
                                    const leftAct = rKey === 'batch-text'
                                        ? lnIconBtn(LN_ICONS.sendPlane(), '暂存发送', submitInput, { 'data-ln-send': '1' }, 'yuzi-ln-send-plane')
                                        : mkMic();
                                    rightSlot.append(leftAct, batchCtrl.button);
                                } else if (rKey === 'send') {
                                    rightSlot.append(lnIconBtn(LN_ICONS.sendPlane(), '发送', submitInput, { 'data-ln-send': '1' }, 'yuzi-ln-send-plane'));
                                } else {
                                    rightSlot.append(mkMic());
                                }
                            }
                        };

                        composerRow = el('div', 'yuzi-ln-composer-row');
                        toolsSlot = el('div', 'yuzi-ln-composer-tools');
                        const pill = el('div', 'yuzi-ln-input-pill');
                        inputNode = api.wireTextarea(el('textarea', 'yuzi-ln-input', { rows: '1', 'aria-label': 'LINE 消息输入框', 'data-ln-input': '1' }), {
                            drafts: ctx.drafts,
                            onSubmit: submitInput,
                            onInputExtra: () => {
                                if (!asText(inputNode.value)) toolsExpandedWhileTyping = false;
                                syncChrome();
                            },
                        });
                        pill.append(inputNode, lnIconBtn(
                            LN_ICONS.smiley(),
                            '表情包',
                            () => ctx.toggleDrawer('sticker'),
                            { 'data-ln-emoji-toggle': '1' },
                            'yuzi-ln-inline-emoji',
                        ));
                        rightSlot = el('div');
                        rightSlot.style.cssText = 'display:inline-flex;align-items:center;gap:4px;flex-shrink:0;';
                        composerRow.append(toolsSlot, pill, rightSlot);
                        composerWrap.append(composerRow);

                        return {
                            el: composerWrap,
                            getInput: () => inputNode,
                            sync: (stickersList) => {
                                quoteCtrl.sync();
                                inputNode.disabled = !api.view.canSend;
                                inputNode.setAttribute('placeholder', api.view.canSend ? (api.view.batchMode ? 'Aa（批量模式：回车暂存）' : 'Aa') : '当前会话只读');
                                const nextDraft = ctx.drafts.get(api.cid) || '';
                                if (inputNode.value !== nextDraft) {
                                    inputNode.value = nextDraft;
                                    ctx.composerAutoHeight.schedule(inputNode);
                                }
                                syncChrome();
                                drawerCtrl.sync(stickersList);
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGES ----------
            async function renderChatMenuPage(token, pageInfo, stateData) {
                const conv = ctx.findConvOrPop(stateData, pageInfo.conversationId);
                if (!conv) return renderChatsTab(stateData);
                const isGroup = conv.kind === 'group';
                let person = null;
                if (!isGroup && conv.personId && typeof facade.query.person === 'function') {
                    try {
                        const r = await facade.query.person({ personId: conv.personId });
                        if (r?.ok) person = r.person;
                    } catch {}
                }
                if (!ctx.isActive(token)) return frag();

                const body = ctx.createScrollBody('is-grouped');
                const { muted, pinned } = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                const qRow = buildActionTiles('yuzi-ln-menu-quick-row', 'yuzi-ln-menu-quick-btn', [
                    { label: muted ? '已静音' : '消息免打扰', iconClass: muted ? 'is-active' : '', icon: muted ? LN_ICONS.bellOff : LN_ICONS.bell, onClick: () => ctx.toggleMutePref(conv.conversationId, !muted) },
                    { label: pinned ? '已置顶' : '置顶聊天', iconClass: pinned ? 'is-active' : '', icon: LN_ICONS.pin, onClick: () => ctx.togglePinPref(conv.conversationId, !pinned) },
                    isGroup
                        ? { label: '群聊管理', icon: LN_ICONS.users, onClick: () => ctx.openGroupManage(conv, stateData) }
                        : { label: '免费通话', icon: LN_ICONS.phone, onClick: () => ctx.openCallChoiceSheet(conv, stateData, { voiceLabel: '免费语音通话' }) },
                    {
                        label: '搜索消息',
                        icon: LN_ICONS.search,
                        onClick: () => {
                            const prev = ctx.pageStack[ctx.pageStack.length - 2];
                            ctx.requestInChatSearch(conv.conversationId);
                            if (prev?.type === 'chat' && prev.conversationId === conv.conversationId) {
                                ctx.popPage();
                            } else {
                                ctx.pageStack.pop();
                                void ctx.openChat(conv.conversationId);
                            }
                        },
                    },
                ], { tag: 'section', iconWrapClass: 'yuzi-ln-menu-quick-icon' });

                const bgThumb = ctx.createBgThumb(conv, 'yuzi-ln-bg-thumb');
                const g1 = lnGroup(
                    !isGroup && lnCell('更换对方头像', { trailing: renderAvatar(conv, 'is-mini'), attrs: { 'data-ln-edit-friend-avatar': conv.conversationId }, onClick: () => ctx.pickProfileMedia('avatar', { conv }) }),
                    !isGroup && lnCell('好友备注名', { value: conv.remark || '未设置', onClick: () => ctx.openRemarkPrompt(conv, { title: '设置备注名' }) }),
                    !isGroup && settingsRows.contactVoice(conv, { label: '联系人音色（Fish Audio）', attrs: { 'data-ln-contact-voice': conv.personId }, person }),
                    isGroup && settingsRows.groupManage(conv, stateData, { attrs: { 'data-ln-group-manage': conv.conversationId } }),
                    lnCell('设置当前聊天壁纸', { trailing: bgThumb, value: bgThumb ? null : '经典天蓝', attrs: { 'data-ln-edit-chat-bg': conv.conversationId }, onClick: () => ctx.pickProfileMedia('background', { conv, title: '设置当前聊天壁纸' }) }),
                    lnCell('LINE 主题色', { value: currentThemeLabel(ctx.getScopeId()), attrs: { 'data-ln-chat-theme': '1' }, onClick: () => ctx.pushPage({ type: 'themes' }) }),
                    settingsRows.worldbook(conv, stateData, { attrs: { 'data-ln-worldbook-config': conv.conversationId } }),
                    settingsRows.migrate(conv),
                );
                const g2 = lnGroup(lnCell(isGroup ? '清空群聊记录' : '删除聊天室', { arrow: false, danger: true, attrs: { 'data-ln-delete-conv': conv.conversationId }, onClick: () => ctx.confirmDeleteConv(conv, { resetStack: true }) }));
                body.append(qRow, g1, g2);
                return frag(renderSubHeader(isGroup ? '群聊菜单' : '聊天室菜单'), body);
            }

            return {
                renderTab: (_tok, tab, sd) => (tab === 'home' ? renderHomeTab(sd) : tab === 'voom' ? renderVoomTab(sd) : tab === 'wallet' ? renderWalletTab(sd) : renderChatsTab(sd)),
                renderPage: async (tok, page, sd) => {
                    if (page.type === 'chat') return renderChatPage(tok, page, sd);
                    if (page.type === 'chat-menu') return renderChatMenuPage(tok, page, sd);
                    if (page.type === 'me-edit') {
                        const body = ctx.createScrollBody('is-grouped'), { selfName, entity: selfEntity } = buildSelfEntity(sd);
                        body.append(lnGroup(
                            lnCell('头像', { trailing: renderAvatar(selfEntity, 'is-friend'), attrs: { 'data-ln-edit-self-avatar': '1' }, onClick: () => ctx.pickProfileMedia('avatar', { stateData: sd, isSelf: true }) }),
                            lnCell('姓名', { value: selfName, arrow: false }),
                            lnCell('LINE ID', { value: lineIdFor(selfName, 'self'), arrow: false }),
                            lnCell('状态消息', { value: selfStatus || sd.selfProfile.signature || '未设置', attrs: { 'data-ln-edit-status': '1' }, onClick: () => openStatusDialog(sd) }),
                        ));
                        return frag(renderSubHeader('个人资料'), body);
                    }
                    if (page.type === 'settings') return renderCommSettingsPage(ctx, {
                        header: renderSubHeader('设置'), bodyExtraClass: 'is-grouped', groupClass: 'yuzi-ln-cell-group',
                        cell: (o) => lnCell(o.label, o), commAttrs: { 'data-ln-open-comm-settings': '1' },
                        extraRows: [lnCell('LINE 主题配色', { value: currentThemeLabel(ctx.getScopeId()), attrs: { 'data-ln-settings-theme': '1' }, onClick: () => ctx.pushPage({ type: 'themes' }) })],
                        footerClass: 'yuzi-ln-empty', footerPadding: '18px 16px',
                        footerText: 'AI 接口、主动消息、拟真节奏、世界书注入与图片表情库已统一收拢至手机「设置 → QQ、微信设置」，五端共用、改一处即同步。',
                    });
                    if (page.type === 'keep') {
                        const addB = btn('记一条', 'yuzi-ln-search-clear', { 'data-ln-keep-add': '1' });
                        addB.addEventListener('click', () => modalKit.openPromptDialog({
                            title: '新建 Keep 随手记', placeholder: '写下随手备忘存入 Keep…', confirmText: '保存', multiline: true,
                            onConfirm: (v) => {
                                if (!v) {
                                    showToast('请输入内容');
                                    return true;
                                }
                                addKeepMemo(ctx.getScopeId(), v, LINE_PLATFORM_ID);
                                showToast('已保存到 Keep 笔记');
                                void ctx.render();
                                return false;
                            },
                        }));
                        return renderPlatformBookmarksPage(ctx, {
                            header: renderSubHeader('Keep 笔记', addB), bodyExtraClass: 'is-grouped', emptyClass: 'yuzi-ln-empty',
                            emptyText: 'Keep 笔记暂无收藏内容\n长按聊天消息选「存入 Keep 笔记」，或点右上角新建随手记',
                            itemAttr: 'data-ln-keep-id', delClass: 'yuzi-ln-search-clear',
                        });
                    }
                    if (page.type === 'themes') {
                        const body = ctx.createScrollBody('is-grouped'), activeT = getLineThemeId(ctx.getScopeId());
                        body.append(lnGroup(LINE_THEME_PRESETS.map((pr) => {
                            const sw = el('span');
                            sw.style.cssText = `display:inline-block;width:24px;height:24px;border-radius:8px;background:${pr.canvasBg};border:2px solid ${pr.accent};margin-right:10px;flex-shrink:0;`;
                            return lnCell(pr.label, {
                                leading: sw, value: activeT === pr.id ? '使用中 ✓' : '套用', arrow: false, attrs: { 'data-ln-theme-pick': pr.id },
                                onClick: () => {
                                    setLineThemeId(ctx.getScopeId(), pr.id);
                                    showToast(`已切换 LINE 主题：${pr.label}`);
                                    void ctx.render();
                                },
                            });
                        })));
                        return frag(renderSubHeader('主题小铺'), body);
                    }
                    if (page.type === 'notifications') {
                        const body = ctx.createScrollBody('is-grouped'), events = [];
                        sd.conversations.forEach((c) => {
                            const u = ctx.getEffectiveUnread(c), pv = session.formatCleanPreview(c, ctx.getScopeId()), who = c.remark || c.formalName || c.title;
                            if (u > 0) events.push({ title: `${who} 发来 ${u} 条新消息`, sub: pv || '点击查看聊天', cid: c.conversationId });
                            if (c.lastMessage?.type === 'transfer') events.push({ title: `LINE Pay 转账动态 · ${who}`, sub: pv || 'LINE Pay 转账', cid: c.conversationId });
                        });
                        if (!events.length) body.append(textEl('div', 'yuzi-ln-empty', '暂无新通知\n有未读消息或 LINE Pay 转账时会实时汇总在这里'));
                        else {
                            const list = el('div', 'yuzi-ux-list-card');
                            events.forEach((ev) => {
                                const card = el('div', 'yuzi-ux-bookmark-item', { 'data-ln-notif-item': ev.cid }), t1 = textEl('div', 'yuzi-ux-bookmark-text', ev.title);
                                t1.style.fontWeight = '600';
                                card.append(t1, textEl('div', 'yuzi-ux-bookmark-meta', ev.sub));
                                card.addEventListener('click', () => void ctx.openChat(ev.cid, { resetStack: true }));
                                list.append(card);
                            });
                            body.append(list);
                        }
                        return frag(renderSubHeader('通知'), body);
                    }
                    if (page.type === 'stickers') {
                        const mb = btn('上传/管理', 'yuzi-ln-search-clear', { 'data-ln-stickers-manage': '1' });
                        mb.style.color = 'var(--yuzi-ln-green)';
                        mb.addEventListener('click', () => void ctx.openStickerManager({ sendHint: '请在聊天室中发送该表情', onChanged: () => { stickerVersion += 1; } }));
                        const body = ctx.createScrollBody('is-grouped'), stickers = asArray((await facade.query.stickers?.())?.stickers);
                        if (!stickers.length) body.append(textEl('div', 'yuzi-ln-empty', '暂无自定义表情\n点击右上角「上传/管理」添加表情包，五端共用'));
                        else {
                            const w = lnGroup(), g = el('div', 'yuzi-ln-library-grid');
                            w.style.padding = '14px';
                            g.style.maxBlockSize = 'none';
                            stickers.forEach((st) => {
                                const lbl = asText(st.description) || '表情', cell = el('div', 'yuzi-ln-library-item is-square', { title: lbl });
                                cell.append(textEl('span', 'yuzi-pf-sticker-label', lbl));
                                mediaCache.bindStickerImage(cell, { stickerId: st.stickerId, imgClass: 'yuzi-pf-sticker-img', alt: lbl });
                                g.append(cell);
                            });
                            w.append(g);
                            body.append(w);
                        }
                        return frag(renderSubHeader('贴图小铺', mb), body);
                    }
                    return renderChatsTab(sd);
                },
            };
        },
    });
}
