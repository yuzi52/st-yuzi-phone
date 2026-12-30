import { createOpenedConversationSync } from './platform-shell-kit.js';
import { createVoicePlaybackController } from '../voice/playback.js';
import { mountQQSkin } from '../../content-presets/qq-skin.js';
import { t } from '../../i18n/index.js';
import { createMessageWindow, mergeMessagePage, reconcileMessageScrollAnchor } from './message-window.js';
import { createAssistantUI } from './assistant.js';
import { fileToDataUrl, loadImage, pickImageFiles } from '../../settings-app/services/media-upload.js';
import { openAvatarFrameCalibrationDialog } from './avatar-frame-calibration.js';
import { createPhoneNavIconElement } from '../../phone-core/navigation-ui.js';
import { isScrollContainerNearBottom } from '../../phone-core/stable-scroll-anchor.js';
import { createPhoneViewScrollState } from '../../phone-core/view-scroll-state.js';
import { getPhoneSettings } from '../../settings.js';
import { createEmojiPanelTemporaryLayerController } from './emoji-panel.js';
import { createStickerUploadDialog } from './sticker-upload-dialog.js';
import { bindConversationSwipeGesture, resolveConversationSwipe } from './conversation-swipe.js';
import { bindMessageQuoteSwipeGesture } from './message-swipe.js';
import {
    createComposerAutoHeightController, createComposerBatchSubmitter, normalizeComposerSubmission,
    shouldSubmitComposerKey,
} from './composer.js';
import { createQuoteDrafts, createMessageMenuController, submitQuotedTextMessage } from './message-menu.js';
import { createMessageSelection, deleteSelectedMessages } from './message-selection.js';
import { handleIncomingTransfer, submitNarrativeMessage, submitTransferMessage } from './narrative-tools.js';
import { createRenderLeaseCoordinator } from './render-lease-coordinator.js';
import { createViewSnapshotCache } from './view-snapshot-cache.js';
import { consumePendingChatOpenTarget, subscribePendingChatOpenTarget } from './notification-navigation.js';
import { QQ_FIGMA_ROOT_ICON_MAP, createQQFigmaIconElement } from './figma-icons.js';
import { downloadJsonPack, pickJsonPackFile } from './json-pack-actions.js';
import { createQQOverlays } from './overlays.js';
import { createContactActions } from './contact-actions.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { asText, asInteger, createElement, createButton, createCancelButton } from './qq-elements.js';
import {
    countGraphemes, normalizeContactName, messageContent, needsTimeDivider, chatTitle,
    groupRoleLabel, chatStatusText, groupTransferRecipients, transferRecipientName,
    canCurrentUserHandleTransfer, groupMemberManagementActions, groupLifecycleAction,
    groupFriendCandidates, canCreateUserGroup, shouldRenameGroup, conversationDeletionCopy,
    isNearMessageBottom, formatUnreadBadge, countIncomingJumpMessages, loadMessageRootModel,
    planConversationListAnchor, messageScrollKeys, captureConversationListAnchor,
    restoreConversationListAnchor, scheduleConversationListAnchorRestore,
    contactDirectoryBucket, groupContactsForDirectory, profileViewModel, loadContactsRootModel,
    shouldCloseConversationSwipe,
} from './conversation-model.js';
import {
    EMPTY_PAGE, replaceMessageInPage, normalizeGeneratedImagePath,
    createImageGenerationTaskController, createVoiceSynthesisTaskController,
} from './message-tasks.js';
import { qqSettingsGroup, createSettingsSaveQueue, loadQQSettingsModel, saveQQSettings } from './settings-model.js';
import { createSettingsPages } from './settings-pages.js';
import { currentProfileName, createProfilePages } from './profile-pages.js';
import { createImageLibrary } from './image-library.js';
import { createMessageStream } from './message-stream.js';
import { createChatComposer, TOOL_META } from './chat-composer.js';
import { createProfileImages } from './profile-images.js';
import { createChatVisuals } from './chat-visuals.js';

const TABS = Object.freeze([
    ['messages', '消息'],
    ['contacts', '联系人'],
    ['assistant', '助手'],
    ['settings', '设置'],
]);
const QQ_CONTACT_PACK_FILENAME = '玉子QQ联系人.json';

const TAB_META = Object.freeze({
    messages: Object.freeze({ icon: QQ_FIGMA_ROOT_ICON_MAP.messages }),
    contacts: Object.freeze({ icon: QQ_FIGMA_ROOT_ICON_MAP.contacts }),
    assistant: Object.freeze({ icon: QQ_FIGMA_ROOT_ICON_MAP.assistant }),
    settings: Object.freeze({ icon: QQ_FIGMA_ROOT_ICON_MAP.settings }),
});

const LOCAL_SEND_REASONS = ['manual-message-saved', 'manual-send-accepted', 'manual-request-retried'];

export { formatUnreadBadge, countIncomingJumpMessages, shouldCloseConversationSwipe } from './conversation-model.js';
function createMediaRenderLeaseCoordinator(facade, { cacheLimit = 0, decodeImage = false } = {}) {
    return createRenderLeaseCoordinator({
        acquire: async (assetId) => {
            const result = await facade.query.mediaRender({ assetId });
            const render = result?.ok && result.render?.leaseId && result.render?.url
                ? { ...result.render, media: result.media }
                : null;
            if (render && decodeImage) {
                try {
                    const image = await loadImage(render.url);
                    await image.decode?.();
                } catch {
                    await facade.intent.releaseMediaRender?.({ leaseId: render.leaseId });
                    return null;
                }
            }
            return render;
        },
        release: (render) => facade.intent.releaseMediaRender?.({ leaseId: render.leaseId }),
        cacheLimit,
    });
}

export const __test__ = Object.freeze({
    loadMessageRootModel,
    loadContactsRootModel,
    contactDirectoryBucket,
    groupContactsForDirectory,
    profileViewModel,
    formatUnreadBadge,
    countIncomingJumpMessages,
    planConversationListAnchor,
    captureConversationListAnchor,
    restoreConversationListAnchor,
    scheduleConversationListAnchorRestore,
    normalizeContactName,
    countGraphemes,
    chatTitle,
    chatStatusText,
    groupRoleLabel,
    groupTransferRecipients,
    transferRecipientName,
    canCurrentUserHandleTransfer,
    groupMemberManagementActions,
    groupLifecycleAction,
    groupFriendCandidates,
    canCreateUserGroup,
    shouldRenameGroup,
    conversationDeletionCopy,
    mergeMessagePage,
    replaceMessageInPage,
    normalizeGeneratedImagePath,
    createImageGenerationTaskController,
    needsTimeDivider,
    isNearMessageBottom,
    resolveConversationSwipe,
    shouldCloseConversationSwipe,
    loadQQSettingsModel,
    saveQQSettings,
    createSettingsSaveQueue,
});

