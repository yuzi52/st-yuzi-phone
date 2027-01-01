import { LINE_PLATFORM_ID } from '../platforms.js';
import { openPlatformStickerSheet, stripCallIdSuffix } from './platform-chat-core.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import {
    LINE_THEME_PRESETS, addKeepMemo, getConvPrefs, getLineThemeId, getMessageReactions,
    isMessageBookmarked, patchConvPrefs, setLineThemeId, toggleMessageBookmark, toggleMessageReaction,
} from './client-store.js';
import { getLatestNonSelfMessageSequence, getSelfMessageReceiptState } from './pacing-engine.js';
import { showChatMessagesToStory } from './show-to-story.js';
import { parseCallBubbleMessage } from './call-overlay.js';
import { buildSocialFeedStreamNode } from './social-feed.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { hasPlatformAvatarOverride, resolvePlatformAvatarAssetId } from './media-kit.js';
import { formatPlatformMoney, summarizeTransfersByCurrency } from './currency-utils.js';
import {
    asArray, asObject, asText, btn, createPlatformDialogUi, createPlatformHandleId,
    createPlatformMediaAttrs, el, estimateVoiceDurationSeconds, formatStoryListTime,
    formatStoryTimeDivider, parseStoryTime, shouldShowStoryTimeDivider, storyDayStart, svgIcon,
} from './platform-shell-kit.js';
import {
    buildSelfEntity, createPlatformAppEngine, createPlatformIcons, iconBtn, makeCellRow,
    openAnchoredMessageMenu, openPlatformCoverProfileSheet, renderPlatformBookmarksPage,
    renderSwipeableChatList, textEl,
} from './platform-app-engine.js';
import {
    buildAttachTileGrid, buildCallBubbleNode, buildInlineStickerDrawer, buildLocationCardNode,
    buildMediaBubbleNode, buildStickerBubbleNode, buildVoiceTranscriptBtn, createBatchSendButton,
    createPlatformChatRoom, createStopGenButton, openTransferDetailSheet,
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
    transfer: () => svgIcon([{ d: 'M7 9.5h10l-2.6-2.6M17 14.5H7l2.6 2.6' }], { strokeWidth: '2' }),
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
const lnIconBtn = (icon, label, onClick, attrs = {}, cls = 'yuzi-ln-icon-btn') => iconBtn(icon, cls, label, onClick, attrs);

const lineIdFor = (name, id = '') => createPlatformHandleId('line', name, id, 'line', 7);
const storyDayKey = (v) => {
    const d = storyDayStart(parseStoryTime(v));
    return d === null ? '' : String(d);
};
const formatClock = (v) => formatStoryListTime(v, '', { fallbackToTimeWhenNoCurrent: true });
const formatDateBadge = (v, cur = '') => formatStoryTimeDivider(v, cur, { dateOnly: true, todayLabel: '今天', yesterdayLabel: '昨天', dateStyle: 'zh-md', showWeekday: true }) || asText(v);

function cleanMessagePreview(msg) {
    if (!msg) return '';
    const t = asText(msg.type);
    const map = { voice: '[语音]', image: '[图片]', video: '[视频]', recalled: '撤回了一条消息' };
    if (map[t]) return map[t];
    if (t === 'sticker') return asText(msg.content) || '[表情]';
    if (t === 'transfer') return `[LINE Pay] ${asText(msg.transfer?.note) || '转账消息'}`;
    const ci = parseCallBubbleMessage(msg.content);
    return ci ? `[${ci.label} · ${ci.detail}]` : stripCallIdSuffix(asText(msg.content));
}

function voiceDurationLabel(msg) {
    const sec = estimateVoiceDurationSeconds(msg, parseQQVoiceText(asText(msg?.content)).displayText, { max: 59 });
    return `0:${String(sec).padStart(2, '0')}`;
}

const currentThemeLabel = (scopeId) => LINE_THEME_PRESETS.find((t) => t.id === getLineThemeId(scopeId))?.label || '经典 LINE 天蓝';

export function createLineApp(opts = {}) {
    let activeFolder = 'all', searchQuery = '', inChatSearchOpen = false, inChatSearchQuery = '';
    let activeDrawer = '', animateDrawerNext = false, toolsExpandedWhileTyping = false, selfStatus = '', stickerVersion = 0;
    const collapsedGroups = new Set(), localUnreadOverrides = new Map(), expandedTranscripts = new Set();
    const drafts = new Map(), quoteDrafts = new Map(), selectedMessages = new Map(), selectionModeIds = new Set();

    const effectiveUnread = (conv) => {
        const base = Number(conv.unreadCount) || 0;
        if (localUnreadOverrides.get(conv.conversationId) === true) return Math.max(1, base);
        if (localUnreadOverrides.get(conv.conversationId) === false) return 0;
        return base;
    };

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: LINE_PLATFORM_ID, platformLabel: 'LINE', prefix: 'ln',
        rootMode: 'child', rootAttr: 'data-yuzi-ln-app', stackingMode: 'prepend',
        ui: LN_DIALOG_UI, toastDurationMs: 1800, palette: AVATAR_PALETTE, paletteSeed: 'L', initialFallback: 'L',
        avatar: { cls: 'yuzi-ln-avatar', mosaicCls: 'is-group-mosaic', mosaicCellCls: 'yuzi-ln-avatar-mosaic-cell', mosaicRequiresTwo: false },
        coverAttr: 'data-ln-cover-open', refreshDelayMs: 24, inChatSearchInputSelector: '[data-ln-inchat-search-input="1"]',
        mediaAttrs: LN_MEDIA_ATTRS, mediaAllowViewFull: true, mediaCoverLabel: '封面背景', callAvatarSize: 'is-profile',
        computeUnreadTotal: (convs) => convs.reduce((sum, c) => sum + effectiveUnread(c), 0),
        onAfterStateLoaded: (_sd, ctx) => {
            const root = ctx.getRoot();
            if (!root) return;
            root.classList.remove('is-theme-sky', 'is-theme-sakura', 'is-theme-clean', 'is-theme-night');
            root.classList.add(`is-theme-${getLineThemeId(ctx.getScopeId())}`);
        },
        onBeforePop: () => {
            activeDrawer = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
        },
        onTabSwitch: () => {
            searchQuery = '';
            activeDrawer = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
        },
        onOpenChat: (cid) => {
            activeDrawer = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
            toolsExpandedWhileTyping = false;
            localUnreadOverrides.delete(cid);
        },

        setup(ctx) {
            const { facade, session, mediaCache, voiceController, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(LN_TABS, u, { badgeClass: 'yuzi-ln-tab-badge', labelClass: 'yuzi-ln-tab-label' });
            const openAddFriend = () => ctx.openAddFriend({ title: '添加 LINE 好友', placeholder: '输入好友姓名（与正文角色名一致）' });
            const openCreateGroup = (friends) => ctx.openCreateGroup(friends, {
                title: '建立 LINE 群组', minFriendsError: '创建 LINE 群组至少需要 2 位好友', namePlaceholder: '输入群组名称',
                confirmText: '建立', listClass: 'yuzi-ln-picker-list', itemClass: 'yuzi-ln-picker-row', avatarRenderer: (f) => renderAvatar(f, 'is-mini'),
            });
            const openTransfer = (conv) => ctx.openTransfer(conv, {
                title: 'LINE Pay 转账', defaultNote: 'LINE Pay 转账', step: '1', min: '1',
                amountPlaceholder: '输入转账金额（如 12000）', notePlaceholder: '留言（选填，如：今晚居酒屋 AA）', confirmText: '发送转账',
            });
            const openSendVoice = (conv) => ctx.promptSendText(conv, { title: '发送语音消息', placeholder: '输入想发送的语音消息内容…', multiline: true, sendFn: (v) => session.sendVoice(conv.conversationId, v, { isGroup: conv.kind === 'group' }) });
            const openSendMedia = (conv, kind) => ctx.promptSendText(conv, {
                title: kind === 'video' ? '拍摄视频' : '传送照片', placeholder: kind === 'video' ? '描述要传送的视频画面…' : '描述要传送的照片内容…', multiline: true,
                sendFn: (v) => (kind === 'video' ? session.sendVideo : session.sendImage)(conv.conversationId, v, { isGroup: conv.kind === 'group' }),
            });
            const openSendLocation = (conv) => ctx.promptSendText(conv, { title: '分享位置信息', placeholder: '输入位置（如：新宿站东口 / 涩谷 109）', confirmText: '分享', sendFn: (v) => session.sendText(conv.conversationId, `[位置] ${v}`, { isGroup: conv.kind === 'group' }) });

            const openStatusDialog = () => {
                const wrap = el('div');
                const input = el('input', 'yuzi-ln-dialog-input', { type: 'text', value: selfStatus, placeholder: '写一句你的 LINE 状态消息…' });
                const chips = el('div');
                chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;';
                LINE_STATUS_PRESETS.forEach((st) => {
                    const c = btn(st, 'yuzi-ln-home-status-pill');
                    c.addEventListener('click', () => { input.value = st; });
                    chips.append(c);
                });
                wrap.append(input, chips);
                modalKit.openDialog({
                    title: '状态消息', bodyEl: wrap, confirmText: '保存',
                    onConfirm: async () => {
                        selfStatus = asText(input.value);
                        await facade.intent.updateCurrentProfile?.({ profile: { signature: selfStatus } });
                        showToast(selfStatus ? '状态消息已更新' : '已清除状态消息');
                        await ctx.render(); return false;
                    },
                });
            };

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
                        const updatedSeed = {
                            ...p.avatarSeed,
                            avatarAssetId: newId,
                            platformAvatars: { ...(p.avatarSeed?.platformAvatars || {}), [LINE_PLATFORM_ID]: newId },
                        };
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
                            conv.personId, curVoiceId, latest?.voice || null,
                            (upd, nid) => {
                                curVoiceId = asText(nid);
                                syncVp(upd || { voiceId: curVoiceId, voice: null });
                                void ctx.render();
                            },
                        ));
                        lower.append(vp);
                    }
                    const actRow = el('div', 'yuzi-ln-profile-actions');
                    const mkAct = (label, icon, onClick, attrs = {}) => {
                        const b = btn('', 'yuzi-ln-profile-act-btn', attrs);
                        b.append(icon(), textEl('span', '', label));
                        b.addEventListener('click', onClick);
                        return b;
                    };
                    if (isSelf) {
                        actRow.append(
                            mkAct('编辑资料', LN_ICONS.edit, () => {
                                p.close();
                                ctx.pushPage({ type: 'me-edit' });
                            }, { 'data-ln-self-edit': '1' }),
                            mkAct('换头像', LN_ICONS.camera, pickAv),
                            mkAct('换封面', LN_ICONS.gallery, p.openCoverPicker),
                        );
                    } else {
                        actRow.append(
                            mkAct('聊天', () => LN_ICONS.tabChats(false), () => {
                                p.close();
                                if (ctx.topPage()?.conversationId !== conv.conversationId) void ctx.openChat(conv.conversationId);
                            }, { 'data-ln-profile-chat': '1' }),
                            mkAct('语音通话', LN_ICONS.phone, () => {
                                p.close();
                                ctx.startCall(conv, 'voice', stateData);
                            }),
                            mkAct('视频通话', LN_ICONS.video, () => {
                                p.close();
                                ctx.startCall(conv, 'video', stateData);
                            }),
                        );
                    }
                    lower.append(actRow);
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

            const renderSearchBox = (placeholder, onChange) => {
                const wrap = el('div', 'yuzi-ln-search-wrap'), box = el('div', 'yuzi-ln-search-box');
                const input = el('input', 'yuzi-ln-search-input', { type: 'search', placeholder, value: searchQuery, 'data-ln-search-input': '1' });
                const clr = btn('清除', 'yuzi-ln-search-clear'); clr.hidden = !searchQuery;
                input.addEventListener('input', () => {
                    searchQuery = input.value;
                    clr.hidden = !searchQuery;
                    onChange();
                });
                clr.addEventListener('click', () => {
                    searchQuery = '';
                    input.value = '';
                    clr.hidden = true;
                    onChange();
                });
                box.append(LN_ICONS.search(), input, clr); wrap.append(box);
                return wrap;
            };

            // ---------- TABS ----------
            function renderHomeTab(stateData) {
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-ln-header'), right = el('div', 'yuzi-ln-header-right');
                right.append(
                    lnIconBtn(LN_ICONS.bell(), '通知', () => ctx.pushPage({ type: 'notifications' }), { 'data-ln-bell': '1' }),
                    lnIconBtn(LN_ICONS.addUser(), '添加好友', openAddFriend, { 'data-ln-add-friend': '1' }),
                    lnIconBtn(LN_ICONS.gear(), 'LINE 设置', () => ctx.pushPage({ type: 'settings' }), { 'data-ln-open-settings': '1' }),
                );
                header.append(textEl('h1', 'yuzi-ln-big-title', '主页'), right);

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
                            collapsedGroups.has(key) ? collapsedGroups.delete(key) : collapsedGroups.add(key);
                            paint();
                        });
                        listsWrap.append(head);
                        if (collapsed) return;
                        if (!items.length) {
                            const tip = textEl('div', 'yuzi-ln-friend-status', key === 'groups' ? '暂无群组，可在聊天页右上角发起群组' : '暂无 LINE 好友');
                            tip.style.padding = '4px 16px 12px';
                            listsWrap.append(tip);
                        }
                        else items.forEach((it) => listsWrap.append(renderItem(it)));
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
                        inf.append(textEl('div', 'yuzi-ln-friend-name', `${g.title} (${asArray(g.group?.members).length + 1})`));
                        r.append(renderAvatar(g, 'is-friend'), inf);
                        r.addEventListener('click', () => {
                            r.classList.add('is-tapped');
                            void ctx.openChat(g.conversationId);
                        });
                        return r;
                    });
                };
                paint();
                const services = el('section', 'yuzi-ln-services-section'), sGrid = el('div', 'yuzi-ln-services-grid');
                [
                    ['贴图小铺', 'is-orange', LN_ICONS.smiley, () => ctx.pushPage({ type: 'stickers' })],
                    ['主题小铺', 'is-purple', LN_ICONS.spark, () => ctx.pushPage({ type: 'themes' })],
                    ['Keep 笔记', 'is-blue', LN_ICONS.keep, () => ctx.pushPage({ type: 'keep' })],
                    ['LINE Pay', 'is-green', LN_ICONS.transfer, () => ctx.switchTab('wallet')],
                ].forEach(([label, cls, icon, fn]) => {
                    const t = btn('', 'yuzi-ln-service-tile'), ic = el('span', `yuzi-ln-service-icon ${cls}`);
                    ic.append(icon());
                    t.append(ic, textEl('span', '', label));
                    t.addEventListener('click', fn);
                    sGrid.append(t);
                });
                services.append(textEl('h3', 'yuzi-ln-services-title', '服务'), sGrid);
                body.append(meRow, renderSearchBox('搜索好友、群组', paint), listsWrap, services);
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            function renderChatsTab(stateData) {
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-ln-header'), right = el('div', 'yuzi-ln-header-right');
                right.append(
                    lnIconBtn(LN_ICONS.newChat(), '发起新聊天', () => modalKit.openActionSheet({
                        title: '新聊天', items: [{ label: '添加 LINE 好友', onSelect: openAddFriend }, { label: '建立 LINE 群组', onSelect: () => openCreateGroup(stateData.allFriends) }],
                    }), { 'data-ln-new-chat': '1' }),
                    lnIconBtn(LN_ICONS.moreDots(), '更多选项', () => modalKit.openActionSheet({
                        title: '聊天列表管理', items: [
                            { label: '全部标为已读', onSelect: () => {
                                stateData.conversations.forEach((c) => localUnreadOverrides.set(c.conversationId, false));
                                showToast('已全部标为已读');
                                void ctx.render();
                            } },
                            { label: 'LINE 主题配色', onSelect: () => ctx.pushPage({ type: 'themes' }) },
                        ],
                    })),
                );
                header.append(textEl('h1', 'yuzi-ln-big-title', '聊天'), right);

                const body = ctx.createScrollBody(), folderBar = el('div', 'yuzi-ln-folder-bar', { 'data-ln-folder-bar': '1' }), listEl = el('div', 'yuzi-ln-chat-list');
                const paintFolders = () => {
                    folderBar.replaceChildren();
                    const unreadCount = stateData.conversations.filter((c) => effectiveUnread(c) > 0).length;
                    [['all', '全部'], ['friends', '好友'], ['groups', '群组'], ['unread', unreadCount > 0 ? `未读 ${unreadCount}` : '未读']].forEach(([id, label]) => {
                        const p = btn(label, `yuzi-ln-folder-pill${activeFolder === id ? ' is-active' : ''}`, { 'data-ln-folder': id });
                        p.addEventListener('click', () => { if (activeFolder !== id) {
                            activeFolder = id;
                            paintFolders();
                            paintRows();
                        } });
                        folderBar.append(p);
                    });
                };
                const paintRows = () => {
                    const q = searchQuery.trim().toLowerCase();
                    const rows = stateData.conversations
                        .filter((c) => (c.kind === 'group' ? c.hiddenFromMessages !== true : c.status !== 'contact'))
                        .filter((c) => (activeFolder === 'friends' ? c.kind === 'private' : activeFolder === 'groups' ? c.kind === 'group' : activeFolder === 'unread' ? effectiveUnread(c) > 0 : true))
                        .filter((c) => !q || asText(c.title).toLowerCase().includes(q) || asText(c.formalName).toLowerCase().includes(q) || session.formatCleanPreview(c, ctx.getScopeId()).toLowerCase().includes(q));
                    renderSwipeableChatList(listEl, {
                        rows, emptyClass: 'yuzi-ln-empty',
                        emptyText: q ? `未找到与“${searchQuery}”相关的 LINE 聊天` : '暂无 LINE 聊天\n点右上角新建聊天或添加好友',
                        wrapClass: 'yuzi-ln-swipe-item', itemAttrs: (c) => ({ 'data-ln-conversation-id': c.conversationId }),
                        maxLeft: 148, maxRight: 74, bindOnInner: true, swipedClsLeft: 'is-swiped-left', swipedClsRight: 'is-swiped-right',
                        renderActions: (conv, clearSwipe) => {
                            const unread = effectiveUnread(conv), { pinned } = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const leftA = el('div', 'yuzi-ln-swipe-left-actions'), rightA = el('div', 'yuzi-ln-swipe-right-actions');
                            const pinB = btn(pinned ? '取消置顶' : '置顶', 'yuzi-ln-swipe-btn is-pin');
                            pinB.addEventListener('click', (e) => {
                                e.stopPropagation();
                                patchConvPrefs(ctx.getScopeId(), conv.conversationId, { pinned: !pinned });
                                clearSwipe();
                                void ctx.render();
                            });
                            leftA.append(pinB);
                            const readB = btn(unread > 0 ? '标为已读' : '标为未读', 'yuzi-ln-swipe-btn is-read');
                            readB.addEventListener('click', (e) => {
                                e.stopPropagation();
                                localUnreadOverrides.set(conv.conversationId, unread === 0);
                                clearSwipe();
                                void ctx.render();
                            });
                            const delB = btn('删除', 'yuzi-ln-swipe-btn is-delete');
                            delB.addEventListener('click', (e) => {
                                e.stopPropagation();
                                clearSwipe();
                                ctx.confirmDeleteConv(conv, { title: `删除与“${conv.title}”的聊天室？`, confirmText: '删除', onDeleted: (id) => {
                                    drafts.delete(id);
                                    quoteDrafts.delete(id);
                                } });
                            });
                            rightA.append(readB, delB);
                            return [leftA, rightA];
                        },
                        renderRow: (conv) => {
                            const unread = effectiveUnread(conv), { pinned, muted } = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const row = btn('', 'yuzi-ln-chat-row'), main = el('div', 'yuzi-ln-chat-row-main'), top = el('div', 'yuzi-ln-chat-row-top'), bot = el('div', 'yuzi-ln-chat-row-bottom'), nw = el('div', 'yuzi-ln-chat-row-name-wrap');
                            nw.append(textEl('span', 'yuzi-ln-chat-row-name', conv.title || conv.formalName || '未命名'));
                            if (conv.kind === 'group') nw.append(textEl('span', 'yuzi-ln-chat-row-count', `(${asArray(conv.group?.members).length + 1})`));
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
                            main.append(top, bot); row.append(renderAvatar(conv), main);
                            return row;
                        },
                        onRowClick: (conv) => void ctx.openChat(conv.conversationId),
                    });
                };
                paintFolders();
                body.append(renderSearchBox('搜索', paintRows), folderBar, listEl);
                paintRows();
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            function renderVoomTab(stateData) {
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-ln-header');
                header.append(textEl('h1', 'yuzi-ln-big-title', 'VOOM'), el('div'));
                const body = ctx.createScrollBody('is-grouped'), { selfName, entity: selfProfile } = buildSelfEntity(stateData);
                body.append(buildSocialFeedStreamNode({
                    platform: LINE_PLATFORM_ID, scopeId: ctx.getScopeId(), facade, friends: stateData.conversations,
                    selfProfile, selfName, storyTime: stateData.context.storyTime, mediaCache, hostEl: ctx.getRoot(),
                    getSettings: ctx.getSettings, onMutated: () => ctx.scheduleRefresh(), onToast: showToast,
                    onPreviewImage: (src, caption) => ctx.openMediaViewer({ url: src, title: caption || '图片预览', kind: 'image' }),
                    onOpenSettings: () => openSettingsEntry('comm_worldbook', { returnOnBack: true }),
                }));
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            async function renderWalletTab(stateData) {
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-ln-header');
                header.append(textEl('h1', 'yuzi-ln-big-title', '钱包'), el('div'));
                const body = ctx.createScrollBody('is-grouped'), allT = [], recs = [];
                const pages = await Promise.all(stateData.conversations.map((c) => facade.query.messages?.({ conversationId: c.conversationId, limit: 60 }).then((r) => ({ conv: c, items: asArray(r?.page?.items) })).catch(() => ({ conv: c, items: [] }))));
                pages.forEach(({ conv, items }) => items.forEach((m) => { if (m.type === 'transfer') {
                    allT.push(m);
                    recs.push({ conv, msg: m });
                } }));
                const sum = summarizeTransfersByCurrency(allT.filter((m) => (m.senderType === 'self' && m.transfer?.status !== 'returned') || (m.senderType !== 'self' && m.transfer?.status === 'accepted')), '日元');

                const card = el('section', 'yuzi-ln-wallet-card', { 'data-ln-wallet-card': '1' }), stats = el('div', 'yuzi-ln-wallet-stats');
                stats.innerHTML = `<div><div style="font-size:12px;opacity:.88">已收款总额</div><div class="yuzi-ln-wallet-num">${sum.receivedText}</div></div><div><div style="font-size:12px;opacity:.88">累计转出</div><div class="yuzi-ln-wallet-num">${sum.sentText}</div></div>`;
                card.append(textEl('div', 'yuzi-ln-wallet-brand', 'LINE Pay'), stats);

                const quick = el('section', 'yuzi-ln-cell-group'), qGrid = el('div', 'yuzi-ln-services-grid');
                quick.style.padding = '14px 16px';
                [['扫码付款', 'is-green', LN_ICONS.camera, null], ['好友转账', 'is-blue', LN_ICONS.transfer, () => ctx.switchTab('chats')], ['LINE Points', 'is-orange', LN_ICONS.spark, null], ['优惠券', 'is-purple', LN_ICONS.keep, null]].forEach(([label, cls, icon, fn]) => {
                    const inert = !fn, tile = btn('', `yuzi-ln-service-tile${inert ? ' is-inert-decor' : ''}`, inert ? { 'aria-disabled': 'true', tabindex: '-1' } : {});
                    const ic = el('span', `yuzi-ln-service-icon ${cls}`);
                    ic.append(icon());
                    tile.append(ic, textEl('span', '', label));
                    if (fn) tile.addEventListener('click', fn);
                    qGrid.append(tile);
                });
                quick.append(qGrid);

                const ledger = el('section', 'yuzi-ln-cell-group');
                if (!recs.length) {
                    const e = textEl('div', 'yuzi-ln-empty', '暂无 LINE Pay 转账记录');
                    e.style.padding = '28px 16px';
                    ledger.append(e);
                }
                else recs.reverse().forEach(({ conv, msg }) => ledger.append(lnCell(`${conv.title} · ${asText(msg.transfer?.note) || '转账'}`, { value: `${msg.senderType === 'self' ? '-' : '+'}${formatPlatformMoney(msg.transfer?.amount, msg.transfer?.currency || '日元', '日元')}`, arrow: false, onClick: () => void ctx.openChat(conv.conversationId) })));
                body.append(card, quick, ledger);
                frag.append(header, body, tabBar(stateData.totalUnread));
                return frag;
            }

            // ---------- CHAT ROOM ----------
            function renderChatPage(token, pageInfo, stateData) {
                const viewSelectMode = selectionModeIds.has(pageInfo.conversationId);
                return createPlatformChatRoom(ctx, token, pageInfo, stateData, {
                    roomClass: 'yuzi-ln-chat-room', streamClass: 'yuzi-ln-stream',
                    formatDeferredText: (st) => `对方当前：${st} · 消息已暂存`,
                    getSearchQuery: () => (inChatSearchOpen ? inChatSearchQuery : ''),
                    needsStickers: () => !viewSelectMode && activeDrawer === 'sticker',
                    renderFallbackChatsTab: renderChatsTab,
                    canPatch: () => selectionModeIds.has(pageInfo.conversationId) === viewSelectMode,

                    createHeader: (api) => {
                        const header = el('header', 'yuzi-ln-header is-chat-header'), left = el('div', 'yuzi-ln-header-left'), right = el('div', 'yuzi-ln-header-right');
                        const backBtn = lnIconBtn(LN_ICONS.back(), '返回', () => ctx.popPage(), { 'data-ln-back': '1' });
                        const titleEl = el('h1', 'yuzi-ln-sub-title');
                        let countEl = null;
                        left.append(backBtn, titleEl);
                        right.append(
                            lnIconBtn(LN_ICONS.search(), '搜索聊天记录', () => {
                                inChatSearchOpen = !inChatSearchOpen;
                                if (!inChatSearchOpen) inChatSearchQuery = '';
                                void ctx.render();
                            }, { 'data-ln-inchat-search-btn': '1' }),
                            lnIconBtn(LN_ICONS.phone(), '通话', () => ctx.openCallChoiceSheet(api.view.conv, api.view.stateData, { voiceLabel: '免费语音通话' }), { 'data-ln-call-btn': '1' }),
                            lnIconBtn(LN_ICONS.menu(), '聊天菜单', () => ctx.pushPage({ type: 'chat-menu', conversationId: api.cid }), { 'data-ln-chat-menu': api.cid }),
                        );
                        header.append(left, right);
                        return {
                            el: header,
                            sync: () => {
                                const { conv, isGroup, isTyping, stateData: sd } = api.view;
                                const otherUnread = sd.conversations.filter((c) => c.conversationId !== api.cid).reduce((s, c) => s + effectiveUnread(c), 0);
                                if (otherUnread > 0) {
                                    if (!countEl) {
                                        countEl = el('span', 'yuzi-ln-back-count');
                                        backBtn.append(countEl);
                                    }
                                    countEl.textContent = otherUnread > 99 ? '99+' : String(otherUnread);
                                } else { countEl?.remove(); countEl = null; }
                                titleEl.textContent = isTyping ? '对方正在输入…' : isGroup ? `${conv.title} (${asArray(conv.group?.members).length + 1})` : (conv.remark || conv.formalName || conv.title);
                            },
                        };
                    },

                    createSearchBar: (api) => {
                        let barEl = null, inpEl = null;
                        return {
                            sync: () => {
                                if (inChatSearchOpen) {
                                    if (!barEl) {
                                        barEl = el('div', 'yuzi-ln-inchat-search');
                                        const sBox = el('div', 'yuzi-ln-search-box');
                                        inpEl = el('input', 'yuzi-ln-search-input', { type: 'search', placeholder: '搜索本聊天室消息', value: inChatSearchQuery, 'data-ln-inchat-search-input': '1' });
                                        inpEl.addEventListener('input', () => {
                                            inChatSearchQuery = inpEl.value;
                                            void ctx.render();
                                        });
                                        sBox.append(LN_ICONS.search(), inpEl);
                                        const done = btn('关闭', 'yuzi-ln-search-clear');
                                        done.addEventListener('click', () => {
                                            inChatSearchOpen = false;
                                            inChatSearchQuery = '';
                                            void ctx.render();
                                        });
                                        barEl.append(sBox, done);
                                        api.room.insertBefore(barEl, api.stream);
                                    } else if (inpEl && inpEl.value !== inChatSearchQuery) inpEl.value = inChatSearchQuery;
                                } else if (barEl) { barEl.remove(); barEl = inpEl = null; }
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, convPresence, stateData: sd, selfName, resolvePersonName } = api.view;
                        const selectedSet = selectedMessages.get(api.cid) || new Set();
                        const groupMembers = isGroup ? Math.max(1, asArray(conv.group?.members).length) : 1;
                        const latestNpcSeq = isGroup ? Number.NEGATIVE_INFINITY : getLatestNonSelfMessageSequence(visibleMsgs);
                        let prevDay = '', prevMsg = null;

                        visibleMsgs.forEach((msg) => {
                            const day = storyDayKey(msg.storyTime), dateBreak = Boolean(day && day !== prevDay);
                            if (dateBreak) {
                                api.stream.append(textEl('div', 'yuzi-ln-date-pill', formatDateBadge(msg.storyTime, sd.context.storyTime)));
                                prevDay = day;
                            }
                            if (msg.senderType === 'system' || msg.type === 'system') {
                                api.stream.append(textEl('div', 'yuzi-ln-system-tip', stripCallIdSuffix(asText(msg.content))));
                                prevMsg = null;
                                return;
                            }
                            if (msg.type === 'recalled') {
                                api.stream.append(textEl('div', 'yuzi-ln-system-tip', msg.senderType === 'self' ? '你撤回了一条消息' : `${asText(msg.senderName) || '对方'}撤回了一条消息`));
                                prevMsg = null;
                                return;
                            }

                            const isSelf = msg.senderType === 'self';
                            const isBurstCont = Boolean(!dateBreak && prevMsg && !shouldShowStoryTimeDivider(prevMsg, msg, 180001) && prevMsg.senderType === msg.senderType && prevMsg.senderId === msg.senderId && prevMsg.type !== 'system' && prevMsg.type !== 'recalled');
                            const row = el('div', `yuzi-ln-msg-row${isSelf ? ' is-self' : ''}${isBurstCont ? ' is-burst-cont' : ''}`, { 'data-ln-msg-id': msg.messageId });

                            if (viewSelectMode) {
                                const checked = selectedSet.has(msg.messageId), chk = btn('', `yuzi-ln-msg-check${checked ? ' is-checked' : ''}`);
                                if (checked) chk.append(LN_ICONS.check());
                                chk.addEventListener('click', () => {
                                    checked ? selectedSet.delete(msg.messageId) : selectedSet.add(msg.messageId);
                                    selectedMessages.set(api.cid, selectedSet);
                                    void ctx.render();
                                });
                                row.append(chk);
                            }

                            const senderPerson = isSelf ? null : isGroup ? (asArray(conv.group?.members).find((m) => m.personId === msg.senderId) || { formalName: msg.senderName || '成员', avatarAssetId: msg.senderAvatarAssetId }) : conv;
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

                            const bindMenu = (target) => api.bindLongPress(target, () => openAnchoredMessageMenu(ctx, {
                                conversation: conv, message: msg, anchorEl: target, visibleMessages: visibleMsgs, selfName, resolvePersonName,
                                onQuote: () => {
                                    quoteDrafts.set(api.cid, msg);
                                    return ctx.render();
                                },
                                isBookmarked: isMessageBookmarked(ctx.getScopeId(), msg.messageId, LINE_PLATFORM_ID),
                                onBookmarkToggle: () => {
                                    const res = toggleMessageBookmark(ctx.getScopeId(), {
                                        platform: LINE_PLATFORM_ID, conversationId: api.cid, conversationTitle: conv.remark || conv.formalName || conv.title,
                                        messageId: msg.messageId, senderName: isSelf ? '我' : (msg.senderName || conv.title), content: cleanMessagePreview(msg), storyTime: msg.storyTime,
                                    });
                                    showToast(res.saved ? '已存入 Keep 笔记' : '已移出 Keep 笔记');
                                    return ctx.render();
                                },
                                reactions: LINE_REACTIONS, activeReactions: getMessageReactions(ctx.getScopeId(), msg.messageId),
                                onToggleReaction: (em) => {
                                    toggleMessageReaction(ctx.getScopeId(), msg.messageId, em);
                                    void ctx.render();
                                },
                                icons: { quote: LN_ICONS.reply, copy: LN_ICONS.copy, bookmark: LN_ICONS.keep, edit: LN_ICONS.edit, recall: LN_ICONS.undo, showStory: LN_ICONS.spark, multiStory: LN_ICONS.select, delete: LN_ICONS.trash },
                                labels: { quote: '回复', bookmark: '存入 Keep', unbookmark: '移出 Keep', recall: '收回', recalledToast: '已收回消息', multiStory: '多选给正文' },
                                confirmDelete: false,
                                classes: { layer: 'yuzi-ln-layer', backdrop: 'yuzi-ln-overlay-backdrop', overlay: 'yuzi-ln-msg-overlay', overlayAttr: 'data-ln-msg-overlay', reactionBar: 'yuzi-ln-reaction-bar', reactionBtn: 'yuzi-ln-reaction-btn', reactionAttr: 'data-ln-react', activeReactionBg: 'rgba(6, 199, 85, 0.16)', menu: 'yuzi-ln-msg-menu', item: 'yuzi-ln-msg-menu-btn' },
                                headerSelector: '.yuzi-ln-header', composerSelector: '.yuzi-ln-composer-wrap',
                            }));

                            const bubbleLine = el('div', 'yuzi-ln-bubble-line'), raw = asText(msg.content), callInfo = parseCallBubbleMessage(raw);
                            let node;
                            if (msg.type === 'transfer') {
                                const tr = asObject(msg.transfer), settled = tr.status && tr.status !== 'pending';
                                const card = btn('', `yuzi-ln-pay-bubble${settled ? ' is-settled' : ''}`, { 'data-ln-transfer': msg.messageId });
                                const hd = el('div', 'yuzi-ln-pay-bubble-head');
                                hd.innerHTML = `<span>LINE Pay</span><span>${tr.status === 'accepted' ? '已收款' : tr.status === 'returned' ? '已退还' : '转账'}</span>`;
                                const bd = el('div', 'yuzi-ln-pay-bubble-body');
                                bd.append(textEl('div', 'yuzi-ln-pay-bubble-amount', formatPlatformMoney(tr.amount, tr.currency || '日元', '日元')), textEl('div', 'yuzi-ln-pay-bubble-note', asText(tr.note) || 'LINE Pay 转账'));
                                card.append(hd, bd, textEl('div', 'yuzi-ln-pay-bubble-foot', settled ? '查看详情' : (isSelf ? '等待对方确认' : '点击确认收款')));
                                card.addEventListener('click', () => openTransferDetailSheet(ctx, conv, msg, {
                                    sheetClass: 'yuzi-ln-transfer-sheet', headerClass: 'yuzi-ln-header is-sub', bodyClass: 'yuzi-ln-transfer-sheet-body',
                                    closeIcon: LN_ICONS.close, closeBtnClass: 'yuzi-ln-icon-btn', title: 'LINE Pay 转账详情', defaultCurrency: '日元', defaultNote: 'LINE Pay 转账',
                                    statusLabels: { accepted: '已完成收款', returned: '已退还', pendingIn: '待你确认收款', pendingOut: '等待对方收款' },
                                    moneyStyle: 'font-size:38px;font-weight:800;margin:18px 0 8px;', noteStyle: 'font-size:14px;color:var(--yuzi-ln-text-secondary);',
                                    acceptBtnClass: 'yuzi-ln-primary-btn', acceptLabel: '确认收款', acceptAttr: 'data-ln-accept-transfer', acceptToast: '已收款至 LINE Pay',
                                    returnBtnClass: 'yuzi-ln-search-clear', returnLabel: '退还给对方', returnAttr: 'data-ln-return-transfer',
                                    renderStatusVisual: (status, label) => {
                                        const b = textEl('div', '', label);
                                        b.style.cssText = `padding:5px 14px;border-radius:999px;font-size:13px;font-weight:700;background:${status === 'accepted' ? 'rgba(6,199,85,0.14)' : 'var(--yuzi-ln-pill-bg)'};color:${status === 'accepted' ? 'var(--yuzi-ln-green)' : 'var(--yuzi-ln-text-secondary)'};`;
                                        return [b];
                                    },
                                }));
                                bindMenu(card); node = card;
                            } else if (msg.type === 'voice') {
                                const playing = voiceController.isPlaying(msg.messageId), loading = voiceController.isLoading(msg.messageId);
                                const vw = el('div');
                                vw.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
                                const vb = btn('', `yuzi-ln-bubble yuzi-ln-voice-bubble${playing ? ' is-playing' : ''}${loading ? ' is-voice-loading' : ''}`, { 'data-ln-voice': msg.messageId });
                                const pc = el('span', 'yuzi-ln-voice-play');
                                pc.append(LN_ICONS.play());
                                const bars = el('span', 'yuzi-ln-voice-bars');
                                bars.innerHTML = '<span></span><span></span><span></span><span></span><span></span>';
                                const dur = textEl('span', '', loading ? '合成中…' : voiceDurationLabel(msg));
                                dur.style.fontSize = '12.5px';
                                vb.append(pc, bars, dur);
                                vb.addEventListener('click', () => void voiceController.togglePlay({ conversationId: api.cid, message: msg, onFallbackTranscript: () => {
                                    expandedTranscripts.add(msg.messageId);
                                    void ctx.render();
                                } }));
                                bindMenu(vb);
                                vw.append(vb, buildVoiceTranscriptBtn(expandedTranscripts.has(msg.messageId), () => {
                                    expandedTranscripts.has(msg.messageId) ? expandedTranscripts.delete(msg.messageId) : expandedTranscripts.add(msg.messageId);
                                    void ctx.render();
                                }));
                                node = vw;
                            } else if (msg.type === 'image' || msg.type === 'video') {
                                const isVid = msg.type === 'video';
                                const { wrap, card } = buildMediaBubbleNode(ctx, conv, msg, {
                                    cardClass: 'yuzi-ln-media-card', fallbackClass: 'yuzi-ln-media-placeholder',
                                    fallbackText: `${isVid ? '🎬 ' : '🖼 '}${raw || (isVid ? '视频' : '照片')}`,
                                    cardAttrs: { 'data-ln-media-type': isVid ? 'video' : 'image' }, imggenAttr: isVid ? '' : 'data-ln-imggen', isVideo: isVid,
                                });
                                bindMenu(card); node = wrap;
                            } else if (msg.type === 'sticker') {
                                const sk = asText(msg.stickerAssetId || msg.stickerId);
                                node = sk ? buildStickerBubbleNode(ctx, msg, { wrapClass: 'yuzi-ln-sticker-bubble', imgClass: 'yuzi-ln-sticker-img', fallbackClass: 'yuzi-ln-bubble', attrName: 'data-ln-custom-sticker', stickerKey: sk })
                                    : textEl('div', 'yuzi-ln-bubble', raw || '[表情]', { 'data-ln-sticker-fallback': '1' });
                                bindMenu(node);
                            } else if (raw.startsWith('[位置] ')) {
                                node = buildLocationCardNode(raw.slice(5), { icon: LN_ICONS.location, cardClass: 'yuzi-ln-location-card', infoClass: 'yuzi-ln-location-info', nameClass: 'yuzi-ln-location-name', subClass: 'yuzi-ln-location-sub', mapClass: 'yuzi-ln-location-map', subText: '位置信息', mapFirst: true });
                                bindMenu(node);
                            } else if (callInfo) {
                                node = buildCallBubbleNode(ctx, callInfo, 'data-ln-call-bubble');
                                bindMenu(node);
                            } else {
                                const b = el('div', 'yuzi-ln-bubble');
                                if (msg.quote?.content) {
                                    const qb = el('div', 'yuzi-ln-inline-quote'), qc = el('div', 'yuzi-ln-inline-quote-copy');
                                    qc.append(textEl('span', 'yuzi-ln-inline-quote-who', asText(msg.quote.senderName) || '回复'), textEl('span', 'yuzi-ln-inline-quote-text', stripCallIdSuffix(asText(msg.quote.content))));
                                    qb.append(renderAvatar({ formalName: msg.quote.senderName || '对方' }, 'is-quote'), qc);
                                    b.append(qb);
                                }
                                b.append(textEl('div', '', stripCallIdSuffix(raw)));
                                bindMenu(b);
                                node = b;
                            }

                            const meta = el('div', 'yuzi-ln-msg-meta');
                            if (isSelf) {
                                const rec = isGroup ? { showReadLabel: true, label: `已读 ${groupMembers}` } : getSelfMessageReceiptState(LINE_PLATFORM_ID, msg, convPresence, latestNpcSeq);
                                if (rec.showReadLabel) meta.append(textEl('span', 'yuzi-ln-read-receipt', rec.label || '已读'));
                            }
                            meta.append(textEl('span', '', formatClock(msg.storyTime)));
                            bubbleLine.append(node, meta); stack.append(bubbleLine);
                            if (msg.type === 'voice' && expandedTranscripts.has(msg.messageId)) stack.append(textEl('div', 'yuzi-ln-voice-transcript', parseQQVoiceText(msg.content).displayText));
                            const reacts = getMessageReactions(ctx.getScopeId(), msg.messageId);
                            if (reacts.length) {
                                const rb = el('div', 'yuzi-ln-reactions');
                                reacts.forEach((em) => {
                                    const ch = btn(`${em} 1`, 'yuzi-ln-reaction-chip is-mine');
                                    ch.addEventListener('click', () => {
                                        toggleMessageReaction(ctx.getScopeId(), msg.messageId, em);
                                        void ctx.render();
                                    });
                                    rb.append(ch);
                                });
                                stack.append(rb);
                            }
                            row.append(stack); api.stream.append(row); prevMsg = msg;
                        });
                    },

                    createComposer: (api) => {
                        const composerWrap = el('div', 'yuzi-ln-composer-wrap', { 'data-phone-bottom-bar': '' });
                        let inputNode = null, composerRow = null, toolsSlot = null, rightSlot = null;
                        let quoteEl = null, drawerEl = null, curQuoteKey = '', viewDrawer = '', viewStkVer = -1, lastToolsKey = '', lastRightKey = '';
                        const clearInput = () => {
                            drafts.delete(api.cid);
                            inputNode.value = '';
                            toolsExpandedWhileTyping = false;
                            ctx.composerAutoHeight.schedule(inputNode);
                            syncChrome();
                        };
                        const batchCtrl = createBatchSendButton(ctx, api, {
                            attrs: { 'data-ln-batch-send': '1' },
                            getQuoteMessageId: () => quoteDrafts.get(api.cid)?.messageId || '',
                            getDraftText: () => inputNode?.value || '',
                            onDraftSaved: () => {
                                clearInput();
                                quoteDrafts.delete(api.cid);
                                quoteEl?.remove();
                                quoteEl = null;
                                curQuoteKey = '';
                            },
                        });
                        const stopBtn = createStopGenButton(ctx, api, { label: '', icon: LN_ICONS.stopSquare, className: 'yuzi-ln-send-plane is-stop', attrs: { 'aria-label': '停止生成', 'data-ln-stop': '1' } });

                        const submitInput = () => {
                            if (!inputNode || !api.view.canSend) return;
                            const raw = inputNode.value;
                            clearInput();
                            void api.submitText(raw, { drafts, quoteMap: quoteDrafts }).catch((err) => {
                                drafts.set(api.cid, raw);
                                inputNode.value = raw;
                                ctx.composerAutoHeight.schedule(inputNode);
                                syncChrome();
                                ctx.reportError(err);
                            });
                        };

                        const syncChrome = () => {
                            if (!inputNode || !toolsSlot || !rightSlot) return;
                            const hasText = asText(inputNode.value).length > 0;
                            const tKey = (hasText && !toolsExpandedWhileTyping) ? 'collapsed' : 'expanded';
                            if (tKey !== lastToolsKey) {
                                lastToolsKey = tKey; toolsSlot.replaceChildren();
                                if (tKey === 'collapsed') {
                                    toolsSlot.append(lnIconBtn(LN_ICONS.chevronRight(), '展开工具栏', () => {
                                        toolsExpandedWhileTyping = true;
                                        syncChrome();
                                    }, { 'data-ln-expand-tools': '1' }, 'yuzi-ln-tool-btn'));
                                } else {
                                    toolsSlot.append(
                                        lnIconBtn(LN_ICONS.plus(), '更多功能', () => {
                                            const next = activeDrawer === 'plus' ? '' : 'plus';
                                            if (next && !activeDrawer) animateDrawerNext = true;
                                            activeDrawer = next;
                                            void ctx.render();
                                        }, { 'data-ln-drawer-toggle': '1' }, 'yuzi-ln-tool-btn'),
                                        lnIconBtn(LN_ICONS.camera(), '相机', () => openSendMedia(api.view.conv, 'video'), {}, 'yuzi-ln-tool-btn'),
                                        lnIconBtn(LN_ICONS.gallery(), '相册', () => openSendMedia(api.view.conv, 'image'), {}, 'yuzi-ln-tool-btn'),
                                    );
                                }
                            }
                            const { isRunning, batchMode, canSend } = api.view;
                            const rKey = isRunning ? 'stop' : (batchMode && canSend) ? (hasText ? 'batch-text' : 'batch-mic') : (hasText && canSend) ? 'send' : 'mic';
                            if (rKey !== lastRightKey) {
                                lastRightKey = rKey; rightSlot.replaceChildren();
                                const mkMic = () => lnIconBtn(LN_ICONS.mic(), '语音消息', () => openSendVoice(api.view.conv), { 'data-ln-mic': '1' }, 'yuzi-ln-tool-btn');
                                if (rKey === 'stop') rightSlot.append(stopBtn);
                                else if (rKey === 'batch-text' || rKey === 'batch-mic') {
                                    rightSlot.append(rKey === 'batch-text' ? lnIconBtn(LN_ICONS.sendPlane(), '暂存发送', submitInput, { 'data-ln-send': '1' }, 'yuzi-ln-send-plane') : mkMic(), batchCtrl.button);
                                } else if (rKey === 'send') rightSlot.append(lnIconBtn(LN_ICONS.sendPlane(), '发送', submitInput, { 'data-ln-send': '1' }, 'yuzi-ln-send-plane'));
                                else rightSlot.append(mkMic());
                            }
                        };

                        if (!viewSelectMode) {
                            composerRow = el('div', 'yuzi-ln-composer-row');
                            toolsSlot = el('div', 'yuzi-ln-composer-tools');
                            const pill = el('div', 'yuzi-ln-input-pill');
                            inputNode = api.wireTextarea(el('textarea', 'yuzi-ln-input', { rows: '1', 'aria-label': 'LINE 消息输入框', 'data-ln-input': '1' }), {
                                drafts, onSubmit: submitInput,
                                onInputExtra: () => {
                                    if (!asText(inputNode.value)) toolsExpandedWhileTyping = false;
                                    syncChrome();
                                },
                            });
                            pill.append(inputNode, lnIconBtn(LN_ICONS.smiley(), '表情包', () => {
                                const n = activeDrawer === 'sticker' ? '' : 'sticker';
                                if (n && !activeDrawer) animateDrawerNext = true;
                                activeDrawer = n;
                                void ctx.render();
                            }, { 'data-ln-emoji-toggle': '1' }, 'yuzi-ln-inline-emoji'));
                            rightSlot = el('div');
                            rightSlot.style.cssText = 'display:inline-flex;align-items:center;gap:4px;flex-shrink:0;';
                            composerRow.append(toolsSlot, pill, rightSlot);
                            composerWrap.append(composerRow);
                        }

                        return {
                            el: composerWrap, getInput: () => inputNode,
                            sync: (stickersList) => {
                                if (viewSelectMode) {
                                    const set = selectedMessages.get(api.cid) || new Set();
                                    const exitSel = () => {
                                        selectionModeIds.delete(api.cid);
                                        selectedMessages.delete(api.cid);
                                    };
                                    const sb = el('div', 'yuzi-ln-select-bar');
                                    const cB = btn('取消', 'yuzi-ln-search-clear');
                                    cB.addEventListener('click', () => {
                                        exitSel();
                                        void ctx.render();
                                    });
                                    const r5 = btn('近5条', 'yuzi-ln-search-clear', { 'data-ln-sel-recent5': '1' });
                                    r5.addEventListener('click', () => {
                                        set.clear();
                                        api.getVisibleMessages()
                                            .filter((m) => m && !m.deleted && m.type !== 'recalled')
                                            .slice(-5)
                                            .forEach((m) => set.add(m.messageId));
                                        selectedMessages.set(api.cid, set);
                                        void ctx.render();
                                    });
                                    const sh = btn('给正文看', 'yuzi-ln-search-clear', { 'data-ln-sel-show-story': '1' });
                                    sh.disabled = set.size === 0;
                                    sh.addEventListener('click', async () => {
                                        const chosen = api.getVisibleMessages().filter((m) => set.has(m.messageId));
                                        if (!chosen.length) return;
                                        await showChatMessagesToStory({
                                            platform: LINE_PLATFORM_ID, conversation: api.view.conv, messages: chosen,
                                            selfName: api.view.selfName, scopeId: ctx.getScopeId(),
                                            resolvePersonName: api.view.resolvePersonName, onToast: showToast,
                                        });
                                        exitSel();
                                        void ctx.render();
                                    });
                                    const dl = btn('删除', 'yuzi-ln-search-clear');
                                    dl.style.color = 'var(--yuzi-ln-red)';
                                    dl.addEventListener('click', async () => {
                                        if (!set.size) return;
                                        const r = await session.deleteMessages(api.cid, [...set]);
                                        if (!r?.ok) {
                                            showToast(r?.error?.message || '删除失败');
                                            return;
                                        }
                                        exitSel();
                                        await ctx.reloadChat(api.cid, { retain: true });
                                    });
                                    const info = textEl('span', '', `已选 ${set.size} 条`);
                                    info.style.fontSize = '13.5px';
                                    sb.append(cB, info, r5, sh, dl);
                                    composerWrap.replaceChildren(sb);
                                    return;
                                }
                                const q = quoteDrafts.get(api.cid) || null, qk = q ? `${q.messageId}:${asText(q.senderName)}:${cleanMessagePreview(q)}` : '';
                                if (qk !== curQuoteKey) {
                                    curQuoteKey = qk; quoteEl?.remove(); quoteEl = null;
                                    if (q) {
                                        quoteEl = el('div', 'yuzi-ln-quote-preview');
                                        const qc = el('div', 'yuzi-ln-quote-preview-copy');
                                        qc.append(textEl('div', 'yuzi-ln-quote-preview-who', `回复 ${q.senderName || api.view.conv.title}`), textEl('div', 'yuzi-ln-quote-preview-txt', cleanMessagePreview(q)));
                                        quoteEl.append(qc, lnIconBtn(LN_ICONS.close(), '', () => {
                                            quoteDrafts.delete(api.cid);
                                            void ctx.render();
                                        }));
                                        composerWrap.insertBefore(quoteEl, composerRow);
                                    }
                                }
                                inputNode.disabled = !api.view.canSend;
                                inputNode.setAttribute('placeholder', api.view.canSend ? (api.view.batchMode ? 'Aa（批量模式：回车暂存）' : 'Aa') : '当前会话只读');
                                const nextDraft = drafts.get(api.cid) || '';
                                if (inputNode.value !== nextDraft) {
                                    inputNode.value = nextDraft;
                                    ctx.composerAutoHeight.schedule(inputNode);
                                }
                                syncChrome();

                                const stkDirty = activeDrawer === 'sticker' && (viewDrawer !== 'sticker' || viewStkVer !== stickerVersion);
                                if (activeDrawer !== viewDrawer || stkDirty) {
                                    drawerEl?.remove();
                                    drawerEl = null;
                                    viewDrawer = activeDrawer;
                                    const dCls = `yuzi-ln-drawer${animateDrawerNext ? ' is-animating' : ''}`;
                                    animateDrawerNext = false;
                                    if (activeDrawer === 'plus') {
                                        const d = el('div', dCls, { 'data-ln-plus-drawer': '1' });
                                        d.append(buildAttachTileGrid({
                                            gridClass: 'yuzi-ln-plus-grid', itemClass: 'yuzi-ln-plus-tile', iconWrapClass: 'yuzi-ln-plus-circle', attrName: 'data-ln-tile',
                                            tiles: [
                                                { label: '照片', icon: LN_ICONS.gallery, onClick: () => openSendMedia(api.view.conv, 'image') },
                                                { label: '相机', icon: LN_ICONS.camera, onClick: () => openSendMedia(api.view.conv, 'video') },
                                                { label: '通话', icon: LN_ICONS.phone, onClick: () => {
                                                    activeDrawer = '';
                                                    if (!ctx.openCallChoiceSheet(api.view.conv, api.view.stateData, { voiceLabel: '免费语音通话' })) void ctx.render();
                                                } },
                                                { label: '位置', icon: LN_ICONS.location, onClick: () => openSendLocation(api.view.conv) },
                                                { label: '转账', icon: LN_ICONS.transfer, onClick: () => openTransfer(api.view.conv) },
                                                { label: '语音消息', icon: LN_ICONS.mic, onClick: () => openSendVoice(api.view.conv) },
                                                { label: 'Keep', icon: LN_ICONS.keep, onClick: () => {
                                                    activeDrawer = '';
                                                    ctx.pushPage({ type: 'keep' });
                                                } },
                                                { label: '请求回复', icon: LN_ICONS.refresh, onClick: async () => {
                                                    activeDrawer = '';
                                                    await api.triggerRetry();
                                                } },
                                            ],
                                        }));
                                        drawerEl = d; composerWrap.append(d);
                                    } else if (activeDrawer === 'sticker') {
                                        viewStkVer = stickerVersion;
                                        drawerEl = buildInlineStickerDrawer(ctx, api.view.conv, stickersList, {
                                            drawerClass: dCls, drawerAttrs: { 'data-ln-emoji-drawer': '1', 'data-ln-sticker-drawer': '1' },
                                            gridClass: 'yuzi-ln-sticker-grid', cellClass: 'yuzi-ln-sticker-pick', sendAttr: 'data-ln-send-custom-sticker',
                                            manageBtnClass: 'yuzi-ln-search-clear', manageBtnStyle: 'color:var(--yuzi-ln-green);font-weight:600;', manageBtnAttr: 'data-ln-open-custom-stickers',
                                            addTileAttr: 'data-ln-sticker-manage-tile', addTileIcon: LN_ICONS.plus,
                                            onOpenManage: () => ctx.openStickerSheet(api.view.conv, { onSent: async () => {
                                                activeDrawer = '';
                                                await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                            }, onChanged: () => {
                                                stickerVersion += 1;
                                                void ctx.render();
                                            } }),
                                            onSent: async () => {
                                                activeDrawer = '';
                                                await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                            },
                                        });
                                        composerWrap.append(drawerEl);
                                    }
                                }
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGES ----------
            async function renderChatMenuPage(token, pageInfo, stateData) {
                const conv = stateData.conversations.find((c) => c.conversationId === pageInfo.conversationId);
                if (!conv) { ctx.pageStack.pop(); return renderChatsTab(stateData); }
                const isGroup = conv.kind === 'group';
                let person = null;
                if (!isGroup && conv.personId && typeof facade.query.person === 'function') {
                    try {
                        const r = await facade.query.person({ personId: conv.personId });
                        if (r?.ok) person = r.person;
                    } catch {}
                }
                if (!ctx.isActive(token)) return document.createDocumentFragment();

                const frag = document.createDocumentFragment();
                frag.append(renderSubHeader(isGroup ? '群聊菜单' : '聊天室菜单'));
                const body = ctx.createScrollBody('is-grouped'), qRow = el('section', 'yuzi-ln-menu-quick-row');
                const { muted, pinned } = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                [
                    [muted ? '已静音' : '消息免打扰', muted, muted ? LN_ICONS.bellOff : LN_ICONS.bell, () => ctx.toggleMutePref(conv.conversationId, !muted)],
                    [pinned ? '已置顶' : '置顶聊天', pinned, LN_ICONS.pin, () => ctx.togglePinPref(conv.conversationId, !pinned)],
                    isGroup ? ['群聊管理', false, LN_ICONS.users, () => ctx.openGroupManage(conv, stateData)] : ['免费通话', false, LN_ICONS.phone, () => ctx.openCallChoiceSheet(conv, stateData, { voiceLabel: '免费语音通话' })],
                    ['搜索消息', false, LN_ICONS.search, () => {
                        inChatSearchOpen = true;
                        ctx.popPage();
                    }],
                ].forEach(([label, act, icon, fn]) => {
                    const b = btn('', 'yuzi-ln-menu-quick-btn'), ic = el('span', `yuzi-ln-menu-quick-icon${act ? ' is-active' : ''}`);
                    ic.append(icon());
                    b.append(ic, textEl('span', '', label));
                    b.addEventListener('click', fn);
                    qRow.append(b);
                });

                const g1 = el('section', 'yuzi-ln-cell-group');
                if (!isGroup) {
                    g1.append(
                        lnCell('更换对方头像', { trailing: renderAvatar(conv, 'is-mini'), attrs: { 'data-ln-edit-friend-avatar': conv.conversationId }, onClick: () => ctx.openProfileMediaSheet({ title: `更换「${conv.remark || conv.formalName || conv.title}」的头像`, owner: 'private', conversationId: conv.conversationId, fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar', currentAssetId: resolvePlatformAvatarAssetId(conv, LINE_PLATFORM_ID), currentUrl: conv.avatarUrl, hasOverride: hasPlatformAvatarOverride(conv, LINE_PLATFORM_ID) }) }),
                        lnCell('好友备注名', { value: conv.remark || '未设置', onClick: () => ctx.openRemarkPrompt(conv, { title: '设置备注名' }) }),
                    );
                    if (conv.personId) {
                        const vid = asText(person?.voiceId || conv.voiceId), v = person?.voice || conv.voice || null;
                        g1.append(lnCell('联系人音色（Fish Audio）', { value: v?.name || (vid ? '已配置' : '未配置'), attrs: { 'data-ln-contact-voice': conv.personId }, onClick: () => void ctx.openContactVoice(conv.personId, vid, v) }));
                    }
                } else {
                    g1.append(lnCell('群聊管理', { value: `${asArray(conv.group?.memberIds).length + (conv.group?.selfExited ? 0 : 1)} 人`, attrs: { 'data-ln-group-manage': conv.conversationId }, onClick: () => ctx.openGroupManage(conv, stateData) }));
                }
                const bgId = asText(conv.backgroundAssetId), bgThumb = bgId ? el('span', 'yuzi-ln-bg-thumb') : null;
                if (bgThumb) mediaCache.bindMediaImage(bgThumb, { assetId: bgId, alt: '' });
                const wbOn = stateData.globalSettings?.worldbook?.enabled === true;
                g1.append(
                    lnCell('设置当前聊天壁纸', { trailing: bgThumb, value: bgThumb ? null : '经典天蓝', attrs: { 'data-ln-edit-chat-bg': conv.conversationId }, onClick: () => ctx.openProfileMediaSheet({ title: '设置当前聊天壁纸', owner: isGroup ? 'group' : 'private', conversationId: conv.conversationId, fieldName: 'backgroundAssetId', mediaKind: 'background', library: 'chat-background', currentAssetId: conv.backgroundAssetId }) }),
                    lnCell('LINE 主题色', { value: currentThemeLabel(ctx.getScopeId()), attrs: { 'data-ln-chat-theme': '1' }, onClick: () => ctx.pushPage({ type: 'themes' }) }),
                    lnCell('单会话世界书配置', { value: !wbOn ? '全局未开' : (conv.injection?.enabled === true ? '已开启' : '已关闭'), attrs: { 'data-ln-worldbook-config': conv.conversationId }, onClick: () => ctx.openWorldbook(conv, stateData) }),
                    lnCell('所属通讯软件', { value: 'LINE（可迁移）', onClick: () => ctx.openMigrate(conv) }),
                );
                const g2 = el('section', 'yuzi-ln-cell-group');
                g2.append(lnCell(isGroup ? '清空群聊记录' : '删除聊天室', { arrow: false, danger: true, attrs: { 'data-ln-delete-conv': conv.conversationId }, onClick: () => ctx.confirmDeleteConv(conv, { resetStack: true, onDeleted: (id) => {
                    drafts.delete(id);
                    quoteDrafts.delete(id);
                } }) }));
                body.append(qRow, g1, g2); frag.append(body);
                return frag;
            }

            return {
                renderTab: (_tok, tab, sd) => (tab === 'home' ? renderHomeTab(sd) : tab === 'voom' ? renderVoomTab(sd) : tab === 'wallet' ? renderWalletTab(sd) : renderChatsTab(sd)),
                renderPage: async (tok, page, sd) => {
                    if (page.type === 'chat') return renderChatPage(tok, page, sd);
                    if (page.type === 'chat-menu') return renderChatMenuPage(tok, page, sd);
                    if (page.type === 'me-edit') {
                        const frag = document.createDocumentFragment();
                        frag.append(renderSubHeader('个人资料'));
                        const body = ctx.createScrollBody('is-grouped'), { selfName, entity: selfEntity } = buildSelfEntity(sd), g = el('section', 'yuzi-ln-cell-group');
                        g.append(
                            lnCell('头像', { trailing: renderAvatar(selfEntity, 'is-friend'), attrs: { 'data-ln-edit-self-avatar': '1' }, onClick: () => ctx.openProfileMediaSheet({ title: '更换我的 LINE 头像', owner: 'current', fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar', currentAssetId: resolvePlatformAvatarAssetId(sd.selfProfile, LINE_PLATFORM_ID), currentUrl: sd.context.user?.avatar, hasOverride: hasPlatformAvatarOverride(sd.selfProfile, LINE_PLATFORM_ID) }) }),
                            lnCell('姓名', { value: selfName, arrow: false }),
                            lnCell('LINE ID', { value: lineIdFor(selfName, 'self'), arrow: false }),
                            lnCell('状态消息', { value: selfStatus || sd.selfProfile.signature || '未设置', onClick: openStatusDialog }),
                        );
                        body.append(g); frag.append(body); return frag;
                    }
                    if (page.type === 'settings') {
                        const frag = document.createDocumentFragment();
                        frag.append(renderSubHeader('设置'));
                        const body = ctx.createScrollBody('is-grouped'), g = el('section', 'yuzi-ln-cell-group');
                        g.append(
                            lnCell('前往 QQ、微信设置', { attrs: { 'data-ln-open-comm-settings': '1' }, onClick: () => openSettingsEntry('comm') }),
                            lnCell('LINE 主题配色', { value: currentThemeLabel(ctx.getScopeId()), attrs: { 'data-ln-settings-theme': '1' }, onClick: () => ctx.pushPage({ type: 'themes' }) }),
                        );
                        const tip = textEl('div', 'yuzi-ln-empty', 'AI 接口、主动消息、拟真节奏、世界书注入与图片表情库已统一收拢至手机「设置 → QQ、微信设置」，五端共用、改一处即同步。');
                        tip.style.padding = '18px 16px';
                        body.append(g, tip);
                        frag.append(body);
                        return frag;
                    }
                    if (page.type === 'keep') {
                        const addB = btn('记一条', 'yuzi-ln-search-clear', { 'data-ln-keep-add': '1' });
                        addB.addEventListener('click', () => modalKit.openPromptDialog({
                            title: '新建 Keep 随手记',
                            placeholder: '写下随手备忘存入 Keep…',
                            confirmText: '保存',
                            multiline: true,
                            onConfirm: (v) => {
                                if (!v) { showToast('请输入内容'); return true; }
                                addKeepMemo(ctx.getScopeId(), v, LINE_PLATFORM_ID);
                                showToast('已保存到 Keep 笔记');
                                void ctx.render();
                                return false;
                            },
                        }));
                        return renderPlatformBookmarksPage(ctx, {
                            header: renderSubHeader('Keep 笔记', addB),
                            bodyExtraClass: 'is-grouped',
                            emptyClass: 'yuzi-ln-empty',
                            emptyText: 'Keep 笔记暂无收藏内容\n长按聊天消息选「存入 Keep 笔记」，或点右上角新建随手记',
                            itemAttr: 'data-ln-keep-id',
                            delClass: 'yuzi-ln-search-clear',
                        });
                    }
                    if (page.type === 'themes') {
                        const frag = document.createDocumentFragment();
                        frag.append(renderSubHeader('主题小铺'));
                        const body = ctx.createScrollBody('is-grouped'), activeT = getLineThemeId(ctx.getScopeId()), g = el('section', 'yuzi-ln-cell-group');
                        LINE_THEME_PRESETS.forEach((pr) => {
                            const sw = el('span');
                            sw.style.cssText = `display:inline-block;width:24px;height:24px;border-radius:8px;background:${pr.canvasBg};border:2px solid ${pr.accent};margin-right:10px;flex-shrink:0;`;
                            g.append(lnCell(pr.label, { leading: sw, value: activeT === pr.id ? '使用中 ✓' : '套用', arrow: false, attrs: { 'data-ln-theme-pick': pr.id }, onClick: () => {
                                setLineThemeId(ctx.getScopeId(), pr.id);
                                showToast(`已切换 LINE 主题：${pr.label}`);
                                void ctx.render();
                            } }));
                        });
                        body.append(g); frag.append(body); return frag;
                    }
                    if (page.type === 'notifications') {
                        const frag = document.createDocumentFragment();
                        frag.append(renderSubHeader('通知'));
                        const body = ctx.createScrollBody('is-grouped'), events = [];
                        sd.conversations.forEach((c) => {
                            const u = effectiveUnread(c), pv = session.formatCleanPreview(c, ctx.getScopeId()), who = c.remark || c.formalName || c.title;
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
                        frag.append(body); return frag;
                    }
                    if (page.type === 'stickers') {
                        const mb = btn('上传/管理', 'yuzi-ln-search-clear', { 'data-ln-stickers-manage': '1' });
                        mb.style.color = 'var(--yuzi-ln-green)';
                        mb.addEventListener('click', () => void openPlatformStickerSheet({ facade, container: ctx.getRoot(), onSendSticker: () => showToast('请在聊天室中发送该表情'), onChanged: () => {
                            stickerVersion += 1;
                            mediaCache.invalidateStickers();
                            void ctx.render();
                        }, onToast: showToast }));
                        const frag = document.createDocumentFragment();
                        frag.append(renderSubHeader('贴图小铺', mb));
                        const body = ctx.createScrollBody('is-grouped'), stickers = asArray((await facade.query.stickers?.())?.stickers);
                        if (!stickers.length) body.append(textEl('div', 'yuzi-ln-empty', '暂无自定义表情\n点击右上角「上传/管理」添加表情包，五端共用'));
                        else {
                            const w = el('section', 'yuzi-ln-cell-group'), g = el('div', 'yuzi-ln-library-grid');
                            w.style.padding = '14px';
                            g.style.maxBlockSize = 'none';
                            stickers.forEach((st) => {
                                const lbl = asText(st.description) || '表情', cell = el('div', 'yuzi-ln-library-item is-square', { title: lbl });
                                cell.append(textEl('span', 'yuzi-pf-sticker-label', lbl));
                                mediaCache.bindStickerImage(cell, { stickerId: st.stickerId, imgClass: 'yuzi-pf-sticker-img', alt: lbl });
                                g.append(cell);
                            });
                            w.append(g); body.append(w);
                        }
                        frag.append(body); return frag;
                    }
                    return renderChatsTab(sd);
                },
            };
        },
    });
}
