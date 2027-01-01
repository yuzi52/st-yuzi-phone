import { KAKAOTALK_PLATFORM_ID, normalizeMessagingPlatform } from '../platforms.js';
import { openPlatformMessageActionSheet, stripCallIdSuffix } from './platform-chat-core.js';
import { buildPlatformMessageActions, openPlatformReactionContextOverlay } from './platform-dialogs-kit.js';
import { composerAction } from './composer.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { getPhoneSettings } from '../../settings.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { getConvPrefs } from '../storage/ux-state-store.js';
import { getMessageReactions, toggleMessageReaction } from './client-store.js';
import { getLatestNonSelfMessageSequence, getSelfMessageReceiptState } from './pacing-engine.js';
import { parseCallBubbleMessage } from './call-overlay.js';
import { openSettingsEntry } from '../../settings-app/navigation-intent.js';
import { showSettingsActionSheet } from '../../settings-app/ui/settings-layer.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';
import { hasPlatformAvatarOverride, resolvePlatformAvatarAssetId } from './media-kit.js';
import { formatPlatformMoney } from './currency-utils.js';
import {
    asArray, asObject, asText, btn, createPlatformDialogUi, el, formatStoryListTime,
    formatStoryTimeDivider, hashSeed, parseStoryTime, storyDayStart, svgIcon as baseSvgIcon,
} from './platform-shell-kit.js';
import {
    buildSelfEntity, createPlatformAppEngine, createPlatformIcons, iconBtn, makeCellRow,
    makeSwitchRow, openPlatformCoverProfileSheet, openWallpaperPresetSheet,
    renderSwipeableChatList, textEl,
} from './platform-app-engine.js';
import {
    buildAttachTileGrid, buildCallBubbleNode, buildInlineStickerDrawer, buildInlineTransferActions,
    buildMediaBubbleNode, buildStickerBubbleNode, buildVoiceTranscriptBtn, computeMessageCluster,
    createBatchSendButton, createPlatformChatRoom, createStopGenButton,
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

const makeMusicPill = (track) => {
    const p = el('span', 'yuzi-kt-music-pill');
    p.append(textEl('span', '', '▶'), document.createTextNode(` ${track.split(' - ')[0]}`));
    return p;
};

function parseKtGiftMessage(content) {
    const m = /^\[礼物\]\s*([^|]+)\|([^|]+)(?:\|(.*))?$/u.exec(String(content ?? '').trim());
    return m ? { emoji: m[1].trim() || '🎁', title: m[2].trim(), note: (m[3] || '').trim() } : null;
}

function isVisibleConversation(c) {
    if (!c || c.assistantCharacterId || normalizeMessagingPlatform(c.platform) !== KAKAOTALK_PLATFORM_ID) return false;
    return c.kind === 'group' ? c.hiddenFromMessages !== true : (c.kind === 'private' && c.status !== 'contact' && c.hiddenFromMessages !== true);
}

function formatKoreanTime(st) {
    const f = formatStoryListTime(st, '', { timeStyle: 'zh-12h', fallbackToTimeWhenNoCurrent: true });
    if (f) return f;
    const m = asText(st).match(/(\d{1,2}):(\d{2})/);
    if (!m) return asText(st).slice(-5);
    const h = Number(m[1]);
    return `${h >= 12 ? '下午' : '上午'} ${h % 12 || 12}:${m[2]}`;
}

function cleanMessageCopyText(msg) {
    if (!msg) return '';
    const g = parseKtGiftMessage(msg.content);
    if (g) return `[礼物] ${g.title}${g.note ? ` · ${g.note}` : ''}`;
    if (msg.type === 'voice') return parseQQVoiceText(asText(msg.content)).displayText || asText(msg.content);
    if (msg.type === 'transfer') {
        const tf = asObject(msg.transfer), amt = formatPlatformMoney(tf.amount, tf.currency, '韩元');
        return [amt ? `KakaoPay 转账 ${amt}` : 'KakaoPay 转账', asText(tf.note)].filter(Boolean).join(' · ');
    }
    return stripCallIdSuffix(asText(msg.content));
}

function formatInlinePreview(msg) {
    if (!msg) return '';
    if (msg.type === 'recalled') return '撤回了一条消息';
    const g = parseKtGiftMessage(msg.content); if (g) return `[礼物] ${g.title}`;
    const ci = parseCallBubbleMessage(msg.content);
    if (ci) return `[${ci.label} · ${ci.detail}]`;
    const map = { voice: '[语音]', image: '[照片]', video: '[视频]', sticker: '[表情包]' };
    if (map[msg.type]) return map[msg.type];
    if (msg.type === 'transfer') return `[KakaoPay] ${formatPlatformMoney(msg.transfer?.amount, msg.transfer?.currency, '韩元')}`;
    return parseQQVoiceText(stripCallIdSuffix(asText(msg.content))).displayText;
}

export function createKakaoTalkApp(opts = {}) {
    let chatFolder = 'all', searchQuery = '', inChatSearchOpen = false, inChatSearchQuery = '';
    let localSelfStatus = '서울의 밤을 걷는 중 ✨', openDrawer = '';
    const expandedVoiceIds = new Set(), drafts = new Map(), replyTargetByConv = new Map();

    return createPlatformAppEngine({ getSettings: getPhoneSettings, ...opts }, {
        platformId: KAKAOTALK_PLATFORM_ID, platformLabel: 'KakaoTalk', prefix: 'kt',
        rootMode: 'container', stackingMode: 'append', hasReset: true, refreshDelayMs: 16, silentRenderErrors: true,
        ui: KT_UI, toastDurationMs: 2200, palette: AVATAR_PALETTE, paletteSeed: 'KT', initialFallback: '?',
        avatar: { tag: 'span', cls: 'yuzi-kt-avatar', mosaicCls: 'is-mosaic', mosaicCellCls: 'yuzi-kt-mosaic-cell', mosaicCountClasses: true, mosaicRequiresTwo: true, checkOwnAssetForGroup: false },
        coverAttr: 'data-kt-cover-open', callAvatarSize: 'is-profile',
        computeUnreadTotal: (convs) => convs.filter(isVisibleConversation).reduce((s, c) => s + (Number(c.unreadCount) || 0), 0),
        onBeforePop: () => {
            openDrawer = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
        },
        onTabSwitch: () => {
            searchQuery = '';
            openDrawer = '';
        },
        onOpenChat: () => {
            openDrawer = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
        },
        onReset: () => {
            chatFolder = 'all';
            searchQuery = '';
            inChatSearchOpen = false;
            inChatSearchQuery = '';
            openDrawer = '';
        },

        setup(ctx) {
            const { facade, session, voiceController, modalKit, renderAvatar, showToast } = ctx;
            const tabBar = (u) => ctx.renderTabBar(KT_TABS, u, { inertTabIndex: true });
            const createBody = (extra = '') => ctx.createScrollBody(extra, extra.includes('is-grouped') ? '10px 16px 28px' : '0');
            const formatKakaoPreview = (conv) => session.formatCleanPreview(conv, ctx.getScopeId()).replace(/\[礼物\]\s*[^|]+\|([^|]+)(?:\|.*)?$/u, '[礼物] $1').trim();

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
                title, defaultNote: 'KakaoPay 转账', step: '1', min: '1', amountPlaceholder: '输入金额（如 35000）',
                notePlaceholder: '备注（选填）', confirmText: '发送', emptyGroupText: '该群聊暂无其他收款成员',
                recipientFirst: true, recipientAttr: 'data-kt-transfer-recipient',
                onSent: async () => {
                    openDrawer = '';
                    if (onSent) await onSent(); else await ctx.reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                },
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
                                title: `自定义送给 ${conv.title} 的礼物`,
                                placeholder: '如：银座限定香水礼盒',
                                confirmText: '送出礼物',
                                onConfirm: (v) => (v ? sendGift('🎁', v, '心意满满的一份礼物') : undefined),
                            }),
                        },
                    ],
                });
            };
            const openCreateGroup = (sd) => ctx.openCreateGroup(sd.allFriends, {
                title: '新建 KakaoTalk 群聊', minFriendsError: '至少需要 2 位 KakaoTalk 好友才能建群',
                namePlaceholder: '输入群聊名称（如：首尔周末小队）', confirmText: '创建群聊',
                listClass: 'phone-ios-group is-scrollable', itemClass: 'phone-ios-row is-tappable',
                checkClass: 'yuzi-ux-checkbox', avatarRenderer: (f) => renderAvatar(f, 'is-msg'),
                onCreated: (res) => {
                    const cid = asText(res?.result?.conversation?.conversationId);
                    return cid ? ctx.openChat(cid, { resetStack: true }) : ctx.render();
                },
            });
            const openNewChat = (sd) => modalKit.openActionSheet({
                title: '新建 KakaoTalk 聊天',
                items: [
                    { label: '添加好友私聊', onSelect: () => ctx.openAddFriend({ title: '添加 KakaoTalk 好友', placeholder: '输入好友姓名（如 金智恩 / 민지）' }) },
                    { label: '创建群聊（勾选好友）', onSelect: () => openCreateGroup(sd) },
                ],
            });
            const confirmDelete = (conv, { title, body, confirmText, successMsg, errorMsg, clearStack = false }) => {
                if (!ctx.getRoot()) return;
                showConfirmDialog(ctx.getRoot(), title, body, async () => {
                    const r = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                    if (!r?.ok) { showToast(r?.error?.message || errorMsg); return; }
                    if (clearStack) ctx.pageStack.length = 0;
                    showToast(successMsg); await ctx.render();
                }, confirmText, '取消');
            };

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
                    top.append(cl, cb); return [top];
                },
                buildBody: (p) => {
                    const bottom = el('div', 'yuzi-kt-profile-bottom');
                    const selfSig = asText(stateData.selfProfile?.signature) || localSelfStatus;
                    const metaParts = [isSelf ? selfSig : (asText(conv.signature) || '오늘도 좋은 하루 보내세요 💛')];
                    if (!isSelf && conv.remark && conv.formalName && conv.remark !== conv.formalName) metaParts.unshift(`原名：${conv.formalName}`);
                    if (!isSelf && (conv.voice?.name || conv.voiceId)) metaParts.push(`音色：${conv.voice?.name || '已绑定'}`);
                    const acts = el('div', 'yuzi-kt-profile-actions');
                    acts.style.rowGap = '14px';
                    const mkAct = (label, icon, onClick, attrs = {}) => {
                        const b = btn('', 'yuzi-kt-profile-act', attrs);
                        b.append(icon, document.createTextNode(label));
                        b.addEventListener('click', onClick);
                        return b;
                    };
                    if (isSelf) {
                        acts.append(
                            mkAct('编辑状态', KT_ICONS.edit(), () => modalKit.openPromptDialog({
                                title: '编辑状态消息',
                                placeholder: '输入状态消息…',
                                initialValue: selfSig,
                                confirmText: '保存',
                                onConfirm: async (v) => {
                                    localSelfStatus = v || localSelfStatus;
                                    const r = await facade.intent.updateCurrentProfile?.({ profile: { signature: v } });
                                    if (r?.ok === false) {
                                        showToast(r?.error?.message || '状态保存失败');
                                        return;
                                    }
                                    showToast('个人状态已更新');
                                    await ctx.render();
                                },
                            })),
                            mkAct('更换头像', KT_ICONS.gallery(), () => p.openAvatarPicker()),
                            mkAct('更换封面', KT_ICONS.calendar(), p.openCoverPicker),
                        );
                    } else {
                        acts.append(
                            mkAct('1:1 聊天', KT_ICONS.chat(), async () => {
                                p.close();
                                if (conv.status === 'contact') await facade.intent.activatePrivateContact?.({ conversationId: p.cid });
                                void ctx.openChat(p.cid);
                            }),
                            mkAct('语音/视频', KT_ICONS.phone(), () => openCallChoice(conv, stateData)),
                            mkAct('改备注', KT_ICONS.edit(), () => ctx.openRemarkPrompt(conv, { title: `修改「${conv.formalName || conv.title}」的备注`, placeholder: '留空则恢复使用原名' }), { 'data-kt-profile-remark': '1' }),
                            mkAct('绑定音色', KT_ICONS.mic(), () => {
                                p.close();
                                void ctx.openContactVoice(conv.personId, conv.voiceId, conv.voice);
                            }, { 'data-kt-profile-voice': '1' }),
                            mkAct('换头像', KT_ICONS.gallery(), () => p.openAvatarPicker()),
                            mkAct('送礼物', KT_ICONS.gift(), () => openGiftPicker(conv)),
                        );
                    }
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
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-kt-header'), acts = el('div', 'yuzi-kt-header-actions');
                acts.append(iconBtn(KT_ICONS.addUser(), 'yuzi-kt-icon-btn', '添加好友', () => openNewChat(stateData)), iconBtn(KT_ICONS.gear(), 'yuzi-kt-icon-btn', '设置', () => ctx.switchTab('more')));
                header.append(textEl('h1', 'yuzi-kt-big-title', '好友'), acts);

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
                frag.append(header, body, tabBar(stateData.unreadTotal)); return frag;
            }

            function renderChatsTab(stateData) {
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-kt-header'), acts = el('div', 'yuzi-kt-header-actions');
                acts.append(iconBtn(KT_ICONS.newChat(), 'yuzi-kt-icon-btn', '新建聊天', () => openNewChat(stateData), { 'data-kt-new-chat': '1' }), iconBtn(KT_ICONS.gear(), 'yuzi-kt-icon-btn', '设置', () => ctx.switchTab('more')));
                header.append(textEl('h1', 'yuzi-kt-big-title', '聊天'), acts);

                const sWrap = el('div', 'yuzi-kt-search-wrap'), sBox = el('div', 'yuzi-kt-search-box');
                const sInp = el('input', 'yuzi-kt-search-input', { type: 'search', placeholder: '搜索聊天室、好友', value: searchQuery });
                sInp.addEventListener('input', () => { searchQuery = sInp.value;
                paintList(); });
                sBox.append(KT_ICONS.search(), sInp); sWrap.append(sBox);

                const vis = stateData.conversations.filter(isVisibleConversation), unreadRooms = vis.filter((c) => (Number(c.unreadCount) || 0) > 0).length;
                const pillBar = el('div', 'yuzi-kt-pill-bar');
                [['all', '全部', 0], ['unread', '未读', unreadRooms], ['group', '群聊', 0]].forEach(([id, lbl, cnt]) => {
                    const p = btn('', `yuzi-kt-pill${chatFolder === id ? ' is-active' : ''}`, { 'data-kt-folder': id });
                    p.append(document.createTextNode(lbl));
                    if (cnt > 0) p.append(textEl('span', 'yuzi-kt-pill-count', String(cnt)));
                    p.addEventListener('click', () => {
                        chatFolder = id;
                        void ctx.render();
                    });
                    pillBar.append(p);
                });

                const body = createBody();
                const paintList = () => {
                    const q = asText(searchQuery).toLowerCase();
                    let list = [...vis];
                    if (chatFolder === 'unread') list = list.filter((c) => (Number(c.unreadCount) || 0) > 0);
                    else if (chatFolder === 'group') list = list.filter((c) => c.kind === 'group');
                    if (q) list = list.filter((c) => asText(c.title).toLowerCase().includes(q) || formatKakaoPreview(c).toLowerCase().includes(q));

                    renderSwipeableChatList(body, {
                        rows: list, emptyClass: 'yuzi-kt-empty', emptyText: q ? `未找到“${searchQuery}”` : '暂无 KakaoTalk 聊天\n点击右上角新建聊天或添加好友',
                        wrapClass: 'yuzi-kt-swipe-wrap', maxLeft: 144, maxRight: 72, bindOnInner: true,
                        renderActions: (conv, clearSwipe) => {
                            const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const left = el('div', 'yuzi-kt-swipe-left'), right = el('div', 'yuzi-kt-swipe-right');
                            const pinB = btn(prefs.pinned ? '取消置顶' : '置顶', 'yuzi-kt-swipe-btn is-pin');
                            pinB.addEventListener('click', () => {
                                clearSwipe();
                                ctx.togglePinPref(conv.conversationId, !prefs.pinned);
                            });
                            left.append(pinB);
                            const muteB = btn(prefs.muted ? '开启提醒' : '免打扰', 'yuzi-kt-swipe-btn is-mute');
                            muteB.addEventListener('click', () => {
                                clearSwipe();
                                ctx.toggleMutePref(conv.conversationId, !prefs.muted);
                            });
                            const delB = btn('退出', 'yuzi-kt-swipe-btn is-delete');
                            delB.addEventListener('click', () => {
                                clearSwipe();
                                confirmDelete(conv, {
                                    title: `退出“${conv.title}”聊天室？`,
                                    body: conv.kind === 'group' ? '将清空本群聊聊天记录（群聊关系保留）。确定继续吗？' : '将清空聊天记录并从列表移除（好友关系保留）。确定继续吗？',
                                    confirmText: '退出',
                                    successMsg: '已退出聊天室',
                                    errorMsg: '退出聊天室失败',
                                });
                            });
                            right.append(muteB, delB);
                            return [left, right];
                        },
                        renderRow: (conv) => {
                            const prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                            const unread = Number(conv.unreadCount) || 0;
                            const row = btn('', 'yuzi-kt-chat-row', { 'data-kt-chat': conv.conversationId });
                            const main = el('div', 'yuzi-kt-row-main'), top = el('div', 'yuzi-kt-row-top');
                            const bot = el('div', 'yuzi-kt-row-bottom'), tg = el('span', 'yuzi-kt-row-title-group');
                            tg.append(textEl('span', 'yuzi-kt-row-name', conv.title));
                            if (conv.kind === 'group') tg.append(textEl('span', 'yuzi-kt-row-count', String(asArray(conv.group?.members).length + (conv.group?.selfExited ? 0 : 1))));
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
                frag.append(header, sWrap, pillBar, body, tabBar(stateData.unreadTotal));
                return frag;
            }

            function renderMoreTab(stateData) {
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-kt-header');
                header.append(textEl('h1', 'yuzi-kt-big-title', '更多'), el('div'));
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
                const sw = el('div'); sw.style.padding = '0 16px 24px';
                const card = el('section', 'yuzi-kt-card-group');
                card.style.border = '1px solid var(--yuzi-kt-separator)';
                card.append(
                    ktCell('编辑个人资料与封面 ›', '', () => openFullProfile({ isSelf: true, stateData }), { attrs: { 'data-kt-more-edit-profile': '1' } }),
                    ktCell('前往 QQ、微信设置 ›', '', () => openSettingsEntry('comm'), { attrs: { 'data-kt-open-comm-settings': '1' } }),
                );
                sw.append(card); body.append(myRow, pay, grid, sw);
                frag.append(header, body, tabBar(stateData.unreadTotal)); return frag;
            }

            // ---------- CHAT ROOM (iOS 26 Liquid Glass) ----------
            function renderChatPage(token, pageInfo, stateData) {
                const toggleSearch = () => {
                    inChatSearchOpen = !inChatSearchOpen;
                    if (!inChatSearchOpen) inChatSearchQuery = '';
                    void ctx.render();
                };
                return createPlatformChatRoom(ctx, token, pageInfo, stateData, {
                    layout: 'canvas-wrap', bgMode: 'img-layer', allowRemoteConvFallback: true, deferredRequiresPacingFlag: false,
                    roomClass: 'yuzi-kt-chat-canvas', customBgImgClass: 'yuzi-kt-chat-custom-bg',
                    streamClass: 'yuzi-kt-stream', streamStyle: 'padding:6px 12px 12px;color:var(--yuzi-kt-text);background:transparent;',
                    formatDeferredText: (st) => `对方当前${st}，消息已暂存未读`,
                    getSearchQuery: () => (inChatSearchOpen ? inChatSearchQuery : ''), matchSearchMessage: cleanMessageCopyText,
                    resolveBgPresetClass: (v) => (KT_BG_PRESETS.find((p) => p.id === (getConvPrefs(ctx.getScopeId(), v.cid).ktBgId || 'slate'))?.cls || ''),
                    needsStickers: () => openDrawer === 'emoticon',
                    renderFallbackChatsTab: renderChatsTab,

                    createHeader: (api) => {
                        const header = el('header', 'yuzi-kt-chat-header'), titleWrap = el('div', 'yuzi-kt-chat-title-wrap'), titleEl = el('span', 'yuzi-kt-chat-title');
                        let countEl = null; titleWrap.append(titleEl);
                        const pill = el('div', 'yuzi-kt-glass-pill');
                        pill.append(
                            iconBtn(KT_ICONS.search(), 'yuzi-kt-glass-pill-btn', '搜索聊天记录', toggleSearch, { 'data-kt-search-toggle': '1' }),
                            iconBtn(KT_ICONS.phone(), 'yuzi-kt-glass-pill-btn', '语音 / 视频通话', () => openCallChoice(api.view.conv, api.view.stateData), { 'data-kt-call-btn': '1' }),
                            iconBtn(KT_ICONS.menu(), 'yuzi-kt-glass-pill-btn', '聊天室菜单', () => ctx.pushPage({ type: 'room-menu', conversationId: api.cid }), { 'data-kt-room-menu': api.cid }),
                        );
                        header.append(iconBtn(KT_ICONS.back(), 'yuzi-kt-glass-circle', '返回', () => ctx.popPage(), { 'data-kt-back': '1' }), titleWrap, pill);
                        return {
                            el: header,
                            sync: () => {
                                titleEl.textContent = api.view.conv.title;
                                if (api.isGroup) {
                                    if (!countEl) {
                                        countEl = el('span', 'yuzi-kt-chat-count');
                                        titleWrap.append(countEl);
                                    }
                                    countEl.textContent = String(asArray(api.view.conv.group?.members).length + (api.view.conv.group?.selfExited ? 0 : 1));
                                } else { countEl?.remove(); countEl = null; }
                            },
                        };
                    },

                    createSearchBar: (api) => {
                        let barEl = null, inpEl = null;
                        return {
                            sync: () => {
                                if (inChatSearchOpen) {
                                    if (!barEl) {
                                        barEl = el('div', 'yuzi-kt-search-bar', { 'data-kt-inchat-search': '1' });
                                        inpEl = el('input', '', { type: 'search', placeholder: '搜索本聊天室消息…', value: inChatSearchQuery });
                                        inpEl.addEventListener('input', () => {
                                            inChatSearchQuery = inpEl.value;
                                            void ctx.render();
                                        });
                                        const cl = btn('关闭', 'yuzi-ux-btn');
                                        cl.style.padding = '5px 10px';
                                        cl.addEventListener('click', toggleSearch);
                                        barEl.append(inpEl, cl);
                                        api.room.insertBefore(barEl, api.stream);
                                    } else if (inpEl && inpEl.value !== inChatSearchQuery) inpEl.value = inChatSearchQuery;
                                } else if (barEl) { barEl.remove(); barEl = inpEl = null; }
                            },
                        };
                    },

                    renderMessages: (api, visibleMsgs) => {
                        const { conv, isGroup, convPresence, stateData: sd, selfName, memberMap, resolvePersonName } = api.view;
                        const searchKw = inChatSearchOpen ? asText(inChatSearchQuery) : '';
                        if (!visibleMsgs.length) {
                            const fb = formatStoryTimeDivider(sd.context.storyTime, '', { dateOnly: true, dateStyle: 'zh-ymd' });
                            if (fb) api.stream.append(textEl('div', 'yuzi-kt-date-pill', fb));
                            return;
                        }

                        const openMsgMenu = (msg) => {
                            const t = asText(msg?.type) || 'text', isSys = msg?.senderType === 'system' || t === 'system';
                            if (t === 'recalled' || isSys) {
                                openPlatformMessageActionSheet({ facade, scopeId: ctx.getScopeId(), platform: KAKAOTALK_PLATFORM_ID, conversation: conv, message: msg, allMessages: visibleMsgs, selfName, resolvePersonName, container: ctx.getRoot(), onUpdated: () => ctx.reloadChat(api.cid, { retain: true }), onToast: showToast });
                                return;
                            }
                            const actions = buildPlatformMessageActions({
                                facade, session, platform: KAKAOTALK_PLATFORM_ID, scopeId: ctx.getScopeId(), conversation: conv, message: msg, visibleMessages: visibleMsgs, selfName, resolvePersonName,
                                getRoot: ctx.getRoot, showToast, reportError: ctx.reportError, modalKit, onReload: () => ctx.reloadChat(api.cid, { retain: true }),
                                onQuote: (m) => {
                                    replyTargetByConv.set(api.cid, m);
                                    void ctx.render();
                                }, copyText: cleanMessageCopyText,
                                icons: { quote: KT_ICONS.reply, copy: KT_ICONS.copy, edit: KT_ICONS.edit, recall: KT_ICONS.undo, showStory: KT_ICONS.shareStory, multiStory: KT_ICONS.multiSelect, delete: KT_ICONS.trash },
                                labels: { quote: '回复', editTransfer: '编辑转账备注', showStory: '给正文角色看', multiStory: '多选给正文看' },
                                confirmDelete: (doDel) => { if (ctx.getRoot()) showConfirmDialog(ctx.getRoot(), '删除消息', '确定删除这条消息吗？删除后无法恢复。', () => Promise.resolve(doDel()).catch(ctx.reportError), '删除', '取消'); },
                            });
                            openPlatformReactionContextOverlay({
                                overlayClass: 'yuzi-kt-overlay', overlayAttr: 'data-kt-msg-overlay', layerClass: 'yuzi-kt-layer', getRoot: ctx.getRoot,
                                reactBarClass: 'yuzi-kt-react-bar', reactBtnClass: 'yuzi-kt-react-btn', reactAttr: 'data-kt-react', activeReactBg: 'rgba(254, 229, 0, 0.34)',
                                menuClass: 'yuzi-kt-ctx-menu', itemClass: 'yuzi-kt-ctx-item', reactions: KT_REACTIONS, activeReactions: getMessageReactions(ctx.getScopeId(), msg.messageId),
                                actions, onToggleReaction: (em) => {
                                    toggleMessageReaction(ctx.getScopeId(), msg.messageId, em);
                                    void ctx.render();
                                },
                                closeOverlays: ctx.closeOverlays, mountOverlay: ctx.mountTrackedOverlay, reportError: ctx.reportError,
                            });
                        };

                        let lastDay = null;
                        const latestNpcSeq = isGroup ? Number.NEGATIVE_INFINITY : getLatestNonSelfMessageSequence(visibleMsgs);
                        let lastGroupReplyIdx = -1;
                        if (isGroup) {
                            for (let i = visibleMsgs.length - 1; i >= 0; i -= 1) {
                                const m = visibleMsgs[i];
                                if (m && m.senderType !== 'self' && m.senderType !== 'system') {
                                    lastGroupReplyIdx = i;
                                    break;
                                }
                            }
                        }
                        visibleMsgs.forEach((msg, idx) => {
                            const day = storyDayStart(parseStoryTime(msg.storyTime));
                            if (day !== null && day !== lastDay) {
                                lastDay = day;
                                const dl = formatStoryTimeDivider(msg.storyTime, '', { dateOnly: true, dateStyle: 'zh-ymd' });
                                if (dl) api.stream.append(textEl('div', 'yuzi-kt-date-pill', dl));
                            }
                            if (msg.senderType === 'system' || msg.type === 'system') {
                                api.stream.append(textEl('div', 'yuzi-kt-date-pill', stripCallIdSuffix(asText(msg.content))));
                                return;
                            }
                            if (msg.type === 'recalled') {
                                const rec = textEl('div', 'yuzi-kt-date-pill', msg.senderType === 'self' ? '你撤回了一条消息' : `${asText(msg.senderName) || conv.title} 撤回了一条消息`, { 'data-kt-msg': msg.messageId });
                                api.bindLongPress(rec, () => openMsgMenu(msg));
                                api.stream.append(rec);
                                return;
                            }

                            const own = msg.senderType === 'self', { samePrev, isFirst, isTail } = computeMessageCluster(visibleMsgs, idx);
                            const rec = own && !isGroup
                                ? getSelfMessageReceiptState(KAKAOTALK_PLATFORM_ID, msg, convPresence, latestNpcSeq)
                                : { showUnreadOne: own && idx >= lastGroupReplyIdx };
                            const row = el('article', ['yuzi-kt-msg-row', own ? 'is-self' : 'is-other', samePrev ? 'is-cont' : '', isFirst ? 'is-first' : '', searchKw ? 'yuzi-kt-search-hit' : ''].filter(Boolean).join(' '), { 'data-kt-msg': msg.messageId });
                            if (!own) {
                                const avCol = el('div', 'yuzi-kt-avatar-col');
                                if (isFirst) avCol.append(iconBtn(renderAvatar(isGroup ? (memberMap.get(msg.senderId) || { formalName: msg.senderName }) : conv, 'is-msg'), '', '查看资料', isGroup ? null : () => openFullProfile({ isSelf: false, conv, stateData: sd })));
                                row.append(avCol);
                            }

                            const col = el('div', 'yuzi-kt-msg-col');
                            if (!own && isFirst) col.append(textEl('span', 'yuzi-kt-sender-name', isGroup ? (asText(msg.senderName) || '成员') : conv.title));
                            const line = el('div', 'yuzi-kt-bubble-line'), raw = asText(msg.content);
                            const gift = parseKtGiftMessage(raw), ci = parseCallBubbleMessage(raw);
                            let contentNode;
                            if (msg.type === 'sticker') {
                                contentNode = buildStickerBubbleNode(ctx, msg, { wrapClass: 'yuzi-kt-sticker-wrap', imgClass: 'yuzi-kt-emoticon-img', fallbackClass: 'yuzi-kt-bubble', attrName: 'data-kt-sticker-msg', stickerKey: msg.stickerId || msg.messageId });
                            } else if (gift) {
                                const gc = el('div', 'yuzi-kt-gift-card', { 'data-kt-gift-card': '1' }), ban = el('div', 'yuzi-kt-gift-banner'), inf = el('div');
                                inf.append(textEl('div', 'yuzi-kt-gift-title', gift.title), textEl('div', 'yuzi-kt-gift-brand', 'KakaoTalk 선물하기 · 电子礼物券'));
                                ban.append(textEl('span', 'yuzi-kt-gift-emoji', gift.emoji), inf);
                                gc.append(ban, textEl('div', 'yuzi-kt-gift-body', gift.note || '送给你的一份小礼物 💛'));
                                contentNode = gc;
                            } else if (ci) {
                                contentNode = buildCallBubbleNode(ctx, ci, 'data-kt-call-bubble');
                            } else if (msg.type === 'transfer') {
                                const tr = asObject(msg.transfer), status = asText(tr.status) || 'pending', recName = tr.recipientId && tr.recipientId !== '__self__' ? resolvePersonName(tr.recipientId) : '';
                                const stLbl = status === 'accepted' ? '已收款' : (status === 'returned' || status === 'rejected') ? '已退回' : '待领取';
                                const card = el('div', 'yuzi-kt-pay-msg'), hd = el('div', 'yuzi-kt-pay-msg-head'), bd = el('div', 'yuzi-kt-pay-msg-body');
                                hd.append(textEl('span', '', '💬 kakao pay'), textEl('span', '', '转账'));
                                bd.append(textEl('div', 'yuzi-kt-pay-msg-amount', formatPlatformMoney(tr.amount, tr.currency, '韩元')), textEl('div', 'yuzi-kt-pay-msg-note', [recName ? `转给 ${recName}` : '', asText(tr.note) || 'KakaoPay 转账', stLbl].filter(Boolean).join(' · ')));
                                if (!own && status === 'pending' && (!isGroup || !tr.recipientId || tr.recipientId === '__self__')) {
                                    bd.append(buildInlineTransferActions(ctx, conv, msg, { rowClass: 'yuzi-kt-pay-msg-actions', btnClass: 'yuzi-kt-pay-msg-btn', acceptClass: 'is-primary', returnClass: '', acceptLabel: '领取', acceptAttr: 'data-kt-pay-accept', returnAttr: 'data-kt-pay-return', acceptToast: 'KakaoPay 已收款' }));
                                }
                                card.append(hd, bd); contentNode = card;
                            } else if (msg.type === 'image' || msg.type === 'video') {
                                const isVid = msg.type === 'video';
                                contentNode = buildMediaBubbleNode(ctx, conv, msg, { cardClass: 'yuzi-kt-media-card', hasImageOnCard: true, fallbackText: `${isVid ? '🎬 ' : '🖼 '}${raw || (isVid ? '视频消息' : '照片')}`, imggenAttr: isVid ? '' : 'data-kt-imggen', isVideo: isVid }).wrap;
                            } else {
                                const b = el('div', 'yuzi-kt-bubble');
                                if (msg.quote) {
                                    const q = el('div', 'yuzi-kt-inline-quote');
                                    q.append(textEl('div', 'yuzi-kt-inline-quote-title', `回复 ${asText(msg.quote.senderName) || '消息'}`), textEl('div', 'yuzi-kt-inline-quote-body', parseQQVoiceText(stripCallIdSuffix(asText(msg.quote.content))).displayText));
                                    b.append(q);
                                }
                                if (msg.type === 'voice') {
                                    const txt = parseQQVoiceText(raw).displayText, playing = voiceController.isPlaying(msg.messageId), loading = voiceController.isLoading(msg.messageId);
                                    const vr = el('div', `yuzi-kt-voice-bubble${playing ? ' is-playing' : ''}${loading ? ' is-voice-loading' : ''}`);
                                    const pb = iconBtn(KT_ICONS.play(), 'yuzi-kt-voice-play', '', (e) => {
                                        e.stopPropagation();
                                        void voiceController.togglePlay({ conversationId: api.cid, message: msg, onFallbackTranscript: () => {
                                            expandedVoiceIds.add(msg.messageId);
                                            void ctx.render();
                                        } });
                                    }, { 'data-kt-voice-play': msg.messageId });
                                    pb.disabled = loading;
                                    const dur = textEl('span', '', loading ? '合成中…' : `${playing ? '播放中 ' : '语音 '}0:${String(Math.max(3, Math.ceil(txt.length / 4))).padStart(2, '0')}`);
                                    dur.style.fontWeight = '700';
                                    vr.append(pb, dur, buildVoiceTranscriptBtn(expandedVoiceIds.has(msg.messageId), () => {
                                        expandedVoiceIds.has(msg.messageId) ? expandedVoiceIds.delete(msg.messageId) : expandedVoiceIds.add(msg.messageId);
                                        void ctx.render();
                                    }));
                                    b.append(vr);
                                    if (expandedVoiceIds.has(msg.messageId)) b.append(textEl('div', 'yuzi-kt-voice-transcript', txt));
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
                            line.append(contentNode, meta); col.append(line);
                            const reacts = getMessageReactions(ctx.getScopeId(), msg.messageId);
                            if (reacts.length) {
                                const rw = el('div', 'yuzi-kt-reactions');
                                reacts.forEach((em) => rw.append(textEl('span', 'yuzi-kt-react-chip', `${em} 1`)));
                                col.append(rw);
                            }
                            row.append(col); api.stream.append(row);
                        });
                    },

                    createComposer: (api) => {
                        let replyBarEl = null, replyTextEl = null, drawerEl = null, drawerSig = '', curAction = 'default', disabled = false;
                        const compWrap = el('form', 'yuzi-kt-composer-wrap', { 'data-kt-composer': api.cid, 'data-phone-bottom-bar': '' });
                        compWrap.addEventListener('submit', (e) => e.preventDefault());
                        const capsule = el('div', 'yuzi-kt-composer-capsule');
                        const toggleDr = (k) => { if (!disabled) {
                            openDrawer = openDrawer === k ? '' : k;
                            void ctx.render();
                        } };
                        const plusBtn = iconBtn(KT_ICONS.plus(), 'yuzi-kt-cap-btn is-plus', '附件', () => toggleDr('attach'), { 'data-kt-attach-btn': '1' });
                        const emoBtn = iconBtn(KT_ICONS.smiley(), 'yuzi-kt-cap-btn', '表情包', () => toggleDr('emoticon'), { 'data-kt-emo-btn': '1' });
                        const rightSlot = el('div');
                        rightSlot.style.cssText = 'display:flex;align-items:center;gap:4px;flex:0 0 auto;';
                        const sharpBtn = btn('#', 'yuzi-kt-cap-btn is-sharp', { 'aria-label': '聊天记录搜索', 'data-kt-sharp-search': '1' });
                        sharpBtn.addEventListener('click', toggleSearch);
                        const stopBtn = createStopGenButton(ctx, api, { label: '停止', icon: KT_ICONS.stop, attrs: { 'aria-label': '停止生成', 'data-kt-stop-btn': '1' } });

                        const syncSend = () => {
                            const has = asText(input.value).length > 0;
                            if (curAction === 'stop') rightSlot.replaceChildren(stopBtn);
                            else if (curAction === 'send') rightSlot.replaceChildren(...(has ? [sendBtn, batchBtn] : [batchBtn]));
                            else rightSlot.replaceChildren(has ? sendBtn : sharpBtn);
                        };
                        const clearDraft = () => {
                            drafts.delete(api.cid);
                            replyTargetByConv.delete(api.cid);
                            openDrawer = '';
                            input.value = '';
                            ctx.composerAutoHeight.schedule(input);
                            syncSend();
                        };
                        const batchBtn = createBatchSendButton(ctx, api, {
                            attrs: { 'aria-label': '请求回复', 'data-kt-batch-send-btn': '1' },
                            getQuoteMessageId: () => asText(replyTargetByConv.get(api.cid)?.messageId),
                            getDraftText: () => input.value, onDraftSaved: clearDraft, failToast: '暂无可发送的待回复消息',
                        }).button;
                        const doSend = async () => {
                            if (disabled || !asText(input.value)) return;
                            const raw = input.value;
                            const quoted = replyTargetByConv.get(api.cid);
                            clearDraft();
                            try {
                                await api.submitText(raw, { quoteMessageId: quoted?.messageId || '' });
                            } catch (err) {
                                drafts.set(api.cid, raw);
                                if (quoted) replyTargetByConv.set(api.cid, quoted);
                                input.value = raw;
                                ctx.composerAutoHeight.schedule(input);
                                syncSend();
                                ctx.reportError(err);
                            }
                        };
                        const sendBtn = iconBtn(KT_ICONS.sendUp(), 'yuzi-kt-send-btn', '发送', () => void doSend(), { 'data-kt-send-btn': '1' });
                        const input = api.wireTextarea(el('textarea', 'yuzi-kt-input', { rows: '1', 'data-kt-input': '1' }), { drafts, onInputExtra: syncSend, onSubmit: () => void doSend() });
                        capsule.append(plusBtn, input, emoBtn, rightSlot);
                        compWrap.append(capsule);

                        const openCustomStickers = () => {
                            openDrawer = '';
                            ctx.openStickerSheet(api.view.conv);
                        };
                        const promptMedia = (title, placeholder, sendFn) => ctx.promptSendText(api.view.conv, { title, placeholder, sendFn, onSent: () => { openDrawer = ''; } });

                        return {
                            el: compWrap, getInput: () => input, getDeferredAnchor: () => replyBarEl || compWrap,
                            sync: (stickers) => {
                                const rt = replyTargetByConv.get(api.cid) || null;
                                if (rt) {
                                    if (!replyBarEl) {
                                        replyBarEl = el('div', 'yuzi-kt-reply-bar');
                                        replyTextEl = el('span');
                                        replyBarEl.append(replyTextEl, iconBtn(KT_ICONS.close(), 'yuzi-kt-icon-btn', '', () => {
                                            replyTargetByConv.delete(api.cid);
                                            void ctx.render();
                                        }));
                                        api.room.insertBefore(replyBarEl, compWrap);
                                    }
                                    replyTextEl.textContent = `回复 ${rt.senderType === 'self' ? '我' : (asText(rt.senderName) || api.view.conv.title)}：${formatInlinePreview(rt).slice(0, 26)}`;
                                } else if (replyBarEl) {
                                    replyBarEl.remove();
                                    replyBarEl = replyTextEl = null;
                                }

                                const batchMode = api.view.batchMode, phase = asText(api.view.conv.request?.phase) || 'idle';
                                const pend = Math.max(0, Math.trunc(Number(api.view.conv.request?.pendingUserMessageCount) || 0));
                                curAction = composerAction({ enabled: batchMode, phase });
                                disabled = api.view.conv.readOnly === true || api.view.conv.muted === true;
                                if (disabled && openDrawer) openDrawer = '';
                                plusBtn.disabled = emoBtn.disabled = input.disabled = batchBtn.disabled = disabled;
                                input.placeholder = api.view.conv.muted ? '你在本群已被禁言' : api.view.conv.readOnly ? '该会话当前为只读状态' : (batchMode ? '输入消息（回车暂存，点发送键请求回复）' : '输入消息');
                                sendBtn.setAttribute('aria-label', batchMode ? '暂存消息' : '发送');
                                batchBtn.textContent = pend > 0 ? `请求回复(${pend})` : '请求回复';
                                syncSend();

                                if (!openDrawer) {
                                    drawerEl?.remove();
                                    drawerEl = null;
                                    drawerSig = '';
                                    return;
                                }
                                const nextDrawerSig = openDrawer === 'emoticon'
                                    ? `emoticon:${asArray(stickers).map((s) => `${asText(s?.stickerId)}:${asText(s?.description)}`).join('|')}`
                                    : openDrawer;
                                if (nextDrawerSig === drawerSig && drawerEl) return;
                                drawerSig = nextDrawerSig;
                                if (openDrawer === 'emoticon') {
                                    drawerEl?.remove();
                                    drawerEl = buildInlineStickerDrawer(ctx, api.view.conv, stickers, {
                                        drawerClass: 'yuzi-kt-drawer', drawerAttrs: { 'data-kt-emo-drawer': '1' }, grabberClass: 'yuzi-kt-drawer-grabber',
                                        gridClass: 'yuzi-pf-sticker-grid', gridAttrs: { 'data-kt-custom-sticker-grid': '1' },
                                        cellClass: 'yuzi-pf-sticker-cell', sendAttr: 'data-kt-send-sticker',
                                        manageBtnStyle: 'font-size:12.5px;font-weight:700;color:var(--yuzi-kt-text);padding:4px 10px;border-radius:999px;background:var(--yuzi-kt-pill-bg);',
                                        manageBtnAttr: 'data-kt-manage-stickers', addTileAttr: 'data-kt-open-sticker-sheet', addTileIcon: KT_ICONS.plus, addTileFirst: true,
                                        onOpenManage: openCustomStickers, onSent: async () => {
                                            openDrawer = '';
                                            await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                        },
                                    });
                                    api.room.append(drawerEl);
                                } else if (openDrawer === 'attach') {
                                    drawerEl?.remove(); drawerEl = el('div', 'yuzi-kt-drawer');
                                    const openPhotoPicker = () => modalKit.openActionSheet({
                                        title: '发送照片',
                                        items: [
                                            { label: '输入图片画面描述（支持 AI 生图）', onSelect: () => promptMedia('发送照片', '输入画面描述…', (v) => session.sendImage(api.cid, v, { isGroup: api.isGroup })) },
                                            {
                                                label: '从本地相册上传照片',
                                                onSelect: () => pickImageFiles(async ([sel]) => {
                                                    if (!sel?.file || ctx.isDisposed()) return;
                                                    const s = await facade.intent.saveMedia?.({ media: { kind: 'image', conversationId: api.cid, blob: sel.file, mimeType: sel.file.type || 'image/png' } });
                                                    if (!s?.ok || !s.media?.assetId) {
                                                        showToast(s?.error?.message || '照片上传失败');
                                                        return;
                                                    }
                                                    openDrawer = '';
                                                    const r = await session.sendImage(api.cid, '[照片]', { assetId: s.media.assetId, isGroup: api.isGroup });
                                                    if (!r?.ok) {
                                                        showToast(r?.error?.message || '发送照片失败');
                                                        return;
                                                    }
                                                    await ctx.reloadChat(api.cid, { retain: true, scrollBottom: true });
                                                }, { multiple: false, maxSizeMB: 8, onError: (m) => showToast(m || '读取图片失败') }),
                                            },
                                        ],
                                    });
                                    const tiles = [
                                        { label: '照片', bg: '#34C759', icon: KT_ICONS.gallery, onClick: openPhotoPicker },
                                        { label: '视频', bg: '#5856D6', icon: KT_ICONS.video, onClick: () => promptMedia('发送视频消息', '输入视频画面描述…', (v) => session.sendVideo(api.cid, v, { isGroup: api.isGroup })) },
                                        { label: '语音', bg: '#FF9500', icon: KT_ICONS.mic, onClick: () => promptMedia('发送语音消息', '输入语音内容…', (v) => session.sendVoice(api.cid, v, { isGroup: api.isGroup })) },
                                        { label: 'KakaoPay', bg: '#FEE500', ink: '#191919', icon: KT_ICONS.wallet, onClick: () => openTransfer(api.view.conv) },
                                        { label: '送礼物', bg: '#FF5D8F', icon: KT_ICONS.gift, onClick: () => {
                                            openDrawer = '';
                                            openGiftPicker(api.view.conv);
                                        } },
                                        { label: '表情包', bg: '#00B8D9', icon: KT_ICONS.smiley, onClick: openCustomStickers },
                                    ];
                                    if (!api.isGroup) tiles.push({ label: '语音/视频', bg: '#2563EB', icon: KT_ICONS.phone, onClick: () => {
                                        openDrawer = '';
                                        openCallChoice(api.view.conv, api.view.stateData);
                                    } });
                                    drawerEl.append(el('div', 'yuzi-kt-drawer-grabber'), buildAttachTileGrid({ gridClass: 'yuzi-kt-attach-grid', itemClass: 'yuzi-kt-attach-item', iconWrapClass: 'yuzi-kt-attach-circle', attrName: 'data-kt-attach-item', useSpanLabel: false, tiles }));
                                    api.room.append(drawerEl);
                                }
                            },
                        };
                    },
                });
            }

            // ---------- SUBPAGE: Room Menu ----------
            function renderRoomMenuPage(page, stateData) {
                const conv = stateData.conversations.find((c) => c.conversationId === page.conversationId);
                if (!conv) { ctx.pageStack.pop(); return renderChatsTab(stateData); }
                const isGroup = conv.kind === 'group', prefs = getConvPrefs(ctx.getScopeId(), conv.conversationId);
                const wbOn = stateData.globalSettings?.worldbook?.enabled === true, wbLbl = !wbOn ? '全局未开' : (conv.injection?.enabled === true ? '已开启' : '已关闭');
                const frag = document.createDocumentFragment(), header = el('header', 'yuzi-kt-sub-header');
                header.append(iconBtn(KT_ICONS.back(), 'yuzi-kt-icon-btn', '返回', () => ctx.popPage(), { 'data-kt-back': '1' }), textEl('h1', 'yuzi-kt-sub-title', isGroup ? '群聊设置' : '聊天室设置'), el('div'));
                const body = createBody('is-grouped'), g1 = el('section', 'yuzi-kt-card-group'), g2 = el('section', 'yuzi-kt-card-group'), g3 = el('section', 'yuzi-kt-card-group');
                const swBase = { cellClass: 'yuzi-kt-cell', labelClass: 'yuzi-kt-cell-label', switchClass: 'yuzi-kt-switch', trackClass: 'yuzi-kt-switch-track' };

                if (!isGroup) {
                    g1.append(
                        ktCell('好友备注', asText(conv.remark) || '未设置', () => ctx.openRemarkPrompt(conv, { title: `修改「${conv.formalName || conv.title}」的备注`, placeholder: '留空则恢复使用原名' }), { attrs: { 'data-kt-room-remark': '1' } }),
                        ktCell('联系人音色（Fish Audio）', conv.voice?.name || (conv.voiceId ? '已绑定' : '未配置'), () => void ctx.openContactVoice(conv.personId, conv.voiceId, conv.voice), { attrs: { 'data-kt-room-voice': '1' } }),
                    );
                } else {
                    g1.append(ktCell('群聊管理', `${asArray(conv.group?.members).length + (conv.group?.selfExited ? 0 : 1)} 人 ›`, () => ctx.openGroupManage(conv, stateData), { attrs: { 'data-kt-room-group-manage': '1' } }));
                }
                g1.append(
                    makeSwitchRow({ ...swBase, label: '消息免打扰', checked: prefs.muted, attrs: { 'data-kt-room-mute': '1' }, onChange: (m) => ctx.toggleMutePref(conv.conversationId, m, false) }),
                    makeSwitchRow({ ...swBase, label: '置顶聊天', checked: prefs.pinned, attrs: { 'data-kt-room-pin': '1' }, onChange: (p) => ctx.togglePinPref(conv.conversationId, p, false) }),
                );
                const curBg = KT_BG_PRESETS.find((p) => p.id === (prefs.ktBgId || 'slate'))?.label || '经典雾霾蓝';
                g2.append(
                    ktCell('聊天室背景', asText(conv.backgroundAssetId) ? '自定义图片' : curBg, () => openWallpaperPresetSheet(ctx, conv, { title: '切换 KakaoTalk 聊天背景', presets: KT_BG_PRESETS, prefKey: 'ktBgId', uploadTitle: '上传聊天室背景', uploadLabel: '从相册 / 图库上传背景图' })),
                    ktCell(isGroup ? '更换群头像' : '更换对方头像', '点击选择', () => ctx.openProfileMediaSheet({ title: `更换“${conv.title}”的头像`, owner: isGroup ? 'group' : 'private', conversationId: conv.conversationId, fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar', currentAssetId: resolvePlatformAvatarAssetId(conv, KAKAOTALK_PLATFORM_ID), hasOverride: !isGroup && hasPlatformAvatarOverride(conv, KAKAOTALK_PLATFORM_ID) })),
                    ktCell('单会话世界书配置', `${wbLbl} ›`, () => ctx.openWorldbook(conv, stateData), { attrs: { 'data-kt-room-worldbook': '1' } }),
                    ktCell('所属通讯软件', 'KakaoTalk（可迁移）', () => ctx.openMigrate(conv)),
                );
                g3.append(ktCell(isGroup ? '清空群聊记录' : '清空并离开聊天室', '', () => confirmDelete(conv, {
                    title: isGroup ? '清空群聊记录' : `确定离开“${conv.title}”？`,
                    body: isGroup ? '将清空本群全部聊天记录，群聊关系仍会保留。确定继续吗？' : '将清空本会话全部聊天记录并从消息列表移除（好友关系仍保留）。确定继续吗？',
                    confirmText: isGroup ? '清空' : '离开',
                    successMsg: isGroup ? '已清空群聊记录' : '已离开聊天室',
                    errorMsg: '操作失败',
                    clearStack: true,
                }), { danger: true }));
                body.append(g1, g2, g3); frag.append(header, body); return frag;
            }

            return {
                renderTab: (_tok, tab, sd) => (tab === 'friends' ? renderFriendsTab(sd) : tab === 'more' ? renderMoreTab(sd) : renderChatsTab(sd)),
                renderPage: (tok, page, sd) => (page.type === 'chat' ? renderChatPage(tok, page, sd) : page.type === 'room-menu' ? renderRoomMenuPage(page, sd) : renderChatsTab(sd)),
            };
        },
    });
}