export function createQQApp({
    facade,
    shell = {},
    onError = () => {},
    scopeId = '',
    getSettings = getPhoneSettings,
    isVisible = () => true,
    isCurrent = () => true,
    onDeferredRender = () => {},
    onRefreshRequested,
} = {}) {
    if (!facade?.query || !facade?.intent) throw new TypeError('QQ App needs an injected Facade');

    let skin = null;
    let root = null;
    let viewport = null;
    let disposed = false;
    let unsubscribePendingChatOpen = null;
    let renderEpoch = 0;
    let resolveReady;
    const ready = new Promise(resolve => { resolveReady = resolve; });
    const settleReady = (result) => { resolveReady?.(result); resolveReady = null; };
    let proactiveTriggerPending = false;
    let tab = 'messages';
    let page = null;
    const syncOpenedChat = createOpenedConversationSync({
        facade, getScopeId: () => scopeId,
        getOpenedConversationId: () => page?.type === 'chat' ? page.conversationId : '',
        isVisible, isDisposed: () => disposed || !isCurrent(),
        onOpenError: error => {
            report(new Error(error?.message || t("无法打开会话")));
            void back().catch(report);
        },
    });
    let openSwipeConversationId = '';
    let emojiOpen = false;
    let displayedViewKey = '';
    const drafts = new Map();
    const quoteDrafts = createQuoteDrafts();
    const mentionDrafts = new Map();
    const composerAutoHeight = createComposerAutoHeightController({
        getMessageStream: () => viewport?.querySelector('[data-qq-message-stream]'),
    });
    const messageSelection = createMessageSelection();
    let messageSelectionConversationId = '';
    const pages = createMessageWindow({
        query: input => facade.query.messages(input),
        canRead: id => !disposed && isCurrent() && isVisible() && page?.type === 'chat' && page.conversationId === id,
        onDeferred: () => { if (!disposed && isCurrent() && !isVisible()) onDeferredRender(); },
    });
    const conversationSnapshots = new Map();
    const jumpCounts = new Map();
    const renderLeaseSessions = new Map();
    let voiceBindings = new Map();
    const localChanges = new Set();

    const requestRefresh = () => {
        if (disposed || !isCurrent()) return Promise.resolve();
        return typeof onRefreshRequested === 'function'
            ? onRefreshRequested()
            : render({ preserveEmoji: true });
    };
    // Local state (drafts, selections and dialogs) settles before its fact refresh.
    const withLocalRefresh = async (conversationId, reasons, task) => {
        const change = { conversationId: asText(conversationId), reasons, changed: false };
        localChanges.add(change);
        try {
            const result = await task();
            if (result === true || result?.ok === true) change.changed = true;
            return result;
        } finally {
            localChanges.delete(change);
            if (change.changed) await requestRefresh();
        }
    };
    const consumeLocalChange = (event) => {
        let consumed = false;
        for (const change of localChanges) {
            if (change.conversationId === asText(event?.conversationId)
                && change.reasons.includes(event?.reason)) {
                change.changed = true;
                consumed = true;
            }
        }
        return consumed;
    };

    const mediaRenderLeases = createMediaRenderLeaseCoordinator(facade);
    const backgroundRenderLeases = createMediaRenderLeaseCoordinator(facade, { cacheLimit: 8, decodeImage: true });
    const avatarRenderLeases = createMediaRenderLeaseCoordinator(facade, { cacheLimit: 48 });
    const bubbleRenderLeases = createMediaRenderLeaseCoordinator(facade, { cacheLimit: 24 });
    const profileLibraryRenderLeases = createMediaRenderLeaseCoordinator(facade, { cacheLimit: 24 });
    const stickerRenderLeases = createRenderLeaseCoordinator({
        acquire: async (stickerId) => {
            const result = await facade.query.stickerRender?.({ stickerId });
            return result?.ok && result.render?.leaseId && result.render?.url ? result.render : null;
        },
        release: (render) => facade.intent.releaseStickerRender?.({ leaseId: render.leaseId }),
        cacheLimit: 96,
    });

    const requestedViewKey = () => {
        if (!page) return `tab:${tab}`;
        const id = asText(page.conversationId || page.kind);
        return `page:${asText(page.type)}${id ? `:${id}` : ''}`;
    };
    const currentViewKey = () => displayedViewKey || requestedViewKey();
    const currentScopeKey = () => asText(scopeId) || 'qq-local-app';

    const viewSnapshotCache = createViewSnapshotCache({
        limit: 4,
        onEvict(snapshot) {
            snapshot?.holder?.replaceChildren?.();
        },
    });

    const viewScrollState = createPhoneViewScrollState({
        getScopeKey: currentScopeKey,
        getViewKey: currentViewKey,
    });
    viewScrollState.register({
        key: 'message-root',
        matches: (viewKey) => viewKey === 'tab:messages',
        getRoot: () => viewport?.querySelector('.yuzi-qq-message-root-list'),
        mode: 'anchor',
        stickToBottom: false,
        getItems: (element) => element.querySelectorAll('[data-qq-conversation-id]'),
        getKey: (item) => asText(item.dataset.qqConversationId),
    });
    viewScrollState.register({
        key: 'contact-root',
        matches: (viewKey) => viewKey === 'tab:contacts',
        getRoot: () => viewport?.querySelector('.yuzi-qq-contact-root-list'),
        mode: 'offset',
    });
    viewScrollState.register({
        key: 'private-chat',
        matches: (viewKey) => viewKey.startsWith('page:chat:'),
        getRoot: () => {
            const viewKey = currentViewKey();
            const conversationId = viewKey.startsWith('page:chat:') ? viewKey.slice('page:chat:'.length) : '';
            return conversationId
                ? viewport?.querySelector(`[data-qq-message-stream="${conversationId}"]`)
                : null;
        },
        mode: 'anchor',
        getItems: (element) => element.querySelectorAll('[data-qq-scroll-key]'),
        getKey: (item) => asText(item.dataset.qqScrollKey),
    });
    viewScrollState.register({
        key: 'secondary-page',
        matches: (viewKey) => viewKey.startsWith('page:') && !viewKey.startsWith('page:chat:'),
        getRoot: () => viewport?.querySelector('.yuzi-qq-secondary-scroll'),
        mode: 'offset',
    });

    const report = (error) => {
        try {
            onError(error);
        } catch {
            // App error reporting is advisory and cannot break interaction cleanup.
        }
    };

    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;

    const leaseSessionFor = (token = renderEpoch) => renderLeaseSessions.get(token);

    const closeEmojiPanel = ({ preserveScroll = true } = {}) => {
        const scrollSnapshot = preserveScroll ? viewScrollState.capture() : null;
        const panel = viewport?.querySelector('.yuzi-qq-emoji-panel');
        const wasOpen = emojiOpen || Boolean(panel);
        emojiOpen = false;
        panel?.remove();
        viewport?.querySelector('.yuzi-qq-chat-view')?.classList.remove('has-emoji-panel');
        if (wasOpen && scrollSnapshot) {
            viewScrollState.restore(scrollSnapshot, { token: renderEpoch, isCurrent: isActive });
        }
        return wasOpen;
    };

    const emojiPanelController = createEmojiPanelTemporaryLayerController({
        isOpen: () => emojiOpen,
        close: closeEmojiPanel,
        isPanelTarget: (target) => Boolean(target?.closest?.('.yuzi-qq-emoji-panel')),
        isToggleTarget: (target) => Boolean(target?.closest?.('[data-qq-tool="emoji"]')),
    });

    const overlays = createQQOverlays({
        getRoot: () => root, getViewport: () => viewport, closeEmojiPanel,
        cancelPicker: () => profileImages.cancelPicker(),
    });
    const { clearOverlay, showDialog, showAnchoredMenu, getOverlay, sheetRuntime } = overlays;

    const closeTransientUi = () => {
        clearOverlay();
        closeEmojiPanel();
    };

    let resizingChat = null;
    const handlePhoneResizeStart = () => {
        if (disposed) return;
        const scrollSnapshot = viewScrollState.capture();
        resizingChat = page?.type === 'chat' ? scrollSnapshot : null;
        clearOverlay();
        closeEmojiPanel({ preserveScroll: false });
        viewScrollState.restore(scrollSnapshot, { token: renderEpoch, isCurrent: isActive });
    };

    const handlePhoneResizeEnd = () => {
        const snapshot = resizingChat;
        resizingChat = null;
        if (!snapshot || !isActive(renderEpoch) || snapshot.viewKey !== currentViewKey()) return;
        composerAutoHeight.schedule(viewport.querySelector('.yuzi-qq-composer-input'));
        viewScrollState.restore(snapshot, { token: renderEpoch, isCurrent: isActive });
    };

    const createIcon = (name, className = '') => createQQFigmaIconElement(
        name === 'plus' ? 'add' : name, document, className,
    );

    const getCurrentContext = async () => {
        const result = await facade.query.currentContext?.();
        return result?.ok ? asObject(result.context) : {};
    };

    const {
        avatar, identityAvatar, groupAvatar, conversationAvatar, createDialogAvatars,
        renderQuoteCard, stickerImage, applyPersonalBubble,
    } = createChatVisuals({ getRenderEpoch: () => renderEpoch, avatarRenderLeases, isActive, leaseSessionFor, createIcon });

    const getConversation = async (conversationId) => {
        const result = await facade.query.conversation({ conversationId });
        if (!result?.ok || !result.conversation) return null;
        conversationSnapshots.set(conversationId, result.conversation);
        return result.conversation;
    };

    const getChatContext = async (conversationId) => {
        if (typeof facade.query.chatContext === 'function') {
            const result = await facade.query.chatContext({ conversationId });
            if (result?.ok && result.conversation) {
                conversationSnapshots.set(conversationId, result.conversation);
            }
            return result?.ok ? result : {};
        }
        const [conversation, context, profile, settings, bindings] = await Promise.all([
            getConversation(conversationId), getCurrentContext(), facade.query.currentProfile?.(),
            facade.query.globalSettings?.(), facade.query.voiceBindings?.(),
        ]);
        return { conversation, context, profile: profile?.profile, settings: settings?.settings, bindings: bindings?.bindings };
    };

    const getMessageState = (conversationId) => pages.get(conversationId) || { ...EMPTY_PAGE };

    const isMessageSelectionMode = (conversationId) => (
        messageSelectionConversationId === asText(conversationId)
    );

    const isImageGenerationEnabled = () => {
        try {
            const config = asObject(typeof getSettings === 'function' ? getSettings() : {}).imageGeneration;
            return config?.enabled === true && config?.qqEnabled !== false;
        } catch {
            return false;
        }
    };

    const messageTasks = {
        readPage: getMessageState,
        writePage: (id, next) => pages.set(id, next),
        render: options => render(options),
        isConversationVisible: id => !disposed && page?.type === 'chat' && asText(page.conversationId) === id,
        reportError: report,
    };
    const imageGenerationController = createImageGenerationTaskController({
        ...messageTasks,
        request: input => facade.intent.generateMessageImage(input),
        notifyFailure: () => shell.showToast?.(t("图片生成失败"), true),
    });
    const voiceSynthesisController = createVoiceSynthesisTaskController({
        ...messageTasks,
        request: input => facade.intent.synthesizeVoice(input),
        notifyFailure: () => shell.showToast?.(t("语音合成失败"), true),
    });

    const voicePlayback = createVoicePlaybackController({ report });
    const syncVoiceBubbleStates = () => {
        const bubbles = viewport?.querySelectorAll?.('.yuzi-qq-voice-message') || [];
        for (const bubble of bubbles) {
            const button = bubble.querySelector?.('[data-qq-voice]');
            const messageId = asText(button?.dataset?.qqVoice);
            const playing = Boolean(messageId) && voicePlayback.isPlaying(`voice:${messageId}`);
            bubble.classList.toggle('is-playing', playing);
            const icon = button?.querySelector?.('.yuzi-qq-voice-icon');
            const iconName = playing ? 'pause' : 'volume-high';
            if (icon && icon.getAttribute('data-qq-figma-icon') !== iconName) {
                icon.replaceWith(createIcon(iconName, 'yuzi-qq-voice-icon'));
            }
        }
    };
    voicePlayback.subscribe(syncVoiceBubbleStates);

    const playVoiceMessage = async (conversationId, messageId) => {
        const normalizedConversationId = asText(conversationId);
        const normalizedMessageId = asText(messageId);
        if (!normalizedConversationId || !normalizedMessageId) return;
        const scopeKey = currentScopeKey();
        const isCurrent = () => !disposed && currentScopeKey() === scopeKey
            && page?.type === 'chat' && asText(page.conversationId) === normalizedConversationId;
        const key = `voice:${normalizedMessageId}`;
        if (voicePlayback.isPlaying(key)) {
            voicePlayback.pause();
            return;
        }
        let message = getMessageState(normalizedConversationId).items
            .find((item) => asText(item?.messageId) === normalizedMessageId);
        if (!message) return;
        let voice = asObject(message.voice);
        if (!asText(voice.assetId)) {
            if (!voiceBindings.get(message.senderId)) {
                shell.showToast?.(t("请先为发送者配置音色"));
                return;
            }
            const synthesized = await voiceSynthesisController.synthesize({
                conversationId: normalizedConversationId,
                messageId: normalizedMessageId,
            });
            if (synthesized?.ok !== true) return;
            message = asObject(synthesized.result).message;
            voice = asObject(message.voice);
        }
        const assetId = asText(voice.assetId);
        if (!assetId) return;
        if (!isCurrent()) return;
        const renderResult = await facade.query.voiceRender({ assetId });
        const leaseId = asText(renderResult.render?.leaseId);
        const release = () => {
            if (leaseId) void facade.intent.releaseVoiceRender({ leaseId });
        };
        if (!isCurrent()) { release(); return; }
        if (!renderResult?.ok) {
            shell.showToast?.(t("语音读取失败"), true);
            return;
        }
        await voicePlayback.play({
            key,
            url: renderResult.render?.url,
            release,
        });
    };

    const selectableMessages = (conversationId) => getMessageState(conversationId).items.filter((message) => (
        asText(message?.messageId)
    ));

    const exitMessageSelection = (conversationId) => {
        const id = asText(conversationId);
        if (id) messageSelection.clear(id);
        if (!id || messageSelectionConversationId === id) messageSelectionConversationId = '';
    };

    const enterMessageSelection = (conversationId, messageId) => {
        const id = asText(conversationId);
        const targetMessageId = asText(messageId);
        if (!id || !targetMessageId) return false;
        if (messageSelectionConversationId && messageSelectionConversationId !== id) {
            messageSelection.clear(messageSelectionConversationId);
        }
        messageSelectionConversationId = id;
        messageSelection.select(id, targetMessageId);
        clearOverlay();
        closeEmojiPanel();
        void render().catch(report);
        return true;
    };

    const closeOpenedChat = () => {
        const conversationId = page?.type === 'chat' ? page.conversationId : '';
        syncOpenedChat(false);
        if (conversationId) {
            exitMessageSelection(conversationId);
            pages.reset(conversationId);
            viewSnapshotCache.take(`page:chat:${conversationId}`)?.holder?.replaceChildren();
        }
    };

    const closeConversationSwipe = () => {
        if (!openSwipeConversationId) return false;
        viewport?.querySelectorAll('.yuzi-qq-message-conversation-swipe-row.is-swiped').forEach((row) => {
            row.classList.remove('is-swiped');
        });
        openSwipeConversationId = '';
        return true;
    };

    const loadMessages = (conversationId, options = {}) => {
        const stream = viewport?.querySelector('[data-qq-message-stream="' + conversationId + '"]');
        return pages.load(conversationId, { retain: !!stream && !isScrollContainerNearBottom(stream), ...options });
    };

    const makeHeader = (title, {
        back = false,
        actions = [],
        className = '',
        titleClassName = '',
    } = {}) => {
        const header = createElement('header', `phone-nav-bar is-embedded yuzi-qq-header${className ? ` ${className}` : ''}`);
        const leading = createElement('div', 'phone-nav-leading');
        if (back) {
            const backButton = createButton('', 'phone-nav-icon-button phone-nav-back yuzi-qq-icon-button', {
                'aria-label': t("返回"), 'data-qq-back': '1', title: t("返回"),
            });
            backButton.append(createPhoneNavIconElement('back'));
            leading.append(backButton);
        } else {
            leading.append(createElement('span', 'yuzi-qq-header-spacer'));
        }
        const center = createElement('div', 'phone-nav-center');
        center.append(createElement('h1', `phone-nav-title yuzi-qq-title${titleClassName ? ` ${titleClassName}` : ''}`, title));
        const actionArea = createElement('div', 'phone-nav-trailing yuzi-qq-header-actions');
        actions.forEach((action) => actionArea.append(action));
        header.append(leading, center, actionArea);
        return header;
    };

    const makeSecondaryPage = (title, {
        actions = [],
        className = '',
        headerClassName = '',
        titleClassName = '',
    } = {}) => {
        const main = createElement('main', `yuzi-qq-view yuzi-qq-secondary-page${className ? ` ${className}` : ''}`);
        const top = createElement('div', 'yuzi-qq-secondary-top');
        top.append(makeHeader(title, {
            back: true,
            actions,
            className: headerClassName,
            titleClassName,
        }));
        const scroll = createElement('div', 'yuzi-qq-secondary-scroll');
        const content = createElement('div', 'yuzi-qq-secondary-content');
        scroll.append(content);
        main.append(top, scroll);
        return { main, top, scroll, content };
    };

    const makeProfileTop = () => {
        const top = createElement('div', 'yuzi-qq-profile-top');
        const backButton = createButton('', 'phone-nav-icon-button phone-nav-back yuzi-qq-icon-button yuzi-qq-profile-back-control', {
            'aria-label': t("返回"), 'data-qq-back': '1', title: t("返回"),
        });
        backButton.append(createPhoneNavIconElement('back'));
        top.append(backButton);
        return top;
    };

    const makeRootIdentityHeader = async (token, title, {
        action = null,
        showPresence = true,
        className = '',
        titleClassName = '',
        statusClassName = '',
        actionsClassName = '',
    } = {}) => {
        const header = createElement('header', `yuzi-qq-identity-header${className ? ` ${className}` : ''}`);
        const [context, profileResult] = await Promise.all([
            getCurrentContext(),
            facade.query.currentProfile?.(),
        ]);
        const profile = profileResult?.ok ? asObject(profileResult.profile) : {};
        const copy = createElement('div', 'yuzi-qq-identity-copy');
        const heading = createElement('h1', `yuzi-qq-identity-title${titleClassName ? ` ${titleClassName}` : ''}`);
        heading.textContent = showPresence ? asText(context.user?.name) || title : title;
        const status = createElement('span', `yuzi-qq-identity-status${statusClassName ? ` ${statusClassName}` : ''}`);
        const statusDot = createElement('span', 'yuzi-qq-identity-status-dot');
        statusDot.setAttribute('aria-hidden', 'true');
        const statusText = createElement('span', '', t("在线 - WIFI"));
        status.append(statusDot, statusText);
        copy.append(heading);
        if (showPresence) copy.append(status);
        const actions = createElement('div', `yuzi-qq-identity-actions${actionsClassName ? ` ${actionsClassName}` : ''}`);
        if (action) actions.append(action);
        header.append(identityAvatar(context, profile, title, token, { showFrame: true }), copy, actions);
        return header;
    };

    const makeChatHeader = (conversation) => {
        const chatKind = conversation?.kind === 'group' ? 'group' : 'private';
        const header = createElement('header', `phone-nav-bar is-embedded yuzi-qq-chat-header yuzi-qq-${chatKind}-chat-header is-left-aligned`);
        const leading = createElement('div', 'phone-nav-leading');
        const backButton = createButton('', 'phone-nav-icon-button phone-nav-back yuzi-qq-icon-button yuzi-qq-chat-back-button yuzi-qq-private-chat-back-button', {
            'aria-label': t("返回"), 'data-qq-back': '1', title: t("返回"),
        });
        backButton.append(createPhoneNavIconElement('back'));
        leading.append(backButton);
        const center = createElement('div', 'phone-nav-center');
        const copy = createElement('div', `yuzi-qq-chat-heading-copy yuzi-qq-${chatKind}-chat-heading-copy`);
        const heading = createElement('h1', `phone-nav-title yuzi-qq-chat-title yuzi-qq-${chatKind}-chat-title`);
        heading.textContent = chatTitle(conversation);
        const status = createElement('span', `yuzi-qq-chat-status yuzi-qq-${chatKind}-chat-status`);
        const label = createElement('span', '', chatStatusText(conversation));
        if (chatKind === 'private') {
            const dot = createElement('span', 'yuzi-qq-chat-status-dot');
            dot.setAttribute('aria-hidden', 'true');
            status.append(dot);
        }
        status.append(label);
        copy.append(heading, status);
        center.append(copy);
        const actions = createElement('div', `phone-nav-trailing yuzi-qq-chat-header-actions yuzi-qq-${chatKind}-chat-header-actions`);
        actions.classList.add('phone-nav-inline-actions');
        if (!conversation.assistantCharacterId) {
            const proactive = createButton('', 'phone-nav-icon-button yuzi-qq-icon-button yuzi-qq-chat-proactive-button', {
                'aria-label': t("触发主动消息"), title: t("触发主动消息"),
                'data-qq-proactive': conversation.conversationId,
            });
            proactive.append(createQQFigmaIconElement('hand'));
            actions.append(proactive);
        }
        const detail = createButton('', 'phone-nav-icon-button yuzi-qq-icon-button yuzi-qq-chat-overflow-button', {
            'aria-label': t("会话详情"), title: t("会话详情"), 'data-qq-conversation-detail': conversation.conversationId,
        });
        detail.append(createIcon('bars'));
        actions.append(detail);
        header.append(leading, center, actions);
        return header;
    };

    const makeNav = () => {
        const navigation = createElement('nav', 'yuzi-qq-nav yuzi-qq-root-tabbar');
        navigation.setAttribute('data-phone-bottom-bar', '');
        navigation.setAttribute('aria-label', t("QQ 主导航"));
        TABS.forEach(([id, sourceLabel]) => {
            const label = t(sourceLabel);
            const item = createButton(label, `yuzi-qq-nav-item yuzi-qq-root-tab${tab === id ? ' is-active' : ''}`, {
                'data-qq-tab': id,
            });
            const icon = createQQFigmaIconElement(TAB_META[id]?.icon || 'message', document, 'yuzi-qq-nav-icon');
            const labelNode = createElement('span', 'yuzi-qq-nav-label', label);
            item.replaceChildren(icon, labelNode);
            navigation.append(item);
        });
        return navigation;
    };

    const go = (next) => {
        closeEmojiPanel();
        voicePlayback.stop();
        page = { ...next, returnTo: page ? { ...page } : null };
        void render().catch(report);
    };

    const back = () => {
        closeEmojiPanel();
        voicePlayback.stop();
        if (page?.type === 'chat') closeOpenedChat();
        if (page?.type === 'settings' && page.kind === 'image-library') clearImageLibrarySelection();
        page = page?.returnTo || null;
        return render();
    };

    const pageStackContainsChat = (conversationId) => {
        let candidate = page;
        while (candidate) {
            if (candidate.type === 'chat' && candidate.conversationId === conversationId) return true;
            candidate = candidate.returnTo;
        }
        return false;
    };

    const openChat = async (conversation) => {
        let target = conversationSnapshots.get(asText(conversation?.conversationId)) || conversation;
        if (target?.status === 'contact') {
            const activated = await facade.intent.activatePrivateContact({
                conversationId: asText(conversation.conversationId),
            });
            if (!activated?.ok) {
                report(new Error(activated?.error?.message || t("无法打开会话")));
                return;
            }
            target = activated.result?.conversation || conversation;
        }
        const conversationId = asText(target?.conversationId);
        if (!conversationId) return;
        if (!pageStackContainsChat(conversationId)) pages.reset(conversationId);
        conversationSnapshots.set(conversationId, target);
        jumpCounts.delete(conversationId);
        go({ type: 'chat', conversationId });
    };

    const renderConversationRow = (model) => {
        const { conversation, preview: previewText, time: timeText, unreadLabel } = model;
        const shell = createElement('div', `yuzi-qq-swipe-row yuzi-qq-message-conversation-swipe-row${openSwipeConversationId === conversation.conversationId ? ' is-swiped' : ''}`);
        shell.dataset.qqConversationId = conversation.conversationId;
        const row = createButton('', 'yuzi-qq-conversation-row yuzi-qq-message-conversation-row', { 'data-qq-chat': conversation.conversationId });
        row.append(conversationAvatar(conversation, 'yuzi-qq-avatar yuzi-qq-conversation-avatar'));
        const main = createElement('span', 'yuzi-qq-row-main');
        const name = createElement('span', 'yuzi-qq-row-title', conversation.title);
        const preview = createElement('span', 'yuzi-qq-row-preview', previewText);
        main.append(name, preview);
        row.append(main);
        const metadata = createElement('span', 'yuzi-qq-row-meta yuzi-qq-conversation-meta');
        metadata.append(createElement('span', '', timeText));
        if (unreadLabel) {
            metadata.append(createElement('span', 'yuzi-qq-badge yuzi-qq-unread-chip', unreadLabel));
        }
        row.append(metadata);
        const remove = createButton(t("删除"), 'yuzi-qq-swipe-delete yuzi-qq-message-conversation-delete', {
            'data-qq-delete-conversation': conversation.conversationId,
        });
        shell.append(row, remove);
        bindConversationSwipeGesture({
            shell,
            row,
            deleteAction: remove,
            onSettle: ({ open }) => {
                viewport?.querySelectorAll('.yuzi-qq-message-conversation-swipe-row.is-swiped').forEach((candidate) => {
                    if (open && candidate === shell) return;
                    candidate.classList.remove('is-swiped');
                });
                openSwipeConversationId = open ? conversation.conversationId : '';
            },
        });
        return shell;
    };

    const renderMessagesRoot = async (token, assistant = false) => {
        const main = createElement('main', 'yuzi-qq-view yuzi-qq-list-view yuzi-qq-message-root-view');
        main.dataset.qqMessageRoot = '1';
        const add = createButton('', 'yuzi-qq-icon-button yuzi-qq-identity-action yuzi-qq-message-root-add-action', {
            'aria-label': t("新建会话"), 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: t("新建会话"), ...(assistant ? { 'data-qq-add-assistant': '1' } : { 'data-qq-add-contact': '1' }),
        });
        add.append(createIcon('plus'));
        const [header, model] = await Promise.all([
            makeRootIdentityHeader(token, assistant ? t("助手") : t("消息"), {
                action: add,
                className: 'yuzi-qq-message-root-header',
                titleClassName: 'yuzi-qq-message-root-title',
                statusClassName: 'yuzi-qq-message-root-status',
                actionsClassName: 'yuzi-qq-message-root-actions',
            }),
            loadMessageRootModel(facade, assistant),
        ]);
        main.append(header);
        if (!isActive(token)) return main;
        const sheet = createElement('section', 'yuzi-qq-list-sheet yuzi-qq-message-list-sheet yuzi-qq-message-root-sheet');
        const search = createElement('div', 'yuzi-qq-search yuzi-qq-message-root-search');
        search.append(createIcon('magnifying-glass', 'yuzi-qq-search-icon'));
        search.append(createElement('span', '', t("搜索")));
        search.setAttribute('aria-hidden', 'true');
        const list = createElement('div', 'yuzi-qq-conversation-list yuzi-qq-message-root-list yuzi-qq-root-scroll-list');
        sheet.append(search, list);
        main.append(sheet);
        model.rows.forEach((row) => {
            conversationSnapshots.set(row.conversation.conversationId, row.conversation);
            list.append(renderConversationRow(row));
        });
        return main;
    };

    const renderContactsRoot = async (token) => {
        const main = createElement('main', 'yuzi-qq-view yuzi-qq-list-view yuzi-qq-contact-root-view');
        const contactPack = createButton('', 'yuzi-qq-icon-button yuzi-qq-identity-action yuzi-qq-contact-root-pack-action', {
            'aria-label': t("导入或导出联系人"),
            'aria-haspopup': 'menu',
            'aria-expanded': 'false',
            title: t("导入或导出联系人"),
            'data-qq-contact-pack-menu': '1',
        });
        contactPack.append(createIcon('user-plus'));
        const [header, model] = await Promise.all([
            makeRootIdentityHeader(token, t("联系人"), {
                action: contactPack,
                className: 'yuzi-qq-contact-root-header',
                titleClassName: 'yuzi-qq-contact-root-title',
                statusClassName: 'yuzi-qq-contact-root-status',
                showPresence: false,
                actionsClassName: 'yuzi-qq-contact-root-actions',
            }),
            loadContactsRootModel(facade),
        ]);
        main.append(header);
        if (!isActive(token)) return main;
        const sheet = createElement('section', 'yuzi-qq-list-sheet yuzi-qq-contact-list-sheet yuzi-qq-contact-root-sheet');
        const search = createElement('div', 'yuzi-qq-search yuzi-qq-contact-root-search');
        search.append(createIcon('magnifying-glass', 'yuzi-qq-search-icon'));
        search.append(createElement('span', '', t("搜索")));
        search.setAttribute('aria-hidden', 'true');
        const decorativeItems = createElement('div', 'yuzi-qq-contact-utilities');
        [t("新朋友"), t("群通知")].forEach((label) => {
            const item = createElement('div', 'yuzi-qq-contact-utility');
            const labelNode = createElement('span', 'yuzi-qq-contact-utility-label', label);
            const arrow = createIcon('chevron-right', 'yuzi-qq-contact-utility-arrow');
            item.append(labelNode, arrow);
            item.setAttribute('aria-hidden', 'true');
            decorativeItems.append(item);
        });
        const list = createElement('div', 'yuzi-qq-contact-list yuzi-qq-contact-root-list yuzi-qq-root-scroll-list');
        sheet.append(search, decorativeItems, list);
        main.append(sheet);
        model.sections.forEach(({ letter, contacts }) => {
            const section = createElement('section', 'yuzi-qq-contact-section');
            const label = createElement('span', 'yuzi-qq-contact-section-label', letter);
            const rows = createElement('div', 'yuzi-qq-contact-section-list');
            contacts.forEach(({ conversation, formalName }) => {
                conversationSnapshots.set(conversation.conversationId, conversation);
                const rowAttributes = conversation.kind === 'group'
                    ? { 'data-qq-chat': conversation.conversationId }
                    : { 'data-qq-profile': conversation.conversationId };
                const row = createButton('', 'yuzi-qq-contact-row yuzi-qq-contact-root-row', rowAttributes);
                row.append(conversationAvatar(conversation, 'yuzi-qq-avatar yuzi-qq-contact-avatar'));
                const copy = createElement('span', 'yuzi-qq-contact-copy');
                const name = createElement('span', 'yuzi-qq-contact-name', formalName);
                const presence = createElement('span', 'yuzi-qq-contact-presence');
                presence.textContent = conversation.kind === 'group' ? chatStatusText(conversation) : t("Wi-Fi 在线");
                copy.append(name, presence);
                row.append(copy);
                rows.append(row);
            });
            section.append(label, rows);
            list.append(section);
        });
        return main;
    };

    const getMentionDraft = (conversationId) => {
        const id = asText(conversationId);
        if (!mentionDrafts.has(id)) mentionDrafts.set(id, new Map());
        return mentionDrafts.get(id);
    };

    const mentionMessageFields = (conversationId, content) => {
        const text = String(content ?? '');
        const selections = mentionDrafts.get(asText(conversationId));
        if (!(selections instanceof Map)) return {};
        const mentionIds = [];
        let mentionAll = false;
        selections.forEach((selection, key) => {
            if (!text.includes(`@${selection.label}`)) return;
            if (key === '__all__') mentionAll = true;
            else mentionIds.push(key);
        });
        return {
            ...(mentionIds.length ? { mentionIds } : {}),
            ...(mentionAll ? { mentionAll: true } : {}),
        };
    };

    const insertGroupMention = (conversationId, personId, personName, { all = false } = {}) => {
        const input = viewport?.querySelector(`[data-qq-composer="${conversationId}"] .yuzi-qq-composer-input`);
        const label = asText(personName);
        if (!(input instanceof HTMLTextAreaElement) || !label) return false;
        const cursor = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
        const before = input.value.slice(0, cursor);
        const token = before.match(/@[^\s@]*$/u)?.[0] || '';
        const start = cursor - token.length;
        const inserted = `@${label} `;
        input.value = `${input.value.slice(0, start)}${inserted}${input.value.slice(cursor)}`;
        const nextCursor = start + inserted.length;
        input.setSelectionRange(nextCursor, nextCursor);
        drafts.set(conversationId, input.value);
        getMentionDraft(conversationId).set(all ? '__all__' : asText(personId), { label });
        input.closest('.yuzi-qq-composer')?.querySelector('.yuzi-qq-mention-panel')?.setAttribute('hidden', '');
        composerAutoHeight.schedule(input);
        input.focus();
        return true;
    };

    const bindGroupMemberMention = (element, conversationId, person) => {
        if (!element || !person?.personId) return;
        let timer = null;
        let startX = 0;
        let startY = 0;
        let suppressClick = false;
        const clearTimer = () => {
            if (timer !== null) clearTimeout(timer);
            timer = null;
        };
        element.addEventListener('pointerdown', (event) => {
            if (event.isPrimary === false) return;
            event.stopPropagation();
            startX = Number(event.clientX) || 0;
            startY = Number(event.clientY) || 0;
            clearTimer();
            timer = setTimeout(() => {
                suppressClick = insertGroupMention(conversationId, person.personId, person.formalName);
                timer = null;
            }, 500);
        });
        element.addEventListener('pointermove', (event) => {
            if (Math.hypot((Number(event.clientX) || 0) - startX, (Number(event.clientY) || 0) - startY) > 8) {
                clearTimer();
            }
        });
        ['pointerup', 'pointercancel'].forEach((eventName) => {
            element.addEventListener(eventName, (event) => {
                event.stopPropagation();
                clearTimer();
            });
        });
        element.addEventListener('click', (event) => {
            if (!suppressClick) return;
            suppressClick = false;
            event.preventDefault();
            event.stopPropagation();
        });
    };

    const bindSelectableMessage = (item, message, conversationId, conversation = null) => {
        const selectedForDeletion = messageSelection.has(conversationId, message.messageId);
        item.dataset.qqMessage = message.messageId;
        item.setAttribute('aria-selected', String(selectedForDeletion));
        item.classList.toggle('is-selected-for-delete', selectedForDeletion);
        if (isMessageSelectionMode(conversationId)) item.dataset.qqMessageSelectionToggle = message.messageId;
        if (selectedForDeletion) item.dataset.qqSelectedForDelete = 'true';
        const menuPayload = { conversationId, message };
        item.addEventListener('pointerdown', (event) => {
            if (!isMessageSelectionMode(conversationId)) messageMenu.handlePointerDown(event, menuPayload);
        });
        item.addEventListener('pointermove', (event) => messageMenu.handlePointerMove(event));
        item.addEventListener('pointerup', (event) => messageMenu.handlePointerEnd(event));
        item.addEventListener('pointercancel', (event) => messageMenu.handlePointerEnd(event));
        item.addEventListener('click', (event) => {
            if (messageMenu.handleClick(event) || !isMessageSelectionMode(conversationId)) return;
            event.preventDefault();
            event.stopPropagation();
            messageSelection.toggle(conversationId, message.messageId);
            void render().catch(report);
        });
        item.addEventListener('contextmenu', (event) => event.preventDefault());
        if (!isMessageSelectionMode(conversationId)
            && conversation?.kind === 'group'
            && message.senderType !== 'system'
            && message.type !== 'system') {
            bindMessageQuoteSwipeGesture({
                row: item,
                onQuote: () => {
                    quoteDrafts.select(conversationId, message);
                    void render().catch(report);
                },
            });
        }
        return item;
    };

    const renderChat = async (token, { refreshMessages = true } = {}) => {
        const conversationId = page.conversationId;
        const selectionMode = isMessageSelectionMode(conversationId);
        const previousState = getMessageState(conversationId);
        const previousStream = viewport?.querySelector(`[data-qq-message-stream="${conversationId}"]`);
        const atBottom = !previousStream
            || isScrollContainerNearBottom(previousStream);
        const [chat] = await Promise.all([
            getChatContext(conversationId),
            refreshMessages ? loadMessages(conversationId, { retain: !atBottom }) : Promise.resolve(previousState),
        ]);
        const { conversation } = chat;
        const currentContext = asObject(chat.context);
        const chatKind = conversation?.kind === 'group' ? 'group' : 'private';
        const main = createElement('main', `yuzi-qq-view yuzi-qq-chat-view yuzi-qq-${chatKind}-chat-view`);
        if (!conversation || !isActive(token)) return main;
        voiceBindings = new Map(asArray(chat.bindings)
            .map(binding => [binding.personId, binding.effectiveVoiceId]));
        if (selectionMode) main.classList.add('is-message-selection-mode');
        const nextState = getMessageState(conversationId);
        const jumpDelta = atBottom
            ? 0
            : countIncomingJumpMessages(nextState.items, previousState.items.map(message => message.messageId));
        if (jumpDelta > 0) {
            jumpCounts.set(conversationId, (jumpCounts.get(conversationId) || 0) + jumpDelta);
        }
        main.append(makeChatHeader(conversation));
        const currentStoryTime = asText(currentContext.storyTime);
        const currentProfile = asObject(chat.profile);
        const currentIdentity = {
            formalName: currentProfileName(currentContext),
            avatarAssetId: asText(currentProfile.avatarAssetId),
            avatarFrameAssetId: currentProfile.avatarFrameAssetId,
            bubbleAssetId: currentProfile.bubbleAssetId,
            messageTextColor: currentProfile.messageTextColor || 'white',
            avatarUrl: asText(currentContext.user?.avatar),
        };
        if (conversation.backgroundAssetId) {
            const mediaSession = leaseSessionFor(token)?.background;
            const applyBackground = (background) => {
                if (!background?.url || !isActive(token)) return;
                main.style.setProperty('--yuzi-qq-chat-background-image', `url("${background.url}")`);
                main.classList.add('has-chat-background');
            };
            try {
                applyBackground(await mediaSession?.load(conversation.backgroundAssetId));
            } catch { /* A missing background falls back to the current theme. */ }
        }
        if (!isActive(token)) return main;
        const stream = renderMessageStream(conversation, currentStoryTime, currentIdentity);
        const composer = selectionMode
            ? renderMessageSelectionBar(conversation, {
                globalWorldbookEnabled: chat.settings?.worldbook?.enabled === true,
            })
            : renderComposer(conversation, chat.settings?.sendButtonEnabled === true);
        const composerLayer = createElement('div', `yuzi-qq-composer-layer yuzi-qq-${chatKind}-composer-layer`);
        composerLayer.append(composer);
        const panel = selectionMode || !emojiOpen ? null : await renderEmojiPanel(token, chatKind);
        if (panel) {
            main.classList.add('has-emoji-panel');
            composerLayer.append(panel);
        }
        main.append(stream, composerLayer);
        const jumpCount = jumpCounts.get(conversation.conversationId) || 0;
        if (jumpCount > 0) {
            const jump = createButton('', 'yuzi-qq-jump-button yuzi-qq-jump-bubble yuzi-qq-private-chat-jump-bubble', {
                'aria-label': t`${formatUnreadBadge(jumpCount)} 条新消息，跳到最新消息`,
                'data-qq-jump-latest': conversation.conversationId,
            });
            const jumpLabel = createElement('span', 'yuzi-qq-jump-label yuzi-qq-private-chat-jump-label');
            jumpLabel.textContent = formatUnreadBadge(jumpCount);
            jump.append(jumpLabel);
            composerLayer.append(jump);
        }
        return main;
    };

    const renderAssistant = async (token) => {
        const main = await renderMessagesRoot(token, true);
        main.classList.add('yuzi-qq-assistant-root-view');
        return main;
    };

    const renderPage = async (token) => {
        const refreshMessages = leaseSessionFor(token)?.refreshMessages !== false;
        if (page?.type === 'chat') return renderChat(token, { refreshMessages });
        if (page?.type === 'conversation-settings') return profiles.renderConversationSettings(token, page);
        if (page?.type === 'profile') return profiles.renderProfile(token, page);
        if (page?.type === 'group-member-profile') return profiles.renderGroupMemberProfile(token, page);
        if (page?.type === 'group-member-edit') return profiles.renderGroupMemberEditor(token, page);
        if (page?.type === 'profile-edit') return profiles.renderProfileEditor(token, page);
        if (page?.type === 'current-profile') return profiles.renderCurrentProfile(token, page);
        if (page?.type === 'current-profile-edit') return profiles.renderCurrentProfileEditor(token, page);
        if (page?.type === 'settings') return settingsPages.renderDetail(token, page.kind);
        if (tab === 'messages') return renderMessagesRoot(token);
        if (tab === 'contacts') return renderContactsRoot(token);
        if (tab === 'assistant') return renderAssistant(token);
        return settingsPages.renderRoot(await loadQQSettingsModel(facade));
    };

    const isSnapshotEligibleView = (viewKey) => (
        viewKey === 'tab:messages'
        || (viewKey.startsWith('page:chat:') && pageStackContainsChat(viewKey.slice('page:chat:'.length)))
        || viewKey.startsWith('page:conversation-settings:')
    );

    const isBottomTabView = (viewKey) => viewKey.startsWith('tab:');

    const createImmediateFrame = () => {
        if (page?.type === 'chat') {
            const conversation = conversationSnapshots.get(page.conversationId);
            const main = createElement('main', 'yuzi-qq-view yuzi-qq-chat-view yuzi-qq-private-chat-view');
            main.append(conversation
                ? makeChatHeader(conversation)
                : makeHeader(t("聊天"), { back: true, className: 'yuzi-qq-chat-header yuzi-qq-private-chat-header' }));
            return main;
        }
        if (page?.type === 'conversation-settings') {
            return makeSecondaryPage(t("聊天设置"), {
                className: 'yuzi-qq-conversation-settings-view',
                headerClassName: 'yuzi-qq-conversation-settings-header',
                titleClassName: 'yuzi-qq-conversation-settings-title',
            }).main;
        }
        if (page?.type === 'profile' || page?.type === 'current-profile') {
            const main = createElement('main', 'yuzi-qq-view yuzi-qq-profile-view yuzi-qq-profile-page');
            main.append(makeProfileTop());
            return main;
        }
        if (page) {
            const group = page.type === 'settings' ? qqSettingsGroup(page.kind) : null;
            return makeSecondaryPage(group?.title || t("设置")).main;
        }
        if (tab === 'settings') return settingsPages.renderRoot();
        const title = t(TABS.find(([id]) => id === tab)?.[1]) || t("消息");
        const rootName = tab === 'messages' ? 'message' : tab === 'contacts' ? 'contact' : tab;
        const main = createElement('main', `yuzi-qq-view yuzi-qq-list-view yuzi-qq-${rootName}-root-view`);
        main.append(makeHeader(title));
        return main;
    };

    const detachViewport = () => {
        const holder = createElement('div');
        holder.append(...viewport.children);
        return holder;
    };

    const prepareImmediateView = (targetViewKey, outgoingScrollSnapshot) => {
        if (displayedViewKey === targetViewKey) {
            return { scrollSnapshot: outgoingScrollSnapshot, deferred: false };
        }

        // Every chat entry keeps its previous surface until content and background are ready.
        if (displayedViewKey && targetViewKey.startsWith('page:chat:')) {
            return { scrollSnapshot: null, deferred: true, chatEntry: true };
        }

        const cached = isSnapshotEligibleView(targetViewKey)
            ? viewSnapshotCache.take(targetViewKey)
            : null;
        if (isBottomTabView(targetViewKey) && displayedViewKey && !cached) {
            return { scrollSnapshot: null, deferred: true };
        }

        if (displayedViewKey && isSnapshotEligibleView(displayedViewKey)) {
            viewSnapshotCache.store(displayedViewKey, {
                holder: detachViewport(),
                scrollSnapshot: outgoingScrollSnapshot,
            });
        } else {
            viewport.replaceChildren();
        }

        if (cached?.holder) {
            viewport.replaceChildren(...cached.holder.children);
        } else {
            viewport.replaceChildren(createImmediateFrame());
            if (!page) viewport.append(makeNav());
        }
        displayedViewKey = targetViewKey;
        return { scrollSnapshot: cached?.scrollSnapshot || null, deferred: false };
    };

    const releaseRenderSessions = (sessions, action) => Promise.all([
        sessions.media, sessions.background, sessions.avatars, sessions.bubbles, sessions.stickers,
    ].map(session => session[action]()));

    const render = async ({ preserveEmoji = false, refreshMessages = true } = {}) => {
        if (disposed || !isCurrent()) { settleReady(false); return; }
        if (!isVisible()) { onDeferredRender(); return; }
        if (syncOpenedChat.getCurrent() && (page?.type !== 'chat' || page.conversationId !== syncOpenedChat.getCurrent())) {
            syncOpenedChat(false);
        }
        const scrollSnapshot = viewScrollState.capture();
        composerAutoHeight.cancel();
        disposeImageLibraryLazyLoading();
        const token = ++renderEpoch;
        const leaseSessions = {
            media: mediaRenderLeases.begin(),
            background: backgroundRenderLeases.begin(),
            avatars: avatarRenderLeases.begin(),
            bubbles: bubbleRenderLeases.begin(),
            stickers: stickerRenderLeases.begin(),
            refreshMessages,
        };
        renderLeaseSessions.set(token, leaseSessions);
        clearOverlay();
        if (!preserveEmoji) closeEmojiPanel({ preserveScroll: false });
        const targetViewKey = requestedViewKey();
        const immediateSnapshot = prepareImmediateView(targetViewKey, scrollSnapshot);
        let nextScrollSnapshot = immediateSnapshot.scrollSnapshot || (page?.type === 'chat' ? {
            scopeKey: currentScopeKey(),
            viewKey: targetViewKey,
            registrationKey: 'private-chat',
            state: { mode: 'bottom' },
        } : null);
        const previousScrollKeys = nextScrollSnapshot?.registrationKey === 'private-chat'
            && nextScrollSnapshot.state?.mode === 'anchor'
            ? messageScrollKeys(viewport) : null;
        if (nextScrollSnapshot) viewScrollState.restore(nextScrollSnapshot, { token, isCurrent: isActive });
        try {
            const content = await renderPage(token);
            await skin?.ready;
            if (!isActive(token) || !viewport) {
                await releaseRenderSessions(leaseSessions, 'abort');
                if (disposed || !isCurrent()) settleReady(false);
                return;
            }
            if (immediateSnapshot.deferred && displayedViewKey && isSnapshotEligibleView(displayedViewKey)) {
                viewSnapshotCache.store(displayedViewKey, {
                    holder: detachViewport(),
                    scrollSnapshot,
                });
            }
            if (previousScrollKeys) {
                nextScrollSnapshot = reconcileMessageScrollAnchor(nextScrollSnapshot, previousScrollKeys, messageScrollKeys(content));
            }
            viewport.replaceChildren(content);
            if (page?.type === 'chat' && content.querySelector('[data-qq-message-stream]')) syncOpenedChat();
            if (!page) viewport.append(makeNav());
            composerAutoHeight.schedule(viewport.querySelector('.yuzi-qq-composer-input'));
            displayedViewKey = targetViewKey;
            settleReady(true);
            if (immediateSnapshot.chatEntry) {
                // Position the first chat frame after composer sizing, without waiting for lease cleanup.
                viewScrollState.restore(nextScrollSnapshot, { token, isCurrent: isActive });
            }
            await releaseRenderSessions(leaseSessions, 'commit');
            if (!immediateSnapshot.chatEntry) {
                viewScrollState.restore(nextScrollSnapshot, { token, isCurrent: isActive });
            }
        } catch (error) {
            await releaseRenderSessions(leaseSessions, 'abort');
            if (!isActive(token)) {
                if (disposed || !isCurrent()) settleReady(false);
                return;
            }
            settleReady(false);
            throw error;
        } finally {
            renderLeaseSessions.delete(token);
        }
    };

    const saveComposerDraft = async (conversationId, value) => {
        const submission = normalizeComposerSubmission(value);
        if (!submission.ok) return false;
        const conversation = conversationSnapshots.get(asText(conversationId))
            || await getConversation(conversationId);
        const result = conversation?.kind === 'group'
            ? await submitQuotedTextMessage({
                facade,
                conversationId,
                content: submission.content,
                quotes: quoteDrafts,
                messageFields: mentionMessageFields(conversationId, submission.content),
            })
            : await facade.intent.sendMessage({
                conversationId,
                message: { type: 'text', content: submission.content },
            });
        if (!result?.ok) {
            report(new Error(result?.error?.message || t("发送失败")));
            return false;
        }
        drafts.delete(conversationId);
        mentionDrafts.delete(asText(conversationId));
        consumeLocalChange({ conversationId, reason: 'manual-message-saved' });
        return true;
    };
    const submitComposer = (conversationId, value) => withLocalRefresh(conversationId, LOCAL_SEND_REASONS,
        () => saveComposerDraft(conversationId, value));

    const submitComposerBatch = createComposerBatchSubmitter({
        facade, submitDraft: saveComposerDraft, isCurrent: () => !disposed,
    });
    const submitBatch = (conversationId, value) => withLocalRefresh(conversationId, LOCAL_SEND_REASONS,
        () => submitComposerBatch(conversationId, value));

    const contacts = createContactActions({
        facade, report, getRoot: () => root, getRenderEpoch: () => renderEpoch, isActive, getConversation,
        createDialogAvatars, createIcon, overlays, go, render,
        showRoot: (nextTab, conversation) => {
            tab = nextTab;
            page = null;
            return conversation ? openChat(conversation) : render();
        },
        onGroupChange: (conversationId, action) => {
            conversationSnapshots.delete(conversationId);
            if (action === 'kick') {
                page = { type: 'conversation-settings', conversationId, returnTo: page?.returnTo?.returnTo || null };
            } else if (action === 'leave' || action === 'dissolve') {
                page = page?.returnTo || null;
            }
            return render();
        },
    });

    const confirmConversationDeletion = async (conversationId) => {
        const conversation = conversationSnapshots.get(asText(conversationId))
            || await getConversation(conversationId);
        const dialogCopy = conversationDeletionCopy(conversation);
        const content = createElement('div', 'yuzi-qq-confirm-copy yuzi-qq-delete-conversation-copy');
        const illustration = createElement('span', 'yuzi-qq-dialog-illustration', '!');
        const copy = createElement('p');
        copy.textContent = dialogCopy.message;
        content.append(illustration, copy);
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(dialogCopy.confirmLabel, 'yuzi-qq-danger-button');
        let deleting = false;
        confirm.addEventListener('click', async () => {
            if (deleting) return;
            deleting = true;
            cancel.disabled = true;
            confirm.disabled = true;
            confirm.textContent = t("删除中…");
            const result = await facade.intent.deleteConversation({ conversationId });
            if (!result?.ok || result.result?.deleted !== true) {
                deleting = false;
                cancel.disabled = false;
                confirm.disabled = false;
                confirm.textContent = dialogCopy.confirmLabel;
                copy.textContent = t("删除失败，请重试");
                return;
            }
            clearOverlay();
            openSwipeConversationId = '';
            tab = 'messages';
            page = null;
            await render();
        });
        showDialog({
            title: dialogCopy.title, content, actions: [cancel, confirm], dismissible: false, className: 'yuzi-qq-confirm-dialog yuzi-qq-delete-conversation-dialog',
        });
    };

    const sendNarrativeMessage = (conversationId, type, content) => withLocalRefresh(conversationId, LOCAL_SEND_REASONS, async () => {
        const result = await submitNarrativeMessage({ facade, conversationId, type, content });
        if (!result?.ok) throw new Error(result?.error?.message || t("发送失败"));
        clearOverlay();
        return result;
    });

    const openNarrativeDialog = (conversationId, type) => {
        const meta = TOOL_META[type];
        const content = createElement('div', 'yuzi-qq-dialog-form');
        const input = createElement('textarea');
        input.rows = 4;
        input.placeholder = type === 'voice' ? t("输入要说的话") : t`描述${meta.label}内容`;
        input.setAttribute('aria-label', meta.label);
        const error = createElement('p', 'yuzi-qq-form-error');
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("发送"), 'yuzi-qq-primary-button');
        confirm.disabled = true;
        const toggle = () => { confirm.disabled = !asText(input.value); };
        input.addEventListener('input', toggle);
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (!confirm.disabled) confirm.click();
            }
        });
        confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            try {
                await sendNarrativeMessage(conversationId, type, input.value);
            } catch (errorValue) {
                error.textContent = errorValue.message || t("发送失败，请重试");
                toggle();
            }
        });
        content.append(input, error);
        showDialog({ title: meta.label, content, actions: [cancel, confirm] });
        input.focus();
    };

    const openTransferDialog = async (conversationId) => {
        const conversation = conversationSnapshots.get(asText(conversationId))
            || await getConversation(conversationId);
        if (!conversation) return;
        const content = createElement('div', 'yuzi-qq-dialog-form');
        let recipient = null;
        if (conversation.kind === 'group') {
            recipient = createElement('select', 'yuzi-qq-transfer-recipient-select');
            recipient.dataset.qqTransferRecipient = '1';
            recipient.setAttribute('aria-label', t("收款人"));
            const placeholder = createElement('option');
            placeholder.value = '';
            placeholder.textContent = t("选择收款人");
            recipient.append(placeholder, ...groupTransferRecipients(conversation).map((member) => {
                const option = createElement('option');
                option.value = member.personId;
                option.textContent = asText(member.formalName) || member.personId;
                return option;
            }));
        }
        const amount = createElement('input');
        amount.placeholder = t("金额");
        amount.setAttribute('aria-label', t("金额"));
        const currency = createElement('select');
        currency.setAttribute('aria-label', t("货币"));
        currency.append(
            new Option(t("人民币"), '人民币'),
            new Option(t("自定义"), 'custom'),
        );
        const customCurrency = createElement('input');
        customCurrency.placeholder = t("自定义货币");
        customCurrency.setAttribute('aria-label', t("自定义货币"));
        customCurrency.hidden = true;
        const selectedCurrency = () => currency.value === 'custom' ? customCurrency.value : currency.value;
        const note = createElement('textarea');
        note.rows = 2;
        note.placeholder = t("备注");
        note.setAttribute('aria-label', t("备注"));
        const error = createElement('p', 'yuzi-qq-form-error');
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("转账"), 'yuzi-qq-primary-button');
        confirm.disabled = true;
        const toggle = () => {
            confirm.disabled = !asText(amount.value)
                || !asText(selectedCurrency())
                || (conversation.kind === 'group' && !asText(recipient?.value));
        };
        amount.addEventListener('input', toggle);
        currency.addEventListener('change', () => {
            customCurrency.hidden = currency.value !== 'custom';
            toggle();
            if (!customCurrency.hidden) customCurrency.focus();
        });
        customCurrency.addEventListener('input', toggle);
        recipient?.addEventListener('change', toggle);
        confirm.addEventListener('click', () => withLocalRefresh(conversationId, LOCAL_SEND_REASONS, async () => {
            confirm.disabled = true;
            const result = await submitTransferMessage({
                facade,
                conversationId,
                amount: amount.value,
                currency: selectedCurrency(),
                note: note.value,
                recipientId: recipient?.value,
            });
            if (!result?.ok) {
                error.textContent = result?.error?.message || t("转账发送失败，请重试");
                toggle();
                return;
            }
            clearOverlay();
            return result;
        }));
        if (recipient) content.append(recipient);
        content.append(amount, currency, customCurrency, note, error);
        showDialog({ title: t("转账"), content, actions: [cancel, confirm] });
        amount.focus();
    };

    const openSelectedMessageDeletion = (conversationId) => {
        const selectedIds = messageSelection.get(conversationId);
        if (selectedIds.length === 0) return;
        const content = createElement('div', 'yuzi-qq-confirm-copy yuzi-qq-delete-message-copy');
        const text = createElement('p', '', t`确定删除 ${selectedIds.length} 条消息吗？`);
        const error = createElement('p', 'yuzi-qq-form-error');
        content.append(text, error);
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("删除"), 'yuzi-qq-danger-button', { 'data-qq-delete-selected': conversationId });
        confirm.addEventListener('click', () => withLocalRefresh(conversationId, ['messages-deleted'], async () => {
            confirm.disabled = true;
            const result = await deleteSelectedMessages({ facade, conversationId, selection: messageSelection });
            if (!result?.ok) {
                error.textContent = result?.error?.message || t("删除失败");
                confirm.disabled = false;
                return;
            }
            messageSelectionConversationId = '';
            clearOverlay();
            return result;
        }));
        showDialog({ title: t("删除消息"), content, actions: [cancel, confirm], className: 'yuzi-qq-delete-message-dialog' });
    };

    const openMessageEditor = (conversationId, message) => {
        const transfer = message.type === 'transfer';
        const content = createElement('div', 'yuzi-qq-dialog-form');
        const input = createElement('textarea');
        input.rows = 4;
        input.value = transfer ? String(message.transfer?.note ?? '') : message.content;
        input.setAttribute('aria-label', transfer ? t("转账备注") : t("消息内容"));
        const error = createElement('p', 'yuzi-qq-form-error');
        const cancel = createButton(t("取消"), 'yuzi-qq-secondary-button');
        cancel.addEventListener('click', clearOverlay);
        const save = createButton(t("保存"), 'yuzi-qq-primary-button');
        const sync = () => { save.disabled = !transfer && !input.value.trim(); };
        input.addEventListener('input', sync);
        save.addEventListener('click', async () => {
            save.disabled = true;
            input.disabled = true;
            try {
                await withLocalRefresh(conversationId, ['message-edited'], async () => {
                    const result = await facade.intent.editMessage({ conversationId, messageId: message.messageId, content: input.value });
                    if (!result?.ok) throw new Error(result?.error?.message || t("保存失败"));
                    clearOverlay();
                    return result;
                });
            } catch (failure) {
                error.textContent = failure.message || t("保存失败");
                input.disabled = false;
                sync();
            }
        });
        input.addEventListener('keydown', (event) => {
            if (!shouldSubmitComposerKey(event)) return;
            event.preventDefault();
            if (!save.disabled) save.click();
        });
        content.append(input, error);
        sync();
        showDialog({ title: transfer ? t("编辑转账备注") : t("编辑消息"), content, actions: [cancel, save] });
        input.focus();
    };

    const recallMessage = (conversationId, messageId) => withLocalRefresh(conversationId, ['messages-deleted'], async () => {
        const scopeKey = currentScopeKey();
        const result = await facade.intent.recallMessage({ conversationId, messageId });
        if (!result?.ok) throw new Error(result?.error?.message || t("撤回失败"));
        if (disposed || currentScopeKey() !== scopeKey) return;
        const original = result.result?.recalledMessage;
        if (original?.type === 'text') {
            const draft = drafts.get(conversationId) || '';
            drafts.set(conversationId, draft ? draft + '\n' + original.content : original.content);
        }
        clearOverlay();
        return result;
    });

    const openMessageQuickMenu = (conversationId, message) => {
        const anchor = [...viewport.querySelectorAll('[data-qq-message]')]
            .find((item) => item.dataset.qqMessage === message.messageId);
        if (!anchor) return;
        const menu = createElement('div', 'yuzi-qq-message-quick-menu');
        const remove = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
        remove.append(createIcon('trash'), document.createTextNode(t("删除")));
        const select = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
        select.append(createIcon('circle-check'), document.createTextNode(t("多选")));
        remove.addEventListener('click', async () => {
            menu.querySelectorAll('button').forEach((button) => { button.disabled = true; });
            try {
                await withLocalRefresh(conversationId, ['messages-deleted'], async () => {
                    const result = await facade.intent.deleteMessages({
                        conversationId,
                        messageIds: [message.messageId],
                    });
                    if (!result?.ok) throw new Error(result?.error?.message || t("删除失败"));
                    if (getOverlay() === layer) clearOverlay();
                    return result;
                });
            } catch (error) {
                menu.querySelectorAll('button').forEach((button) => { button.disabled = false; });
                report(error);
            }
        });
        select.addEventListener('click', () => enterMessageSelection(conversationId, message.messageId));
        menu.append(remove, select);
        if (message.senderType !== 'system' && ['text', 'voice', 'image', 'video', 'sticker', 'transfer'].includes(message.type)) {
            const edit = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
            edit.append(createIcon('pen-to-square'), document.createTextNode(t("编辑")));
            edit.addEventListener('click', () => openMessageEditor(conversationId, message));
            menu.append(edit);
        }
        if (message.senderType === 'self' && message.type !== 'system') {
            const recall = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
            recall.append(createIcon('rotate-left'), document.createTextNode(t("撤回")));
            recall.addEventListener('click', async () => {
                menu.querySelectorAll('button').forEach((button) => { button.disabled = true; });
                try { await recallMessage(conversationId, message.messageId); }
                catch (error) {
                    menu.querySelectorAll('button').forEach((button) => { button.disabled = false; });
                    report(error);
                }
            });
            menu.append(recall);
        }
        const { layer } = showAnchoredMenu(anchor, menu);
        menu.setAttribute('aria-label', t("消息操作"));
        const bounds = layer.getBoundingClientRect();
        const target = (anchor.querySelector('[data-qq-message-body], .yuzi-qq-system-message') || anchor).getBoundingClientRect();
        const scaleX = bounds.width / layer.offsetWidth || 1;
        const scaleY = bounds.height / layer.offsetHeight || 1;
        const center = (target.left + target.width / 2 - bounds.left) / scaleX;
        const left = Math.max(8, Math.min(center - menu.offsetWidth / 2, layer.offsetWidth - menu.offsetWidth - 8));
        const below = (target.bottom - bounds.top) / scaleY + 8;
        const above = (target.top - bounds.top) / scaleY - menu.offsetHeight - 8;
        const top = below + menu.offsetHeight <= layer.offsetHeight - 8 ? below : above;
        menu.classList.toggle('is-above', top === above);
        menu.style.left = left + 'px';
        menu.style.setProperty('--yuzi-qq-message-menu-arrow-left', (center - left) + 'px');
        menu.style.top = Math.max(8, Math.min(top, layer.offsetHeight - menu.offsetHeight - 8)) + 'px';
    };

    const messageMenu = createMessageMenuController({
        longPress: ({ conversationId, message }) => openMessageQuickMenu(conversationId, message),
    });

    const openTransferAction = (conversationId, messageId) => {
        const message = getMessageState(conversationId).items.find((item) => item.messageId === messageId);
        const conversation = conversationSnapshots.get(asText(conversationId));
        if (!message?.transfer || !canCurrentUserHandleTransfer(conversation, message)) return;
        const content = createElement('p', '', messageContent(message));
        const returnButton = createButton(t("退还"), 'yuzi-qq-secondary-button');
        const accept = createButton(t("收下"), 'yuzi-qq-primary-button');
        const handle = (action, button) => withLocalRefresh(conversationId, ['transfer-handled'], async () => {
            button.disabled = true;
            const result = await handleIncomingTransfer({ facade, conversationId, messageId, action });
            if (!result?.ok) {
                button.disabled = false;
                content.textContent = result?.error?.message || t("转账处理失败");
                return;
            }
            clearOverlay();
            return result;
        });
        returnButton.addEventListener('click', () => void handle('return', returnButton));
        accept.addEventListener('click', () => void handle('accept', accept));
        showDialog({ title: t("处理转账"), content, actions: [returnButton, accept] });
    };

    const uploadImageLibraryAsset = (library) => {
        pickImageFiles(async (files) => {
            if (library === 'avatar-frame') {
                await uploadAvatarFrameAssets(files);
                return;
            }
            const saved = await facade.intent.saveImageLibraryAssets({
                assets: files.map(({ file }) => ({
                    library,
                    blob: file,
                    mimeType: file.type,
                })),
            });
            if (!saved?.ok) throw new Error(saved?.error?.message || t("图片保存失败"));
            await render();
        }, {
            maxSizeMB: 8,
            onError: (message) => report(new Error(message)),
        });
    };

    const openStickerUploadDialog = (files) => {
        const reopenPanel = page?.type === 'chat';
        const dialog = createStickerUploadDialog({
            files,
            close: clearOverlay,
            save: (stickers) => facade.intent.saveStickers({ stickers }),
            onSaved: async () => {
                emojiOpen = reopenPanel;
                await render({ preserveEmoji: reopenPanel });
            },
        });
        showDialog({
            title: files.length === 1 ? t("添加表情") : t`添加 ${files.length} 个表情`,
            content: dialog.content,
            actions: dialog.actions,
            className: 'yuzi-qq-sticker-upload-dialog',
            presentation: 'sheet',
            onClose: dialog.dispose,
        });
        dialog.focus();
    };

    const uploadSticker = () => {
        pickImageFiles((files) => {
            openStickerUploadDialog(files);
        }, {
            maxSizeMB: 8,
            onError: (message) => report(new Error(message)),
        });
    };

    const showContactPackError = () => {
        shell.showToast?.(t("文件错误"), true);
    };

    const exportContactPack = async (button) => {
        button.disabled = true;
        const result = await facade.query.contactPack();
        button.disabled = false;
        if (!result?.ok || !result.pack) {
            shell.showToast?.(t("联系人导出失败"), true);
            return;
        }
        downloadJsonPack(QQ_CONTACT_PACK_FILENAME, result.pack);
        shell.showToast?.(t`已导出 ${asInteger(result.pack.contacts?.length)} 位联系人`, false);
    };

    const confirmContactPackImport = (source, contactCount) => {
        const content = createElement('div', 'yuzi-qq-confirm-copy');
        content.append(createElement('p', '', t`将新增 ${asInteger(contactCount)} 位联系人；重名也会新增，不导入聊天记录。`));
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("导入"), 'yuzi-qq-primary-button');
        confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            confirm.textContent = t("导入中…");
            const result = await facade.intent.importContactPack({ source });
            if (!result?.ok) {
                clearOverlay();
                showContactPackError();
                return;
            }
            clearOverlay();
            shell.showToast?.(t`已导入 ${asInteger(result.imported?.contacts)} 位联系人`, false);
            await render();
        });
        showDialog({
            title: t("导入联系人"),
            content,
            actions: [cancel, confirm],
            className: 'yuzi-qq-confirm-dialog yuzi-qq-contact-pack-import-dialog',
        });
    };

    const importContactPack = () => {
        pickJsonPackFile(async (source) => {
            const preview = await facade.query.contactPackPreview({ source });
            if (!preview?.ok) {
                showContactPackError();
                return;
            }
            confirmContactPackImport(source, preview.contacts);
        }, {
            onError: showContactPackError,
        });
    };

    const openContactPackMenu = (anchor) => {
        const menu = createElement('div', 'yuzi-qq-dialog-menu yuzi-qq-contact-pack-menu');
        const importAction = createButton('', 'yuzi-qq-dialog-menu-item yuzi-qq-contact-pack-menu-item');
        importAction.append(createIcon('file-import'), document.createTextNode(t("导入联系人")));
        importAction.addEventListener('click', () => {
            clearOverlay();
            importContactPack();
        });
        const exportAction = createButton('', 'yuzi-qq-dialog-menu-item yuzi-qq-contact-pack-menu-item');
        exportAction.append(createIcon('file-export'), document.createTextNode(t("导出联系人")));
        exportAction.addEventListener('click', () => {
            clearOverlay();
            void exportContactPack(anchor);
        });
        menu.append(importAction, exportAction);
        showAnchoredMenu(anchor, menu);
    };

    const uploadAvatarFrameAssets = async (files) => {
        let savedCount = 0;
        for (const { file } of files) {
            if (disposed || !isCurrent()) return;
            const transform = await openAvatarFrameCalibrationDialog(await fileToDataUrl(file), {
                runtime: { isDisposed: () => disposed || !isCurrent() },
            });
            if (!transform || disposed || !isCurrent()) {
                if (savedCount > 0) await render();
                return;
            }
            const saved = await facade.intent.saveImageLibraryAssets({
                assets: [{
                    library: 'avatar-frame',
                    blob: file,
                    mimeType: file.type,
                    avatarFrameTransform: transform,
                }],
            });
            if (!saved?.ok) throw new Error(saved?.error?.message || t("图片保存失败"));
            savedCount += 1;
        }
        await render();
    };

    const layerRuntime = Object.freeze({ isDisposed: () => disposed === true });

    const handleConversationListScroll = () => {
        closeConversationSwipe();
    };

    const profiles = createProfilePages({
        facade, shell, report, isActive, leaseSessionFor, layerRuntime, getConversation, getCurrentContext,
        avatar, groupAvatar, identityAvatar, createIcon, makeSecondaryPage, makeProfileTop,
        assistantSettings: (conversation, token) => assistantUI.settings(conversation, token),
    });
    const profileImages = createProfileImages({
        facade, profiles, getViewport: () => viewport, getRenderEpoch: () => renderEpoch, profileLibraryRenderLeases,
        sheetRuntime,
        report, clearOverlay, closeEmojiPanel, showDialog, withLocalRefresh, isActive, getConversation,
    });
    const assistantUI = createAssistantUI({
        facade, createElement, createButton, createIcon, createDialogAvatars, showDialog, clearOverlay,
        openChat, render, makeSecondaryPage, profileEditor: profiles.editor, report,
        isCurrent: token => token === undefined ? !disposed : isActive(token),
    });
    const imageLibrary = createImageLibrary({
        facade, shell, isActive, isCurrent: () => !disposed && isCurrent(),
        getPage: () => page, getOverlay, clearOverlay, showDialog, showAnchoredMenu,
        createIcon, makeSecondaryPage, leaseSessionFor, stickerRenderLeases, viewScrollState, render,
        imageLeases: [mediaRenderLeases, avatarRenderLeases, backgroundRenderLeases, bubbleRenderLeases, profileLibraryRenderLeases],
    });
    const { clearImageLibrarySelection, disposeImageLibraryLazyLoading, openImageLibraryPackMenu } = imageLibrary;
    const settingsPages = createSettingsPages({
        facade, report, isActive, makeHeader, makeSecondaryPage, createIcon, renderImageLibrary: imageLibrary.renderImageLibrary,
    });
    const { openMessageMediaViewer, renderMessageStream } = createMessageStream({
        getViewport: () => viewport, getRenderEpoch: () => renderEpoch, jumpCounts, report, isActive, render, showDialog,
        avatar, applyPersonalBubble, renderQuoteCard, stickerImage, createIcon,
        getMessageState, loadMessages, isMessageSelectionMode, bindGroupMemberMention, bindSelectableMessage,
        isImageGenerationEnabled, imageGenerationController, voiceSynthesisController, voicePlayback,
    });
    const { renderComposer, renderMessageSelectionBar, renderEmojiPanel } = createChatComposer({
        facade, drafts, quoteDrafts, composerAutoHeight, messageSelection, report, isActive, render,
        renderQuoteCard, stickerImage, createIcon, selectableMessages, exitMessageSelection, loadMessages,
        insertGroupMention, submitComposer, submitBatch, openSelectedMessageDeletion, closeEmojiPanel,
    });

    const triggerProactive = async (conversationId) => {
        if (proactiveTriggerPending) {
            shell.showToast?.(t("正在处理，请稍后"));
            return;
        }
        proactiveTriggerPending = true;
        try {
            const result = await facade.intent.triggerProactive({ conversationId });
            if (disposed) return;
            if (!result?.ok) throw new Error(result?.error?.message || t("暂时无法触发主动消息"));
            if (['request-pending', 'manual-pending', 'proactive-pending'].includes(result.result.skipped)) {
                shell.showToast?.(t("正在处理，请稍后"));
            } else if (!result.result.queued && result.result.skipped !== 'assistant-unsupported') {
                shell.showToast?.(t("暂时无法触发主动消息"), true);
            }
        } catch {
            if (!disposed) shell.showToast?.(t("暂时无法触发主动消息"), true);
        } finally {
            proactiveTriggerPending = false;
        }
    };

    const handleClick = async (event) => {
        const target = event.target.closest('button');
        if (!target || !root?.contains(target)) return;
        if (target.dataset.qqViewMedia) {
            if (isMessageSelectionMode(target.dataset.qqMediaConversationId || page?.conversationId)) return;
            event.preventDefault();
            event.stopPropagation();
            openMessageMediaViewer({
                type: target.dataset.qqViewMedia,
                imagePath: target.dataset.qqViewMediaImage,
                description: target.dataset.qqViewMediaDescription,
            });
            return;
        }
        if (target.dataset.qqGenerateImage) {
            event.preventDefault();
            event.stopPropagation();
            const messageId = asText(target.dataset.qqGenerateImage);
            const conversationId = asText(target.dataset.qqImageConversationId || page?.conversationId);
            if (
                !messageId
                || !conversationId
                || !isImageGenerationEnabled()
                || isMessageSelectionMode(conversationId)
                || imageGenerationController.isLoading(messageId)
            ) return;

            await imageGenerationController.generate({ conversationId, messageId });
            return;
        }
        const targetConversationId = target.closest('[data-qq-conversation-id]')?.dataset.qqConversationId || '';
        const actionConversationId = target.dataset.qqDeleteConversation || '';
        if (shouldCloseConversationSwipe(openSwipeConversationId, targetConversationId, actionConversationId)) {
            closeConversationSwipe();
            return;
        }
        if (target.dataset.qqTab) {
            closeOpenedChat();
            closeEmojiPanel();
            tab = target.dataset.qqTab;
            page = null;
            openSwipeConversationId = '';
            return render();
        }
        if (target.dataset.qqBack) {
            const conversation = page?.type === 'conversation-settings' ? await getConversation(page.conversationId) : null;
            if (conversation?.assistantCharacterId) return assistantUI.leave(conversation.assistantCharacterId, back);
            return back();
        }
        if (target.dataset.qqProactive) return triggerProactive(target.dataset.qqProactive);
        if (target.dataset.qqAddAssistant) return assistantUI.choose();
        if (target.dataset.qqAddContact) return contacts.openAddContact(target);
        if (target.dataset.qqCurrentProfile) return go({ type: 'current-profile' });
        if (target.dataset.qqCurrentProfileEdit) return go({ type: 'current-profile-edit' });
        if (target.dataset.qqProfileAssetMenu) return profileImages.openMenu(target);
        if (target.dataset.qqContactPackMenu) return openContactPackMenu(target);
        if (target.dataset.qqImageLibraryPackMenu) return openImageLibraryPackMenu(target);
        if (target.dataset.qqImageLibraryUpload) return uploadImageLibraryAsset(target.dataset.qqImageLibraryUpload);
        if (target.dataset.qqChat) {
            if (openSwipeConversationId === target.dataset.qqChat) {
                closeConversationSwipe();
                return;
            }
            await openChat({ conversationId: target.dataset.qqChat });
            return;
        }
        if (target.dataset.qqDeleteConversation) return confirmConversationDeletion(target.dataset.qqDeleteConversation);
        const { qqGroupConversation, qqGroupMemberProfile, qqGroupMemberEdit, qqGroupLifecycle, qqGroupMemberAction } = target.dataset;
        if (qqGroupMemberProfile || qqGroupMemberEdit) {
            return go({
                type: qqGroupMemberProfile ? 'group-member-profile' : 'group-member-edit',
                conversationId: qqGroupConversation, personId: qqGroupMemberProfile || qqGroupMemberEdit,
            });
        }
        if (target.dataset.qqAddGroupMember) return contacts.openAddGroupMemberDialog(target.dataset.qqAddGroupMember);
        if (qqGroupLifecycle) return contacts.confirmGroupLifecycle(qqGroupConversation, qqGroupLifecycle);
        if (qqGroupMemberAction) return contacts.openGroupMemberActionDialog(qqGroupConversation, target.dataset.qqGroupPerson, qqGroupMemberAction);
        if (target.dataset.qqProfile) {
            const conversation = await getConversation(target.dataset.qqProfile);
            return go({ type: conversation?.assistantCharacterId ? 'conversation-settings' : 'profile', conversationId: target.dataset.qqProfile });
        }
        if (target.dataset.qqEditProfile) return go({ type: 'profile-edit', conversationId: target.dataset.qqEditProfile });
        if (target.dataset.qqRemoveFriend) return contacts.confirmFriendRemoval(target.dataset.qqRemoveFriend);
        if (target.dataset.qqRestoreFriend) return contacts.restoreFriend(target.dataset.qqRestoreFriend);
        if (target.dataset.qqProfileMessage) {
            const conversation = await getConversation(target.dataset.qqProfileMessage);
            if (conversation) await openChat(conversation);
            return;
        }
        if (target.dataset.qqPickAvatar) return profileImages.pickAvatar(target.dataset.qqPickAvatar);
        if (target.dataset.qqPickBackground) return profileImages.pickBackground(target.dataset.qqPickBackground);
        if (target.dataset.qqConversationDetail) return go({ type: 'conversation-settings', conversationId: target.dataset.qqConversationDetail });
        if (target.dataset.qqClearChatBackground) {
            return profileImages.clearBackground(target.dataset.qqClearChatBackground).catch(report);
        }
        if (target.dataset.qqConversationInjection) {
            const conversation = await getConversation(target.dataset.qqConversationInjection);
            const result = await facade.intent.setConversationInjection({
                conversationId: target.dataset.qqConversationInjection,
                injection: { enabled: conversation?.injection?.enabled !== true },
            });
            if (!result?.ok) report(new Error(result?.error?.message || t("更新失败")));
            return render();
        }
        if (target.dataset.qqRetry) {
            return withLocalRefresh(target.dataset.qqRetry, LOCAL_SEND_REASONS, async () => {
                const result = await facade.intent.retryRequest({ conversationId: target.dataset.qqRetry });
                if (!result?.ok) report(new Error(result?.error?.message || t("重试失败")));
                return result;
            });
        }
        if (target.dataset.qqStopGeneration) {
            const result = await facade.intent.cancelManualRequest({ conversationId: target.dataset.qqStopGeneration });
            if (!result?.ok) report(new Error(result?.error?.message || t("终止生成失败")));
            return render();
        }
        if (target.dataset.qqJumpLatest) {
            jumpCounts.delete(target.dataset.qqJumpLatest);
            const stream = viewport.querySelector(`[data-qq-message-stream="${target.dataset.qqJumpLatest}"]`);
            if (stream) stream.scrollTop = Math.max(0, stream.scrollHeight - stream.clientHeight);
            target.remove();
            return;
        }
        if (target.dataset.qqTool) return openChatTool(target.dataset.qqTool);
        if (target.dataset.qqSticker) return sendSticker(target.dataset.qqSticker, target.dataset.qqStickerText);
        if (target.dataset.qqStickerUpload) return uploadSticker();
        if (target.dataset.qqSettings) return go({ type: 'settings', kind: target.dataset.qqSettings });
        if (target.dataset.qqTransfer) return openTransferAction(page?.conversationId, target.dataset.qqTransfer);
        if (target.dataset.qqVoice) {
            await playVoiceMessage(page?.conversationId, target.dataset.qqVoice);
            return;
        }
        if (target.dataset.qqVoiceTranscript) {
            const bubble = target.closest?.('.yuzi-qq-voice-message');
            const expanded = bubble?.classList.toggle('is-expanded') === true;
            target.setAttribute('aria-expanded', String(expanded));
            return;
        }
    };

    const openChatTool = (tool) => {
        const conversationId = page?.conversationId;
        if (!conversationId || tool === 'plus') return;
        if (tool === 'emoji') {
            emojiOpen = !emojiOpen;
            if (emojiOpen) viewport?.querySelector('.yuzi-qq-composer-input')?.blur();
            return render({ preserveEmoji: true });
        }
        if (tool === 'transfer') return openTransferDialog(conversationId);
        return openNarrativeDialog(conversationId, tool);
    };

    const sendSticker = (stickerId, text) => {
        const conversationId = page?.conversationId;
        if (!conversationId) return;
        return withLocalRefresh(conversationId, LOCAL_SEND_REASONS, async () => {
            const result = await facade.intent.sendMessage({
                conversationId, message: { type: 'sticker', content: text || stickerId, stickerId },
            });
            if (!result?.ok) report(new Error(result?.error?.message || t("发送失败")));
            return result;
        });
    };

    const handleEmojiPanelKeyDown = (event) => {
        emojiPanelController.handleKeyDown(event);
    };

    const handleEmojiPanelPointerDown = (event) => {
        emojiPanelController.handlePointerDown(event);
    };

    const handleSubmit = async (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || !root?.contains(form)) return;
        event.preventDefault();
        if (form.dataset.qqComposer) {
            await submitComposer(form.dataset.qqComposer, form.elements.message?.value);
        }
    };

    const handleChange = (event) => {
        if (event.target.matches?.('[data-qq-profile-message-text-color]')) {
            void profiles.persistProfileMessageTextColor(event.target).catch(report);
            return;
        }
        if (event.target.matches?.('[data-qq-profile-field-input]')) {
            void profiles.persistProfileEditorField(event.target).catch(report);
            return;
        }
        const form = event.target.closest?.('[data-qq-settings-form]');
        if (!form) return;
        const field = asText(event.target.name);
        void settingsPages.save(form, field);
    };

    const openNotificationTarget = (target) => {
        if (target && typeof target === 'object') {
            if (target.platform && target.platform !== 'qq') return false;
            target = target.conversationId;
        }
        const targetId = asText(target);
        if (!targetId || disposed || !isCurrent() || !isVisible()) return false;
        if (page?.type === 'chat' && page.conversationId === targetId) {
            closeTransientUi();
            return true;
        }
        closeTransientUi();
        if (page?.type === 'chat') closeOpenedChat();
        if (page?.type === 'settings' && page.kind === 'image-library') clearImageLibrarySelection();
        page = null;
        void openChat({ conversationId: targetId }).catch(error => {
            settleReady(false);
            report(error);
        });
        return true;
    };

    const clearChatState = () => {
        quoteDrafts.clearAll();
        mentionDrafts.clear();
        messageSelection.clearAll();
        messageSelectionConversationId = '';
        imageGenerationController.clear();
        voiceSynthesisController.clear();
        voicePlayback.stop();
    };

    const handleRootClick = (event) => { void handleClick(event).catch(report); };
    const handleRootSubmit = (event) => { void handleSubmit(event).catch(report); };

    return Object.freeze({
        whenReady: () => ready,
        mount(container) {
            if (!(container instanceof HTMLElement)) throw new TypeError('QQ App mount needs an element');
            disposed = false;
            root = container;
            root.classList.add('yuzi-qq-app');
            viewport = createElement('div', 'yuzi-qq-viewport');
            viewport.addEventListener('pointerdown', handleEmojiPanelPointerDown);
            viewport.addEventListener('keydown', handleEmojiPanelKeyDown);
            root.addEventListener('click', handleRootClick);
            root.addEventListener('submit', handleRootSubmit);
            root.addEventListener('change', handleChange);
            viewport.addEventListener('scroll', handleConversationListScroll, true);
            window.addEventListener('yuzi-phone-resize-start', handlePhoneResizeStart);
            window.addEventListener('yuzi-phone-resize-end', handlePhoneResizeEnd);
            root.replaceChildren(viewport);
            skin = mountQQSkin(root, 'theme', report);
            unsubscribePendingChatOpen?.();
            unsubscribePendingChatOpen = subscribePendingChatOpenTarget(openNotificationTarget);
            const pendingTarget = consumePendingChatOpenTarget('qq');
            if (!pendingTarget || !openNotificationTarget(pendingTarget)) {
                void render().catch(error => { settleReady(false); report(error); });
            }
            return this;
        },
        handleChange: event => consumeLocalChange(event) || imageLibrary.handlesChange(event),
        refresh: () => render({ preserveEmoji: true }),
        resume() {
            if (page?.type === 'chat' && viewport?.querySelector('[data-qq-message-stream]')) syncOpenedChat();
        },
        suspend() {
            resizingChat = null;
            syncOpenedChat(false);
            voicePlayback.stop();
            renderEpoch += 1;
            const pendingMessages = pages.invalidate();
            composerAutoHeight.cancel();
            disposeImageLibraryLazyLoading();
            const interrupted = renderLeaseSessions.size > 0;
            for (const sessions of renderLeaseSessions.values()) {
                void releaseRenderSessions(sessions, 'abort');
            }
            if (interrupted || pendingMessages || page?.kind === 'image-library') onDeferredRender();
        },
        reset() {
            tab = 'messages';
            page = null;
            openSwipeConversationId = '';
            closeEmojiPanel();
            drafts.clear();
            clearChatState();
            pages.clear();
            conversationSnapshots.clear();
            viewSnapshotCache.clear();
            displayedViewKey = '';
            return render();
        },
        destroy() {
            unsubscribePendingChatOpen?.();
            unsubscribePendingChatOpen = null;
            closeOpenedChat();
            disposed = true;
            settleReady(false);
            localChanges.clear();
            pages.clear();
            renderEpoch += 1;
            composerAutoHeight.dispose();
            closeTransientUi();
            clearChatState();
            disposeImageLibraryLazyLoading();
            viewSnapshotCache.clear();
            conversationSnapshots.clear();
            displayedViewKey = '';
            window.removeEventListener('yuzi-phone-resize-start', handlePhoneResizeStart);
            window.removeEventListener('yuzi-phone-resize-end', handlePhoneResizeEnd);
            root?.removeEventListener('click', handleRootClick);
            root?.removeEventListener('submit', handleRootSubmit);
            root?.removeEventListener('change', handleChange);
            viewport?.removeEventListener('pointerdown', handleEmojiPanelPointerDown);
            viewport?.removeEventListener('keydown', handleEmojiPanelKeyDown);
            viewport?.removeEventListener('scroll', handleConversationListScroll, true);
            messageMenu.dispose();
            viewScrollState.dispose();
            void Promise.all([
                mediaRenderLeases.dispose(),
                backgroundRenderLeases.dispose(),
                avatarRenderLeases.dispose(),
                bubbleRenderLeases.dispose(),
                profileLibraryRenderLeases.dispose(),
                stickerRenderLeases.dispose(),
            ]);
            skin?.dispose();
            skin = null;
            root?.classList.remove('yuzi-qq-app');
            root?.replaceChildren();
            root = null;
            viewport = null;
        },
    });
}
