import { KAKAOTALK_PLATFORM_ID, normalizeMessagingPlatform } from '../platforms.js';
import { formatMessageSnippet, stripCallIdSuffix } from './platform-chat-core.js';
import { composerAction } from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import { getConvPrefs } from '../storage/ux-state-store.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { showSettingsActionSheet } from '../../settings-app/ui/settings-layer.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';
import { formatPlatformMoney } from './currency-utils.js';
import {
    asArray, asObject, asText, btn, createPlatformDialogUi, el, formatClockFallback,
    formatStoryTimeDivider, hashSeed, parseStoryTime, storyDayStart, svgIcon as baseSvgIcon,
} from './platform-shell-kit.js';
import {
    buildActionTiles, buildFilterPillBar, buildSelfEntity, createPlatformAppEngine,
    createPlatformIcons, createPlatformSettingsRows, filterChatConversations, frag,
    getGroupMemberCount, iconBtn, makeCellRow, makeGroupSection, openPlatformCoverProfileSheet,
    openWallpaperPresetSheet, renderSwipeableChatList, textEl,
} from './platform-app-engine.js';
import {
    appendSpecialMessageRow, buildInlineQuoteNode, buildInlineStickerDrawer,
    buildInlineTransferActions, buildMessageReactionsNode, computeMessageCluster,
    createPlatformChatRoom, getVoiceBubbleState, renderCommonMessageBody, resolveMessageSender,
    resolveTransferView, syncCountBadge,
} from './platform-chat-room.js';

const KT_UI = createPlatformDialogUi('kt', {
    actionSheetClass: 'yuzi-kt-sheet-card',
    actionSheetTitleClass: 'yuzi-kt-sheet-title',
    actionSheetBtnClass: 'yuzi-kt-sheet-btn',
    modalBackdropClass: 'yuzi-kt-dialog-backdrop',
    dialogPrimaryClass: 'is-primary',
    pickLocalLabel: '从本地相册上传',
    pickLibraryLabel: '从图片资料库选择',
});
const KT_GIFT_PRESETS = Object.freeze([
    { emoji: '☕', name: '星巴克冰美式兑换券', note: '提提神，别太累啦' },
    { emoji: '🍰', name: '圣水洞草莓提拉米苏礼券', note: '甜一点，心情会变好' },
    { emoji: '💐', name: '法式香槟玫瑰花束', note: '送给今天的你' },
    { emoji: '🧴', name: 'Jo Malone 护手霜礼盒', note: '随手给你挑的小礼物' },
    { emoji: '🍨', name: '哈根达斯双球兑换券', note: '降温解暑必备' },
    { emoji: '🎂', name: '限定纪念日奶油蛋糕', note: '值得庆祝的日子！' },
]);
const AVATAR_PALETTE = ['#2A9D8F', '#5E60CE', '#E76F51', '#3A86FF', '#F4A261', '#EC4899', '#06A77D'];
const KT_REACTIONS = Object.freeze(['❤️', '👍', '😆', '😮', '😢', '✅']);
const KT_BG_PRESETS = Object.freeze([
    { id: 'slate', label: '经典雾霾蓝（默认）', cls: '' },
    { id: 'sky', label: '晴空淡蓝', cls: 'is-bg-sky' },
    { id: 'lilac', label: '首尔香芋紫', cls: 'is-bg-lilac' },
]);
const KT_MUSIC_PRESETS = Object.freeze(['Ditto - NewJeans', 'Love wins all - IU', 'Supernova - aespa', 'APT. - ROSÉ', 'Spring Day - BTS']);
const KT_COVER_GRADS = Object.freeze([
    'linear-gradient(160deg, #1E3A5F 0%, #4A6FA5 52%, #9AB8D3 100%)',
    'linear-gradient(160deg, #3D2C5E 0%, #77567A 52%, #C47AC0 100%)',
    'linear-gradient(160deg, #1B4332 0%, #40916C 55%, #95D5B2 100%)',
]);

const svgIcon = (paths, opts = {}) => baseSvgIcon(paths, { strokeWidth: '1.9', ...opts });
const KT_ICONS = createPlatformIcons({
    tabFriends: (a) => svgIcon([{ tag: 'circle', cx: '12', cy: '8', r: '3.6', fill: a ? 'currentColor' : 'none' }, { d: 'M5 19.6c1-3.6 3.5-5.4 7-5.4s6 1.8 7 5.4', fill: a ? 'currentColor' : 'none' }]),
    tabChats: (a) => svgIcon([{ d: 'M12 4.2C7.1 4.2 3.2 7.2 3.2 11c0 2.3 1.5 4.4 3.8 5.6l-.8 3.2 3.5-2.1c.7.15 1.5.22 2.3.22 4.9 0 8.8-3 8.8-6.92S16.9 4.2 12 4.2Z', fill: a ? 'currentColor' : 'none' }]),
    tabOpenChat: (a) => svgIcon([{ d: 'M9.5 4.8C5.6 4.8 2.6 7.3 2.6 10.4c0 1.8 1 3.3 2.5 4.3l-.6 2.4 2.7-1.3c.7.18 1.5.28 2.3.28 3.9 0 6.9-2.5 6.9-5.68S13.4 4.8 9.5 4.8Z', fill: a ? 'currentColor' : 'none' }, { d: 'M16.5 10.2c2.8.5 4.9 2.3 4.9 4.6 0 1.4-.7 2.6-1.9 3.4l.5 2-2.1-1c-.6.15-1.3.22-2 .22-2.2 0-4.1-.9-5-2.2', fill: a ? 'currentColor' : 'none' }]),
    tabShop: (a) => svgIcon([{ d: 'M5.5 8.5h13l-1 11.2a1.5 1.5 0 0 1-1.5 1.3H8a1.5 1.5 0 0 1-1.5-1.3l-1-11.2Z', fill: a ? 'currentColor' : 'none' }, { d: 'M8.8 8.5V6.8a3.2 3.2 0 0 1 6.4 0v1.7' }]),
    tabMore: () => svgIcon([{ tag: 'circle', cx: '5.5', cy: '12', r: '1.7', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '12', cy: '12', r: '1.7', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '18.5', cy: '12', r: '1.7', fill: 'currentColor', stroke: 'none' }]),
    sendUp: () => svgIcon([{ d: 'M12 18.5V6M6.5 11.5 12 6l5.5 5.5' }], { strokeWidth: '2.3' }),
    stop: () => svgIcon([{ tag: 'rect', x: '7', y: '7', width: '10', height: '10', rx: '2', fill: 'currentColor', stroke: 'none' }]),
    gift: () => svgIcon([{ tag: 'rect', x: '4', y: '10', width: '16', height: '10', rx: '2' }, { d: 'M12 10v10M4 10h16M7.5 10C6 10 5.5 7 8 7c2 0 4 3 4 3s2-3 4-3c2.5 0 2 3 .5 3' }]),
    calendar: () => svgIcon([{ tag: 'rect', x: '4', y: '5.5', width: '16', height: '14.5', rx: '2.2' }, { d: 'M8 3.5v3.5M16 3.5v3.5M4 10h16' }]),
    chat: () => svgIcon([{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5Z' }]),
    shareStory: () => svgIcon([{ tag: 'rect', x: '6', y: '3.5', width: '12', height: '17', rx: '2.2' }, { d: 'M10 17h4M9.5 8.5h5M9.5 11.5h3.5' }]),
    multiSelect: () => svgIcon([{ d: 'M4.5 7.5 6.3 9.3 9.5 6M12.5 7.5h7M4.5 12.5 6.3 14.3 9.5 11M12.5 12.5h7M4.5 17.5 6.3 19.3 9.5 16M12.5 17.5h7' }]),
    tailLeft: () => svgIcon([{ d: 'M9 0H1c3.2 2.4 5.8 6.4 8 12V0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 9 12' }),
    tailRight: () => svgIcon([{ d: 'M0 0h8c-3.2 2.4-5.8 6.4-8 12V0Z', fill: 'currentColor', stroke: 'none' }], { viewBox: '0 0 9 12' }),
}, '1.9');

const KT_TABS = Object.freeze([
    { id: 'friends', label: '好友', icon: KT_ICONS.tabFriends, inert: false },
    { id: 'chats', label: '聊天', icon: KT_ICONS.tabChats, badge: 'unread', inert: false },
    { id: 'openchat', label: '开放聊天', icon: KT_ICONS.tabOpenChat, inert: true },
    { id: 'shop', label: '购物', icon: KT_ICONS.tabShop, inert: true },
    { id: 'more', label: '更多', icon: KT_ICONS.tabMore, inert: false },
]);
const ktCell = (label, value, onClick, { danger = false, attrs = {} } = {}) => makeCellRow({
    cellClass: 'yuzi-kt-cell', labelClass: 'yuzi-kt-cell-label', valueClass: 'yuzi-kt-cell-val',
    label, value: value || null, arrow: false, danger, attrs, onClick,
});
const ktGroup = (...rows) => makeGroupSection('yuzi-kt-card-group', ...rows);

const makeMusicPill = (track) => {
    const p = el('span', 'yuzi-kt-music-pill');
    p.append(textEl('span', '', '▶'), document.createTextNode(` ${track.split(' - ')[0]}`));
    return p;
};

const KT_NON_TEXT_TYPES = new Set(['voice', 'transfer', 'image', 'video', 'sticker']);

function parseKtGiftMessage(msg) {
    if (!msg || KT_NON_TEXT_TYPES.has(msg.type)) return null;
    const m = /^\[礼物\]\s*([^|]+)\|([^|]+)(?:\|(.*))?$/u.exec(String(msg.content ?? '').trim());
    return m ? { emoji: m[1].trim() || '🎁', title: m[2].trim(), note: (m[3] || '').trim() } : null;
}

function isVisibleConversation(c) {
    if (!c || c.assistantCharacterId || normalizeMessagingPlatform(c.platform) !== KAKAOTALK_PLATFORM_ID) return false;
    return c.kind === 'group' ? c.hiddenFromMessages !== true : (c.kind === 'private' && c.status !== 'contact' && c.hiddenFromMessages !== true);
}

const formatKoreanTime = (st) => formatClockFallback(st, { timeStyle: 'zh-12h' });

function cleanMessageCopyText(msg) {
    if (!msg) return '';
    const g = parseKtGiftMessage(msg);
    if (g) return `[礼物] ${g.title}${g.note ? ` · ${g.note}` : ''}`;
    if (msg.type === 'voice') return parseQQVoiceText(asText(msg.content)).displayText || asText(msg.content);
    if (msg.type === 'transfer') {
        const tf = asObject(msg.transfer), amt = formatPlatformMoney(tf.amount, tf.currency, '韩元');
        return [amt ? `KakaoPay 转账 ${amt}` : 'KakaoPay 转账', asText(tf.note)].filter(Boolean).join(' · ');
    }
    return stripCallIdSuffix(asText(msg.content));
}

const formatInlinePreview = (msg) => formatMessageSnippet(msg, {
    labels: { image: '[照片]', sticker: '[表情包]' },
    parseTextVoiceTags: true,
    customFormatter: (m) => { const g = parseKtGiftMessage(m); return g ? `[礼物] ${g.title}` : ''; },
    formatTransfer: (tr) => `[KakaoPay] ${formatPlatformMoney(tr.amount, tr.currency, '韩元')}`,
});

export function createKakaoTalkApp(opts = {}) {
    let chatFolder = 'all';
    let searchQuery = '';
    let localSelfStatus = '서울의 밤을 걷는 중 ✨';

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: KAKAOTALK_PLATFORM_ID, platformLabel: 'KakaoTalk', prefix: 'kt', icons: KT_ICONS,
        rootMode: 'container', stackingMode: 'append', hasReset: true, refreshDelayMs: 16, silentRenderErrors: true,
        ui: KT_UI, toastDurationMs: 2200, palette: AVATAR_PALETTE, paletteSeed: 'KT', initialFallback: '?',
        avatar: { tag: 'span', cls: 'yuzi-kt-avatar', mosaicCls: 'is-mosaic', mosaicCellCls: 'yuzi-kt-mosaic-cell', mosaicCountClasses: true, mosaicRequiresTwo: true, checkOwnAssetForGroup: false },
        coverAttr: 'data-kt-cover-open', callAvatarSize: 'is-profile',
        computeUnreadTotal: (convs) => convs.filter(isVisibleConversation).reduce((s, c) => s + (Number(c.unreadCount) || 0), 0),
        onTabSwitch: () => { searchQuery = ''; },
        onReset: () => {
            chatFolder = 'all';
            searchQuery = '';
        },

        setup(ctx) {
            const { facade, session, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(KT_TABS, u, { inertTabIndex: true });
            const createBody = (extra = '') => ctx.createScrollBody(extra, extra.includes('is-grouped') ? '10px 16px 28px' : '0');
            const settingsRows = createPlatformSettingsRows(ctx, {
                cell: (o) => ktCell(o.label, o.value, o.onClick, { danger: o.danger, attrs: o.attrs }),
                switchBase: { cellClass: 'yuzi-kt-cell', labelClass: 'yuzi-kt-cell-label', switchClass: 'yuzi-kt-switch', trackClass: 'yuzi-kt-switch-track' },
            });
            const ktTabHeader = (title, ...actionBtns) => {
                const header = el('header', 'yuzi-kt-header'), right = actionBtns.length ? el('div', 'yuzi-kt-header-actions') : el('div');
                if (actionBtns.length) right.append(...actionBtns);
                header.append(textEl('h1', 'yuzi-kt-big-title', title), right);
                return header;
            };
            const formatKakaoPreview = (conv) => {
                const preview = session.formatCleanPreview(conv, ctx.getScopeId());
                return KT_NON_TEXT_TYPES.has(conv?.lastMessage?.type)
                    ? preview
                    : preview.replace(/\[礼物\]\s*[^|]+\|([^|]+)(?:\|.*)?$/u, '[礼物] $1').trim();
            };

            const openCallChoice = (conv, stateData) => {
                if (!conv?.conversationId) return;
                if (conv.kind === 'group') { showToast('群聊暂不支持 1:1 通话'); return; }
                ctx.closeOverlays();
                showSettingsActionSheet({
                    title: `与 ${conv.title} 通话`,
                    actions: [
                        { label: 'Voice Talk 语音通话', onSelect: () => ctx.startCall(conv, 'voice', stateData) },
                        { label: 'Face Talk 视频通话', onSelect: () => ctx.startCall(conv, 'video', stateData) },
                    ],
                });
            };
            const openTransfer = (conv, { title = 'KakaoPay 转账', onSent } = {}) => ctx.openTransfer(conv, {
                title, defaultNote: 'KakaoPay 转账', step: '1', min: '1',
                amountPlaceholder: '输入金额（如 35000）', notePlaceholder: '备注（选填）', confirmText: '发送',
                emptyGroupText: '该群聊暂无其他收款成员', recipientFirst: true, recipientAttr: 'data-kt-transfer-recipient', onSent,
            });
            const openGiftPicker = (conv) => {
                const sendGift = async (emoji, title, note) => {
                    const r = await session.sendText(conv.conversationId, `[礼物] ${emoji}|${title}|${note}`, { isGroup: conv?.kind === 'group' });
                    if (!r?.ok) { showToast(r?.error?.message || '礼物送出失败'); return; }
                    showToast(`已送出「${title}」`);
                    if (ctx.topPage()?.conversationId !== conv.conversationId) await ctx.openChat(conv.conversationId);
                    else await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                };
                modalKit.openActionSheet({
                    title: `给 ${conv.title} 送一份 Kakao 礼物券`,
                    items: [
                        ...KT_GIFT_PRESETS.map((g) => ({ label: `${g.emoji} ${g.name}`, onSelect: () => sendGift(g.emoji, g.name, g.note) })),
                        {
                            label: '🎁 自定义礼物券名称…',
                            onSelect: () => modalKit.openPromptDialog({
                                title: `自定义送给 ${conv.title} 的礼物`, placeholder: '如：银座限定香水礼盒', confirmText: '送出礼物',
                                onConfirm: (v) => (v ? sendGift('🎁', v, '心意满满的一份礼物') : undefined),
                            }),
                        },
                    ],
                });
            };
            const openCreateGroup = (friends) => ctx.openCreateGroup(friends, {
                title: '新建 KakaoTalk 群聊', minFriendsError: '至少需要 2 位 KakaoTalk 好友才能建群',
                namePlaceholder: '输入群聊名称（如：首尔周末小队）', confirmText: '创建群聊',
                listClass: 'phone-ios-group is-scrollable', itemClass: 'phone-ios-row is-tappable',
                checkClass: 'yuzi-ux-checkbox', avatarRenderer: (f) => renderAvatar(f, 'is-msg'),
                onCreated: (res) => { const cid = asText(res?.result?.conversation?.conversationId); return cid ? ctx.openChat(cid, { resetStack: true }) : ctx.render(); },
            });
            const openNewChat = (sd) => ctx.openNewChatSheet(sd.allFriends, {
                title: '新建 KakaoTalk 聊天', friendLabel: '添加好友私聊', friendTitle: '添加 KakaoTalk 好友',
                friendPlaceholder: '输入好友姓名（如 金智恩 / 민지）', groupLabel: '创建群聊（勾选好友）', onCreateGroup: openCreateGroup,
            });

            // ---------- Full-Screen Profile Card ----------
            const openFullProfile = ({ isSelf = false, conv = null, stateData }) => openPlatformCoverProfileSheet(ctx, {
                isSelf, conv, stateData, gradients: KT_COVER_GRADS, coverAttr: 'data-kt-cover-open',
                sheetClass: 'yuzi-kt-profile-sheet', sheetAttr: { 'data-kt-profile-sheet': '1' }, coverElOnSheet: true,
                buildTopBar: (p) => {
                    const top = el('div', 'yuzi-kt-profile-top');
                    const cl = iconBtn(KT_ICONS.close(), 'yuzi-kt-icon-btn', '关闭资料卡', p.close, { 'data-kt-profile-close': '1' });
                    cl.style.color = '#FFFFFF';
                    const cb = btn('换封面', 'yuzi-kt-profile-music', { 'data-kt-edit-cover': '1' });
                    cb.style.margin = '0';
                    cb.addEventListener('click', p.openCoverPicker);
                    top.append(cl, cb);
                    return [top];
                },
                buildBody: (p) => {
                    const bottom = el('div', 'yuzi-kt-profile-bottom');
                    const selfSig = asText(stateData.selfProfile?.signature) || localSelfStatus;
                    const metaParts = [isSelf ? selfSig : (asText(conv.signature) || '오늘도 좋은 하루 보내세요 💛')];
                    if (!isSelf && conv.remark && conv.formalName && conv.remark !== conv.formalName) metaParts.unshift(`原名：${conv.formalName}`);
                    if (!isSelf && (conv.voice?.name || conv.voiceId)) metaParts.push(`音色：${conv.voice?.name || '已绑定'}`);
                    const acts = buildActionTiles('yuzi-kt-profile-actions', 'yuzi-kt-profile-act', isSelf ? [
                        {
                            label: '编辑状态', icon: KT_ICONS.edit,
                            onClick: () => ctx.openStatusDialog({
                                title: '编辑状态消息', placeholder: '输入状态消息…', initialValue: selfSig,
                                onSave: (v) => ctx.saveCurrentSignature(v, { savedToast: '个人状态已更新', clearedToast: '个人状态已更新', onSaved: (val) => { localSelfStatus = val || localSelfStatus; } }),
                            }),
                        },
                        { label: '更换头像', icon: KT_ICONS.gallery, onClick: () => p.openAvatarPicker() },
                        { label: '更换封面', icon: KT_ICONS.calendar, onClick: p.openCoverPicker },
                    ] : [
                        {
                            label: '1:1 聊天', icon: KT_ICONS.chat, close: true,
                            onClick: async () => {
                                if (conv.status === 'contact') await facade.intent.activatePrivateContact?.({ conversationId: p.cid });
                                void ctx.openChat(p.cid);
                            },
                        },
                        { label: '语音/视频', icon: KT_ICONS.phone, onClick: () => openCallChoice(conv, stateData) },
                        { label: '改备注', icon: KT_ICONS.edit, attrs: { 'data-kt-profile-remark': '1' }, onClick: () => ctx.openRemarkPrompt(conv, { title: `修改「${conv.formalName || conv.title}」的备注`, placeholder: '留空则恢复使用原名' }) },
                        { label: '绑定音色', icon: KT_ICONS.mic, close: true, attrs: { 'data-kt-profile-voice': '1' }, onClick: () => void ctx.openContactVoice(conv.personId, conv.voiceId, conv.voice) },
                        { label: '换头像', icon: KT_ICONS.gallery, onClick: () => p.openAvatarPicker() },
                        { label: '送礼物', icon: KT_ICONS.gift, onClick: () => openGiftPicker(conv) },
                    ], { useSpanLabel: false, onClose: p.close });
                    acts.style.rowGap = '14px';
                    bottom.append(
                        iconBtn(renderAvatar(p.avatarSeed, 'is-profile'), '', '更换头像', () => p.openAvatarPicker()),
                        textEl('h2', 'yuzi-kt-profile-name', p.displayName),
                        textEl('p', 'yuzi-kt-profile-status', metaParts.join(' · ')),
                        acts,
                    );
                    return [bottom];
                },
            });

            // ---------- TABS ----------
            function renderFriendsTab(stateData) {
                const header = ktTabHeader('好友', iconBtn(KT_ICONS.addUser(), 'yuzi-kt-icon-btn', '添加好友', () => openNewChat(stateData)), iconBtn(KT_ICONS.gear(), 'yuzi-kt-icon-btn', '设置', () => ctx.switchTab('more')));
                const body = createBody(), { selfName, entity: selfEntity } = buildSelfEntity(stateData);
                const myRow = btn('', 'yuzi-kt-friend-row', { 'data-kt-self-profile': '1' }), myMain = el('div', 'yuzi-kt-row-main'), myNm = textEl('div', 'yuzi-kt-row-name', selfName);
                myNm.style.fontSize = '16.5px';
                myMain.append(myNm, textEl('div', 'yuzi-kt-row-preview', asText(stateData.selfProfile?.signature) || localSelfStatus));
                myRow.append(renderAvatar(selfEntity, 'is-self'), myMain, makeMusicPill(KT_MUSIC_PRESETS[0]));
                myRow.addEventListener('click', () => openFullProfile({ isSelf: true, stateData }));
                body.append(myRow, el('div', 'yuzi-kt-divider'), textEl('div', 'yuzi-kt-sec-label', `好友 ${stateData.allFriends.length}`));

                if (!stateData.allFriends.length) body.append(textEl('div', 'yuzi-kt-empty', '暂无 KakaoTalk 好友\n点击右上角添加好友'));
                else stateData.allFriends.forEach((f) => {
                    const r = btn('', 'yuzi-kt-friend-row', { 'data-kt-friend-item': f.conversationId }), m = el('div', 'yuzi-kt-row-main');
                    m.append(textEl('div', 'yuzi-kt-row-name', f.title), textEl('div', 'yuzi-kt-row-preview', asText(f.signature) || '오늘도 화이팅!'));
                    r.append(renderAvatar(f, 'is-friend'), m, makeMusicPill(KT_MUSIC_PRESETS[hashSeed(f.title, 'KT') % KT_MUSIC_PRESETS.length]));
                    r.addEventListener('click', () => openFullProfile({ isSelf: false, conv: f, stateData }));
                    body.append(r);
                });
                return frag(header, body, tabBar(stateData.unreadTotal));
            }

            function renderChatsTab(stateData) {
                const header = ktTabHeader('聊天', iconBtn(KT_ICONS.newChat(), 'yuzi-kt-icon-btn', '新建聊天', () => openNewChat(stateData), { 'data-kt-new-chat': '1' }), iconBtn(KT_ICONS.gear(), 'yuzi-kt-icon-btn', '设置', () => ctx.switchTab('more')));
                const sWrap = ctx.buildSearchBox('搜索聊天室、好友', searchQuery, (val) => {
                    searchQuery = val;
                    paintList();
                }, { showClear: false });
                const vis = stateData.conversations.filter(isVisibleConversation);
                const unreadRooms = vis.filter((c) => (Number(c.unreadCount) || 0) > 0).length;
                const pillBar = buildFilterPillBar(
                    'yuzi-kt-pill-bar', 'yuzi-kt-pill',
                    [['all', '全部', 0], ['unread', '未读', unreadRooms], ['group', '群聊', 0]],
                    chatFolder,
                    (id) => {
                        chatFolder = id;
                        void ctx.render();
                    },
                    { attrName: 'data-kt-folder', countClass: 'yuzi-kt-pill-count' },
                );

                const body = createBody();
                const paintList = () => {
                    const list = filterChatConversations(vis, { scopeId: ctx.getScopeId(), query: searchQuery, folder: chatFolder, getPreview: formatKakaoPreview });
                    renderSwipeableChatList(body, {
                        rows: list, emptyClass: 'yuzi-kt-empty', emptyText: asText(searchQuery) ? `未找到“${searchQuery}”` : '暂无 KakaoTalk 聊天\n点击右上角新建聊天或添加好友',
                        wrapClass: 'yuzi-kt-swipe-wrap', maxLeft: 144, maxRight: 72, bindOnInner: true,
                        renderActions: (conv, group) => {
                            const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            return [
                                group('yuzi-kt-swipe-left', [{ label: prefs.pinned ? '取消置顶' : '置顶', className: 'yuzi-kt-swipe-btn is-pin', onClick: () => ctx.togglePinPref(conv.conversationId, !prefs.pinned) }]),
                                group('yuzi-kt-swipe-right', [
                                    { label: prefs.muted ? '开启提醒' : '免打扰', className: 'yuzi-kt-swipe-btn is-mute', onClick: () => ctx.toggleMutePref(conv.conversationId, !prefs.muted) },
                                    {
                                        label: '退出', className: 'yuzi-kt-swipe-btn is-delete',
                                        onClick: () => ctx.confirmDeleteConv(conv, {
                                            title: `退出“${conv.title}”聊天室？`,
                                            body: conv.kind === 'group' ? '将清空本群聊聊天记录（群聊关系保留）。确定继续吗？' : '将清空聊天记录并从列表移除（好友关系保留）。确定继续吗？',
                                            confirmText: '退出', successMsg: '已退出聊天室', errorMsg: '退出聊天室失败',
                                        }),
                                    },
                                ]),
                            ];
                        },
                        renderRow: (conv) => {
                            const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId), unread = Number(conv.unreadCount) || 0;
                            const row = btn('', 'yuzi-kt-chat-row', { 'data-kt-chat': conv.conversationId });
                            const main = el('div', 'yuzi-kt-row-main'), top = el('div', 'yuzi-kt-row-top');
                            const bot = el('div', 'yuzi-kt-row-bottom'), tg = el('span', 'yuzi-kt-row-title-group');
                            tg.append(textEl('span', 'yuzi-kt-row-name', conv.title));
                            if (conv.kind === 'group') tg.append(textEl('span', 'yuzi-kt-row-count', String(getGroupMemberCount(conv))));
                            if (prefs.pinned) {
                                const pi = KT_ICONS.pin();
                                pi.classList.add('yuzi-kt-row-icon');
                                tg.append(pi);
                            }
                            if (prefs.muted) {
                                const mi = KT_ICONS.bellOff();
                                mi.classList.add('yuzi-kt-row-icon');
                                mi.setAttribute('data-kt-muted-icon', '1');
                                tg.append(mi);
                            }
                            top.append(tg, textEl('span', 'yuzi-kt-row-time', formatKoreanTime(conv.lastMessage?.storyTime)));
                            bot.append(textEl('span', 'yuzi-kt-row-preview', conv.request?.phase === 'running' ? '正在输入…' : (formatKakaoPreview(conv) || '开始聊天')));
                            if (unread > 0) bot.append(textEl('span', 'yuzi-kt-unread-pill', unread > 99 ? '99+' : String(unread)));
                            main.append(top, bot);
                            row.append(renderAvatar(conv), main);
                            return row;
                        },
                        onRowClick: (conv, row) => {
                            row.classList.add('is-tapped');
                            void ctx.openChat(conv.conversationId);
                        },
                    });
                };
                paintList();
                return frag(header, sWrap, pillBar, body, tabBar(stateData.unreadTotal));
            }

            function renderMoreTab(stateData) {
                const body = createBody(), { selfName, entity: selfEntity } = buildSelfEntity(stateData);
                const myRow = btn('', 'yuzi-kt-friend-row', { 'data-kt-more-profile': '1' }), myMain = el('div', 'yuzi-kt-row-main');
                myMain.append(textEl('div', 'yuzi-kt-row-name', selfName), textEl('div', 'yuzi-kt-row-preview', asText(stateData.selfProfile?.signature) || localSelfStatus));
                myRow.append(renderAvatar(selfEntity, 'is-friend'), myMain, textEl('span', 'yuzi-kt-cell-val', '编辑资料 ›'));
                myRow.addEventListener('click', () => openFullProfile({ isSelf: true, stateData }));

                const pay = el('section', 'yuzi-kt-pay-banner is-inert-decor', { 'data-kt-pay-decor': '1', 'aria-disabled': 'true' }), pTop = el('div', 'yuzi-kt-pay-top'), links = el('div', 'yuzi-kt-pay-links');
                pTop.append(textEl('span', 'yuzi-kt-pay-logo', '💬 pay'), textEl('span', 'yuzi-kt-pay-bal', '₩ 128,500'));
                ['转账', '付款', '资产'].forEach((l) => links.append(textEl('span', 'is-inert-decor', l)));
                pay.append(pTop, links);

                const grid = el('div', 'yuzi-kt-more-grid');
                [['送礼商店', KT_ICONS.gift()], ['表情商店', KT_ICONS.smiley()], ['购物', KT_ICONS.tabShop(false)], ['日历', KT_ICONS.calendar()]].forEach(([l, ic]) => {
                    const t = el('div', 'yuzi-kt-more-tile is-inert-decor', { 'aria-disabled': 'true', 'data-kt-more-decor-tile': l });
                    t.append(ic, document.createTextNode(l));
                    grid.append(t);
                });
                const sw = el('div');
                sw.style.padding = '0 16px 24px';
                const card = ktGroup(
                    ktCell('编辑个人资料与封面 ›', '', () => openFullProfile({ isSelf: true, stateData }), { attrs: { 'data-kt-more-edit-profile': '1' } }),
                    ktCell('前往 QQ、微信设置 ›', '', () => openSettingsEntry('comm'), { attrs: { 'data-kt-open-comm-settings': '1' } }),
                );
                card.style.border = '1px solid var(--yuzi-kt-separator)';
                sw.append(card);
                body.append(myRow, pay, grid, sw);
                return frag(ktTabHeader('更多'), body, tabBar(stateData.unreadTotal));
            }

            // ---------- CHAT ROOM (iOS 26 Liquid Glass) ----------
            function renderChatPage(token, pageInfo, stateData) {
                return createPlatformChatRoom(ctx, token, pageInfo, stateData, {
                    layout: 'canvas-wrap', bgMode: 'img-layer', allowRemoteConvFallback: true, deferredRequiresPacingFlag: false,
                    roomClass: 'yuzi-kt-chat-canvas', customBgImgClass: 'yuzi-kt-chat-custom-bg',
                    streamClass: 'yuzi-kt-stream', streamStyle: 'padding:6px 12px 12px;color:var(--yuzi-kt-text);background:transparent;',
                    formatDeferredText: (st) => `对方当前${st}，消息已暂存未读`,
                    matchSearchMessage: cleanMessageCopyText,
                    resolveBgPresetClass: (v) => (KT_BG_PRESETS.find((p) => p.id === (getConvPrefs(ctx.getScopeId(), v.cid).ktBgId || 'slate'))?.cls || ''),
                    needsStickers: () => ctx.getDrawer() === 'emoticon',
                    renderFallbackChatsTab: renderChatsTab,
                    inChatSearch: {
                        barClass: 'yuzi-kt-search-bar', barAttrs: { 'data-kt-inchat-search': '1' },
                        placeholder: '搜索本聊天室消息…', closeClass: 'yuzi-ux-btn', closeStyle: 'padding:5px 10px;',
                    },

                    createHeader: (api) => {
                        const header = el('header', 'yuzi-kt-chat-header');
                        const titleWrap = el('div', 'yuzi-kt-chat-title-wrap');
                        const titleEl = el('span', 'yuzi-kt-chat-title');
                        titleWrap.append(titleEl);
                        const pill = el('div', 'yuzi-kt-glass-pill');
                        pill.append(
                            iconBtn(KT_ICONS.search(), 'yuzi-kt-glass-pill-btn', '搜索聊天记录', () => api.toggleSearch(), { 'data-kt-search-toggle': '1' }),
                            iconBtn(KT_ICONS.phone(), 'yuzi-kt-glass-pill-btn', '语音 / 视频通话', () => openCallChoice(api.view.conv, api.view.stateData), { 'data-kt-call-btn': '1' }),
                            iconBtn(KT_ICONS.menu(), 'yuzi-kt-glass-pill-btn', '聊天室菜单', () => ctx.pushPage({ type: 'room-menu', conversationId: api.cid }), { 'data-kt-room-menu': api.cid }),
                        );
                        header.append(iconBtn(KT_ICONS.back(), 'yuzi-kt-glass-circle', '返回', () => ctx.popPage(), { 'data-kt-back': '1' }), titleWrap, pill);
                        return {
                            el: header,
                            sync: () => {
                                titleEl.textContent = api.view.conv.title;
                                syncCountBadge(titleWrap, api.isGroup ? getGroupMemberCount(api.view.conv) : 0, { className: 'yuzi-kt-chat-count', capAt99: false });
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, stateData: sd } = api.view;
                        const searchKw = api.getSearchQuery();
                        if (!visibleMsgs.length) {
                            const fb = formatStoryTimeDivider(sd.context.storyTime, '', { dateOnly: true, dateStyle: 'zh-ymd' });
                            if (fb) api.stream.append(textEl('div', 'yuzi-kt-date-pill', fb));
                            return;
                        }

                        const openMsgMenu = (msg) => api.openMessageMenu(msg, {
                            copyText: cleanMessageCopyText,
                            iconOverrides: { showStory: KT_ICONS.shareStory, multiStory: KT_ICONS.multiSelect },
                            labels: { quote: '回复', editTransfer: '编辑转账备注', showStory: '给正文角色看', multiStory: '多选给正文看' },
                            confirmDelete: (doDel) => {
                                if (ctx.getRoot()) {
                                    showConfirmDialog(ctx.getRoot(), '删除消息', '确定删除这条消息吗？删除后无法恢复。', () => Promise.resolve(doDel()).catch(ctx.reportError), '删除', '取消');
                                }
                            },
                            reactions: KT_REACTIONS,
                            overlay: { reactBtnClass: 'yuzi-kt-react-btn', activeReactBg: 'rgba(254, 229, 0, 0.34)', menuClass: 'yuzi-kt-ctx-menu', itemClass: 'yuzi-kt-ctx-item' },
                        });

                        let lastDay = null;
                        let lastGroupReplySeq = Number.NEGATIVE_INFINITY;
                        if (isGroup) {
                            for (const m of (api.view.allVisibleMessages || visibleMsgs)) {
                                if (!m || m.senderType === 'self' || m.senderType === 'system' || m.type === 'system') continue;
                                const s = Number(m.sequence);
                                if (Number.isFinite(s) && s > lastGroupReplySeq) lastGroupReplySeq = s;
                            }
                        }
                        visibleMsgs.forEach((msg, idx) => {
                            const day = storyDayStart(parseStoryTime(msg.storyTime));
                            if (day !== null && day !== lastDay) {
                                lastDay = day;
                                const dl = formatStoryTimeDivider(msg.storyTime, '', { dateOnly: true, dateStyle: 'zh-ymd' });
                                if (dl) api.stream.append(textEl('div', 'yuzi-kt-date-pill', dl));
                            }
                            if (appendSpecialMessageRow(api, msg, {
                                className: 'yuzi-kt-date-pill', otherFallback: conv.title, recalledSpace: true,
                                recalledAttrs: (m) => ({ 'data-kt-msg': m.messageId }),
                                onRecalled: (node, m) => api.bindLongPress(node, () => openMsgMenu(m)),
                            })) return;

                            const own = msg.senderType === 'self';
                            const { samePrev, isFirst, isTail } = computeMessageCluster(visibleMsgs, idx);
                            const msgSeq = Number(msg.sequence);
                            const rec = own && !isGroup
                                ? api.getSelfReceipt(msg)
                                : { showUnreadOne: own && !(Number.isFinite(msgSeq) && msgSeq <= lastGroupReplySeq) };
                            const row = el('article', ['yuzi-kt-msg-row', own ? 'is-self' : 'is-other', samePrev ? 'is-cont' : '', isFirst ? 'is-first' : '', searchKw ? 'yuzi-kt-search-hit' : ''].filter(Boolean).join(' '), { 'data-kt-msg': msg.messageId });
                            if (!own) {
                                const avCol = el('div', 'yuzi-kt-avatar-col');
                                if (isFirst) avCol.append(iconBtn(renderAvatar(resolveMessageSender(api.view, msg), 'is-msg'), '', '查看资料', isGroup ? null : () => openFullProfile({ isSelf: false, conv, stateData: sd })));
                                row.append(avCol);
                            }

                            const col = el('div', 'yuzi-kt-msg-col');
                            if (!own && isFirst) col.append(textEl('span', 'yuzi-kt-sender-name', isGroup ? (asText(msg.senderName) || '成员') : conv.title));
                            const line = el('div', 'yuzi-kt-bubble-line'), raw = asText(msg.content), gift = parseKtGiftMessage(msg);
                            const common = !gift ? renderCommonMessageBody(ctx, api, msg, {
                                stickerImgClass: 'yuzi-kt-emoticon-img', stickerAttr: 'data-kt-sticker-msg', stickerKey: msg.stickerId || msg.messageId,
                                mediaHasImageOnCard: true, mediaFallbackText: (isVid, r) => `${isVid ? '🎬 ' : '🖼 '}${r || (isVid ? '视频消息' : '照片')}`,
                                skipLocation: true,
                            }) : null;
                            let contentNode;
                            if (gift) {
                                const gc = el('div', 'yuzi-kt-gift-card', { 'data-kt-gift-card': '1' }), ban = el('div', 'yuzi-kt-gift-banner'), inf = el('div');
                                inf.append(textEl('div', 'yuzi-kt-gift-title', gift.title), textEl('div', 'yuzi-kt-gift-brand', 'KakaoTalk 선물하기 · 电子礼物券'));
                                ban.append(textEl('span', 'yuzi-kt-gift-emoji', gift.emoji), inf);
                                gc.append(ban, textEl('div', 'yuzi-kt-gift-body', gift.note || '送给你的一份小礼物 💛'));
                                contentNode = gc;
                            } else if (common) {
                                contentNode = common.node;
                            } else if (msg.type === 'transfer') {
                                const tv = resolveTransferView(msg, api.view, { defaultCurrency: '韩元', defaultNote: 'KakaoPay 转账', statusLabels: { accepted: '已收款', returned: '已退还', pending: '待领取' } });
                                const recLabel = tv.recipientId && tv.recipientId !== '__self__' ? tv.recipientName : '';
                                const card = el('div', 'yuzi-kt-pay-msg'), hd = el('div', 'yuzi-kt-pay-msg-head'), bd = el('div', 'yuzi-kt-pay-msg-body');
                                hd.append(textEl('span', '', '💬 kakao pay'), textEl('span', '', '转账'));
                                bd.append(textEl('div', 'yuzi-kt-pay-msg-amount', tv.amountText), textEl('div', 'yuzi-kt-pay-msg-note', [recLabel ? `转给 ${recLabel}` : '', tv.noteText, tv.statusLabel].filter(Boolean).join(' · ')));
                                if (tv.canReceiveInline) bd.append(buildInlineTransferActions(ctx, conv, msg, { rowClass: 'yuzi-kt-pay-msg-actions', btnClass: 'yuzi-kt-pay-msg-btn', acceptClass: 'is-primary', returnClass: '', acceptLabel: '领取', acceptAttr: 'data-kt-pay-accept', returnAttr: 'data-kt-pay-return', acceptToast: 'KakaoPay 已收款' }));
                                card.append(hd, bd);
                                contentNode = card;
                            } else {
                                const b = el('div', 'yuzi-kt-bubble');
                                if (msg.quote) {
                                    b.append(buildInlineQuoteNode(ctx, msg.quote, {
                                        authorClass: 'yuzi-kt-inline-quote-title', textClass: 'yuzi-kt-inline-quote-body',
                                        authorText: `回复 ${asText(msg.quote.senderName) || '消息'}`, parseVoiceTags: true,
                                    }));
                                }
                                if (msg.type === 'voice') {
                                    const voice = getVoiceBubbleState(ctx, api, msg, { maxSeconds: 60, minFallbackSeconds: 3 });
                                    const vr = el('div', `yuzi-kt-voice-bubble${voice.isPlaying ? ' is-playing' : ''}${voice.isLoading ? ' is-voice-loading' : ''}`);
                                    const pb = iconBtn(KT_ICONS.play(), 'yuzi-kt-voice-play', '', (e) => {
                                        e.stopPropagation();
                                        void voice.triggerPlay();
                                    }, { 'data-kt-voice-play': msg.messageId });
                                    pb.disabled = voice.isLoading;
                                    const dur = textEl('span', '', voice.isLoading ? '合成中…' : `${voice.isPlaying ? '播放中 ' : '语音 '}${voice.clockLabel}`);
                                    dur.style.fontWeight = '700';
                                    vr.append(pb, dur, voice.transcriptBtn);
                                    b.append(vr);
                                    const transcriptNode = voice.renderTranscript('yuzi-kt-voice-transcript');
                                    if (transcriptNode) b.append(transcriptNode);
                                } else b.append(textEl('span', '', parseQQVoiceText(stripCallIdSuffix(raw)).displayText));
                                if (isFirst) {
                                    const tail = el('span', 'yuzi-kt-tail');
                                    tail.append(own ? KT_ICONS.tailRight() : KT_ICONS.tailLeft());
                                    b.append(tail);
                                }
                                contentNode = b;
                            }

                            api.bindLongPress(contentNode, () => openMsgMenu(msg));
                            const meta = el('div', 'yuzi-kt-meta-col');
                            if (own && rec.showUnreadOne === true) meta.append(textEl('span', 'yuzi-kt-unread-num', isGroup ? String(Math.max(1, asArray(conv.group?.members).length)) : '1', { 'data-kt-unread-num': '1' }));
                            if (isTail) meta.append(textEl('span', 'yuzi-kt-time', formatKoreanTime(msg.storyTime)));
                            line.append(contentNode, meta);
                            col.append(line);
                            const reactNode = buildMessageReactionsNode(ctx, msg.messageId, { chipClass: 'yuzi-kt-react-chip' });
                            if (reactNode) col.append(reactNode);
                            row.append(col);
                            api.stream.append(row);
                        });
                    },

                    createComposer: (api) => {
                        let curAction = 'default';
                        let disabled = false;
                        const compWrap = el('form', 'yuzi-kt-composer-wrap', { 'data-kt-composer': api.cid, 'data-phone-bottom-bar': '' });
                        compWrap.addEventListener('submit', (e) => e.preventDefault());
                        const capsule = el('div', 'yuzi-kt-composer-capsule');
                        const toggleDr = (k) => {
                            if (!disabled) ctx.toggleDrawer(k);
                        };
                        const plusBtn = iconBtn(KT_ICONS.plus(), 'yuzi-kt-cap-btn is-plus', '附件', () => toggleDr('attach'), { 'data-kt-attach-btn': '1' });
                        const emoBtn = iconBtn(KT_ICONS.smiley(), 'yuzi-kt-cap-btn', '表情包', () => toggleDr('emoticon'), { 'data-kt-emo-btn': '1' });
                        const rightSlot = el('div');
                        rightSlot.style.cssText = 'display:flex;align-items:center;gap:4px;flex:0 0 auto;';
                        const sharpBtn = btn('#', 'yuzi-kt-cap-btn is-sharp', { 'aria-label': '聊天记录搜索', 'data-kt-sharp-search': '1' });
                        sharpBtn.addEventListener('click', () => api.toggleSearch());
                        const stopBtn = api.createStopButton({ label: '停止', icon: KT_ICONS.stop, attrs: { 'data-kt-stop-btn': '1' } });
                        const openCustomStickers = () => {
                            ctx.setDrawer('');
                            ctx.openStickerSheet(api.view.conv);
                        };
                        const promptMedia = (kind, title, placeholder) => ctx.promptSendMedia(api.view.conv, kind, { title, placeholder });

                        const quoteCtrl = api.createQuoteBar({
                            mountParent: api.room, getInsertBefore: () => compWrap, barClass: 'yuzi-kt-reply-bar', closeLabel: '',
                            formatText: (rt) => `回复 ${rt.senderType === 'self' ? '我' : (asText(rt.senderName) || api.view.conv.title)}：${formatInlinePreview(rt).slice(0, 26)}`,
                        });
                        const drawerCtrl = api.createDrawer({
                            stickerKind: 'emoticon', mountEl: api.room,
                            renderDrawer: (kind, stickers) => {
                                if (kind === 'emoticon') {
                                    return buildInlineStickerDrawer(ctx, api.view.conv, stickers, {
                                        drawerAttrs: { 'data-kt-emo-drawer': '1' }, grabberClass: 'yuzi-kt-drawer-grabber',
                                        gridAttrs: { 'data-kt-custom-sticker-grid': '1' }, sendAttr: 'data-kt-send-sticker',
                                        manageBtnStyle: 'font-size:12.5px;font-weight:700;color:var(--yuzi-kt-text);padding:4px 10px;border-radius:999px;background:var(--yuzi-kt-pill-bg);',
                                        manageBtnAttr: 'data-kt-manage-stickers', addTileAttr: 'data-kt-open-sticker-sheet', addTileFirst: true,
                                    });
                                }
                                if (kind === 'attach') {
                                    const drawer = el('div', 'yuzi-kt-drawer');
                                    const openPhotoPicker = () => modalKit.openActionSheet({
                                        title: '发送照片',
                                        items: [
                                            { label: '输入图片画面描述（支持 AI 生图）', onSelect: () => promptMedia('image', '发送照片', '输入画面描述…') },
                                            {
                                                label: '从本地相册上传照片',
                                                onSelect: () => ctx.pickAndSaveChatImage(api.view.conv, {
                                                    mediaKind: 'image', readErrorText: '读取图片失败',
                                                    onSaved: async (assetId) => {
                                                        ctx.setDrawer('');
                                                        const r = await session.sendImage(api.cid, '[照片]', { assetId, isGroup: api.isGroup });
                                                        if (!r?.ok) {
                                                            showToast(r?.error?.message || '发送照片失败');
                                                            return;
                                                        }
                                                        await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                                    },
                                                }),
                                            },
                                        ],
                                    });
                                    const tiles = [
                                        { label: '照片', bg: '#34C759', icon: KT_ICONS.gallery, onClick: openPhotoPicker },
                                        { label: '视频', bg: '#5856D6', icon: KT_ICONS.video, onClick: () => promptMedia('video', '发送视频消息', '输入视频画面描述…') },
                                        { label: '语音', bg: '#FF9500', icon: KT_ICONS.mic, onClick: () => promptMedia('voice', '发送语音消息', '输入语音内容…') },
                                        { label: 'KakaoPay', bg: '#FEE500', ink: '#191919', icon: KT_ICONS.wallet, onClick: () => openTransfer(api.view.conv) },
                                        { label: '送礼物', bg: '#FF5D8F', icon: KT_ICONS.gift, closeDrawer: true, onClick: () => openGiftPicker(api.view.conv) },
                                        { label: '表情包', bg: '#00B8D9', icon: KT_ICONS.smiley, onClick: openCustomStickers },
                                    ];
                                    if (!api.isGroup) {
                                        tiles.push({ label: '语音/视频', bg: '#2563EB', icon: KT_ICONS.phone, closeDrawer: true, onClick: () => openCallChoice(api.view.conv, api.view.stateData) });
                                    }
                                    drawer.append(el('div', 'yuzi-kt-drawer-grabber'), buildActionTiles(
                                        'yuzi-kt-attach-grid', 'yuzi-kt-attach-item', tiles,
                                        { ctx, iconWrapClass: 'yuzi-kt-attach-circle', attrName: 'data-kt-attach-item', useSpanLabel: false },
                                    ));
                                    return drawer;
                                }
                                return null;
                            },
                        });

                        const syncSend = () => {
                            const has = asText(input.value).length > 0;
                            if (curAction === 'stop') rightSlot.replaceChildren(stopBtn);
                            else if (curAction === 'send') rightSlot.replaceChildren(...(has ? [sendBtn, batchBtn] : [batchBtn]));
                            else rightSlot.replaceChildren(has ? sendBtn : sharpBtn);
                        };
                        const batchBtn = api.createBatchButton({
                            attrs: { 'aria-label': '请求回复', 'data-kt-batch-send-btn': '1' },
                            getInput: () => input,
                            quoteCtrl,
                            onDraftSaved: () => {
                                ctx.setDrawer('');
                                syncSend();
                            },
                            failToast: '暂无可发送的待回复消息',
                        }).button;
                        const doSend = api.createSendDispatcher({
                            getInput: () => input,
                            quoteCtrl,
                            canSend: () => !disabled,
                            onClear: ({ empty }) => {
                                if (empty) return;
                                ctx.setDrawer('');
                                syncSend();
                            },
                            onRestore: () => syncSend(),
                        });
                        const sendBtn = iconBtn(KT_ICONS.sendUp(), 'yuzi-kt-send-btn', '发送', doSend, { 'data-kt-send-btn': '1' });
                        const input = api.wireTextarea(el('textarea', 'yuzi-kt-input', { rows: '1', 'data-kt-input': '1' }), { drafts: ctx.drafts, onInputExtra: syncSend, onSubmit: doSend });
                        capsule.append(plusBtn, input, emoBtn, rightSlot);
                        compWrap.append(capsule);

                        return {
                            el: compWrap,
                            getInput: () => input,
                            getDeferredAnchor: () => quoteCtrl.getElement() || compWrap,
                            sync: (stickers) => {
                                quoteCtrl.sync();
                                const batchMode = api.view.batchMode;
                                const phase = asText(api.view.conv.request?.phase) || 'idle';
                                const pend = Math.max(0, Math.trunc(Number(api.view.conv.request?.pendingUserMessageCount) || 0));
                                curAction = composerAction({ enabled: batchMode, phase });
                                disabled = api.view.conv.readOnly === true || api.view.conv.muted === true;
                                if (disabled && ctx.getDrawer()) ctx.setDrawer('');
                                plusBtn.disabled = emoBtn.disabled = input.disabled = batchBtn.disabled = disabled;
                                input.placeholder = api.view.conv.muted ? '你在本群已被禁言' : api.view.conv.readOnly ? '该会话当前为只读状态' : (batchMode ? '输入消息（回车暂存，点发送键请求回复）' : '输入消息');
                                sendBtn.setAttribute('aria-label', batchMode ? '暂存消息' : '发送');
                                batchBtn.textContent = pend > 0 ? `请求回复(${pend})` : '请求回复';
                                syncSend();
                                drawerCtrl.sync(stickers);
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGE: Room Menu ----------
            function renderRoomMenuPage(page, stateData) {
                const conv = ctx.findConvOrPop(stateData, page.conversationId);
                if (!conv) return renderChatsTab(stateData);
                const isGroup = conv.kind === 'group', prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                const header = el('header', 'yuzi-kt-sub-header');
                header.append(iconBtn(KT_ICONS.back(), 'yuzi-kt-icon-btn', '返回', () => ctx.popPage(), { 'data-kt-back': '1' }), textEl('h1', 'yuzi-kt-sub-title', isGroup ? '群聊设置' : '聊天室设置'), el('div'));
                const body = createBody('is-grouped');
                const g1 = ktGroup(
                    !isGroup && ktCell('好友备注', asText(conv.remark) || '未设置', () => ctx.openRemarkPrompt(conv, { title: `修改「${conv.formalName || conv.title}」的备注`, placeholder: '留空则恢复使用原名' }), { attrs: { 'data-kt-room-remark': '1' } }),
                    !isGroup && settingsRows.contactVoice(conv, { label: '联系人音色（Fish Audio）', configuredText: '已绑定', attrs: { 'data-kt-room-voice': '1' } }),
                    isGroup && settingsRows.groupManage(conv, stateData, { valueSuffix: ' ›', attrs: { 'data-kt-room-group-manage': '1' } }),
                    ...settingsRows.pinMuteSwitches(conv, { muteFirst: true, rerender: false, muteAttrs: { 'data-kt-room-mute': '1' }, pinAttrs: { 'data-kt-room-pin': '1' } }),
                );
                const curBg = KT_BG_PRESETS.find((p) => p.id === (prefs.ktBgId || 'slate'))?.label || '经典雾霾蓝';
                const g2 = ktGroup(
                    ktCell('聊天室背景', asText(conv.backgroundAssetId) ? '自定义图片' : curBg, () => openWallpaperPresetSheet(ctx, conv, { title: '切换 KakaoTalk 聊天背景', presets: KT_BG_PRESETS, prefKey: 'ktBgId', uploadTitle: '上传聊天室背景', uploadLabel: '从相册 / 图库上传背景图' })),
                    ktCell(isGroup ? '更换群头像' : '更换对方头像', '点击选择', () => ctx.pickProfileMedia('avatar', { conv, title: `更换“${conv.title}”的头像` })),
                    settingsRows.worldbook(conv, stateData, { valueSuffix: ' ›', attrs: { 'data-kt-room-worldbook': '1' } }),
                    settingsRows.migrate(conv),
                );
                const g3 = ktGroup(ktCell(isGroup ? '清空群聊记录' : '清空并离开聊天室', '', () => ctx.confirmDeleteConv(conv, {
                    title: isGroup ? '清空群聊记录' : `确定离开“${conv.title}”？`,
                    body: isGroup ? '将清空本群全部聊天记录，群聊关系仍会保留。确定继续吗？' : '将清空本会话全部聊天记录并从消息列表移除（好友关系仍保留）。确定继续吗？',
                    confirmText: isGroup ? '清空' : '离开', successMsg: isGroup ? '已清空群聊记录' : '已离开聊天室', errorMsg: '操作失败', resetStack: true,
                }), { danger: true }));
                body.append(g1, g2, g3);
                return frag(header, body);
            }

            return {
                renderTab: (_tok, tab, sd) => (tab === 'friends' ? renderFriendsTab(sd) : tab === 'more' ? renderMoreTab(sd) : renderChatsTab(sd)),
                renderPage: (tok, page, sd) => (page.type === 'chat' ? renderChatPage(tok, page, sd) : page.type === 'room-menu' ? renderRoomMenuPage(page, sd) : renderChatsTab(sd)),
            };
        },
    });
}
